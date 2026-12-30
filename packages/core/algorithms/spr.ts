/**
 * SPR: a per team scoring rating tracked by a Gaussian filter in scale free
 * units. A rating of 1.0 is a league average team (average alliance output / 3).
 * The point scale is estimated online from the current season and cancels out of
 * the win probability, so one parameter set works for a new game. `r` is only
 * comparable between teams after multiplying by the unit: never rank, tier or
 * publish the bare rating.
 *
 * Besides alliance scores it reads each robot's own points (`soloPoints.ts`) and
 * the order teams are picked at alliance selection (`pickMoves`).
 *
 * The base parameters were chosen on 2016-2022 only
 * (`docs/models/spr-frozen-params-decision.md`, `packages/spr/`); the later
 * additions are measured in `packages/nova/RESULT.md`. SPR tuning is closed.
 *
 * The DISPLAYED uncertainty is calibrated separately from the filter's own
 * variance (`displaySdFactor`).
 */
import { TOTAL_METRIC_KEY, type AlgorithmModule, type MatchResult, type Prediction, type SeasonBoundary, type TeamMetric, type TeamMetrics, type UpcomingMatch } from "./types.js";
import { foldsIntoRatings } from "./eventTypes.js";
import {
  ADJUST_COMPONENT,
  COMPONENT_GROUP_IDS,
  FOULS_COMMITTED_COMPONENT,
  COMPONENT_GROUP_METRIC_KEYS,
  componentsInGroup,
  tryParseBreakdownPair,
  type ComponentGroupId,
} from "./breakdown/index.js";
import { isFullyDemoAlliance, remapDemoTeams } from "./demoTeams.js";
import { isFullyDqZeroScoreAlliance } from "./dq.js";
import { soloPoints } from "./soloPoints.js";

export interface SprParams {
  /** Observation noise sd on alliance output, normalized units. */
  readonly obsSd: number;
  /** Process noise (variance) added to the slow component per match played. */
  readonly qSlow: number;
  /** Mean-reversion factor for the fast component, per match played. */
  readonly rhoFast: number;
  /** Process noise (variance) for the fast component per match played. */
  readonly qFast: number;
  /** Prior variance for a team never seen before. */
  readonly priorVar: number;
  /** Prior variance of the fast component. */
  readonly fastPriorVar: number;
  /** Prior mean rating for a never-seen team (1.0 = league average). */
  readonly rookieMean: number;
  /** Variance added to the slow component at a season boundary. */
  readonly seasonVar: number;
  /** Initial link temperature. */
  readonly tau0: number;
  /** Online learning rate for log-tau. */
  readonly tauLr: number;
  /** Adaptation floor for the online season-scale estimate. */
  readonly scaleMinLr: number;
  /** Anti-additivity weights for the 2nd and 3rd strongest team in an alliance. */
  readonly w2: number;
  readonly w3: number;
  /**
   * Allocate an alliance's surprise by EXPECTED rank rather than by sorted
   * point estimate (see `packages/spr/model.ts`). `false` gives the sorted rank
   * assignment.
   */
  readonly softCredit: boolean;
  /**
   * How much noisier than measured one robot's own points are treated as
   * being. Above 1 because a climb or a start line crossing is a coarse
   * reading of a whole robot.
   */
  readonly soloTrust: number;
  /** Own point readings seen in a season before they are used. */
  readonly soloWarmup: number;
  /** Share of the gap to its pick slot's rating that a fully uncertain picked team moves. */
  readonly pickGain: number;
}

/**
 * DISPLAY ONLY variance calibration. `obsSd` sets both the Kalman gain and the
 * stated uncertainty, and it was chosen for the gain, so the raw interval is
 * much too wide, by an amount that depends on alliance strength. This fit
 * (design seasons 2016-2022 only) corrects the published interval:
 *
 *   factor = 0.7058 + 0.0844 * (mu - 3)
 *
 * It must only touch the emitted variance fields, never `z`, `pRedWin` or a
 * gain, so winner calls and probabilities stay unchanged.
 */
const DISPLAY_SD_A = 0.7058;
const DISPLAY_SD_B = 0.0844;
/**
 * Safety rails for alliance strengths outside the fitted range, so an extreme
 * rating cannot produce a non positive or absurd interval.
 */
const DISPLAY_SD_MIN = 0.4;
const DISPLAY_SD_MAX = 1.3;

/** Calibration multiplier on the DISPLAYED standard deviation at strength `mu`. */
function displaySdFactor(mu: number): number {
  return Math.min(DISPLAY_SD_MAX, Math.max(DISPLAY_SD_MIN, DISPLAY_SD_A + DISPLAY_SD_B * (mu - 3)));
}

/**
 * Frozen. Chosen on 2016-2022 alone by the rule in
 * `docs/models/spr-frozen-params-decision.md`.
 */
export const SPR_PARAMS: SprParams = {
  obsSd: 1,
  qSlow: 0.00002,
  rhoFast: 0.9,
  qFast: 0.015,
  priorVar: 0.1,
  fastPriorVar: 0.25,
  rookieMean: 0.55,
  seasonVar: 0.03,
  tau0: 1,
  tauLr: 0.005,
  scaleMinLr: 0.01,
  w2: 0.7,
  w3: 0.5,
  softCredit: true,
  soloTrust: 4,
  soloWarmup: 300,
  pickGain: 0.4,
};

/**
 * `{codeVersion}+{paramSetName}`. It is part of every published artifact key, so
 * bump the major number whenever any published number changes: one key must
 * never stand for two different outputs.
 */
export const SPR_VERSION = "13.0.0+baseline";

