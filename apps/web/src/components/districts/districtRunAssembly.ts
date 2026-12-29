/**
 * The district run's request assembly: Live, a rewound stop, and the run
 * signature. Pure, so `scripts/asOfRewindWeb.test.ts` can run it in node.
 *
 * The Champ Locks DCMP bake is a second request. Its roster depends on the main
 * run's output, so merging them would re-run every district event when the
 * roster landed and make the district run wait on its own downstream.
 *
 * Every request carries an award slate built at its own position, where the
 * season has slate tables.
 */
import { buildQualRows } from "../../lib/simulationInputs.js";
import {
  DISTRICT_CATEGORIES,
  awardProfileOrZero,
  buildDistrictEventSimulationInput,
  distributionsFromPreSim,
  type DistrictStageFinality,
  type FieldBackup,
} from "./districtLedgerRows.js";
import {
  MAX_DISTRICT_SIMULATION_ROSTER,
  type DistrictAsOfBlock,
  type DistrictSimulationEventEntry,
  type DistrictSimulationEventRequest,
} from "../../workers/districtSimulationProtocol.js";
import type { AsOfBakeParams, AsOfRewindResult } from "./asOfRewind.js";
import type { SimulatedDcmpBake } from "./champLedgerRows.js";
import { dcmpAwardSlateAt, districtAwardSlateAt } from "./dcmpAwardInputs.js";
import { UnknownDcmpSlateTargetError } from "../../../../../packages/core/districts/dcmpAwardSlate.js";
import {
  districtEligibilityForField,
  UnknownAwardSlateSeasonError,
  UnknownSeasonAwardListError,
  type AwardSlateInput,
} from "../../../../../packages/core/districts/awardSlate.js";
import type { DistrictLedgerEventInput } from "../../../../../packages/core/districts/ledgerSimulation.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import type { DistrictArtifact, EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/** The published algorithm the joint run reads its ranking-point pmfs from. */
export const DISTRICT_LEDGER_ALGORITHM_ID = "spr";

/** The "now" start key: the first genuinely unplayed qualification row, or `null` when every row is played. */
function defaultStartKey(artifact: EventArtifact): string | null {
  const rows = buildQualRows(artifact);
  return rows.find((row) => !row.played)?.matchKey ?? null;
}

/** An absent optional member, distinguishable from a present-but-empty one. */
const SIGNATURE_ABSENT = "-";

/** One known-points map folded to its SORTED `key=value` pairs — the VALUES, never their presence. */
function foldKnownPoints(known: ReadonlyMap<string, number> | undefined): string {
  if (known === undefined) return SIGNATURE_ABSENT;
  return [...known]
    .map(([teamKey, value]) => `${teamKey}=${String(value)}`)
    .sort()
    .join(",");
}

/**
 * An award slate folded to every value the award draw reads, so a stage change
 * that moves eligibility re-runs the event.
 */
function foldAwardSlate(slate: AwardSlateInput): string {
  const { expected } = slate;
  const eligibility = [...slate.eligibility]
    .map((entry) => `${entry.teamKey}=${String(entry.impact)}/${String(entry.engineeringInspiration)}/${String(entry.rookieAllStar)}`)
    .sort()
    .join(",");
  return `awardSlate=${slate.role}:${String(expected.impact)}/${String(expected.engineeringInspiration)}/${String(expected.rookieAllStar)}/${String(expected.judgedRookie)}/${String(expected.judged)}:${eligibility}`;
}

/**
 * The slate one request carries at its position. An unregistered season or
 * unknown key carries none, so the run reads the event unavailable. Exported so
 * the champ cutoff backtest builds the browser's own request.
 */
export function awardSlateMember(
  artifact: DistrictArtifact,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined,
  tier: DistrictTier,
  target: { readonly eventKey: string } | "wholeChampionship"
): { awardSlate?: AwardSlateInput } {
  try {
    if (tier === "dcmp") return { awardSlate: dcmpAwardSlateAt(artifact, stageByEvent, target) };
    if (target === "wholeChampionship") return {};
    return { awardSlate: districtAwardSlateAt(artifact, stageByEvent, target.eventKey) };
  } catch (error) {
    if (error instanceof UnknownAwardSlateSeasonError || error instanceof UnknownSeasonAwardListError || error instanceof UnknownDcmpSlateTargetError) return {};
    throw error;
  }
}

