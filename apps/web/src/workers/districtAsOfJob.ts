/**
 * Runs one event of a rewound Locks stop from the model as it stood then. A
 * `real` event prices its remaining rows and simulates. A `generated` event
 * bakes schedules as `scripts/publishDistricts.ts` does. Only the as-of Worker
 * imports this, to keep it out of the Live chunk and main bundle.
 */
import { simulateDistrictEvent, type DistrictLedgerEventInput } from "../../../../packages/core/districts/ledgerSimulation.js";
import { buildAsOfPricer, priceRowsForSimulation, type AsOfPricer } from "../../../../packages/harness/asOfPricing.js";
import { bakeDistrictEvent, type DistrictBakeSkipReason } from "../../../../packages/harness/districtBake.js";
import type { DistrictAsOfBlock, DistrictAsOfEventRequest, DistrictAsOfRunner } from "./districtSimulationProtocol.js";

/** Entry name when some roster team cannot be priced. */
export const AS_OF_ROSTER_UNPRICED_ERROR_NAME = "AsOfRosterUnpricedError";

/** Entry name when `bakeDistrictEvent` skips the event. */
export const AS_OF_BAKE_SKIPPED_ERROR_NAME = "DistrictBakeSkipped";

/** The job turns this into one event's unavailable entry. */
export class AsOfBakeSkippedError extends Error {
  readonly reason: DistrictBakeSkipReason | "roster-unpriced";
  constructor(eventKey: string, reason: DistrictBakeSkipReason | "roster-unpriced", detail: string) {
    super(`${eventKey}: ${detail}`);
    this.name = reason === "roster-unpriced" ? AS_OF_ROSTER_UNPRICED_ERROR_NAME : AS_OF_BAKE_SKIPPED_ERROR_NAME;
    this.reason = reason;
  }
}

function asOfPricerFor(block: DistrictAsOfBlock): AsOfPricer {
  return buildAsOfPricer({ season: block.season, vars: block.vars, league: [...block.league], teams: new Map(block.teams) });
}

/** A real event's input, priced and rated by the as-of pricer. Exported for tests. */
export function prepareAsOfRealInput(event: DistrictAsOfEventRequest): {
  readonly input: DistrictLedgerEventInput;
  readonly excludedMatchKeys: readonly string[];
} {
  const pricer = asOfPricerFor(event.asOf);
  const priced = priceRowsForSimulation(pricer, event.asOf.rows ?? []);
  const roster = event.input.baselines.map((baseline) => baseline.teamKey);
  return {
    input: { ...event.input, remainingMatches: priced.matches, ratings: pricer.ratingsFor(roster) },
    excludedMatchKeys: priced.excludedMatchKeys,
  };
}

/** Throws a typed error for the job to isolate. */
export const runAsOfEvent: DistrictAsOfRunner = (event, draws, seed) => {
  const block = event.asOf;
  if (block.mode === "real") {
    const prepared = prepareAsOfRealInput(event);
    const result = simulateDistrictEvent(prepared.input, draws, seed);
    return { status: "ok", eventKey: event.eventKey, result, ...(prepared.excludedMatchKeys.length > 0 ? { excludedMatchKeys: prepared.excludedMatchKeys } : {}) };
  }
  const bake = block.bake!;
  const pricer = asOfPricerFor(block);
  const roster = event.input.baselines.map((baseline) => baseline.teamKey);
  const predict = pricer.predictFor(roster);
  if (predict === undefined) {
    const missing = pricer.teamsWithoutSigma(roster);
    throw new AsOfBakeSkippedError(event.eventKey, "roster-unpriced", `${String(missing.length)} roster team(s) have no Sigma Score at the stop`);
  }
  // Same parameters as `scripts/publishDistricts.ts`. Schedule and draw counts
  // are the bake's defaults and seeds come from the event key and algorithm
  // version, so the job's `draws` and `seed` are not used here.
  const outcome = bakeDistrictEvent({
    districtKey: bake.districtKey,
    eventKey: event.eventKey,
    season: event.input.season,
    tier: event.input.tier,
    eventType: bake.eventType,
    week: bake.week,
    roster,
    allianceCount: event.input.allianceCount,
    fieldSize: event.input.fieldSize,
    ratings: pricer.ratingsFor(roster),
    awardProfiles: event.input.awardProfiles,
    algorithmId: bake.algorithmId,
    algorithmVersion: bake.algorithmVersion,
    matchesPerTeam: bake.matchesPerTeam,
    predict,
    // A generated event prices its awards from the request's slate.
    ...(event.input.awardSlate === undefined ? {} : { awardSlate: event.input.awardSlate }),
    // Per run record for the joint advancement draw, only when asked.
    ...(event.input.recordEventTotalByRun === true ? { recordEventTotalByRun: true as const } : {}),
  });
  if (outcome.status === "skipped") throw new AsOfBakeSkippedError(event.eventKey, outcome.reason, outcome.detail);
  return {
    status: "baked",
    eventKey: event.eventKey,
    roster: outcome.roster,
    rows: outcome.rows,
    draws: outcome.draws,
    ...(outcome.eventTotalByRun === undefined ? {} : { eventTotalByRun: outcome.eventTotalByRun }),
  };
};