/**
 * The two part state. With the frozen parameters `muL` is nearly fixed within a
 * season and reopens a little each winter (`seasonVar`). `muS` is a form rating
 * with a half life of about 6.6 matches that takes most of each update and is
 * zeroed at each season boundary.
 */
export interface SprPhaseTeamState {
  /** Slow per team offset. */
  readonly muL: number;
  readonly pL: number;
  /** Fast mean reverting part, reset each season. */
  readonly muS: number;
  readonly pS: number;
}

/**
 * A team's total rating state. `muE` is the team's own offset in the points its
 * robot scores alone (climbs, start line crossings): how far it runs above or
 * below a robot of its rating. It lets own points count as evidence about the
 * rating without mistaking a good climber for a strong robot overall. `predict`
 * never reads it.
 */
export interface SprTeamState extends SprPhaseTeamState {
  readonly muE: number;
  readonly pE: number;
  /** Covariance of the offset with the slow and the fast part. */
  readonly cEL: number;
  readonly cES: number;
  /** Whether the offset has been given its starting spread this season. */
  readonly soloOpen: boolean;
  /** This season's running mean and count of the team's own point readings. */
  readonly soloMean: number;
  readonly soloCount: number;
}

/**
 * This season's sums, across all robots, of the own point reading `a` and the
 * rating `t` of the robot that produced it. They give the typical reading, how
 * fast readings rise with rating, and how noisy one reading is. Learned inside
 * the season, so a new game needs no setup.
 */
export interface SprSoloStats {
  readonly n: number;
  readonly sumA: number;
  readonly sumAA: number;
  readonly sumT: number;
  readonly sumTT: number;
  readonly sumTA: number;
  readonly noiseSum: number;
  readonly noiseN: number;
}

const NO_SOLO_STATS: SprSoloStats = { n: 0, sumA: 0, sumAA: 0, sumT: 0, sumTT: 0, sumTA: 0, noiseSum: 0, noiseN: 0 };

/** Per-phase quantities, keyed by the shared `auto`/`teleop`/`endgame` group ids. */
export type SprPhaseRecord<T> = Readonly<Record<ComponentGroupId, T>>;

function phaseRecord<T>(make: (phase: ComponentGroupId) => T): SprPhaseRecord<T> {
  const out = {} as Record<ComponentGroupId, T>;
  for (const phase of COMPONENT_GROUP_IDS) out[phase] = make(phase);
  return out;
}

export interface SprState {
  readonly season: number | null;
  readonly teams: ReadonlyMap<string, SprTeamState>;
  /** Log of the online link temperature. */
  readonly logTau: number;
  /** Online estimate of mean foul-adjusted alliance output, in points. */
  readonly scale: number;
  readonly scaleCount: number;
  readonly solo: SprSoloStats;
  /** Events whose alliance picks have already been read, so they are never read twice. */
  readonly pickedEvents: ReadonlySet<string>;
  /**
   * Rating moves that picks have earned a team but its row does not hold yet. A
   * pick can move a team that is not in the match that reveals it, and a team's
   * row changes only when that team plays (the live Worker and the rewind files
   * store one row per team per match). The move lands the next time the team
   * plays. `predict` counts it at once.
   */
  readonly pendingPicks: ReadonlyMap<string, number>;
  /**
   * DISPLAY ONLY. Separate auto, teleop and endgame filters, kept out of `teams`
   * so `predict` cannot read them. They must stay out of predictions: they rest
   * on `score_breakdown` field names that were unseen when the model was
   * designed.
   */
  readonly phaseTeams: SprPhaseRecord<ReadonlyMap<string, SprPhaseTeamState>>;
  /** Each phase has its own point scale: auto and endgame are worth far fewer points than teleop. */
  readonly phaseScale: SprPhaseRecord<number>;
  readonly phaseScaleCount: SprPhaseRecord<number>;
}

const SQRT2PI = Math.sqrt(2 * Math.PI);
const normPdf = (z: number): number => Math.exp(-0.5 * z * z) / SQRT2PI;

/** Abramowitz-Stegun 7.1.26; ~1e-7 absolute accuracy. */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-a * a);
  return s * y;
}
/**
 * Exactly 0.5 at z=0. The approximation above is off by 1e-9 there, and
 * `scoring/brier.ts` detects a no call by exact equality with 0.5.
 */
const normCdf = (z: number): number => (z === 0 ? 0.5 : 0.5 * (1 + erf(z / Math.SQRT2)));

function freshPhaseTeam(p: SprParams): SprPhaseTeamState {
  return { muL: p.rookieMean, pL: p.priorVar, muS: 0, pS: p.fastPriorVar };
}

/**
 * A full team row from the four numbers `predict` reads. For callers that
 * rebuild a state only to price matches from it, such as the rewind pricer.
 */
export function sprTeamFromRating(rating: SprPhaseTeamState): SprTeamState {
  return { ...rating, muE: 0, pE: 0, cEL: 0, cES: 0, soloOpen: false, soloMean: 0, soloCount: 0 };
}

function freshTeam(p: SprParams): SprTeamState {
  return { ...freshPhaseTeam(p), muE: 0, pE: 0, cEL: 0, cES: 0, soloOpen: false, soloMean: 0, soloCount: 0 };
}

/**
 * Foul points an alliance receives come from the OPPONENT's fouls, and
 * `adjustPoints` is a manual scorekeeper correction. Neither is robot skill, so
 * both are removed from the score.
 *
 * Read the raw fields directly, not through the season component map:
 * `state.season` is null for the whole first replayed season, and
 * `componentMapForSeason` throws for an unregistered season, which would break
 * the live update. `packages/spr/data.ts` has a twin `correctionsOf`;
 * `packages/spr/scoringTarget.test.ts` keeps them in step.
 */