/** One supplied alliance set folded to its rosters, sorted by alliance number. */
function foldKnownAlliances(alliances: DistrictLedgerEventInput["knownAlliances"]): string {
  if (alliances === undefined) return SIGNATURE_ABSENT;
  return [...alliances]
    .map((alliance) => `${String(alliance.allianceNumber)}:${alliance.picks.join("+")}`)
    .sort()
    .join(",");
}

/** The ranking inputs folded per team, so a score correction that leaves the row COUNT unchanged still moves the signature. */
function foldBaselines(baselines: DistrictLedgerEventInput["baselines"]): string {
  return baselines.map((baseline) => `${baseline.teamKey}=${String(baseline.earnedRpSum)}/${String(baseline.matchesPlayed)}`).join(",");
}

/**
 * Played elimination rows folded to their values. Nothing else moves when one is
 * played, so without this the Playoffs cell would go stale.
 */
function foldPlayedElims(matches: DistrictLedgerEventInput["playedElimMatches"]): string {
  if (matches === undefined) return SIGNATURE_ABSENT;
  return [...matches]
    .map((match) => `${match.compLevel}${String(match.setNumber)}m${String(match.matchNumber)}=${String(match.winningAllianceNumber)}`)
    .sort()
    .join(",");
}

/**
 * The key `useDistrictSimulationRun` re-runs on: every value a run's output
 * depends on. Values rather than presence, because the district artifact
 * refetches during live events and a posted award or score correction must
 * re-run. Folded exactly rather than hashed, so a collision cannot suppress a
 * run. The optional segments appear only when the input carries them.
 */
export function districtRunSignature(events: readonly DistrictSimulationEventRequest[]): string {
  return events
    .map((event) => {
      const input = event.input;
      return [
        event.eventKey,
        String(input.remainingMatches.length),
        String(input.allianceCount),
        String(input.fieldSize),
        foldBaselines(input.baselines),
        foldKnownAlliances(input.knownAlliances),
        foldKnownPoints(input.knownElimPoints),
        foldKnownPoints(input.knownAwardPoints),
        foldPlayedElims(input.playedElimMatches),
        ...(input.awardOnlyTeams === undefined ? [] : [`awardOnly=${input.awardOnlyTeams.join(",")}`]),
        // The award slate, when carried.
        ...(input.awardSlate === undefined ? [] : [foldAwardSlate(input.awardSlate)]),
        // A rewound stop only, so Live signatures do not change.
        ...(event.asOf === undefined ? [] : [foldAsOf(event.asOf)]),
      ].join("|");
    })
    .join(";");
}

/** An as-of block folded to the values a run's output depends on beyond the cut's own state: the cut, the mode, the rows or the bake parameters. */
function foldAsOf(block: DistrictAsOfBlock): string {
  const tail =
    block.mode === "real"
      ? (block.rows ?? []).map((row) => row.matchKey).join(",")
      : block.bake === undefined
        ? SIGNATURE_ABSENT
        : `${block.bake.algorithmVersion}/${String(block.bake.eventType)}/${String(block.bake.matchesPerTeam)}/${String(block.bake.week)}`;
  return `asOf=${block.cutId}:${block.mode}:${tail}`;
}

/** What one assembly hands the run and the gap lists. */
export interface AssembledDistrictEvents {
  readonly events: DistrictSimulationEventRequest[];
  readonly signature: string;
  readonly eventsWithExcludedMatches: string[];
  readonly eventsWithFallbackFieldSize: string[];
  readonly eventsWithPartialAllianceList: string[];
  readonly eventsWithUnresolvedElimMatches: string[];
  /**
   * Per event, backups on the field in played playoff rows that no pick list
   * names, for the Champ Locks bracket facts. Present only when non empty. Not
   * part of any request or signature.
   */
  readonly fieldBackupsByEvent?: Map<string, readonly FieldBackup[]>;
  /** Events a rewound stop could not rebuild, shown unavailable. Empty at Live. */
  readonly asOfUnavailable: { readonly eventKey: string; readonly name: string }[];
}

