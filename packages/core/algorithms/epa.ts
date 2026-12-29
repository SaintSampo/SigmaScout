/**
 * EPA (Expected Points Added): a component based, variance free reimplementation of Statbotics'
 * github.com/avgupta456/statbotics/blob/master/backend/src/models/epa/{math,main}.py.
 * Statbotics is Copyright (c) 2020 Abhijit Gupta, MIT License; see THIRD_PARTY_NOTICES.md.
 *
 * Each teammate is credited `currentMean + (observed - predicted) / n` per component: the error is
 * shared, not the level, since TBA breakdowns are per alliance only.
 *
 * Known differences from Statbotics:
 *  - Fouls are not in the margin; both published scores are scaled by `(1 + foulRate)` afterward.
 *  - No per season post processing of score components.
 *  - The score SD and league rates use only matches already played.
 *  - Cold start is a fixed point seed; carry across seasons is `carrySeason`.
 *  - Ranking points (`epaRankingPoints.ts`): one slot per season bonus name, flags read by our rule
 *    modules, no ties, bonuses independent except nested ones.
 *
 * See `docs/models/epa-vs-statbotics.md` and `docs/models/epa-divergences.md`.
 */
import { ratingEligibleTeams } from "./opr.js";
import { foldsIntoRatings } from "./eventTypes.js";
import { isFullyDemoAlliance } from "./demoTeams.js";
import { isAdjustZeroedAlliance, isFullyDqZeroScoreAlliance } from "./dq.js";
import {
  ADJUST_COMPONENT,
  componentMapForSeason,
  assertFiniteComponents,
  FOULS_COMMITTED_COMPONENT,
  tryParseBreakdownPair,
  COMPONENT_GROUP_IDS,
  COMPONENT_GROUP_METRIC_KEYS,
  componentGroupsForSeason,
  type ParsedComponents,
  type SeasonComponentMap,
} from "./breakdown/index.js";
import { distributeResidual } from "./breakdown/fallback.js";
import {
  emptyExpandingStats,
  foldObservation,
  reseedFromPrior,
  standardDeviation,
  type ExpandingStats,
} from "../scoring/expandingStats.js";
import {
  EPA_FALLBACK_FOUL_RATE,
  emptyEpaWeekOneState,
  foldWeekOneAllianceScore,
  foldWeekOneFoulSplit,
  foulRateFrom,
  sealWeekOneIfPast,
  type EpaWeekOneState,
} from "./epaWeekOne.js";
import { assertValidPRedWin } from "../scoring/predictionValidity.js";
import {
  TOTAL_METRIC_KEY,
  type AlgorithmModule,
  type BreakdownParseTelemetry,
  type ComponentPrediction,
  type MatchResult,
  type Prediction,
  type SeasonBoundary,
  type TeamMetrics,
  type UpcomingMatch,
} from "./types.js";
import {
  EPA_INIT_PENALTY,
  EPA_NORM_MEAN,
  EPA_NORM_SD,
  epaCarryover,
  type EpaCarryoverPriorRatings,
} from "./carryover.js";
import {
  carryRescaleRatio,
  cleanSeasonMean,
  materializePendingTeams,
  materializePendingTeamsScoped,
  EPA_CARRY_RESCALE_MIN_OBS,
  EPA_SCORE_SD_SEED_COUNT,
} from "./epaCarryScale.js";
import { isStatboticsWeekOne } from "./epaWeekOne.js";
import {
  applyEpaRpSlotUpdate,
  emptyEpaRpLeague,
  epaRpColdSlot,
  epaRpLeagueRate,
  epaRpPreImage,
  epaRpTeamZ,
  EPA_RP_NUM_TEAMS,
  foldEpaRpLeague,
  freezeEpaRpLeague,
  rpPredictionFieldsFrom,
  unitSigmoid,
  type EpaRpLeagueState,
} from "./epaRankingPoints.js";
import { RP_RULE_MODULES } from "../rankingPoints/rules.js";
import { isRpEligibleEventType, type RpRuleModule } from "../rankingPoints/constants.js";
import { bonusMarginalRpPmf } from "../rankingPoints/bonusMarginalPmf.js";

// Owned by carryover.ts (avoids a circular import) and re-exported here.
export { EPA_NORM_MEAN, EPA_NORM_SD, EPA_INIT_PENALTY };
export { EPA_MEAN_REVERSION } from "./carryover.js";

/**
 * Statbotics' `k_func` coefficient (year >= 2008): `winProb = 1 / (1 + exp(-margin / scale))` with
 * `scale = scoreSd / (-k * ln 10)`.
 */
export const EPA_K = -5 / 8;

/** Score SD used until 2 alliance scores exist this season. An unverified guess. */
export const EPA_FALLBACK_SCORE_SD = 25;