export interface ScoreCorrections {
  readonly redFoul: number;
  readonly blueFoul: number;
  readonly redAdjust: number;
  readonly blueAdjust: number;
}

const ZERO_CORRECTIONS: ScoreCorrections = { redFoul: 0, blueFoul: 0, redAdjust: 0, blueAdjust: 0 };

function numberField(alliance: Record<string, unknown>, field: string): number {
  const v = alliance[field];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function allianceFields(parsed: unknown, side: "red" | "blue"): Record<string, unknown> | null {
  if (parsed === null || typeof parsed !== "object") return null;
  const alliance = (parsed as Record<string, unknown>)[side];
  return alliance !== null && typeof alliance === "object" ? (alliance as Record<string, unknown>) : null;
}

export function correctionsOf(raw: string | null): ScoreCorrections {
  if (raw === null) return ZERO_CORRECTIONS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ZERO_CORRECTIONS;
  }
  const red = allianceFields(parsed, "red");
  const blue = allianceFields(parsed, "blue");
  return {
    redFoul: red ? numberField(red, "foulPoints") : 0,
    blueFoul: blue ? numberField(blue, "foulPoints") : 0,
    redAdjust: red ? numberField(red, "adjustPoints") : 0,
    blueAdjust: blue ? numberField(blue, "adjustPoints") : 0,
  };
}

interface AllianceView<T extends SprPhaseTeamState = SprPhaseTeamState> {
  mu: number;
  pv: number;
  keys: string[];
  states: T[];
  /** Weights for the alliance's predicted output. Always hard ranked. */
  weights: number[];
  /**
   * Weights that split the surprise across teams in `foldRatings`. Same as
   * `weights` unless `softCredit` is on.
   */
  creditWeights: number[];
}

/**
 * [1, w2, w3] at a fractional, 1 indexed rank. At whole ranks it returns the
 * entry exactly, so softCredit matches the hard assignment when the order is
 * certain.
 */
function interpolateWeight(base: readonly number[], rank: number): number {
  const last = base.length - 1;
  const r = Math.min(last + 1, Math.max(1, rank));
  const lo = Math.min(last, Math.floor(r - 1));
  const hi = Math.min(last, lo + 1);
  const t = r - 1 - lo;
  return (base[lo] ?? 1) + t * ((base[hi] ?? 1) - (base[lo] ?? 1));
}

/**
 * Rank weighting. Teams are ranked within their alliance and get weights
 * (1, w2, w3), rescaled to sum to 3 so ratings stay scale free.
 *
 * Because the largest weight goes to the largest rating, this AMPLIFIES spread:
 * a star with two weak partners is predicted above three average robots with the
 * same total rating.
 *
 * Known quirks, left alone because tuning is closed: the weights step with a
 * noisy order, and exact ties favour the lower driver station.
 */
function viewOfMap<T extends SprPhaseTeamState>(
  teams: { get(key: string): T | undefined },
  keys: readonly string[],
  p: SprParams,
  fresh: (p: SprParams) => T,
): AllianceView<T> {
  const states: T[] = [];
  const mus: number[] = [];
  const kept: string[] = [];
  for (const k of keys) {
    const s = teams.get(k) ?? fresh(p);
    states.push(s);
    kept.push(k);
    mus.push(s.muL + s.muS);
  }
  const n = states.length;
  const base = [1, p.w2, p.w3];
  const order = mus.map((_, i) => i).sort((a, b) => (mus[b] ?? 0) - (mus[a] ?? 0) || a - b);
  let raw = 0;
  for (let rank = 0; rank < n; rank += 1) raw += base[Math.min(rank, base.length - 1)] ?? 1;
  const norm = raw > 0 ? 3 / raw : 1;

  const weights = new Array<number>(n).fill(1);
  for (let rank = 0; rank < n; rank += 1) {
    const idx = order[rank];
    if (idx === undefined) continue;
    weights[idx] = (base[Math.min(rank, base.length - 1)] ?? 1) * norm;
  }

  let creditWeights = weights;
  if (p.softCredit) {
    const rawCredit = new Array<number>(n).fill(1);
    for (let i = 0; i < n; i += 1) {
      const si = states[i];
      if (si === undefined) continue;
      let expected = 1;
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue;
        const sj = states[j];
        if (sj === undefined) continue;
        const sd = Math.sqrt(Math.max(si.pL + si.pS + sj.pL + sj.pS, 1e-12));
        expected += normCdf(((mus[j] ?? 0) - (mus[i] ?? 0)) / sd);
      }
      rawCredit[i] = interpolateWeight(base, expected);
    }
    let creditSum = 0;
    for (const w of rawCredit) creditSum += w;
    const creditNorm = creditSum > 0 ? 3 / creditSum : 1;
    creditWeights = rawCredit.map((w) => w * creditNorm);
  }

  let mu = 0;
  let pv = 0;
  for (let i = 0; i < n; i += 1) {
    const s = states[i];
    const w = weights[i];
    if (s === undefined || w === undefined) continue;
    mu += w * (mus[i] ?? 0);
    pv += w * w * (s.pL + s.pS);
  }
  return { mu, pv, keys: kept, states, weights, creditWeights };
}

function freshTeamMap<T>(teams: readonly string[], fresh: (p: SprParams) => T): Map<string, T> {
  const map = new Map<string, T>();
  for (const t of teams) map.set(t, fresh(SPR_PARAMS));
  return map;
}