/** The builder's `pointsFinal` for one event, or nothing where the caller supplied none for it. */
function pointsFinalFor(pointsFinalByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined, eventKey: string): { pointsFinal?: DistrictStageFinality } {
  const pointsFinal = pointsFinalByEvent?.get(eventKey);
  return pointsFinal === undefined ? {} : { pointsFinal };
}

export interface AssembleLiveDistrictEventsParams {
  readonly artifact: DistrictArtifact;
  readonly activeKeys: readonly string[];
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  /** What has happened on the FIELD at the position, per event (the state's own reading). */
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  /**
   * Which of TBA's numbers are final per event, passed to the builder as
   * `pointsFinal`. Absent, the builder reads the field's stage.
   */
  readonly pointsFinalByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  readonly startMatchKeyByEvent?: ReadonlyMap<string, string | null>;
  readonly tierByEvent?: ReadonlyMap<string, DistrictTier>;
}

/** The Live assembly. A test pins it byte for byte against a frozen copy. */
export function assembleLiveDistrictEvents(params: AssembleLiveDistrictEventsParams): AssembledDistrictEvents {
  const { artifact, activeKeys, eventArtifacts, stageByEvent, pointsFinalByEvent, startMatchKeyByEvent, tierByEvent } = params;
  const events: DistrictSimulationEventRequest[] = [];
  const eventsWithExcludedMatches: string[] = [];
  const eventsWithFallbackFieldSize: string[] = [];
  const eventsWithPartialAllianceList: string[] = [];
  const eventsWithUnresolvedElimMatches: string[] = [];
  const fieldBackupsByEvent = new Map<string, readonly FieldBackup[]>();
  for (const eventKey of activeKeys) {
    const eventArtifact = eventArtifacts.get(eventKey);
    if (eventArtifact === undefined) continue;
    const stage = stageByEvent.get(eventKey);
    if (stage === undefined) continue;
    // An event with no open category costs no simulation.
    if (DISTRICT_CATEGORIES.every((category) => stage[category])) continue;
    const startMatchKey = startMatchKeyByEvent?.has(eventKey)
      ? (startMatchKeyByEvent.get(eventKey) ?? null)
      : defaultStartKey(eventArtifact);
    const tier = tierByEvent?.get(eventKey) ?? "district";
    const built = buildDistrictEventSimulationInput({
      eventKey,
      season: artifact.year,
      eventArtifact,
      districtArtifact: artifact,
      stage,
      startMatchKey,
      // Only the live position may condition the bracket on played matches.
      // `startMatchKeyByEvent` is passed only by the frozen copy parity tests.
      conditionOnPlayedElims: startMatchKeyByEvent === undefined,
      tier,
      // The number reading beside the field's `stage`.
      ...pointsFinalFor(pointsFinalByEvent, eventKey),
      // This event's award slate at this position.
      ...awardSlateMember(artifact, stageByEvent, tier, { eventKey }),
    });
    if (!built.ok) continue;
    if (built.excludedMatchCount > 0) eventsWithExcludedMatches.push(eventKey);
    if (built.fieldSizeFellBack) eventsWithFallbackFieldSize.push(eventKey);
    if (built.allianceListIsPartial) eventsWithPartialAllianceList.push(eventKey);
    if (built.unresolvedElimMatchKeys.length > 0) eventsWithUnresolvedElimMatches.push(eventKey);
    if (built.fieldBackups.length > 0) fieldBackupsByEvent.set(eventKey, built.fieldBackups);
    events.push({ eventKey, input: built.input });
  }
  return {
    events,
    signature: districtRunSignature(events),
    eventsWithExcludedMatches,
    eventsWithFallbackFieldSize,
    eventsWithPartialAllianceList,
    eventsWithUnresolvedElimMatches,
    ...(fieldBackupsByEvent.size > 0 ? { fieldBackupsByEvent } : {}),
    asOfUnavailable: [],
  };
}

/** The `name` an event the rewound stop could not rebuild carries in `unavailableEvents`. */
export const AS_OF_UNAVAILABLE_NAME = "AsOfStateUnavailable";

