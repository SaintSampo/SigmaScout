import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { eventQueryOptions } from "../../lib/api/event.js";
import { districtPreSimQueryOptions } from "../../lib/api/districtLedger.js";
import { useAlgorithmVersion } from "../ribbon/AlgorithmSelect.js";
import {
  allDistrictTierEventKeys,
  distributionsFromPreSim,
  distributionsFromResult,
  type DistrictEventDistributions,
  type DistrictLedgerGaps,
  type DistrictStageFinality,
} from "../../../../../packages/client/locks/districtLedgerRows.js";
import { attachRequestFacts, divisionedDcmpBracketFacts, openEventKeys } from "../../../../../packages/client/locks/ledgerRequestFacts.js";
import { useDistrictSimulationRun, type DistrictSimulationRunState } from "./useDistrictSimulationRun.js";
import type { DistrictSimulationEventEntry } from "../../../../../packages/client/simulation/districtSimulationProtocol.js";
import type { AsOfRewindView } from "./useAsOfRewind.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import type { DistrictArtifact, EventArtifact } from "../../../../../packages/wire/pageArtifacts.js";

/**
 * The tab's lazy loading, split into two hooks so the chain stays acyclic: event
 * artifacts, then timeline, then stage, then simulation.
 *
 * At the live position a finished or unstarted district fetches no event
 * artifact and posts no Worker message.
 *
 * The algorithm is pinned to `spr`, never taken from `?algorithm=`: the ledger
 * needs ranking point distributions and OPR publishes none. The district
 * artifact itself has no algorithm, so do not add a version gate to it.
 *
 * With `asOf` (a rewound stop) every simulated event is assembled from the model
 * as it stood then; no sidecar, stored prediction or `teams[].metrics` is read.
 *
 * A sidecar is fetched only for a key in the artifact's `bakedEvents`, so a 404
 * is never control flow.
 *
 * What the lock math reads of an event does not wait for the run; see
 * `attachRequestFacts`.
 */

// Re exported so callers can import from here; a node script can import
// `districtRunAssembly.ts` with no React.
export {
  AS_OF_UNAVAILABLE_NAME,
  DISTRICT_LEDGER_ALGORITHM_ID,
  assembleAsOfDistrictEvents,
  assembleLiveDistrictEvents,
  districtRunSignature,
  type AssembleAsOfDistrictEventsParams,
  type AssembleLiveDistrictEventsParams,
  type AssembledDistrictEvents,
} from "../../../../../packages/client/locks/districtRunAssembly.js";
import {
  AS_OF_UNAVAILABLE_NAME,
  DISTRICT_LEDGER_ALGORITHM_ID,
  assembleAsOfDistrictEvents,
  assembleLiveDistrictEvents,
  type AssembledDistrictEvents,
} from "../../../../../packages/client/locks/districtRunAssembly.js";

export interface DistrictEventArtifacts {
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  readonly missingEventArtifacts: readonly string[];
  readonly isLoading: boolean;
}

export function useDistrictEventArtifacts(activeEventKeys: readonly string[]): DistrictEventArtifacts {
  const version = useAlgorithmVersion(DISTRICT_LEDGER_ALGORITHM_ID);
  const keys = useMemo(() => [...activeEventKeys].sort(), [activeEventKeys]);

  // `useQueries` keeps input order.
  const queries = useQueries({
    queries: keys.map((eventKey) => ({
      ...eventQueryOptions({ eventKey, algorithmId: DISTRICT_LEDGER_ALGORITHM_ID, version: version ?? "" }),
      enabled: version !== undefined,
    })),
  });

  const eventArtifacts = useMemo(() => {
    const map = new Map<string, EventArtifact>();
    keys.forEach((eventKey, index) => {
      const data = queries[index]?.data;
      if (data !== undefined) map.set(eventKey, data);
    });
    return map;
  }, [keys, queries]);

  return {
    eventArtifacts,
    missingEventArtifacts: keys.filter((eventKey) => !eventArtifacts.has(eventKey)),
    isLoading: queries.some((query) => query.isPending),
  };
}

