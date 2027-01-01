/**
 * As-of pricing: rebuilds the model from the tuples `resolveAsOf` returns and
 * prices from it, through the Worker's resume paths.
 *
 * It mirrors the oracle `buildDistrictPricingState`
 * (`packages/harness/districtPricingState.ts`) statement for statement;
 * `asOfOracle.test.ts` and `scripts/verifyAsOfOracle.ts` compare with
 * `Object.is`. `predict` also returns the outcome decomposition as extra keys.
 *
 * Browser safe: never import `publish.ts`, `replay.ts`, `sigmaScoutLayer.ts` or
 * `packages/ingest/db.ts`.
 */
import { spr, sprTeamFromRating, type SprState, type SprTeamState } from "../core/algorithms/spr.js";
import { remapDemoTeams } from "../core/algorithms/demoTeams.js";
import { TOTAL_METRIC_KEY, type Prediction, type UpcomingMatch } from "../core/algorithms/types.js";
import type { AllianceMemberRating } from "../core/algorithms/simulation/allianceWinProbability.js";
import type { SimMatchInput, SimMatchOutcomeInput } from "../core/algorithms/simulation/rankSimulation.js";
import { isRpEligibleEventType, type RpRuleModule } from "../core/rankingPoints/constants.js";
import { RpMomentsAccumulator, type RpPopulationState, type RpTeamBeliefs, type RpVariableBelief } from "../core/rankingPoints/empiricalMoments.js";
import { RpMeanShiftAccumulator, rosterIsFullyWarm, type RpMeanShiftState } from "../core/rankingPoints/meanShift.js";
import { rpRuleModuleForSeason } from "../core/rankingPoints/rules.js";
import { analyticRpPmf } from "../core/rankingPoints/analyticPmf.js";
import { allianceSigmaBandVariance, SigmaScoreAccumulator, type SigmaBelief } from "./sigmaScore.js";
import { candidateRosterRatings, candidateSigmaMap, type CandidateRosterRating } from "./sigmaCarry.js";
import { roundPmf } from "./rounding.js";
import { asOfLeagueLength, type AsOfLeagueTuple, type AsOfTeamTuple } from "./asOfState.js";

export interface AsOfPricerInput {
  readonly season: number;
  /** Must equal the rule module's threshold variable names, in order. */
  readonly vars: readonly string[];
  readonly league: AsOfLeagueTuple;
  /** Every resolved roster team, plus the demo pseudo team when needed. */
  readonly teams: ReadonlyMap<string, AsOfTeamTuple>;
  /** Defaults to the season's rules. */
  readonly ruleModule?: RpRuleModule;
}

export interface AsOfPricer {
  readonly ruleModule: RpRuleModule;
  readonly sprState: SprState;
  /** The oracle's `ratingsFor` with the Sigma carry on. */
  ratingsFor(roster: readonly string[]): Map<string, AllianceMemberRating>;
  /** The roster teams the all-or-nothing RP gate refuses on. */
  teamsWithoutSigma(roster: readonly string[]): string[];
  /** Priced with the outcome decomposition. No roster gate: check `teamsWithoutSigma` first. */
  predict(match: UpcomingMatch): Prediction;
  /** `undefined` when the roster gate refuses. */
  predictFor(roster: readonly string[]): ((match: UpcomingMatch) => Prediction) | undefined;
}

export class AsOfPricerError extends Error {
  constructor(message: string) {
    super(`buildAsOfPricer: ${message}`);
    this.name = "AsOfPricerError";
  }
}