/** The bracket a GENERATED event is baked at: `scripts/publishDistricts.ts` passes eight for every bake. */
const AS_OF_BAKE_ALLIANCE_COUNT = 8;

/** The as-of block members every event at one stop shares: the cut and the state the pricer is built from. */
type AsOfCommon = Pick<DistrictAsOfBlock, "cutId" | "season" | "vars" | "league" | "teams">;

/**
 * One generated request: the publisher's bake shape with the stop's as-of block.
 * `undefined` for an empty or oversized roster: the Worker rejects the whole
 * request as malformed if any event exceeds the bound.
 */
function generatedRequest(params: {
  readonly artifact: DistrictArtifact;
  readonly districtTeamByKey: ReadonlyMap<string, DistrictArtifact["teams"][number]>;
  readonly eventKey: string;
  readonly tier: DistrictTier;
  readonly roster: readonly string[];
  readonly common: AsOfCommon;
  readonly bake: AsOfBakeParams;
  readonly algorithmVersion: string;
  /** The stop's award slate; a district slate is fitted to the roster. */
  readonly awardSlate?: AwardSlateInput;
}): DistrictSimulationEventRequest | undefined {
  const { artifact, districtTeamByKey, eventKey, tier, roster } = params;
  if (roster.length === 0 || roster.length > MAX_DISTRICT_SIMULATION_ROSTER) return undefined;
  const awardProfiles = new Map(roster.map((teamKey) => [teamKey, awardProfileOrZero(districtTeamByKey.get(teamKey))] as const));
  const input: DistrictLedgerEventInput = {
    eventKey,
    season: artifact.year,
    tier,
    // Registered roster size, as the publisher's bake passes it.
    fieldSize: roster.length,
    allianceCount: AS_OF_BAKE_ALLIANCE_COUNT,
    remainingMatches: [],
    baselines: roster.map((teamKey) => ({ teamKey, earnedRpSum: 0, matchesPlayed: 0 })),
    ratings: new Map(),
    awardProfiles,
    ...(params.awardSlate === undefined
      ? {}
      : {
          awardSlate:
            params.awardSlate.role === "district"
              ? { ...params.awardSlate, eligibility: districtEligibilityForField(params.awardSlate.eligibility, roster.map((teamKey) => ({ teamKey }))) }
              : params.awardSlate,
        }),
    // District bakes keep per run totals for the joint advancement draw.
    ...(tier === "district" ? { recordEventTotalByRun: true as const } : {}),
  };
  return {
    eventKey,
    input,
    asOf: { ...params.common, mode: "generated", bake: { ...params.bake, algorithmId: DISTRICT_LEDGER_ALGORITHM_ID, algorithmVersion: params.algorithmVersion } },
  };
}

export interface AssembleAsOfDistrictEventsParams {
  readonly artifact: DistrictArtifact;
  readonly result: AsOfRewindResult;
  readonly algorithmVersion: string;
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  /** What has happened on the FIELD at the stop, per event. */
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  /** Which of TBA's numbers are final at the stop. See `AssembleLiveDistrictEventsParams`. */
  readonly pointsFinalByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  readonly tierByEvent?: ReadonlyMap<string, DistrictTier>;
  /** Events the caller has no use for at this stop. */
  readonly skipEventKeys?: ReadonlySet<string>;
  /** The events the stop would simulate, so an unavailable stop can name each one. */
  readonly candidateKeys: readonly string[];
}