// Lives in `epaCarryScale.ts` because `cleanSeasonMean` unwinds exactly this seed.
export { EPA_SCORE_SD_SEED_COUNT, EPA_CARRY_RESCALE_MIN_OBS };

/** Statbotics' `ELIM_WEIGHT`: outer weight of an elimination match, which also leaves the match count alone. */
export const EPA_ELIM_WEIGHT = 1 / 3;

/** Assumed typical rookie share of an alliance score, in points (unverified). */
const EPA_INIT_TYPICAL_TEAM_SHARE = 20;

/**
 * A new team's total before any match. Applies Statbotics' rookie penalty fraction to the typical
 * share, split evenly across components.
 */
export const EPA_INIT_COMPONENT_TOTAL =
  EPA_INIT_TYPICAL_TEAM_SHARE * (1 - (EPA_INIT_PENALTY * EPA_NORM_SD) / EPA_NORM_MEAN);

/** Statbotics' `percent_func` (year >= 2016): 1/3 at 0 matches, falling to 0.2 from 12. */
export function epaPercentFunc(matchCount: number): number {
  const prevYearShape = Math.min(0.5, Math.max(0.3, 0.5 - (0.2 / 6) * (matchCount - 6)));
  return (2 / 3) * prevYearShape;
}

/** Statbotics' two stage EWMA (`add_obs`). `weight` is 1 for quals, `EPA_ELIM_WEIGHT` for elims. */
function twoStageEwma(mean: number, observation: number, percent: number, weight: number): number {
  const newMean = (1 - percent) * mean + percent * observation;
  return weight * newMean + (1 - weight) * mean;
}

function componentColdStartValue(componentCount: number): number {
  return componentCount > 0 ? EPA_INIT_COMPONENT_TOTAL / componentCount : 0;
}

/**
 * `fallbackSkipped` must stay 0 (a test checks): every match reaches a component update, through the
 * fallback split if needed. `season` comes from the first match, since `initState` gets none.
 */
export interface EpaState extends BreakdownParseTelemetry {
  readonly season: number | null;
  readonly teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>;
  readonly teamMatchCounts: ReadonlyMap<string, number>;
  readonly allianceScoreStats: ExpandingStats;
  /**
   * Season wide no-foul and foul totals: the live estimate of the foul rate until week 1 is frozen.
   * The week 1 accumulator cannot serve, because some play comes before week 1.
   */
  readonly allianceNoFoulStats: ExpandingStats;
  readonly allianceFoulStats: ExpandingStats;
  /**
   * The outgoing season's score mean, the units carried ratings are in. `NaN` means no boundary
   * crossed, which `carryRescaleRatio` treats as deferred, never as 1.
   */
  readonly carrySeedMean: number;
  /**
   * Carried teams not yet rescaled. Saved as a flag on each team row, to keep the league row flat. A
   * team leaves the first time it is seen, rescaled or not.
   */
  readonly carryPending: ReadonlySet<string>;
  /** Week 1 constants, which Statbotics takes its season averages from. See `epaWeekOne.ts`. */
  readonly weekOne: EpaWeekOneState;
  readonly fallbackSkipped: number;
  readonly priorSeasonRatings: EpaCarryoverPriorRatings;
  /**
   * Per team offset per bonus RP, added to the cold slot from `epaRankingPoints.ts`. Never read by
   * a score. Reset each season, since the bonus tasks change.
   */
  readonly rpSlotOffsets: ReadonlyMap<string, Readonly<Record<string, number>>>;
  /** League bonus rates. Reset each season. */
  readonly rpLeague: EpaRpLeagueState;
}

const EMPTY_PRIOR_SEASON_RATINGS: EpaCarryoverPriorRatings = {
  lastSeason: new Map(),
  yearBefore: new Map(),
};

const EMPTY_CARRY_PENDING: ReadonlySet<string> = new Set<string>();

/**
 * How many incoming season points one outgoing point is worth. Read before this match's scores are
 * folded, so `predict` and `update` agree.
 */
function carryRescaleRatioFor(state: EpaState): { ratio: number; deferred: boolean } {
  // Anchor order, as in Statbotics: frozen week 1 no-foul mean, frozen week 1 raw mean, then the
  // live unwind. The live one matters: without it a team first seen in week 1 is never rescaled.
  // The two frozen means cover slightly different alliances (see
  // `docs/models/epa-statbotics-gap.md`).
  const numerator = seasonMeanAnchorFor(state);
  return carryRescaleRatio(numerator, state.carrySeedMean);
}

