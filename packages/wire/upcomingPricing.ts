/**
 * The pricer for unplayed matches outside the offline publisher. The live
 * Worker uses it with its in memory state.
 *
 * The level 2 code here mirrors `SigmaScoutLayer.enrichUpcoming`,
 * `#matchBandFields` and `#rpFieldsFor`. It is not shared because
 * `sigmaScoutLayer.bandGuard.test.ts` pins that guard as source text.
 * `upcomingPricing.test.ts` fails if the two drift from what the publisher
 * builds.
 *
 * A roster team with no Sigma Score means no band for its alliance and no RP
 * for the match, as offline. Pass `scoreByTeam()`, never `bandVarianceFor`,
 * which prices from a prior and is for played rows only.
 *
 * Worker safe: no `publish.ts`, `rules.ts`, season RP files,
 * `sigmaScoutLayer.ts`, `replay.ts`, Node built ins or `packages/ingest/db.ts`
 * (`upcomingPricing.workerSafe.test.ts` checks). The rule module is injected.
 */
import type { AlgorithmModule, CompLevel, Prediction, UpcomingMatch } from "../core/algorithms/types.js";
import { isRpEligibleEventType, type RpRuleModule } from "../core/rankingPoints/constants.js";
import type { RpMomentsAccumulator } from "../core/rankingPoints/empiricalMoments.js";
import { rosterIsFullyWarm, type RpMeanShiftAccumulator } from "../core/rankingPoints/meanShift.js";
import { analyticRpPmf } from "../core/rankingPoints/analyticPmf.js";
import { allianceSigmaBandVariance, sigmaMatchBandVariance } from "./sigmaScore.js";
import { EventUpcomingMatchSchema, TeamSeasonMatchSchema, type EventUpcomingMatch, type TeamSeasonMatch } from "./pageArtifacts.js";
import { eventUpcomingRow, teamSeasonMatchRow } from "./publishedRows.js";

/** An RP rule module from another season would silently drop the mean shift, so fail loudly. */
export class RpRuleModuleSeasonMismatchError extends Error {
  constructor(
    readonly moduleSeason: number,
    readonly season: number
  ) {
    super(`priceUpcomingRows: RP rule module is for season ${moduleSeason}, but the event is season ${season}`);
    this.name = "RpRuleModuleSeasonMismatchError";
  }
}

/** Schedule fields only, so no outcome can leak into pricing. */
export interface ScheduledMatchInput {
  readonly matchKey: string;
  readonly compLevel: CompLevel;
  readonly setNumber: number;
  readonly matchNumber: number;
  readonly sortTime?: number;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  /** The event's alliance picks, on playoff matches only. */
  readonly alliancePicks?: readonly (readonly string[])[];
}

/** The model state the caller holds. OPR and EPA pass `undefined` for the level 2 members. */
export interface UpcomingPricingModel {
  /** Its id and version stamp the team rows. */
  readonly algorithm: Pick<AlgorithmModule<any>, "id" | "version" | "predict">;
  /** The state to price from. */
  readonly state: unknown;
  /** `scoreByTeam()`, never `bandVarianceFor`. `undefined` when the algorithm has no Sigma Score. */
  readonly sigmaScores: ReadonlyMap<string, number> | undefined;
  /** The season's RP rules, or `undefined`. */
  readonly ruleModule: RpRuleModule | undefined;
  readonly rp: RpMomentsAccumulator | undefined;
  readonly shift: RpMeanShiftAccumulator | undefined;
}

export interface PriceUpcomingRowsInput {
  readonly model: UpcomingPricingModel;
  readonly eventKey: string;
  readonly season: number;
  /** TBA `event_type`; gates RP eligibility. */
  readonly eventType: number;
  readonly upcoming: readonly ScheduledMatchInput[];
}

export interface PriceUpcomingResult {
  /** In input order. */
  readonly event: EventUpcomingMatch[];
  /** Same order; `team[i]` and `event[i]` come from one record. */
  readonly team: TeamSeasonMatch[];
}