/** A rewound stop's requests: real events first, then the slower generated ones, each in key order. */
export function assembleAsOfDistrictEvents(params: AssembleAsOfDistrictEventsParams): AssembledDistrictEvents {
  const { artifact, result, eventArtifacts, stageByEvent, tierByEvent, skipEventKeys } = params;
  const real: DistrictSimulationEventRequest[] = [];
  const generated: DistrictSimulationEventRequest[] = [];
  const eventsWithFallbackFieldSize: string[] = [];
  const eventsWithPartialAllianceList: string[] = [];
  const eventsWithUnresolvedElimMatches: string[] = [];
  const fieldBackupsByEvent = new Map<string, readonly FieldBackup[]>();
  const asOfUnavailable: { eventKey: string; name: string }[] = [];
  const districtTeamByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));

  if (result.status === "unavailable") {
    for (const eventKey of params.candidateKeys) if (skipEventKeys?.has(eventKey) !== true) asOfUnavailable.push({ eventKey, name: AS_OF_UNAVAILABLE_NAME });
  } else {
    for (const [eventKey, outcome] of [...result.events].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (skipEventKeys?.has(eventKey) === true) continue;
      if (outcome.status === "unavailable") {
        asOfUnavailable.push({ eventKey, name: AS_OF_UNAVAILABLE_NAME });
        continue;
      }
      const { plan } = outcome.state;
      const stage = stageByEvent.get(eventKey);
      if (stage === undefined) continue;
      const tier = tierByEvent?.get(eventKey) ?? "district";
      const common = {
        cutId: result.cutId,
        season: outcome.state.season,
        vars: outcome.state.vars,
        league: outcome.state.league,
        teams: outcome.state.teams,
      };
      if (plan.mode === "real") {
        // A real event that cannot be built reads unavailable, not silently dropped.
        const eventArtifact = eventArtifacts.get(eventKey);
        if (eventArtifact === undefined) {
          asOfUnavailable.push({ eventKey, name: AS_OF_UNAVAILABLE_NAME });
          continue;
        }
        const built = buildDistrictEventSimulationInput({
          eventKey,
          season: artifact.year,
          eventArtifact,
          districtArtifact: artifact,
          stage,
          startMatchKey: null,
          conditionOnPlayedElims: false,
          // A round stop routes played rows as real results and simulates the rest.
          asOfPlayedElimMatchKeys: plan.playedPlayoffMatchKeys,
          tier,
          asOfBaselines: plan.baselines,
          ...pointsFinalFor(params.pointsFinalByEvent, eventKey),
          // The stop's own award slate.
          ...awardSlateMember(artifact, stageByEvent, tier, { eventKey }),
        });
        if (!built.ok) {
          asOfUnavailable.push({ eventKey, name: AS_OF_UNAVAILABLE_NAME });
          continue;
        }
        if (built.fieldSizeFellBack) eventsWithFallbackFieldSize.push(eventKey);
        if (built.allianceListIsPartial) eventsWithPartialAllianceList.push(eventKey);
        if (built.unresolvedElimMatchKeys.length > 0) eventsWithUnresolvedElimMatches.push(eventKey);
        if (built.fieldBackups.length > 0) fieldBackupsByEvent.set(eventKey, built.fieldBackups);
        real.push({ eventKey, input: built.input, asOf: { ...common, mode: "real", rows: plan.rows } });
        continue;
      }
      const built = generatedRequest({
        artifact,
        districtTeamByKey,
        eventKey,
        tier,
        roster: plan.roster,
        common,
        bake: plan.bake,
        algorithmVersion: params.algorithmVersion,
        // Priced from the stop's slate too.
        ...awardSlateMember(artifact, stageByEvent, tier, { eventKey }),
      });
      if (built === undefined) {
        asOfUnavailable.push({ eventKey, name: AS_OF_UNAVAILABLE_NAME });
        continue;
      }
      generated.push(built);
    }
  }
  const events = [...real, ...generated];
  return {
    events,
    signature: districtRunSignature(events),
    eventsWithExcludedMatches: [],
    eventsWithFallbackFieldSize,
    eventsWithPartialAllianceList,
    eventsWithUnresolvedElimMatches,
    ...(fieldBackupsByEvent.size > 0 ? { fieldBackupsByEvent } : {}),
    asOfUnavailable,
  };
}

export interface AssembleSimulatedDcmpBakeParams {
  readonly artifact: DistrictArtifact;
  readonly result: AsOfRewindResult;
  readonly algorithmVersion: string;
  /** The unstarted championship, planned GENERATED over every district team (the candidate's roster override). */
  readonly eventKey: string;
  /** The simulated field: the Locked, Prequalified and In range teams at the stop, sorted. */
  readonly roster: readonly string[];
  /** The field's stage at the stop, for the DCMP award slate's eligibility. Absent reads Now. */
  readonly stageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
}