function initState(teams: string[]): SprState {
  return {
    season: null,
    teams: freshTeamMap(teams, freshTeam),
    logTau: Math.log(SPR_PARAMS.tau0),
    scale: 0,
    scaleCount: 0,
    solo: NO_SOLO_STATS,
    pickedEvents: new Set(),
    pendingPicks: new Map(),
    phaseTeams: phaseRecord(() => freshTeamMap(teams, freshPhaseTeam)),
    phaseScale: phaseRecord(() => 0),
    phaseScaleCount: phaseRecord(() => 0),
  };
}

function predict(state: SprState, match: UpcomingMatch): Prediction {
  const p = SPR_PARAMS;
  const teams = withPicks(state, pickMoves(state, match, p), p);
  const red = viewOfMap(teams, remapDemoTeams(match.redTeams), p, freshTeam);
  const blue = viewOfMap(teams, remapDemoTeams(match.blueTeams), p, freshTeam);

  const d = red.mu - blue.mu;
  const v = red.pv + blue.pv + 2 * p.obsSd ** 2;
  const tau = Math.exp(state.logTau);
  const z = d / (tau * Math.sqrt(Math.max(v, 1e-9)));
  const pRedWin = Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z)));

  // Back into points for display. Before any match the scale is unknown and the
  // answer is 0, never a guessed constant.
  const unit = state.scale / 3;

  // Display only rescale. `z` and `pRedWin` use the raw `v`.
  const cRed = displaySdFactor(red.mu);
  const cBlue = displaySdFactor(blue.mu);
  const redOwn = (red.pv + p.obsSd ** 2) * cRed * cRed;
  const blueOwn = (blue.pv + p.obsSd ** 2) * cBlue * cBlue;

  return {
    winner: pRedWin >= 0.5 ? "red" : "blue",
    pRedWin,
    redScore: red.mu * unit,
    blueScore: blue.mu * unit,
    // Red and blue errors are close to independent, so the variances add.
    variance: (redOwn + blueOwn) * unit * unit,
    redScoreVarianceOwn: redOwn * unit * unit,
    blueScoreVarianceOwn: blueOwn * unit * unit,
  };
}

/** One step of the online point scale. The total and the phase filters share it. */
function stepScale(
  prevScale: number,
  prevCount: number,
  obsMean: number,
  minLr: number,
): { scale: number; count: number } {
  const count = prevCount + 1;
  const seed = prevCount === 0 ? Math.max(obsMean, 1) : prevScale;
  const lr = Math.max(minLr, 1 / (count + 1));
  return { scale: seed + lr * (obsMean - seed), count };
}

/**
 * The rank weighted Kalman fold for one match over one team map. Both alliances
 * are scored against the state before the match.
 */
function foldRatings(
  teams: ReadonlyMap<string, SprPhaseTeamState>,
  red: AllianceView,
  blue: AllianceView,
  redOut: number,
  blueOut: number,
  sc: number,
  p: SprParams,
): Map<string, SprPhaseTeamState> {
  const next = new Map(teams);
  const corrections = new Map<string, SprPhaseTeamState>();

  for (const [side, out] of [
    [red, redOut],
    [blue, blueOut],
  ] as const) {
    const u = (3 * out) / sc;
    const innov = u - side.mu;
    const sTot = side.pv + p.obsSd ** 2;
    for (let i = 0; i < side.states.length; i += 1) {
      const s = side.states[i];
      const w = side.creditWeights[i];
      const key = side.keys[i];
      if (s === undefined || w === undefined || key === undefined) continue;
      // The gain carries the team's weight: a team believed to add less also
      // absorbs less surprise. Under softCredit this is the expected rank weight,
      // which on purpose is not strictly Kalman consistent with `side.mu`.
      const kL = (w * s.pL) / sTot;
      const kS = (w * s.pS) / sTot;
      const prior = corrections.get(key) ?? s;
      corrections.set(key, {
        muL: prior.muL + kL * innov,
        muS: prior.muS + kS * innov,
        pL: Math.max(1e-6, prior.pL - kL * w * s.pL),
        pS: Math.max(1e-6, prior.pS - kS * w * s.pS),
      });
    }
  }

  // Process noise, per match played.
  for (const [key, s] of corrections) {
    next.set(key, {
      muL: s.muL,
      pL: s.pL + p.qSlow,
      muS: s.muS * p.rhoFast,
      pS: p.rhoFast ** 2 * s.pS + p.qFast,
    });
  }
  return next;
}

/** One alliance's output in one phase: its group components, summed. */
function phaseOutput(components: Readonly<Record<string, number>>, season: number, phase: ComponentGroupId): number {
  let total = 0;
  for (const name of componentsInGroup(season, phase)) total += components[name] ?? 0;
  return total;
}

/**
 * DISPLAY ONLY (see `SprState.phaseTeams`). Folds this match into the three
 * phase filters.
 *
 * Leaves the phases unchanged, rather than folding zeros, when there is no
 * season yet, no breakdown, or a breakdown that fails its season schema. No
 * residual fallback: splitting the total would publish a guessed phase value as
 * if it had been seen.
 */
