import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { DistrictArtifact, EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import { asOfIndexQueryOptions, asOfLogQueryOptions, asOfSeasonQueryOptions, asOfStartQueryOptions } from "../../lib/api/asOf.js";
import { EVENT_POLL_INTERVAL_MS, shouldPollEventArtifact } from "../../lib/liveEvent.js";
import { useAlgorithmVersion } from "../ribbon/AlgorithmSelect.js";
import { asOfCandidateEvents, asOfScheduleStopEventKey, asOfStopAnchorId, loadAsOfRewind, type AsOfFetchers, type AsOfRewindResult } from "../../../../../packages/client/locks/asOfRewind.js";
import type { DistrictTimeline } from "../../../../../packages/client/locks/districtTimeline.js";
import type { DistrictStageFinality } from "../../../../../packages/client/locks/districtLedgerRows.js";
import { DISTRICT_LEDGER_ALGORITHM_ID } from "../../../../../packages/client/locks/districtRunAssembly.js";

/**
 * The as-of state of a rewound Locks stop: fetches the season object and event
 * indexes, then whatever `loadAsOfRewind` names, until resolved. With `enabled`
 * false it fetches nothing and returns `undefined`.
 *
 * The Champ Locks tab also runs it at Now with `cutAtLatestTailOf`, to plan only
 * the unstarted championship.
 *
 * Every object goes through the query cache under its own key, so stepping
 * between stops fetches only what is new.
 */

export type AsOfRewindView =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly result: AsOfRewindResult; readonly algorithmVersion: string }
  /** A fetch failed outright (a 404 is not a failure): every candidate event is unavailable. */
  | { readonly status: "failed" };

export interface UseAsOfRewindOptions {
  /** True at a rewound stop, or for the Now championship load. */
  readonly enabled: boolean;
  /** Nothing is planned while artifacts load, since the timeline is not final. */
  readonly artifactsLoading: boolean;
  /** Events whose artifact did not load; each reads unavailable. */
  readonly unloadedEventKeys: readonly string[];
  readonly districtArtifact: DistrictArtifact;
  readonly timeline: DistrictTimeline;
  readonly positionIndex: number;
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  /** The raw `?at=` value. `<eventKey>:schedule` prices that event on its real schedule. */
  readonly at: string | undefined;
  /** Every event this tab may simulate. `roster` overrides a generated plan's roster. */
  readonly candidates: readonly { readonly eventKey: string; readonly tier: DistrictTier; readonly week: number | null; readonly roster?: readonly string[] }[];
  /** Cut at the latest season tail among these teams instead of at the stop's own row. */
  readonly cutAtLatestTailOf?: readonly string[];
}

/** Whether the plan reads the whole stop, or any event in it, as unavailable. */
export function asOfRewindHasUnavailable(result: AsOfRewindResult | undefined): boolean {
  if (result === undefined) return false;
  if (result.status === "unavailable") return true;
  return [...result.events.values()].some((outcome) => outcome.status === "unavailable");
}

/**
 * An unavailable plan is asked again while an event is live, because its as-of
 * objects are still being written. Otherwise there is no timer.
 */
export function asOfRewindRefetchInterval(data: AsOfRewindResult | undefined, eventArtifacts: ReadonlyMap<string, EventArtifact>, nowMs: number): number | false {
  if (!asOfRewindHasUnavailable(data)) return false;
  return [...eventArtifacts.values()].some((artifact) => shouldPollEventArtifact(artifact, nowMs)) ? EVENT_POLL_INTERVAL_MS : false;
}

/** Changes when an event artifact refreshes, so the stop re-plans. */
function artifactsFingerprint(eventArtifacts: ReadonlyMap<string, EventArtifact>): string {
  return [...eventArtifacts]
    .map(([eventKey, artifact]) => `${eventKey}:${artifact.generation}:${artifact.computedAt}`)
    .sort()
    .join(",");
}

/** The fingerprint's index in the query key: the one part a placeholder may differ in. */
const FINGERPRINT_KEY_INDEX = 5;

