/**
 * What the lock math reads of an event straight off a run request and the event artifacts,
 * with no run result. The Locks tabs and the cutoff measurement both call these, so a
 * measured stop reads exactly what the tab shows.
 */
import {
  DISTRICT_CATEGORIES,
  dcmpBracketFactsAtPosition,
  dcmpBracketFactsFor,
  dcmpBracketMilestonesByTeam,
  securedElimByTeamFor,
  type DcmpBracketFacts,
  type DistrictEventDistributions,
  type DistrictStageFinality,
  type FieldBackup,
} from "./districtLedgerRows.js";
import { dcmpEventKeysFor } from "./champLedgerRows.js";
import type { AssembledDistrictEvents } from "./districtRunAssembly.js";
import { championshipShape } from "../../core/districts/finalsBracket.js";
import type { DistrictTier } from "../../core/districts/pointModel.js";
import type { DistrictArtifact, EventArtifact } from "../../wire/pageArtifacts.js";

/** What `divisionedDcmpBracketFacts` reads from one run request. */
export interface DcmpFactsRequest {
  readonly knownAlliances?: DistrictSimulationEventEntryInput["knownAlliances"];
  readonly playedElimMatches?: DistrictSimulationEventEntryInput["playedElimMatches"];
  readonly unresolvedMatchCount: number;
  /** Backups seen on the field that no pick list names. */
  readonly fieldBackups?: readonly FieldBackup[] | undefined;
}
type DistrictSimulationEventEntryInput = AssembledDistrictEvents["events"][number]["input"];

/**
 * Each pick's secured playoff minimum at a rewound stop, or `undefined` where
 * nothing may be credited. It reads only the request's played playoff rows, so it
 * never sees past the cut. Any missing or unresolved row credits nothing, since a
 * missing win could overstate a robot's share.
 */
export function securedElimForRequest(params: {
  readonly eventArtifact: EventArtifact | undefined;
  readonly season: number;
  readonly tier: DistrictTier;
  readonly playedElimMatches: DistrictSimulationEventEntryInput["playedElimMatches"];
  readonly unresolvedMatchCount: number;
}): ReadonlyMap<string, number> | undefined {
  const { eventArtifact, playedElimMatches } = params;
  if (eventArtifact === undefined || playedElimMatches === undefined || playedElimMatches.length === 0) return undefined;
  if (params.unresolvedMatchCount !== 0) return undefined;
  const rowId = (compLevel: string, setNumber: number, matchNumber: number): string => `${compLevel}|${String(setNumber)}|${String(matchNumber)}`;
  const keyByRow = new Map<string, string>();
  for (const match of eventArtifact.matches) {
    if (match.compLevel !== "qm") keyByRow.set(rowId(match.compLevel, match.setNumber, match.matchNumber), match.matchKey);
  }
  const keys = new Set<string>();
  for (const played of playedElimMatches) {
    const matchKey = keyByRow.get(rowId(played.compLevel, played.setNumber, played.matchNumber));
    if (matchKey === undefined) return undefined;
    keys.add(matchKey);
  }
  const secured = securedElimByTeamFor(eventArtifact, params.season, params.tier, keys);
  return secured.size === 0 ? undefined : secured;
}

/**
 * Adds to the map the three things the lock math reads of an event: the bracket
 * milestones, a championship's bracket facts and the secured playoff minimums.
 * All three are facts of the request, not results of the run. Without this a new
 * run has no entry while in flight, and a team shown as Locked is taken back
 * until it lands. An existing entry only gains what it lacks.
 *
 * Everything is read off the current request and artifacts, never held over, so
 * it cannot overstate.
 *
 * At the live position secured minimums are read for every loaded event artifact,
 * request or not. An artifact with no `tierByEvent` entry is credited nothing:
 * never assume the district tier. An event no longer fetched falls back to TBA's
 * number.
 */