/** The season's score mean: see `carryRescaleRatioFor`. `null` when unreadable. Also used by the RP cold slot. */
function seasonMeanAnchorFor(state: EpaState): number | null {
  return state.weekOne.frozenFoul !== null
    ? state.weekOne.frozenFoul.noFoulMean
    : state.weekOne.frozen !== null
      ? state.weekOne.frozen.mean
      : cleanSeasonMean(state.allianceScoreStats, state.carrySeedMean, EPA_SCORE_SD_SEED_COUNT, EPA_CARRY_RESCALE_MIN_OBS);
}

/** Statbotics' `year.score_sd`: the frozen week 1 SD once sealed, else the live SD. */
function seasonScoreSdFor(state: EpaState): number {
  return state.weekOne.frozen !== null
    ? state.weekOne.frozen.sd
    : standardDeviation(state.allianceScoreStats, EPA_FALLBACK_SCORE_SD);
}

/** Per match inputs to every team's RP cold slot, from the pre-update state. */
interface EpaRpColdContext {
  readonly preImages: readonly number[];
  readonly sdFrac: number | null;
  readonly zFloor: number;
}

function epaRpColdContext(state: EpaState, ruleModule: RpRuleModule): EpaRpColdContext {
  const preImages = ruleModule.bonusNames.map((name) => epaRpPreImage(epaRpLeagueRate(state.rpLeague, name)));
  const mean = seasonMeanAnchorFor(state);
  const sd = seasonScoreSdFor(state);
  // `get_init_epa`'s `sd_frac` and z floor. Without a readable scale the z term is dropped.
  const readable = mean !== null && Number.isFinite(mean) && mean > 0 && Number.isFinite(sd) && sd > 0;
  return {
    preImages,
    sdFrac: readable ? sd / mean : null,
    zFloor: readable ? -mean / EPA_RP_NUM_TEAMS / sd : 0,
  };
}

/** Per bonus probability: `unitSigmoid` of the summed team slots, in `bonusNames` order. */
function epaRpAllianceProbabilities(
  state: EpaState,
  teams: readonly string[],
  ruleModule: RpRuleModule,
  context: EpaRpColdContext
): number[] {
  const zs = teams.map((team) => epaRpTeamZ(state.priorSeasonRatings, team));
  return ruleModule.bonusNames.map((name, index) => {
    let sum = 0;
    teams.forEach((team, t) => {
      sum += epaRpColdSlot(context.preImages[index]!, context.sdFrac, context.zFloor, zs[t]!) + (state.rpSlotOffsets.get(team)?.[name] ?? 0);
    });
    return unitSigmoid(sum);
  });
}

/** `undefined` when the season or event type awards no RP. */
function epaRpRuleModuleFor(eventKey: string, eventType: number): RpRuleModule | undefined {
  const ruleModule = RP_RULE_MODULES[deriveSeasonFromEventKey(eventKey)];
  if (ruleModule === undefined || !isRpEligibleEventType(eventType)) return undefined;
  return ruleModule;
}

function carryEligibleTeams(match: UpcomingMatch): string[] {
  return [
    ...ratingEligibleTeams(match.redTeams, match.redSurrogates),
    ...ratingEligibleTeams(match.blueTeams, match.blueSurrogates),
  ];
}

function deriveSeasonFromEventKey(eventKey: string): number {
  const season = Number.parseInt(eventKey.slice(0, 4), 10);
  if (!Number.isInteger(season)) {
    throw new Error(`epa: could not derive a season from event key "${eventKey}" (expected a leading 4-digit year)`);
  }
  return season;
}

function initState(teams: string[]): EpaState {
  const teamComponents = new Map<string, Readonly<Record<string, number>>>();
  const teamMatchCounts = new Map<string, number>();
  for (const team of teams) {
    teamComponents.set(team, {});
    teamMatchCounts.set(team, 0);
  }
  return {
    season: null,
    teamComponents,
    teamMatchCounts,
    allianceScoreStats: emptyExpandingStats(),
    allianceNoFoulStats: emptyExpandingStats(),
    allianceFoulStats: emptyExpandingStats(),
    // NaN, not 0: 0 would look like a real denominator.
    carrySeedMean: Number.NaN,
    carryPending: EMPTY_CARRY_PENDING,
    weekOne: emptyEpaWeekOneState(),
    fallbackSkipped: 0,
    priorSeasonRatings: EMPTY_PRIOR_SEASON_RATINGS,
    rpSlotOffsets: new Map(),
    rpLeague: emptyEpaRpLeague(),
    breakdownParseFailureCount: 0,
  };
}

function sumComponentsAcrossTeam(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[]
): Record<string, ComponentPrediction> {
  const totals: Record<string, number> = {};
  for (const team of teams) {
    const components = teamComponents.get(team);
    if (!components) continue;
    for (const [name, value] of Object.entries(components)) {
      totals[name] = (totals[name] ?? 0) + value;
    }
  }
  // Keys must be sorted: float addition depends on order, and a state rebuilt from a snapshot
  // orders keys differently from a live one. Without this, predictions differ in the last bits.
  const result: Record<string, ComponentPrediction> = {};
  for (const name of Object.keys(totals).sort()) {
    result[name] = { mean: totals[name]! };
  }
  return result;
}