export type AssembledSimulatedDcmpBake =
  | { readonly status: "ready"; readonly request: DistrictSimulationEventRequest; readonly signature: string }
  | { readonly status: "unavailable"; readonly reason: string };

/**
 * The Champ Locks DCMP bake's one request, over the simulated field. A field
 * team with no as-of state makes the whole bake unavailable rather than priced
 * from nothing. Only a field or stop change moves the signature.
 */
export function assembleSimulatedDcmpBake(params: AssembleSimulatedDcmpBakeParams): AssembledSimulatedDcmpBake {
  const { artifact, result, eventKey, roster } = params;
  if (result.status === "unavailable") return { status: "unavailable", reason: result.reason };
  const outcome = result.events.get(eventKey);
  if (outcome === undefined) return { status: "unavailable", reason: `${eventKey} was not planned at this stop` };
  if (outcome.status === "unavailable") return { status: "unavailable", reason: outcome.reason };
  const { plan } = outcome.state;
  if (plan.mode !== "generated") return { status: "unavailable", reason: `${eventKey} is not a generated plan at this stop` };
  if (roster.length === 0) return { status: "unavailable", reason: "the simulated field is empty" };
  if (roster.length > MAX_DISTRICT_SIMULATION_ROSTER) return { status: "unavailable", reason: `the simulated field holds ${String(roster.length)} teams, above the Worker's bound` };
  const tupleByTeam = new Map(outcome.state.teams);
  const missing = roster.find((teamKey) => !tupleByTeam.has(teamKey));
  if (missing !== undefined) return { status: "unavailable", reason: `${missing} has no as-of state at this stop` };
  const fieldKeys = new Set(roster);
  const request = generatedRequest({
    artifact,
    districtTeamByKey: new Map(artifact.teams.map((team) => [team.teamKey, team] as const)),
    eventKey,
    tier: plan.tier,
    roster,
    common: {
      cutId: result.cutId,
      season: outcome.state.season,
      vars: outcome.state.vars,
      league: outcome.state.league,
      teams: outcome.state.teams.filter(([teamKey]) => fieldKeys.has(teamKey)),
    },
    bake: plan.bake,
    algorithmVersion: params.algorithmVersion,
    // A dcmp tier bake stands for a whole championship.
    ...awardSlateMember(artifact, params.stageByEvent, plan.tier, plan.tier === "dcmp" ? "wholeChampionship" : { eventKey }),
  });
  if (request === undefined) return { status: "unavailable", reason: "the simulated field cannot be baked" };
  return { status: "ready", request, signature: districtRunSignature([request]) };
}

/**
 * The two hook states, typed structurally: importing the hook modules would pull
 * React and the DOM `Worker` into a node typecheck.
 */
export interface SimulatedDcmpBakeViewParams {
  readonly asOf: { readonly status: "loading" | "ready" | "failed" } | undefined;
  /** `undefined` while the field is not settled or the load is not ready. */
  readonly assembled: AssembledSimulatedDcmpBake | undefined;
  readonly runState:
    | { readonly status: "idle" | "running" | "error" }
    | { readonly status: "complete"; readonly signature: string; readonly events: readonly DistrictSimulationEventEntry[] };
}

/** The DCMP bake as the rows read it. Ready only for a run of this signature. */
export function simulatedDcmpBakeView(params: SimulatedDcmpBakeViewParams): SimulatedDcmpBake {
  const { asOf, assembled, runState } = params;
  if (asOf === undefined || asOf.status === "loading") return { status: "pending" };
  if (asOf.status === "failed") return { status: "unavailable" };
  if (assembled === undefined) return { status: "pending" };
  if (assembled.status === "unavailable") return { status: "unavailable" };
  if (runState.status === "error") return { status: "unavailable" };
  if (runState.status !== "complete" || runState.signature !== assembled.signature) return { status: "pending" };
  const entry = runState.events.find((event) => event.eventKey === assembled.request.eventKey);
  if (entry === undefined || entry.status !== "baked") return { status: "unavailable" };
  return { status: "ready", distributions: distributionsFromPreSim(entry) };
}