function foldPhases(
  state: SprState,
  result: MatchResult,
  p: SprParams,
  ruled: { readonly red: boolean; readonly blue: boolean },
): Pick<SprState, "phaseTeams" | "phaseScale" | "phaseScaleCount"> {
  const unchanged = {
    phaseTeams: state.phaseTeams,
    phaseScale: state.phaseScale,
    phaseScaleCount: state.phaseScaleCount,
  };
  const season = state.season;
  if (season === null) return unchanged;

  const parsed = tryParseBreakdownPair(season, result.scoreBreakdownRaw);
  if (parsed.kind !== "parsed") return unchanged;

  const teams: Record<ComponentGroupId, ReadonlyMap<string, SprPhaseTeamState>> = { ...state.phaseTeams };
  const scales: Record<ComponentGroupId, number> = { ...state.phaseScale };
  const counts: Record<ComponentGroupId, number> = { ...state.phaseScaleCount };

  for (const phase of COMPONENT_GROUP_IDS) {
    const redOut = phaseOutput(parsed.red, season, phase);
    const blueOut = phaseOutput(parsed.blue, season, phase);

    const seenOut = ruled.red ? blueOut : ruled.blue ? redOut : (redOut + blueOut) / 2;
    const stepped = stepScale(scales[phase], counts[phase], seenOut, p.scaleMinLr);
    scales[phase] = stepped.scale;
    counts[phase] = stepped.count;

    const current = teams[phase];
    // Rank within the phase: the best auto robot may not be the best overall.
    const red = viewOfMap(current, ruled.red ? [] : result.redTeams, p, freshPhaseTeam);
    const blue = viewOfMap(current, ruled.blue ? [] : result.blueTeams, p, freshPhaseTeam);
    teams[phase] = foldRatings(current, red, blue, redOut, blueOut, Math.max(stepped.scale, 1e-6), p);
  }

  return { phaseTeams: teams, phaseScale: scales, phaseScaleCount: counts };
}

function update(state: SprState, rawResult: MatchResult): SprState {
  // Preseason Week 0 is predicted, never folded.
  if (!foldsIntoRatings(rawResult.eventType)) return state;
  // A fully demo alliance is not a contest, so skip the whole match. Otherwise
  // every demo or placeholder slot shares one pseudo team (`demoTeams.ts`).
  // `predict` applies the same remap.
  if (isFullyDemoAlliance(rawResult.redTeams) || isFullyDemoAlliance(rawResult.blueTeams)) return state;
  const result: MatchResult = {
    ...rawResult,
    redTeams: remapDemoTeams(rawResult.redTeams),
    blueTeams: remapDemoTeams(rawResult.blueTeams),
  };
  const p = SPR_PARAMS;

  const { redFoul, blueFoul, redAdjust, blueAdjust } = correctionsOf(result.scoreBreakdownRaw);
  const redOut = result.redScore - redFoul - redAdjust;
  const blueOut = result.blueScore - blueFoul - blueAdjust;

  // A whole alliance disqualified to 0 is a ruling, not robots scoring zero (`dq.ts`). With a
  // negative adjust the robots' own points are still known and fold as usual. Without one they
  // are not, so that alliance teaches nothing here. The other alliance folds as usual.
  const sheet = tryParseBreakdownPair(Number(result.eventKey.slice(0, 4)), result.scoreBreakdownRaw);
  const robotPoints = (side: "red" | "blue"): number => {
    if (sheet.kind !== "parsed") return 0;
    let total = 0;
    for (const [name, value] of Object.entries(sheet[side])) {
      if (name !== FOULS_COMMITTED_COMPONENT && name !== ADJUST_COMPONENT) total += value;
    }
    return total;
  };
  const ruled = {
    red: redAdjust >= 0 && robotPoints("red") > 0 && isFullyDqZeroScoreAlliance(result.redTeams, result.redDqs, result.redScore),
    blue: blueAdjust >= 0 && robotPoints("blue") > 0 && isFullyDqZeroScoreAlliance(result.blueTeams, result.blueDqs, result.blueScore),
  };
  if (ruled.red && ruled.blue) return state;
  const anyRuled = ruled.red || ruled.blue;

  // Point scale: this season's running mean alliance output.
  const seenOut = ruled.red ? blueOut : ruled.blue ? redOut : (redOut + blueOut) / 2;
  const { scale, count: scaleCount } = stepScale(state.scale, state.scaleCount, seenOut, 0);
  const sc = Math.max(scale, 1e-6);

  // Picks this event has not folded yet are read first, exactly as `predict` read them.
  const moves = pickMoves(state, result, p);
  const lookup = withPicks(state, moves, p);
  const red = viewOfMap(lookup, result.redTeams, p, freshTeam);
  const blue = viewOfMap(lookup, result.blueTeams, p, freshTeam);

  // Link temperature: online gradient descent on log loss.
  const d = red.mu - blue.mu;
  const v = red.pv + blue.pv + 2 * p.obsSd ** 2;
  const tau = Math.exp(state.logTau);
  const z = d / (tau * Math.sqrt(Math.max(v, 1e-9)));
  const pRed = Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z)));
  const outcome = result.winner === "red" ? 1 : result.winner === "blue" ? 0 : 0.5;
  const grad = ((pRed - outcome) * normPdf(z) * z) / Math.max(pRed * (1 - pRed), 1e-6);
  // A win handed out by a ruling says nothing about how sure the model should be.
  const logTau = anyRuled
    ? state.logTau
    : Math.min(Math.log(5), Math.max(Math.log(0.2), state.logTau + p.tauLr * grad));

  const own = soloReadings(result);
  // An empty view folds nothing for the ruled alliance.
  const folded = foldTotal(
    ruled.red ? viewOfMap(lookup, [], p, freshTeam) : red,
    ruled.blue ? viewOfMap(lookup, [], p, freshTeam) : blue,
    redOut,
    blueOut,
    sc,
    state.solo,
    ruled.red ? null : own.red,
    ruled.blue ? null : own.blue,
    p,
  );
  const next = new Map(state.teams);
  // A team that just played now holds its pick move in its own row.
  const pendingPicks = new Map(state.pendingPicks);
  if (moves !== null) for (const [key, move] of moves) pendingPicks.set(key, (pendingPicks.get(key) ?? 0) + move);
  for (const [key, s] of folded.teams) {
    next.set(key, s);
    pendingPicks.delete(key);
  }

  return {
    season: state.season,
    teams: next,
    logTau,
    scale,
    scaleCount,
    solo: folded.solo,
    pickedEvents: moves === null ? state.pickedEvents : new Set([...state.pickedEvents, result.eventKey]),
    pendingPicks,
    // Display only. Nothing above reads a phase.
    ...foldPhases(state, result, p, ruled),
  };
}