/**
 * Plain per team sum of every component. Unlike `predict()`, it keeps the alliance's own fouls
 * committed and adds nothing from the opponent.
 */
function predictedComponentTotals(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[]
): ParsedComponents {
  const summed = sumComponentsAcrossTeam(teamComponents, teams);
  const result: ParsedComponents = Object.create(null) as ParsedComponents;
  for (const [name, componentPrediction] of Object.entries(summed)) {
    result[name] = componentPrediction.mean;
  }
  return result;
}

/**
 * The alliance's predicted fouls committed, used as the "observed" value on a fallback match so the
 * update is a no-op: it cannot be observed without a breakdown. Uses the same cold start as
 * `applyComponentUpdate`.
 */
function foulsCommittedCarryForward(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  componentCount: number
): number {
  const coldStart = componentColdStartValue(componentCount);
  let total = 0;
  for (const team of teams) {
    total += teamComponents.get(team)?.[FOULS_COMMITTED_COMPONENT] ?? coldStart;
  }
  return total;
}

/**
 * Imputed observation for a match with no breakdown. The opponent's predicted fouls are taken out
 * of the score before splitting, and the split never covers this alliance's own fouls committed.
 */
function fallbackObserved(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  observedAllianceScore: number,
  opponentFoulsMean: number,
  offensiveComponents: readonly string[],
  componentCount: number
): ParsedComponents {
  const offensive = distributeResidual(
    observedAllianceScore - opponentFoulsMean,
    predictedComponentTotals(teamComponents, teams),
    offensiveComponents
  );
  return {
    ...offensive,
    [FOULS_COMMITTED_COMPONENT]: foulsCommittedCarryForward(teamComponents, teams, componentCount),
  };
}

/**
 * Pending carried teams in this match are rescaled for this prediction only. The scoped map holds
 * only this match's eligible teams, which is safe because `predictCore` reads no others. The empty
 * set early out keeps the common path free of work.
 */
function predict(state: EpaState, match: UpcomingMatch): Prediction {
  if (state.carryPending.size > 0) {
    const { ratio } = carryRescaleRatioFor(state);
    const { teamComponents, touched } = materializePendingTeamsScoped(
      state.teamComponents,
      carryEligibleTeams(match),
      state.carryPending,
      ratio
    );
    if (touched.length > 0) return predictCore({ ...state, teamComponents }, match);
  }
  return predictCore(state, match);
}

function predictCore(state: EpaState, match: UpcomingMatch): Prediction {
  const redTeams = ratingEligibleTeams(match.redTeams, match.redSurrogates);
  const blueTeams = ratingEligibleTeams(match.blueTeams, match.blueSurrogates);

  // Only read these teams: `predict` may pass a map holding no others.
  const redComponents = sumComponentsAcrossTeam(state.teamComponents, redTeams);
  const blueComponents = sumComponentsAcrossTeam(state.teamComponents, blueTeams);

  // No-foul totals: all components but fouls committed. `adjust` is pinned at 0.
  const redOffensiveTotal = Object.entries(redComponents).reduce(
    (sum, [name, c]) => (name === FOULS_COMMITTED_COMPONENT ? sum : sum + c.mean),
    0
  );
  const blueOffensiveTotal = Object.entries(blueComponents).reduce(
    (sum, [name, c]) => (name === FOULS_COMMITTED_COMPONENT ? sum : sum + c.mean),
    0
  );

  // Statbotics divides by the week 1 SD of raw scores, fouls included.
  const seasonScoreSd = seasonScoreSdFor(state);
  const scale = seasonScoreSd / (-EPA_K * Math.LN10);
  // The margin carries no foul term, as in Statbotics.
  const margin = redOffensiveTotal - blueOffensiveTotal;
  const pRedWin = 1 / (1 + Math.exp(-margin / scale));
  assertValidPRedWin(pRedWin, `epa.predict (${match.matchKey})`);

  // One shared rate scales both scores, so fouls never change the winner or `pRedWin`.
  const foulRate = foulRateFor(state);
  const redScore = redOffensiveTotal * (1 + foulRate);
  const blueScore = blueOffensiveTotal * (1 + foulRate);

  // Ranking points come last and never feed a score. None for events that award none.
  const rpRuleModule = epaRpRuleModuleFor(match.eventKey, match.eventType);
  let rankingPoints: Partial<Prediction> = {};
  if (rpRuleModule !== undefined) {
    const context = epaRpColdContext(state, rpRuleModule);
    rankingPoints = rpPredictionFieldsFrom(
      bonusMarginalRpPmf({
        redBonusProbabilities: epaRpAllianceProbabilities(state, redTeams, rpRuleModule, context),
        blueBonusProbabilities: epaRpAllianceProbabilities(state, blueTeams, rpRuleModule, context),
        pRedWin,
        ruleModule: rpRuleModule,
        eventType: match.eventType,
        compLevel: match.compLevel,
      })
    );
  }

  return {
    // A tie (0.5) goes to red, like `opr.ts`.
    winner: pRedWin >= 0.5 ? "red" : "blue",
    pRedWin,
    redScore,
    blueScore,
    // Components stay unscaled: the foul rate applies to published totals only.
    redComponents,
    blueComponents,
    ...rankingPoints,
  };
}