export interface UseDistrictLedgerDataOptions {
  readonly artifact: DistrictArtifact;
  /** The same list `useDistrictEventArtifacts` was given. */
  readonly activeEventKeys: readonly string[];
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  /**
   * Category finality per event at this position: what has happened on the field.
   * It selects the open events and feeds the run and the bracket facts.
   */
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  /**
   * Which of TBA's numbers are final, per event. It only gates the playoff and
   * award points the run takes as known. Absent, `stageByEvent` is used.
   */
  readonly pointsFinalByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  /**
   * The first qual row still to be played, per event; `null` means quals are
   * done. Absent uses the event artifact's first unplayed row. Only parity tests
   * pass it.
   */
  readonly startMatchKeyByEvent?: ReadonlyMap<string, string | null>;
  /**
   * Keys a baked sidecar may be fetched for. Defaults to the district tier
   * events. The Champ Locks tab adds the DCMP key.
   */
  readonly allowedEventKeys?: readonly string[];
  /**
   * The point tier each event is simulated at; absent reads as `"district"`. The
   * DCMP goes through the same run as district events so position, version and
   * refusals cannot drift. The one exception is `useSimulatedDcmpBake`.
   */
  readonly tierByEvent?: ReadonlyMap<string, DistrictTier>;
  /**
   * A rewound stop's as-of state. When present, every simulated event is
   * assembled from it alone. Absent at Live.
   */
  readonly asOf?: AsOfRewindView;
  /** Rewound only: events the caller will not read, so they cost no Worker time. */
  readonly skipEventKeys?: ReadonlySet<string>;
  /**
   * A divisioned championship's finals key may be on no row yet. True only at the
   * live position while the field is proven by capacity.
   */
  readonly finalsMayBeAbsent?: boolean;
}

export interface DistrictLedgerData {
  readonly distributions: ReadonlyMap<string, DistrictEventDistributions>;
  readonly runState: DistrictSimulationRunState;
  readonly unavailableEvents: readonly { readonly eventKey: string; readonly name: string }[];
  readonly gaps: Partial<DistrictLedgerGaps>;
  readonly isLoading: boolean;
  /**
   * True while the run for the current inputs has not landed (idle, running or
   * stale). A failed run is not pending. It keeps an unstarted run from reading
   * as "nothing to run".
   */
  readonly runPending: boolean;
}

/** The events the run has produced so far. */
function landedEntries(runState: DistrictSimulationRunState, signature: string): readonly DistrictSimulationEventEntry[] {
  if (runState.status === "complete") return runState.events;
  if (runState.status === "running" && runState.events !== undefined && runState.signature === signature) return runState.events;
  return [];
}