/**
 * Alliance selection as evidence: teams that pick have scouting data no score
 * sheet holds. Within each round, every picked team moves part of the way toward
 * the rating the model holds at that place in the pick order (first pick toward
 * the best rating among that round's picks, and so on). A less certain team
 * moves more. Captains are seeded by rank, not picked, so they are left alone.
 *
 * Returns each picked team's move in its slow rating, an empty map when the
 * picks hold nothing to read, or `null` when the match carries no picks or the
 * event's picks were already read. Pure: `update` records that it was read.
 */
function pickMoves(state: SprState, match: UpcomingMatch, p: SprParams): Map<string, number> | null {
  const picks = match.alliancePicks;
  if (picks === undefined || match.compLevel === "qm" || state.pickedEvents.has(match.eventKey)) return null;
  const moves = new Map<string, number>();
  const first: string[] = [];
  const second: string[] = [];
  for (const alliance of picks) {
    const team = alliance[1];
    if (team !== undefined) first.push(team);
  }
  // The second round runs in reverse seed order.
  for (let i = picks.length - 1; i >= 0; i -= 1) {
    const team = picks[i]?.[2];
    if (team !== undefined) second.push(team);
  }
  for (const round of [first, second]) {
    // Too few picks to call an order.
    if (round.length < 4) continue;
    const keys = remapDemoTeams(round);
    const teams = withPicks(state, moves, p);
    const states = keys.map((key) => teams.get(key) ?? freshTeam(p));
    const sorted = states.map((s) => s.muL + s.muS).sort((a, b) => b - a);
    states.forEach((s, i) => {
      const key = keys[i];
      const target = sorted[i];
      if (key === undefined || target === undefined) return;
      const variance = s.pL + s.pS;
      const gain = (p.pickGain * variance) / (variance + p.priorVar);
      moves.set(key, (moves.get(key) ?? 0) + gain * (target - (s.muL + s.muS)));
    });
  }
  return moves;
}

/** The team map as the model believes it: each row plus any pick move it has not absorbed yet. */
function withPicks(
  state: SprState,
  moves: ReadonlyMap<string, number> | null,
  p: SprParams,
): { get(key: string): SprTeamState | undefined } {
  if (state.pendingPicks.size === 0 && (moves === null || moves.size === 0)) return state.teams;
  return {
    get: (key) => {
      const move = (state.pendingPicks.get(key) ?? 0) + (moves?.get(key) ?? 0);
      const s = state.teams.get(key);
      if (move === 0) return s;
      const base = s ?? freshTeam(p);
      return { ...base, muL: base.muL + move };
    },
  };
}

/** Each robot's own points for both alliances, or `null` where they cannot be read. */
function soloReadings(result: MatchResult): { red: number[] | null; blue: number[] | null } {
  if (result.scoreBreakdownRaw === null) return { red: null, blue: null };
  // The event key carries the year, which `state.season` does not during the first replayed season.
  const season = Number(result.eventKey.slice(0, 4));
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.scoreBreakdownRaw);
  } catch {
    return { red: null, blue: null };
  }
  return {
    red: soloPoints(season, parsed, "red", result.redTeams.length),
    blue: soloPoints(season, parsed, "blue", result.blueTeams.length),
  };
}

/** One team's working copy during a fold: means and covariance of [offset, slow, fast]. */
interface Work {
  readonly x: [number, number, number];
  readonly P: number[];
  open: boolean;
  soloMean: number;
  soloCount: number;
}

function workOf(s: SprTeamState): Work {
  return {
    x: [s.muE, s.muL, s.muS],
    // Slow and fast are kept uncorrelated, as the frozen parameters assume.
    P: [s.pE, s.cEL, s.cES, s.cEL, s.pL, 0, s.cES, 0, s.pS],
    open: s.soloOpen,
    soloMean: s.soloMean,
    soloCount: s.soloCount,
  };
}

function quadOf(w: Work, h: readonly [number, number, number]): number {
  let total = 0;
  for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) total += (h[a] ?? 0) * (h[b] ?? 0) * (w.P[a * 3 + b] ?? 0);
  return total;
}

/** Fold one scalar reading with row `h` into one team. */
function observe(w: Work, h: readonly [number, number, number], innov: number, sTot: number): void {
  const g = [0, 0, 0];
  for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) g[a] = (g[a] ?? 0) + (w.P[a * 3 + b] ?? 0) * (h[b] ?? 0);
  for (let a = 0; a < 3; a += 1) {
    w.x[a as 0 | 1 | 2] += ((g[a] ?? 0) / sTot) * innov;
    for (let b = 0; b < 3; b += 1) w.P[a * 3 + b] = (w.P[a * 3 + b] ?? 0) - ((g[a] ?? 0) * (g[b] ?? 0)) / sTot;
  }
  w.P[5] = 0;
  w.P[7] = 0;
  if ((w.P[0] ?? 0) < 0) w.P[0] = 0;
  if ((w.P[4] ?? 0) < 1e-6) w.P[4] = 1e-6;
  if ((w.P[8] ?? 0) < 1e-6) w.P[8] = 1e-6;
}