/**
/**
 * The foul rate: frozen week 1 once sealed, else the season wide live one. Both go through
 * `foulRateFrom`; never compute the ratio here. Unusable gives `EPA_FALLBACK_FOUL_RATE`.
 */
function foulRateFor(state: EpaState): number {
  if (state.weekOne.frozenFoul !== null) return state.weekOne.frozenFoul.rate;
  return foulRateFrom(state.allianceNoFoulStats.mean, state.allianceFoulStats.mean) ?? EPA_FALLBACK_FOUL_RATE;
}

/**
/**
 * Splits each component's error across the eligible teams and applies the EWMA. Elimination changes
 * only the outer weight and leaves the match counter alone. Predicted totals are taken from the
 * pre-update state before the loop, so team order cannot matter. Does not mutate inputs.
 */
function applyComponentUpdate(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teamMatchCounts: ReadonlyMap<string, number>,
  teams: readonly string[],
  observed: ParsedComponents,
  componentCount: number,
  isElimination: boolean
): {
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>;
  teamMatchCounts: ReadonlyMap<string, number>;
} {
  if (teams.length === 0) {
    // Every team was a surrogate.
    return { teamComponents, teamMatchCounts };
  }

  const nextComponents = new Map(teamComponents);
  const nextCounts = new Map(teamMatchCounts);
  const coldStart = componentColdStartValue(componentCount);

  // The `?? coldStart` here must match the one in the loop below.
  const predictedAllianceTotals: Record<string, number> = {};
  for (const component of Object.keys(observed)) {
    // `adjust` is a scorekeeper's ruling, not something a robot produces.
    if (component === ADJUST_COMPONENT) continue;
    let total = 0;
    for (const team of teams) {
      total += teamComponents.get(team)?.[component] ?? coldStart;
    }
    predictedAllianceTotals[component] = total;
  }

  for (const team of teams) {
    const matchCount = nextCounts.get(team) ?? 0;
    const percent = epaPercentFunc(matchCount);
    const currentComponents = nextComponents.get(team) ?? {};
    const updatedComponents: Record<string, number> = { ...currentComponents };
    // Pinned at 0 for every team, always: a fallback match has no `adjust` key at all.
    updatedComponents[ADJUST_COMPONENT] = 0;

    for (const [component, allianceValue] of Object.entries(observed)) {
      if (component === ADJUST_COMPONENT) continue;
      const currentMean = currentComponents[component] ?? coldStart;
      // Statbotics' `post_process_attrib`: `epa + err / n`.
      const attributed = currentMean + (allianceValue - predictedAllianceTotals[component]!) / teams.length;
      updatedComponents[component] = twoStageEwma(currentMean, attributed, percent, isElimination ? EPA_ELIM_WEIGHT : 1);
    }

    nextComponents.set(team, updatedComponents);
    nextCounts.set(team, isElimination ? matchCount : matchCount + 1);
  }

  return { teamComponents: nextComponents, teamMatchCounts: nextCounts };
}

/**
 * Rescales pending carried teams permanently, then updates. Every eligible team leaves
 * `carryPending` even if the rescale was deferred: rescaling after this match's blend would be
 * worse. `componentMap` is this match's season, not the incoming one `carrySeason` takes.
 */
function update(state: EpaState, result: MatchResult, componentMap?: SeasonComponentMap): EpaState {
  // Preseason is predicted, never folded, and must not resolve a pending carry either.
  if (!foldsIntoRatings(result.eventType)) return state;
  if (state.carryPending.size === 0) return updateCore(state, result, componentMap);
  const { ratio } = carryRescaleRatioFor(state);
  const teams = carryEligibleTeams(result);
  const { teamComponents, touched } = materializePendingTeams(
    state.teamComponents,
    teams,
    state.carryPending,
    ratio
  );
  const carryPending = new Set(state.carryPending);
  for (const team of teams) carryPending.delete(team);
  return updateCore(
    touched.length === 0 ? { ...state, carryPending } : { ...state, teamComponents, carryPending },
    result,
    componentMap
  );
}