export function attachRequestFacts(
  map: Map<string, DistrictEventDistributions>,
  params: {
    readonly requests: readonly { readonly eventKey: string; readonly input: DistrictSimulationEventEntryInput }[];
    readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
    readonly season: number;
    readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
    readonly unresolvedEventKeys: ReadonlySet<string>;
    readonly fieldBackupsByEvent?: ReadonlyMap<string, readonly FieldBackup[]> | undefined;
    /** True at the live position, false at a rewound stop. */
    readonly live: boolean;
    /** The tier each loaded event artifact is credited at, at the live position. No entry, no credit. */
    readonly tierByEvent?: ReadonlyMap<string, DistrictTier> | undefined;
  }
): void {
  for (const request of params.requests) {
    const { eventKey, input } = request;
    const existing = map.get(eventKey);
    const unresolvedMatchCount = params.unresolvedEventKeys.has(eventKey) ? 1 : 0;
    const playoffMilestoneByTeam =
      existing?.playoffMilestoneByTeam !== undefined || input.knownAlliances === undefined
        ? undefined
        : dcmpBracketMilestonesByTeam(input.knownAlliances, input.playedElimMatches ?? []);
    const dcmpBracket =
      input.tier !== "dcmp"
        ? undefined
        : dcmpBracketFactsFor({
            eventKey,
            season: params.season,
            tier: input.tier,
            stage: params.stageByEvent.get(eventKey),
            alliances: input.knownAlliances,
            playedMatches: input.playedElimMatches ?? [],
            unresolvedMatchCount,
            // Joins a backup seen on the field to its alliance.
            fieldBackups: params.fieldBackupsByEvent?.get(eventKey),
          });
    const securedElimByTeam = params.live
      ? undefined
      : securedElimForRequest({ eventArtifact: params.eventArtifacts.get(eventKey), season: params.season, tier: input.tier, playedElimMatches: input.playedElimMatches, unresolvedMatchCount });
    if (playoffMilestoneByTeam === undefined && dcmpBracket === undefined && securedElimByTeam === undefined) continue;
    map.set(eventKey, {
      ...(existing ?? { eventKey, byTeam: new Map() }),
      ...(playoffMilestoneByTeam === undefined ? {} : { playoffMilestoneByTeam }),
      ...(dcmpBracket === undefined ? {} : { dcmpBracket }),
      ...(securedElimByTeam === undefined ? {} : { securedElimByTeam }),
    });
  }
  if (!params.live) return;
  for (const [eventKey, eventArtifact] of params.eventArtifacts) {
    if (params.unresolvedEventKeys.has(eventKey)) continue;
    // No tier entry, no credit.
    const tier = params.tierByEvent?.get(eventKey);
    if (tier === undefined) continue;
    const securedElimByTeam = securedElimByTeamFor(eventArtifact, params.season, tier);
    if (securedElimByTeam.size === 0) continue;
    map.set(eventKey, { ...(map.get(eventKey) ?? { eventKey, byTeam: new Map() }), securedElimByTeam });
  }
}

/**
 * Bracket facts for a divisioned championship: one entry per division key and the
 * finals key with a loaded artifact, run request or not. Empty for other shapes.
 * `finalsMayBeAbsent` lets division facts build before the finals key is on any
 * row.
 */
export function divisionedDcmpBracketFacts(params: {
  readonly artifact: DistrictArtifact;
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  readonly requestByKey: ReadonlyMap<string, DcmpFactsRequest>;
  readonly finalsMayBeAbsent?: boolean;
}): Map<string, DcmpBracketFacts> {
  const out = new Map<string, DcmpBracketFacts>();
  const shape = championshipShape(dcmpEventKeysFor(params.artifact), params.finalsMayBeAbsent === true);
  if (shape.kind !== "divisioned") return out;
  const roles: readonly [string, "division" | "finals"][] = [
    ...shape.divisionKeys.map((key) => [key, "division"] as [string, "division"]),
    [shape.finalsKey, "finals"],
  ];
  for (const [eventKey, role] of roles) {
    const eventArtifact = params.eventArtifacts.get(eventKey);
    if (eventArtifact === undefined) continue;
    const request = params.requestByKey.get(eventKey);
    const facts = dcmpBracketFactsAtPosition({
      eventKey,
      season: params.artifact.year,
      role,
      ...(role === "finals" ? { expectedAllianceCount: shape.divisionKeys.length } : {}),
      stage: params.stageByEvent.get(eventKey),
      eventArtifact,
      ...(request === undefined ? {} : { request }),
    });
    if (facts !== undefined) out.set(eventKey, facts);
  }
  return out;
}

/**
 * The Champ Locks fetch set at the live position: the in progress events, plus,
 * for a divisioned championship, every started key until all of its events have
 * finished (started and not in progress).
 *
 * Keep all the brackets until then. The joint lock proof reads every division's
 * bracket, also between the divisions and the finals, when the finals rows first
 * post, and after the finals end while a division still reads in progress.
 * Dropping them there takes back locks already shown.
 */
export function champLiveFetchKeys(inProgressKeys: readonly string[], startedKeys: readonly string[], dcmpEventKeys: readonly string[], finalsMayBeAbsent = false): string[] {
  const keys = new Set(inProgressKeys);
  const shape = championshipShape(dcmpEventKeys, finalsMayBeAbsent);
  if (shape.kind === "divisioned") {
    const championshipKeys = [...shape.divisionKeys, shape.finalsKey];
    const everyKeyFinished = championshipKeys.every((key) => startedKeys.includes(key) && !keys.has(key));
    if (!everyKeyFinished) for (const key of championshipKeys) if (startedKeys.includes(key)) keys.add(key);
  }
  return [...keys].sort();
}

/** The events with an open category at the stop, sorted. */
export function openEventKeys(keys: readonly string[], stageByEvent: ReadonlyMap<string, DistrictStageFinality>): string[] {
  return keys
    .filter((eventKey) => {
      const stage = stageByEvent.get(eventKey);
      return stage !== undefined && DISTRICT_CATEGORIES.some((category) => !stage[category]);
    })
    .sort();
}