/** The season's own point readings so far, reduced to what the fold needs. */
function soloShape(stats: SprSoloStats, p: SprParams): { phi: number; mT: number; slope: number; noise: number; spread: number; ready: boolean } {
  const n = stats.n;
  const phi = n > 0 ? stats.sumA / n : 0;
  const mT = n > 0 ? stats.sumT / n : 1;
  const varT = n > 0 ? Math.max(stats.sumTT / n - mT * mT, 1e-9) : 1;
  // How steeply a robot's own points rise with its rating.
  const slope = n > 0 ? Math.max(0, (stats.sumTA / n - mT * phi) / varT) : 0;
  // How much one reading of the same robot moves from match to match.
  const noise = stats.noiseN > 0 ? stats.noiseSum / stats.noiseN : 0;
  const residual = n > 0 ? stats.sumAA / n - phi * phi - slope * slope * varT : 0;
  // How much teams of the same rating differ in their own points.
  const spread = Math.max(residual - noise, 0.05 * noise);
  return { phi, mT, slope, noise, spread, ready: n >= p.soloWarmup && stats.noiseN > 50 && noise > 1e-9 };
}

/**
 * The total filter's fold for one match.
 *
 * Where own points are known, the alliance score is read in two steps. First
 * each robot's own points are a reading of that one robot, expected to be
 * `phi + slope * (t - mT)` plus its offset. Then the rest of the alliance score
 * is split by credit. Where they are not known, the whole score is split by
 * credit. Both alliances are scored against the state before the match.
 */
function foldTotal(
  red: AllianceView<SprTeamState>,
  blue: AllianceView<SprTeamState>,
  redOut: number,
  blueOut: number,
  sc: number,
  stats: SprSoloStats,
  redSolo: readonly number[] | null,
  blueSolo: readonly number[] | null,
  p: SprParams,
): { teams: Map<string, SprTeamState>; solo: SprSoloStats } {
  const R = p.obsSd ** 2;
  const shape = soloShape(stats, p);
  const work = new Map<string, Work>();
  for (const side of [red, blue]) {
    side.keys.forEach((key, i) => {
      const s = side.states[i];
      if (s !== undefined && !work.has(key)) work.set(key, workOf(s));
    });
  }
  const at = (key: string): Work => work.get(key) as Work;

  const seen: Array<[Work, number, number]> = [];
  const plans = ([[red, redOut, redSolo], [blue, blueOut, blueSolo]] as const).map(([side, out, solo]) => {
    const n = side.keys.length;
    // A demo slot shares one pseudo team, and a shared team has no own points.
    const distinct = new Set(side.keys).size === n;
    const a = solo !== null && solo.length === n && distinct ? solo.map((points) => (3 * points) / sc) : null;
    if (a !== null) {
      side.keys.forEach((key, i) => {
        const s = side.states[i];
        const reading = a[i];
        if (s !== undefined && reading !== undefined) seen.push([at(key), reading, s.muL + s.muS]);
      });
    }
    const u = (3 * out) / sc;
    return { side, u, a: shape.ready ? a : null, innov: u - side.mu, sTot: side.pv + R };
  });

  for (const { side, u, a, innov, sTot } of plans) {
    if (a === null) {
      const credit = new Map<string, number>();
      side.keys.forEach((key, i) => credit.set(key, (credit.get(key) ?? 0) + (side.creditWeights[i] ?? 0)));
      for (const [key, c] of credit) observe(at(key), [0, c, c], innov, sTot);
      continue;
    }
    const rA = p.soloTrust * shape.noise;
    side.keys.forEach((key, i) => {
      const w = at(key);
      if (!w.open) {
        // The offset starts each season knowing nothing, as wide as teams differ.
        w.P[0] = shape.spread;
        w.P[1] = 0; w.P[2] = 0; w.P[3] = 0; w.P[6] = 0;
        w.open = true;
      }
      const h: [number, number, number] = [1, shape.slope, shape.slope];
      const expected = shape.phi + shape.slope * (w.x[1] + w.x[2] - shape.mT) + w.x[0];
      observe(w, h, (a[i] ?? 0) - expected, quadOf(w, h) + rA);
    });
    let rest = u;
    let mean = 0;
    let variance = 0;
    side.keys.forEach((key, i) => {
      const w = at(key);
      const t = w.x[1] + w.x[2];
      const weight = (side.weights[i] ?? 0) - shape.slope;
      rest -= a[i] ?? 0;
      mean += (side.weights[i] ?? 0) * t - (shape.phi + shape.slope * (t - shape.mT) + w.x[0]);
      variance += quadOf(w, [-1, weight, weight]);
    });
    // The own points carried part of the score's noise, so the shared part
    // carries less, but never less than a quarter of the whole.
    const sRest = Math.max(variance, 0) + Math.max(R - 3 * rA, 0.25 * R);
    side.keys.forEach((key, i) => {
      const c = (side.creditWeights[i] ?? 0) - shape.slope;
      observe(at(key), [-1, c, c], rest - mean, sRest);
    });
  }

  // Season statistics, updated after use so they never see this match early.
  let { n, sumA, sumAA, sumT, sumTT, sumTA, noiseSum, noiseN } = stats;
  for (const [w, reading, t] of seen) {
    n += 1;
    sumA += reading; sumAA += reading * reading; sumT += t; sumTT += t * t; sumTA += t * reading;
    if (w.soloCount > 0) {
      // (reading - running mean)^2 has expectation noise * (1 + 1/count).
      noiseSum += ((reading - w.soloMean) ** 2 * w.soloCount) / (w.soloCount + 1);
      noiseN += 1;
    }
    w.soloCount += 1;
    w.soloMean += (reading - w.soloMean) / w.soloCount;
  }

  const teams = new Map<string, SprTeamState>();
  for (const [key, w] of work) {
    // Process noise, per match played.
    teams.set(key, {
      muE: w.x[0],
      muL: w.x[1],
      muS: w.x[2] * p.rhoFast,
      pE: w.P[0] ?? 0,
      cEL: w.P[1] ?? 0,
      cES: (w.P[2] ?? 0) * p.rhoFast,
      pL: (w.P[4] ?? 0) + p.qSlow,
      pS: p.rhoFast ** 2 * (w.P[8] ?? 0) + p.qFast,
      soloOpen: w.open,
      soloMean: w.soloMean,
      soloCount: w.soloCount,
    });
  }
  return { teams, solo: { n, sumA, sumAA, sumT, sumTT, sumTA, noiseSum, noiseN } };
}