/** One resolved `componentMap` drives both the component list and the parse, so they cannot differ. */
function updateCore(state: EpaState, result: MatchResult, componentMap?: SeasonComponentMap): EpaState {
  // A fully demo alliance is not a contest: skip the whole match. Checked before remap.
  if (isFullyDemoAlliance(result.redTeams) || isFullyDemoAlliance(result.blueTeams)) return state;

  const season = state.season ?? deriveSeasonFromEventKey(result.eventKey);

  const redTeams = ratingEligibleTeams(result.redTeams, result.redSurrogates);
  const blueTeams = ratingEligibleTeams(result.blueTeams, result.blueSurrogates);

  const isElimination = result.compLevel !== "qm";

  const seasonMap = componentMap ?? componentMapForSeason(season);
  // `adjust` is left out of the cold start divisor, or rookies would be seeded too low.
  const componentCount = seasonMap.components.filter((name) => name !== ADJUST_COMPONENT).length;

  const breakdownOutcome = tryParseBreakdownPair(season, result.scoreBreakdownRaw, seasonMap);
  const redParsed = breakdownOutcome.kind === "parsed" ? breakdownOutcome.red : null;
  const blueParsed = breakdownOutcome.kind === "parsed" ? breakdownOutcome.blue : null;

  // With no breakdown, or a malformed one, the match still updates state: the score is split over
  // the offensive components (see `fallbackObserved`).
  const breakdownParseFailureCount = state.breakdownParseFailureCount + (breakdownOutcome.kind === "malformed" ? 1 : 0);
  // `adjust` is pinned, so an imputed share sent to it would vanish.
  const nonFoulsComponents = seasonMap.components.filter(
    (name) => name !== FOULS_COMMITTED_COMPONENT && name !== ADJUST_COMPONENT
  );
  const blueFoulsMean = predictedComponentTotals(state.teamComponents, blueTeams)[FOULS_COMMITTED_COMPONENT] ?? 0;
  const redFoulsMean = predictedComponentTotals(state.teamComponents, redTeams)[FOULS_COMMITTED_COMPONENT] ?? 0;

  const redObserved =
    redParsed ??
    fallbackObserved(state.teamComponents, redTeams, result.redScore, blueFoulsMean, nonFoulsComponents, componentCount);
  const blueObserved =
    blueParsed ??
    fallbackObserved(state.teamComponents, blueTeams, result.blueScore, redFoulsMean, nonFoulsComponents, componentCount);

  // Never let a non finite value poison team state.
  assertFiniteComponents(redObserved, `red observation, match ${result.matchKey}`);
  assertFiniteComponents(blueObserved, `blue observation, match ${result.matchKey}`);

  // A score of 0 set by a ruling (whole alliance DQ, or negative adjust) updates nothing for that
  // alliance. The other alliance updates as usual. See `dq.ts`.
  const redIsDqZero = isFullyDqZeroScoreAlliance(redTeams, result.redDqs, result.redScore);
  const blueIsDqZero = isFullyDqZeroScoreAlliance(blueTeams, result.blueDqs, result.blueScore);
  const redIsAdjustZero = isAdjustZeroedAlliance(redTeams, result.redScore, redParsed?.[ADJUST_COMPONENT]);
  const blueIsAdjustZero = isAdjustZeroedAlliance(blueTeams, result.blueScore, blueParsed?.[ADJUST_COMPONENT]);
  const redIsRulingZero = redIsDqZero || redIsAdjustZero;
  const blueIsRulingZero = blueIsDqZero || blueIsAdjustZero;

  const afterRed = applyComponentUpdate(
    state.teamComponents,
    state.teamMatchCounts,
    redIsRulingZero ? [] : redTeams,
    redObserved,
    componentCount,
    isElimination
  );
  const afterBlue = applyComponentUpdate(
    afterRed.teamComponents,
    afterRed.teamMatchCounts,
    blueIsRulingZero ? [] : blueTeams,
    blueObserved,
    componentCount,
    isElimination
  );

  // A ruling zero is not an observed score, so it stays out of the SD.
  let allianceScoreStats = state.allianceScoreStats;
  if (!redIsRulingZero) allianceScoreStats = foldObservation(allianceScoreStats, result.redScore);
  if (!blueIsRulingZero) allianceScoreStats = foldObservation(allianceScoreStats, result.blueScore);

  // Seal before folding. Ruling zeros are excluded here too.
  let weekOne = sealWeekOneIfPast(state.weekOne, result.week);
  if (!redIsRulingZero) weekOne = foldWeekOneAllianceScore(weekOne, result.week, result.redScore);
  if (!blueIsRulingZero) weekOne = foldWeekOneAllianceScore(weekOne, result.week, result.blueScore);

  // Statbotics' split: `foul_points = foulPoints + adjustPoints`, `no_foul = score - foul_points`.
  // Beware the direction: `foulsCommitted` holds the OPPONENT's `foulPoints`, so red's foul side is
  // blue's `foulsCommitted` plus red's `adjust`. Getting it backwards fails silently. Unparsed
  // breakdowns are excluded, since their components are imputed from these very means.
  let allianceNoFoulStats = state.allianceNoFoulStats;
  let allianceFoulStats = state.allianceFoulStats;
  if (redParsed !== null && blueParsed !== null) {
    const redFoulSide = (blueParsed[FOULS_COMMITTED_COMPONENT] ?? 0) + (redParsed[ADJUST_COMPONENT] ?? 0);
    const blueFoulSide = (redParsed[FOULS_COMMITTED_COMPONENT] ?? 0) + (blueParsed[ADJUST_COMPONENT] ?? 0);
    const redNoFoul = result.redScore - redFoulSide;
    const blueNoFoul = result.blueScore - blueFoulSide;
    if (!redIsRulingZero) {
      allianceNoFoulStats = foldObservation(allianceNoFoulStats, redNoFoul);
      allianceFoulStats = foldObservation(allianceFoulStats, redFoulSide);
      weekOne = foldWeekOneFoulSplit(weekOne, result.week, redNoFoul, redFoulSide);
    }
    if (!blueIsRulingZero) {
      allianceNoFoulStats = foldObservation(allianceNoFoulStats, blueNoFoul);
      allianceFoulStats = foldObservation(allianceFoulStats, blueFoulSide);
      weekOne = foldWeekOneFoulSplit(weekOne, result.week, blueNoFoul, blueFoulSide);
    }
  }

  // Ranking point slots use the pre-update state. The week 1 seal runs before this match folds.
  let rpLeague = state.rpLeague;
  if (!state.weekOne.sealed && weekOne.sealed) rpLeague = freezeEpaRpLeague(rpLeague);
  let rpSlotOffsets = state.rpSlotOffsets;
  const rpRuleModule = epaRpRuleModuleFor(result.eventKey, result.eventType);
  // Elimination matches leave RP slots and rates alone, as in Statbotics.
  if (rpRuleModule !== undefined && result.compLevel === "qm" && result.scoreBreakdownRaw !== null) {
    const context = epaRpColdContext(state, rpRuleModule);
    const inWeekOne = isStatboticsWeekOne(result.week) && !weekOne.sealed;
    const sides = [
      { side: "red" as const, teams: redTeams, rulingZero: redIsRulingZero },
      { side: "blue" as const, teams: blueTeams, rulingZero: blueIsRulingZero },
    ];
    for (const { side, teams, rulingZero } of sides) {
      if (rulingZero || teams.length === 0) continue;
      let flags: Record<string, boolean>;
      try {
        flags = rpRuleModule.parse(JSON.parse(result.scoreBreakdownRaw), side, result.eventType).bonusFlags;
      } catch {
        // An unparseable breakdown moves no slot and no rate.
        continue;
      }
      const probabilities = epaRpAllianceProbabilities(state, teams, rpRuleModule, context);
      rpSlotOffsets = applyEpaRpSlotUpdate(rpSlotOffsets, teams, rpRuleModule.bonusNames, flags, probabilities, (team) =>
        epaPercentFunc(state.teamMatchCounts.get(team) ?? 0)
      );
      rpLeague = foldEpaRpLeague(rpLeague, rpRuleModule.bonusNames, flags, inWeekOne);
    }
  }

  return {
    season,
    teamComponents: afterBlue.teamComponents,
    teamMatchCounts: afterBlue.teamMatchCounts,
    allianceScoreStats,
    allianceNoFoulStats,
    allianceFoulStats,
    weekOne,
    // Only `update` removes from `carryPending`; only `carrySeason` sets these.
    carrySeedMean: state.carrySeedMean,
    carryPending: state.carryPending,
    fallbackSkipped: state.fallbackSkipped,
    priorSeasonRatings: state.priorSeasonRatings,
    rpSlotOffsets,
    rpLeague,
    breakdownParseFailureCount,
  };
}