/** Rebuilds SPR, Sigma, RP and the mean shift from tuples alone. */
export function buildAsOfPricer(input: AsOfPricerInput): AsOfPricer {
  const ruleModule = input.ruleModule ?? rpRuleModuleForSeason(input.season);
  const ruleVars = ruleModule.thresholdVariables.map((v) => v.name);
  if (ruleVars.length !== input.vars.length || ruleVars.some((name, v) => name !== input.vars[v])) {
    throw new AsOfPricerError(`vars [${input.vars.join(", ")}] are not season ${input.season}'s threshold variables [${ruleVars.join(", ")}]`);
  }
  const V = input.vars.length;
  const L = input.league;
  if (L.length !== asOfLeagueLength(V)) throw new AsOfPricerError(`league tuple has ${L.length} entries, expected ${asOfLeagueLength(V)}`);

  const sprTeams = new Map<string, SprTeamState>();
  const sigmaBeliefs = new Map<string, SigmaBelief>();
  const rpBeliefs = new Map<string, RpTeamBeliefs>();
  for (const [teamKey, tuple] of input.teams) {
    const [s, g, b] = tuple;
    // A demo key has no SPR part; the pseudo team's maps to itself.
    if (s !== null) sprTeams.set(remapDemoTeams([teamKey])[0]!, sprTeamFromRating({ muL: s[0], pL: s[1], muS: s[2], pS: s[3] }));
    if (g !== null) sigmaBeliefs.set(teamKey, { meanWeight: g[0], mean: g[1], varWeight: g[2], sumSquares: g[3], talent: g[4] });
    if (b !== null) {
      const byVariable: Record<string, RpVariableBelief> = {};
      for (let v = 0; v < V; v++) {
        const part = b[v];
        if (part !== null && part !== undefined) byVariable[input.vars[v]!] = { weight: part[0], weightSquares: part[1], mean: part[2], m2: part[3] };
      }
      rpBeliefs.set(teamKey, byVariable);
    }
  }
  const state: SprState = { ...spr.initState([]), season: input.season, teams: sprTeams, logTau: L[0]!, scale: L[1]! };

  const sigma = SigmaScoreAccumulator.fromBeliefs(sigmaBeliefs, { sumSquares: L[2]!, talentSquares: L[3]!, count: L[4]! });

  const populationVariables: Record<string, { n: number; mean: number; m2: number }> = {};
  const shiftVariables: Record<string, { count: number; sum: number }> = {};
  for (let v = 0; v < V; v++) {
    populationVariables[input.vars[v]!] = { n: L[5 + 3 * v]!, mean: L[6 + 3 * v]!, m2: L[7 + 3 * v]! };
    shiftVariables[input.vars[v]!] = { count: L[5 + 3 * V + 2 * v]!, sum: L[6 + 3 * V + 2 * v]! };
  }
  const population: RpPopulationState = { season: input.season, variables: populationVariables };
  const meanShiftState: RpMeanShiftState = { season: input.season, variables: shiftVariables };
  // The cold team prior is on in production, so always pass the population.
  const accumulator = RpMomentsAccumulator.fromBeliefs(ruleModule, rpBeliefs, { population });
  // Rebuilt through the resume path, as the oracle does. `apply` never mutates it.
  const meanShift = RpMeanShiftAccumulator.fromState(ruleModule, meanShiftState);

  // Only teams that hold a belief.
  const sigmaByTeam = sigma.scoreByTeam();

  /** The oracle's `rookieRatings`, statement for statement. */
  const rookieRatings = (roster: readonly string[]): ReadonlyMap<string, CandidateRosterRating> => {
    const metrics = spr.teamMetrics(state, [...roster]);
    const totalByTeam = new Map<string, number>();
    for (const teamKey of roster) {
      const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
      if (total !== undefined) totalByTeam.set(teamKey, total);
    }
    return candidateRosterRatings({
      roster,
      totalByTeam,
      unseenTotal: spr.unseenTeamMetrics?.(state)?.[TOTAL_METRIC_KEY]?.value,
      sigmaByTeam,
      priorSigmaAtTalent: (talent) => sigma.priorSigmaAtTalent(talent),
    });
  };

  /** `makeRankingPointFiller` over the rookie rule's Sigma map, plus the decomposition `upcomingPricing.ts` builds. */
  const predict = (match: UpcomingMatch): Prediction => {
    const prediction = spr.predict(state, match);
    if (prediction.redRpPmf !== undefined) return prediction;
    if (!isRpEligibleEventType(match.eventType)) return prediction;
    const sigmaMap = candidateSigmaMap(rookieRatings([...match.redTeams, ...match.blueTeams]));
    const red = allianceSigmaBandVariance(match.redTeams, sigmaMap);
    const blue = allianceSigmaBandVariance(match.blueTeams, sigmaMap);
    if (red === undefined || blue === undefined) return prediction;
    const redMoments = accumulator.momentsFor(match.redTeams, prediction.redScore, red);
    const blueMoments = accumulator.momentsFor(match.blueTeams, prediction.blueScore, blue);
    const pmf = analyticRpPmf({
      red: meanShift.apply(redMoments, rosterIsFullyWarm(accumulator, match.redTeams)),
      blue: meanShift.apply(blueMoments, rosterIsFullyWarm(accumulator, match.blueTeams)),
      ruleModule,
      eventType: match.eventType,
      compLevel: match.compLevel,
      pRedWin: prediction.pRedWin,
    });
    const decomposition: Partial<Prediction> =
      pmf.outcome !== undefined && pmf.redBonusPmf !== undefined && pmf.blueBonusPmf !== undefined
        ? {
            matchOutcomePmf: [pmf.outcome.pRedWin, pmf.outcome.pTie, pmf.outcome.pBlueWin],
            redOutcomeRp: [pmf.outcome.winRp, pmf.outcome.tieRp, 0],
            blueOutcomeRp: [0, pmf.outcome.tieRp, pmf.outcome.winRp],
            redBonusRpPmf: pmf.redBonusPmf,
            blueBonusRpPmf: pmf.blueBonusPmf,
          }
        : {};
    return {
      ...prediction,
      redRpPmf: pmf.redPmf,
      blueRpPmf: pmf.bluePmf,
      ...(pmf.redBonusProbabilities !== undefined ? { redBonusRp: pmf.redBonusProbabilities } : {}),
      ...(pmf.blueBonusProbabilities !== undefined ? { blueBonusRp: pmf.blueBonusProbabilities } : {}),
      ...decomposition,
    };
  };

  const teamsWithoutSigma = (roster: readonly string[]): string[] => {
    const map = candidateSigmaMap(rookieRatings(roster));
    return roster.filter((teamKey) => !map.has(teamKey));
  };

  return {
    ruleModule,
    sprState: state,
    ratingsFor(roster) {
      const ratings = new Map<string, AllianceMemberRating>();
      for (const [teamKey, rating] of rookieRatings(roster)) ratings.set(teamKey, { teamKey, total: rating.total, sigma: rating.sigma });
      return ratings;
    },
    teamsWithoutSigma,
    predict,
    predictFor(roster) {
      if (teamsWithoutSigma(roster).length > 0) return undefined;
      return predict;
    },
  };
}