/**
 * Season carryover, the largest single part of the model. Team strength persists
 * across seasons much like a property of the program, not of the current roster,
 * including over the 2020 to 2022 gap.
 */
function carrySeason(state: SprState, boundary: SeasonBoundary): SprState {
  const p = SPR_PARAMS;
  if (boundary.isColdStart) {
    return {
      season: boundary.toSeason,
      teams: new Map(),
      logTau: Math.log(p.tau0),
      scale: 0,
      scaleCount: 0,
      solo: NO_SOLO_STATS,
      pickedEvents: new Set(),
      pendingPicks: new Map(),
      phaseTeams: phaseRecord(() => new Map()),
      phaseScale: phaseRecord(() => 0),
      phaseScaleCount: phaseRecord(() => 0),
    };
  }
  const carryPhase = (s: SprPhaseTeamState): SprPhaseTeamState => ({
    // The slow mean carries as is; only its uncertainty reopens.
    muL: s.muL,
    pL: s.pL + p.seasonVar,
    muS: 0,
    pS: p.fastPriorVar,
  });
  const carried = new Map<string, SprTeamState>();
  // A team's own points belong to a game, so the offset starts over.
  for (const [key, s] of state.teams) carried.set(key, { ...freshTeam(p), ...carryPhase(s) });
  const carryPhaseTeams = (teams: ReadonlyMap<string, SprPhaseTeamState>): Map<string, SprPhaseTeamState> => {
    const out = new Map<string, SprPhaseTeamState>();
    for (const [key, s] of teams) out.set(key, carryPhase(s));
    return out;
  };
  // The scale carries only so ratings show in points before the first match.
  // Its count restarts, so that match replaces it outright.
  return {
    season: boundary.toSeason,
    teams: carried,
    logTau: state.logTau,
    scale: state.scale,
    scaleCount: 0,
    solo: NO_SOLO_STATS,
    pickedEvents: new Set(),
    pendingPicks: new Map(),
    // The display only phases keep their scales and counts.
    phaseTeams: phaseRecord((phase) => carryPhaseTeams(state.phaseTeams[phase])),
    phaseScale: state.phaseScale,
    phaseScaleCount: state.phaseScaleCount,
  };
}

/** One team's published total at `unit` points per rating unit. Shared so the two callers cannot drift. */
function totalMetricOf(s: SprPhaseTeamState, unit: number): TeamMetric {
  return {
    value: (s.muL + s.muS) * unit,
    spread: Math.sqrt(Math.max(s.pL + s.pS, 0)) * unit,
  };
}

/**
 * What `predict` assumes for a team the state has never seen, as a total.
 * Publishes nothing: `teamMetrics` still omits unseen teams. No phase keys,
 * because nothing prices from them.
 */
function unseenTeamMetrics(state: SprState): TeamMetrics[string] {
  return { [TOTAL_METRIC_KEY]: totalMetricOf(freshTeam(SPR_PARAMS), state.scale / 3) };
}

function teamMetrics(state: SprState, teams?: readonly string[]): TeamMetrics {
  // Each team's `r` must be paired with the `unit` of the same instant. Mixing
  // instants gives a number that is neither points nor field relative.
  const unit = state.scale / 3;
  const keys = teams ?? [...state.teams.keys()];
  const out: TeamMetrics = {};
  for (const key of keys) {
    const s = state.teams.get(key);
    if (s === undefined) continue;
    const metrics: TeamMetrics[string] = {
      [TOTAL_METRIC_KEY]: totalMetricOf(s, unit),
    };

    // A phase key is left ABSENT, never 0, until that phase has a scale: "not
    // measured" and "scores nothing" are different.
    for (const phase of COMPONENT_GROUP_IDS) {
      if (state.phaseScaleCount[phase] === 0) continue;
      const ps = state.phaseTeams[phase].get(key);
      if (ps === undefined) continue;
      const phaseUnit = state.phaseScale[phase] / 3;
      metrics[COMPONENT_GROUP_METRIC_KEYS[phase]] = {
        value: (ps.muL + ps.muS) * phaseUnit,
        spread: Math.sqrt(Math.max(ps.pL + ps.pS, 0)) * phaseUnit,
      };
    }

    out[key] = metrics;
  }
  return out;
}

export const spr: AlgorithmModule<SprState> = {
  id: "spr",
  version: SPR_VERSION,
  initState,
  predict,
  update,
  teamMetrics,
  unseenTeamMetrics,
  carrySeason,
  /**
   * Carry the state as of the last OFFICIAL match, so offseason and preseason
   * play cannot seed the next season's prior. Offseason matches still fold
   * within their own season.
   */
  carryFrom: "last-official-match",
};