/**
 * One entry per component plus total and phase groups; no spread. `total` leaves out fouls
 * committed, matching Statbotics' `epa.total_points`. The groups are published here so they get
 * season wide tiers in `publish.ts`.
 */
function teamMetrics(state: EpaState, teams?: readonly string[]): TeamMetrics {
  const requestedTeams = teams ?? [...state.teamComponents.keys()];
  const result: TeamMetrics = {};
  for (const team of requestedTeams) {
    const components = state.teamComponents.get(team);
    if (!components) continue;
    const perTeam: Record<string, { value: number }> = {};
    let total = 0;
    for (const [name, value] of Object.entries(components)) {
      perTeam[name] = { value };
      if (name !== FOULS_COMMITTED_COMPONENT) total += value;
    }
    perTeam[TOTAL_METRIC_KEY] = { value: total };

    // Phase groups use the same grouping source as the web app's fallback.
    const groups = state.season === undefined || state.season === null ? undefined : componentGroupsForSeason(state.season);
    if (groups !== undefined) {
      for (const groupId of COMPONENT_GROUP_IDS) {
        let groupValue = 0;
        let present = false;
        for (const name of groups[groupId]) {
          const value = components[name];
          if (value === undefined) continue;
          groupValue += value;
          present = true;
        }
        // All components absent means no group, never a fake zero.
        if (!present) continue;
        perTeam[COMPONENT_GROUP_METRIC_KEYS[groupId]] = { value: groupValue };
      }
    }

    result[team] = perTeam;
  }
  return result;
}