/** The rows the offline publisher would publish for this state. Pure: the model is never mutated. */
export function priceUpcomingRows(input: PriceUpcomingRowsInput): PriceUpcomingResult {
  const { model, eventKey, season, eventType } = input;
  const { algorithm, state, sigmaScores, ruleModule, rp, shift } = model;
  if (ruleModule !== undefined && ruleModule.season !== season) {
    throw new RpRuleModuleSeasonMismatchError(ruleModule.season, season);
  }

  const event: EventUpcomingMatch[] = [];
  const team: TeamSeasonMatch[] = [];
  for (const scheduled of input.upcoming) {
    // No pricing path reads `week` or the surrogates.
    const match: UpcomingMatch = {
      matchKey: scheduled.matchKey,
      eventKey,
      compLevel: scheduled.compLevel,
      setNumber: scheduled.setNumber,
      matchNumber: scheduled.matchNumber,
      redTeams: scheduled.redTeams,
      blueTeams: scheduled.blueTeams,
      redSurrogates: [],
      blueSurrogates: [],
      eventType,
      week: null,
      ...(scheduled.alliancePicks !== undefined ? { alliancePicks: scheduled.alliancePicks } : {}),
    };
    const prediction = algorithm.predict(state, match);

    // Mirrors SigmaScoutLayer.enrichUpcoming.
    const redVariance = sigmaScores === undefined ? undefined : allianceSigmaBandVariance(match.redTeams, sigmaScores);
    const blueVariance = sigmaScores === undefined ? undefined : allianceSigmaBandVariance(match.blueTeams, sigmaScores);

    // Mirrors SigmaScoutLayer.#rpFieldsFor.
    let rpFields: Partial<Prediction> = {};
    if (
      prediction.redRpPmf === undefined &&
      rp !== undefined &&
      ruleModule !== undefined &&
      shift !== undefined &&
      isRpEligibleEventType(match.eventType) &&
      redVariance !== undefined &&
      blueVariance !== undefined
    ) {
      const red = rp.momentsFor(match.redTeams, prediction.redScore, redVariance);
      const blue = rp.momentsFor(match.blueTeams, prediction.blueScore, blueVariance);
      const pmf = analyticRpPmf({
        red: shift.apply(red, rosterIsFullyWarm(rp, match.redTeams)),
        blue: shift.apply(blue, rosterIsFullyWarm(rp, match.blueTeams)),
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
      rpFields = {
        redRpPmf: pmf.redPmf,
        blueRpPmf: pmf.bluePmf,
        ...(pmf.redBonusProbabilities !== undefined ? { redBonusRp: pmf.redBonusProbabilities } : {}),
        ...(pmf.blueBonusProbabilities !== undefined ? { blueBonusRp: pmf.blueBonusProbabilities } : {}),
        ...decomposition,
      };
    }

    // Mirrors SigmaScoutLayer.#matchBandFields.
    let matchBand: { red?: number; blue?: number } | undefined;
    if (sigmaScores !== undefined) {
      const red = sigmaMatchBandVariance(match.redTeams.length, redVariance);
      const blue = sigmaMatchBandVariance(match.blueTeams.length, blueVariance);
      if (red !== undefined || blue !== undefined) {
        matchBand = { ...(red !== undefined ? { red } : {}), ...(blue !== undefined ? { blue } : {}) };
      }
    }

    const record = {
      match,
      prediction: { ...prediction, ...rpFields },
      ...(matchBand !== undefined ? { matchBand } : {}),
    };
    event.push(EventUpcomingMatchSchema.parse(eventUpcomingRow(record, scheduled.sortTime)));
    // An unplayed match has no video.
    team.push(
      TeamSeasonMatchSchema.parse(
        teamSeasonMatchRow(record, {
          season,
          algorithmId: algorithm.id,
          algorithmVersion: algorithm.version,
          sortTime: scheduled.sortTime,
          video: undefined,
        })
      )
    );
  }
  return { event, team };
}