export function useDistrictLedgerData(options: UseDistrictLedgerDataOptions): DistrictLedgerData {
  const { artifact, activeEventKeys, eventArtifacts, stageByEvent, pointsFinalByEvent, startMatchKeyByEvent, allowedEventKeys, tierByEvent, asOf } = options;
  const finalsMayBeAbsent = options.finalsMayBeAbsent === true;
  const activeKeys = useMemo(() => [...activeEventKeys].sort(), [activeEventKeys]);
  const rewound = asOf !== undefined;

  const bakedKeys = useMemo(() => {
    // A rewound stop never reads a sidecar: sidecars are priced after the stop.
    if (rewound) return [];
    const listed = artifact.bakedEvents;
    if (listed === undefined || listed.length === 0) return [];
    const allowed = new Set(allowedEventKeys ?? allDistrictTierEventKeys(artifact));
    const active = new Set(activeKeys);
    return listed.filter((eventKey) => allowed.has(eventKey) && !active.has(eventKey)).sort();
  }, [rewound, artifact, activeKeys, allowedEventKeys]);

  const preSimQueries = useQueries({
    queries: bakedKeys.map((eventKey) => districtPreSimQueryOptions({ districtKey: artifact.districtKey, eventKey })),
  });

  const skipEventKeys = options.skipEventKeys;
  const assembled = useMemo((): AssembledDistrictEvents => {
    if (asOf === undefined) return assembleLiveDistrictEvents({ artifact, activeKeys, eventArtifacts, stageByEvent, pointsFinalByEvent, startMatchKeyByEvent, tierByEvent });
    if (asOf.status === "ready") {
      return assembleAsOfDistrictEvents({
        artifact,
        result: asOf.result,
        algorithmVersion: asOf.algorithmVersion,
        eventArtifacts,
        stageByEvent,
        pointsFinalByEvent,
        tierByEvent,
        skipEventKeys,
        candidateKeys: openEventKeys(allowedEventKeys ?? allDistrictTierEventKeys(artifact), stageByEvent),
      });
    }
    const asOfUnavailable =
      asOf.status === "failed"
        ? openEventKeys(allowedEventKeys ?? allDistrictTierEventKeys(artifact), stageByEvent)
            .filter((eventKey) => skipEventKeys?.has(eventKey) !== true)
            .map((eventKey) => ({ eventKey, name: AS_OF_UNAVAILABLE_NAME }))
        : [];
    return {
      events: [],
      signature: "",
      eventsWithExcludedMatches: [],
      eventsWithFallbackFieldSize: [],
      eventsWithPartialAllianceList: [],
      eventsWithUnresolvedElimMatches: [],
      asOfUnavailable,
    };
  }, [asOf, activeKeys, eventArtifacts, stageByEvent, pointsFinalByEvent, startMatchKeyByEvent, artifact, tierByEvent, skipEventKeys, allowedEventKeys]);

  const runState = useDistrictSimulationRun(
    useMemo(() => ({ events: assembled.events, signature: assembled.signature }), [assembled])
  );

  const entries = useMemo(() => landedEntries(runState, assembled.signature), [runState, assembled.signature]);

  const distributions = useMemo(() => {
    const map = new Map<string, DistrictEventDistributions>();
    bakedKeys.forEach((eventKey, index) => {
      const data = preSimQueries[index]?.data;
      if (data === undefined || data === null) return;
      map.set(eventKey, distributionsFromPreSim(data));
    });
    const unresolved = new Set(assembled.eventsWithUnresolvedElimMatches);
    for (const entry of entries) {
      if (entry.status === "ok") map.set(entry.eventKey, distributionsFromResult(entry.result));
      else if (entry.status === "baked") map.set(entry.eventKey, distributionsFromPreSim(entry));
    }
    // Per request, not per landed run. See `attachRequestFacts`.
    attachRequestFacts(map, {
      requests: assembled.events,
      eventArtifacts,
      season: artifact.year,
      stageByEvent,
      unresolvedEventKeys: unresolved,
      fieldBackupsByEvent: assembled.fieldBackupsByEvent,
      live: !rewound,
      tierByEvent,
    });
    // Divisioned championship facts. An entry with no team record reads as no entry.
    const divisioned = divisionedDcmpBracketFacts({
      artifact,
      eventArtifacts,
      stageByEvent,
      requestByKey: new Map(
        assembled.events.map((request) => [
          request.eventKey,
          {
            ...(request.input.knownAlliances === undefined ? {} : { knownAlliances: request.input.knownAlliances }),
            ...(request.input.playedElimMatches === undefined ? {} : { playedElimMatches: request.input.playedElimMatches }),
            unresolvedMatchCount: unresolved.has(request.eventKey) ? 1 : 0,
            fieldBackups: assembled.fieldBackupsByEvent?.get(request.eventKey),
          },
        ] as const)
      ),
    });
    for (const [eventKey, dcmpBracket] of divisioned) {
      const existing = map.get(eventKey);
      map.set(eventKey, existing === undefined ? { eventKey, byTeam: new Map(), dcmpBracket } : { ...existing, dcmpBracket });
    }
    return map;
  }, [bakedKeys, preSimQueries, entries, assembled, stageByEvent, artifact, eventArtifacts, finalsMayBeAbsent, rewound, tierByEvent]);

  const unavailableEvents = useMemo(() => {
    const fromRun = runState.status !== "complete" ? [] : runState.events.flatMap((entry) => (entry.status === "unavailable" ? [{ eventKey: entry.eventKey, name: entry.name }] : []));
    return assembled.asOfUnavailable.length === 0 ? fromRun : [...assembled.asOfUnavailable, ...fromRun];
  }, [runState, assembled.asOfUnavailable]);

  const eventsWithExcludedMatches = useMemo(() => {
    const asOfExcluded = entries.flatMap((entry) => (entry.status === "ok" && entry.excludedMatchKeys !== undefined ? [entry.eventKey] : []));
    return asOfExcluded.length === 0 ? assembled.eventsWithExcludedMatches : [...assembled.eventsWithExcludedMatches, ...asOfExcluded];
  }, [entries, assembled.eventsWithExcludedMatches]);

  return {
    distributions,
    runState,
    unavailableEvents,
    gaps: {
      eventsWithExcludedMatches,
      eventsWithFallbackFieldSize: assembled.eventsWithFallbackFieldSize,
      eventsWithPartialAllianceList: assembled.eventsWithPartialAllianceList,
      eventsWithUnresolvedElimMatches: assembled.eventsWithUnresolvedElimMatches,
    },
    isLoading: preSimQueries.some((query) => query.isPending),
    runPending:
      // As-of objects still loading is not "nothing to run".
      asOf?.status === "loading" ||
      (assembled.events.length > 0 &&
        runState.status !== "error" &&
        !(runState.status === "complete" && runState.signature === assembled.signature)),
  };
}