/**
 * Carries ratings across a season boundary with `epaCarryover`. `toSeasonMap` is the incoming
 * season's map, unlike `update`'s. The score SD is reseeded, not carried whole, so old seasons do
 * not swamp the new scale (FRC point scales differ widely).
 */
function carrySeason(state: EpaState, boundary: SeasonBoundary, toSeasonMap?: SeasonComponentMap): EpaState {
  if (boundary.isColdStart) return state;

  // Capture first: `epaCarryover` leaves every total in the outgoing season's units.
  const carrySeedMean = state.allianceScoreStats.mean;

  const teamTotals = new Map<string, number>();
  for (const [team, components] of state.teamComponents) {
    let total = 0;
    for (const value of Object.values(components)) total += value;
    teamTotals.set(team, total);
  }

  const carryResult = epaCarryover({ teamTotals, priorSeasonRatings: state.priorSeasonRatings });

  const toSeasonComponents = (toSeasonMap ?? componentMapForSeason(boundary.toSeason)).components;
  // Leave `adjust` out, or it would become nonzero at every boundary.
  const modeledToSeasonComponents = toSeasonComponents.filter((name) => name !== ADJUST_COMPONENT);
  const teamComponents = new Map<string, Readonly<Record<string, number>>>();
  const teamMatchCounts = new Map<string, number>();

  for (const [team, carriedTotal] of carryResult.teamPointTotals) {
    const share = modeledToSeasonComponents.length > 0 ? carriedTotal / modeledToSeasonComponents.length : 0;
    const record: Record<string, number> = {};
    for (const name of toSeasonComponents) {
      // Pinned at 0.
      record[name] = name === ADJUST_COMPONENT ? 0 : share;
    }
    teamComponents.set(team, record);
    // Match counts reset, so learning starts fast again.
    teamMatchCounts.set(team, 0);
  }

  return {
    season: boundary.toSeason,
    teamComponents,
    teamMatchCounts,
    allianceScoreStats: reseedFromPrior(state.allianceScoreStats, EPA_SCORE_SD_SEED_COUNT),
    // Reset, not reseeded: the foul rate belongs to one season's rules. Until this season's own
    // play supplies one, plain no-foul totals are published.
    allianceNoFoulStats: emptyExpandingStats(),
    allianceFoulStats: emptyExpandingStats(),
    // Week 1 has not happened yet, and a frozen value from last season would be the wrong scale.
    weekOne: emptyEpaWeekOneState(),
    carrySeedMean,
    // All still in the outgoing season's units until first seen.
    carryPending: new Set(teamComponents.keys()),
    fallbackSkipped: 0,
    priorSeasonRatings: carryResult.priorSeasonRatings,
    // Reset: new bonus tasks. Carried strength still reaches the cold slot.
    rpSlotOffsets: new Map(),
    rpLeague: emptyEpaRpLeague(),
    // Not reset, unlike `fallbackSkipped`.
    breakdownParseFailureCount: state.breakdownParseFailureCount,
  };
}

export const epa = {
  id: "epa",
  // `{codeVersion}+{paramSetName}`: publish.ts and manifests.ts throw otherwise. Parameters are
  // Statbotics' constants, never searched, hence "baseline". Any change to published numbers needs a
  // new version.
  version: "15.0.0+baseline",
  initState,
  predict,
  update,
  teamMetrics,
  carrySeason,
  // Carry from the last official match, so exhibition play does not seed the next season. OPR does
  // not declare this.
  carryFrom: "last-official-match",
  // `satisfies`, not an annotation: an annotation would hide the optional map argument of `update`
  // and `carrySeason`.
} satisfies AlgorithmModule<EpaState>;