export function useAsOfRewind(options: UseAsOfRewindOptions): AsOfRewindView | undefined {
  const { enabled, artifactsLoading, districtArtifact, timeline, positionIndex, eventArtifacts, stageByEvent, candidates } = options;
  const scheduleStopEventKey = asOfScheduleStopEventKey(options.at);
  const version = useAlgorithmVersion(DISTRICT_LEDGER_ALGORITHM_ID);
  const queryClient = useQueryClient();

  const open = useMemo(() => asOfCandidateEvents({ candidates, stageByEvent }), [candidates, stageByEvent]);
  // The stop's id, never its index: a live refetch can reorder the timeline and
  // shift the index under the same stop.
  const stopId = options.at ?? timeline.positions[positionIndex]?.id ?? "";
  const anchorId = options.cutAtLatestTailOf !== undefined ? `latest-tail:${String(options.cutAtLatestTailOf.length)}` : asOfStopAnchorId(timeline, positionIndex);
  const fingerprint = useMemo(() => artifactsFingerprint(eventArtifacts), [eventArtifacts]);
  const openKeys = open.map((candidate) => candidate.eventKey).join(",");
  const unloadedKeys = [...options.unloadedEventKeys].sort().join(",");
  // So a team added to a roster override re-plans. Keep this the last key
  // segment, so FINGERPRINT_KEY_INDEX does not move.
  const rosterKeys = open
    .filter((candidate) => candidate.roster !== undefined)
    .map((candidate) => `${candidate.eventKey}:${String(candidate.roster!.length)}`)
    .join(",");
  const active = enabled && !artifactsLoading && version !== undefined;

  const queryKey = ["asOfRewind", districtArtifact.districtKey, version ?? "", stopId, anchorId, fingerprint, openKeys, scheduleStopEventKey ?? "", unloadedKeys, rosterKeys] as const;
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<AsOfRewindResult> => {
      const algorithmId = DISTRICT_LEDGER_ALGORITHM_ID;
      const v = version!;
      const season = districtArtifact.year;
      const fetchers: AsOfFetchers = {
        index: (eventKey, fetchOptions) => queryClient.fetchQuery(asOfIndexQueryOptions({ eventKey, algorithmId, version: v }, fetchOptions)),
        log: (eventKey, fetchOptions) => queryClient.fetchQuery(asOfLogQueryOptions({ eventKey, algorithmId, version: v }, fetchOptions)),
        season: (fetchOptions) => queryClient.fetchQuery(asOfSeasonQueryOptions({ season, algorithmId, version: v }, fetchOptions)),
        start: () => queryClient.fetchQuery(asOfStartQueryOptions({ season, algorithmId, version: v })),
      };
      return loadAsOfRewind(
        {
          districtArtifact,
          timeline,
          positionIndex,
          eventArtifacts,
          stageByEvent,
          candidates: open,
          scheduleStopEventKey,
          unloadedEventKeys: options.unloadedEventKeys,
          ...(options.cutAtLatestTailOf !== undefined ? { cutAtLatestTailOf: options.cutAtLatestTailOf } : {}),
        },
        fetchers
      );
    },
    enabled: active,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => asOfRewindRefetchInterval(q.state.data, eventArtifacts, Date.now()),
    // A live refetch changes the fingerprint, so keep the same stop's previous
    // plan while the new one loads and the run does not restart. A different
    // stop never borrows a plan.
    placeholderData: (previous, previousQuery) => {
      const key = previousQuery?.queryKey;
      if (previous === undefined || key === undefined) return undefined;
      const same = key.length === queryKey.length && key.every((part, n) => n === FINGERPRINT_KEY_INDEX || part === queryKey[n]);
      return same ? previous : undefined;
    },
  });

  if (!enabled) return undefined;
  if (query.isError) return { status: "failed" };
  if (!active || query.data === undefined) return { status: "loading" };
  return { status: "ready", result: query.data, algorithmVersion: version! };
}