export interface AsOfSimulationRows {
  /** One entry per priced row, in input order. */
  readonly matches: SimMatchInput[];
  /** Rows with no RP pmf pair (ineligible event type, or no Sigma); never fabricated. */
  readonly excludedMatchKeys: string[];
}

/**
 * Prices rows for the rank simulation, rounded as published rows are
 * (`publishedRows.ts`), so it draws from the same precision as stored rows.
 */
export function priceRowsForSimulation(pricer: Pick<AsOfPricer, "predict">, rows: readonly UpcomingMatch[]): AsOfSimulationRows {
  const matches: SimMatchInput[] = [];
  const excludedMatchKeys: string[] = [];
  for (const row of rows) {
    const prediction = pricer.predict(row);
    const redPmf = prediction.redRpPmf;
    const bluePmf = prediction.blueRpPmf;
    if (redPmf === undefined || redPmf.length === 0 || bluePmf === undefined || bluePmf.length === 0) {
      excludedMatchKeys.push(row.matchKey);
      continue;
    }
    const outcome: SimMatchOutcomeInput | undefined =
      prediction.matchOutcomePmf !== undefined &&
      prediction.redOutcomeRp !== undefined &&
      prediction.blueOutcomeRp !== undefined &&
      prediction.redBonusRpPmf !== undefined &&
      prediction.blueBonusRpPmf !== undefined
        ? {
            outcomePmf: roundPmf(prediction.matchOutcomePmf),
            redOutcomeRp: [...prediction.redOutcomeRp],
            blueOutcomeRp: [...prediction.blueOutcomeRp],
            redBonusRpPmf: roundPmf(prediction.redBonusRpPmf),
            blueBonusRpPmf: roundPmf(prediction.blueBonusRpPmf),
          }
        : undefined;
    matches.push({
      redTeamKeys: row.redTeams,
      blueTeamKeys: row.blueTeams,
      redRpPmf: roundPmf(redPmf),
      blueRpPmf: roundPmf(bluePmf),
      ...(outcome !== undefined ? { outcome } : {}),
    });
  }
  return { matches, excludedMatchKeys };
}
