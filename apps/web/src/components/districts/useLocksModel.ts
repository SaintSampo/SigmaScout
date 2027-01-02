/**
 * The wiring both Locks tabs share. `useLocksModel(tier)` runs from the URL to
 * the district pass: events, stages, the rewind, the per event run, the district
 * rows, their statuses, the district chance run and its range state. The champ
 * tier reads both tiers' events and adds the facts about the championship field;
 * on the district tier those are empty or false. `useLocksView` is the shared
 * tail: counts, search, order and folding.
 *
 * Runs go in a fixed order (per event, district chance, then whatever the tab
 * adds), and each memo reads only what is already resolved.
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useIsMobile } from "@/lib/breakpoints";
import type { DistrictArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import { asOfScheduleStopEventKey } from "../../../../../packages/client/locks/asOfRewind.js";
import { champFieldProofAtNow, dcmpEventKeysFor } from "../../../../../packages/client/locks/champLedgerRows.js";
import { buildAdvancementChanceRun } from "../../../../../packages/client/locks/districtLedgerChances.js";
import type { DistrictLedgerShownState } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import { buildDistrictLedgerRows, deriveStageFromState, liveStageByEvent, tierEvents, type DistrictStageFinality } from "../../../../../packages/client/locks/districtLedgerRows.js";
import { computeDistrictLedgerStatuses } from "../../../../../packages/client/locks/districtLedgerStatus.js";
import { districtMilestoneEvents } from "../../../../../packages/client/locks/districtMilestones.js";
import {
  DISTRICT_TIMELINE_NOW_ID,
  buildDistrictTimeline,
  districtStageAtPosition,
  eventStartedAtPosition,
  resolveDistrictTimelinePosition,
  timelineEventsOf,
} from "../../../../../packages/client/locks/districtTimeline.js";
import { districtRangeState } from "../../../../../packages/client/locks/ledgerRangeState.js";
import { champLiveFetchKeys } from "../../../../../packages/client/locks/ledgerRequestFacts.js";
import { predictedCutoff, type LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";
import type { DistrictLedgerNavigate } from "./LedgerParts.js";
import { ledgerRunProgress } from "./ledgerRunProgress.js";
import { countTeams, cutoffZoneOf, openGroupNote, teamGroupOf, useTeamLayout, type TeamFilter } from "./LocksChrome.js";
import type { LocksTabLockedReport, LocksTier } from "./locksTabCounts.js";
import { useAsOfRewind } from "./useAsOfRewind.js";
import { useDistrictAdvancementChance } from "./useDistrictAdvancementChance.js";
import { useDistrictEventArtifacts, useDistrictLedgerData } from "./useDistrictLedgerData.js";

const TIERS = { district: ["district"], champ: ["district", "dcmp"] } as const;

/** The district tier reads no championship. */
const NO_EVENT_KEYS: readonly string[] = [];

export function useLocksModel(tier: LocksTier, artifact: DistrictArtifact) {
  // `strict: false` with a local cast, since this control does not own the route's search type.
  const search = useSearch({ strict: false }) as { at?: string; drawerTeam?: number; drawerCell?: string };
  const navigate = useNavigate() as unknown as DistrictLedgerNavigate;

  const isMobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TeamFilter>("all");

  const tiers = TIERS[tier];

  /** Every event the tab reads, in first seen order. */
  const events = useMemo(() => {
    const byKey = new Map<string, { eventKey: string; eventName: string; week: number | null; tier: (typeof tiers)[number] }>();
    for (const eventTier of tiers) {
      for (const team of artifact.teams) {
        for (const entry of tierEvents(team, eventTier)) {
          if (!byKey.has(entry.eventKey)) byKey.set(entry.eventKey, { eventKey: entry.eventKey, eventName: entry.eventName, week: entry.week, tier: eventTier });
        }
      }
    }
    return [...byKey.values()];
  }, [artifact, tiers]);
  const dcmpEventKeys = useMemo(() => (tier === "champ" ? dcmpEventKeysFor(artifact) : NO_EVENT_KEYS), [artifact, tier]);
  // The data hook credits a secured playoff minimum only to an event whose tier it is given.
  const tierByEvent = useMemo(() => new Map(events.map((event) => [event.eventKey, event.tier] as const)), [events]);
  const allowedEventKeys = useMemo(() => events.map((event) => event.eventKey).sort(), [events]);

  /** Stage at Now from the artifact's `state` blocks, and which events have started or are in progress. */
  const now = useMemo(() => {
    const stageByEvent = new Map<string, DistrictStageFinality>();
    const inProgress = new Set<string>();
    const started = new Set<string>();
    for (const eventTier of tiers) {
      for (const team of artifact.teams) {
        for (const entry of tierEvents(team, eventTier)) {
          const stage = deriveStageFromState(entry.state);
          if (!stageByEvent.has(entry.eventKey)) stageByEvent.set(entry.eventKey, stage.final);
          if (stage.started) started.add(entry.eventKey);
          if (stage.started && !stage.finished) inProgress.add(entry.eventKey);
        }
      }
    }
    return { stageByEvent, inProgressKeys: [...inProgress].sort(), startedKeys: [...started].sort() };
  }, [artifact, tiers]);
  const { startedKeys, inProgressKeys } = now;

  // A veteran's Rookie All Star row is omitted from the Awards drawer. No `awardProfile` means no entry.
  const isRookieByTeam = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const team of artifact.teams) {
      if (team.awardProfile !== undefined) map.set(team.teamKey, team.awardProfile.rookie);
    }
    return map;
  }, [artifact]);

  /** Championships started at the live position. */
  const startedDcmpKeysNow = useMemo(() => new Set(dcmpEventKeys.filter((key) => startedKeys.includes(key))), [dcmpEventKeys, startedKeys]);

  // A division or second championship TBA has not posted yet is invisible, so
  // every reader of the field takes `fieldProven`. The year is the clock's, so
  // a tab left open over 1 January keeps the season over line off until reload.
  const fieldProofNow = useMemo(
    () => (tier === "champ" ? champFieldProofAtNow(artifact, startedDcmpKeysNow, new Date().getUTCFullYear()) : undefined),
    [tier, artifact, startedDcmpKeysNow]
  );

  // Chosen from the raw search param, not the resolved position, so artifacts,
  // timeline and stage do not form a cycle. A rewind needs every started
  // event's schedule; at Now only the events in progress are fetched.
  const rewinding = search.at !== undefined && search.at !== DISTRICT_TIMELINE_NOW_ID;
  // TBA writes the first finals row only when the finals pay. If the field is
  // proven by capacity, the shape may be read without that key. Live only.
  const finalsMayBeAbsentNow = fieldProofNow?.completeBy === "capacity";
  // At Live a divisioned championship's keys stay fetched until every event has
  // finished, for the joint proof.
  const liveFetchKeys = useMemo(
    () => (tier === "champ" ? champLiveFetchKeys(inProgressKeys, startedKeys, dcmpEventKeys, finalsMayBeAbsentNow) : inProgressKeys),
    [tier, inProgressKeys, startedKeys, dcmpEventKeys, finalsMayBeAbsentNow]
  );
  const activeEventKeys = rewinding ? startedKeys : liveFetchKeys;
  const artifacts = useDistrictEventArtifacts(activeEventKeys);

  const milestoneEvents = useMemo(() => districtMilestoneEvents(artifact, tiers), [artifact, tiers]);
  const timeline = useMemo(
    () => buildDistrictTimeline({ events: timelineEventsOf(events, milestoneEvents), eventArtifacts: artifacts.eventArtifacts }),
    [events, milestoneEvents, artifacts.eventArtifacts]
  );
  const positionIndex = resolveDistrictTimelinePosition(timeline, search.at);
  const atNow = positionIndex >= timeline.nowIndex;
  // False only at Now, while something has started and the field is not proven.
  const fieldProven = !atNow || fieldProofNow?.unprovenAfterStart !== true;
  // Never at a rewound stop: the season's final rows always have the parent key.
  const finalsMayBeAbsent = atNow && finalsMayBeAbsentNow;

  const stageByEvent = useMemo(() => districtStageAtPosition(timeline, positionIndex, now.stageByEvent), [timeline, positionIndex, now.stageByEvent]);

  /**
   * Two readings. `stageByEvent` is what has happened on the field: it feeds the
   * rewind, the run and the award draws. `finalByEvent` is which categories'
   * numbers are final: it feeds the rows, the lock math and the points the run
   * may take as known.
   */
  const nowFinalByEvent = useMemo(() => liveStageByEvent(artifact, tiers), [artifact, tiers]);
  const finalByEvent = useMemo(() => districtStageAtPosition(timeline, positionIndex, nowFinalByEvent), [timeline, positionIndex, nowFinalByEvent]);

  /** The roster the first championship is planned over. */
  const allDistrictTeamKeys = useMemo(() => artifact.teams.map((team) => team.teamKey).sort(), [artifact]);

  /**
   * A rewound stop simulates from the model as it stood then, never from a
   * stored prediction. Enabled from the raw `?at=` while loading, so no Live run
   * starts in between. An unknown id reads as Live. The first championship
   * carries every district team as its roster, so one load resolves each at the
   * cut. Only a generated plan reads the override.
   */
  const candidates = useMemo(
    () =>
      events.map((event) => ({
        eventKey: event.eventKey,
        tier: event.tier,
        week: event.week,
        ...(event.eventKey === dcmpEventKeys[0] ? { roster: allDistrictTeamKeys } : {}),
      })),
    [events, dcmpEventKeys, allDistrictTeamKeys]
  );
  const asOf = useAsOfRewind({
    enabled: rewinding && (artifacts.isLoading || !atNow),
    artifactsLoading: artifacts.isLoading,
    unloadedEventKeys: artifacts.missingEventArtifacts,
    districtArtifact: artifact,
    timeline,
    positionIndex,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    at: search.at,
    candidates,
  });

  /**
   * Championships whose field is a fact at the position (2026 California has
   * two). Rewound, read the rail, since a finished event's state says "started"
   * at every earlier position. A championship's own Schedule stop counts: its
   * schedule is posted, so the field is known.
   */
  const scheduleStopEventKey = asOfScheduleStopEventKey(search.at);
  const startedDcmpEventKeys = useMemo(
    () =>
      atNow
        ? startedDcmpKeysNow
        : new Set(dcmpEventKeys.filter((key) => eventStartedAtPosition(timeline, positionIndex, key) || key === scheduleStopEventKey)),
    [dcmpEventKeys, atNow, startedDcmpKeysNow, timeline, positionIndex, scheduleStopEventKey]
  );

  // An unstarted championship stays out of the main run and is baked separately,
  // so the main run's signature does not move when the field lands. The Live
  // assembly never reads this.
  const skipEventKeys = useMemo(() => {
    if (atNow) return undefined;
    const notStarted = dcmpEventKeys.filter((key) => !startedDcmpEventKeys.has(key));
    return notStarted.length === 0 ? undefined : new Set(notStarted);
  }, [atNow, startedDcmpEventKeys, dcmpEventKeys]);

  // The drawer lives in the URL. An unknown team or cell id reads as closed.
  function toggleCell(teamNumber: number, cellId: string): void {
    void navigate({
      search: (prev) => {
        const alreadyOpen = prev.drawerTeam === teamNumber && prev.drawerCell === cellId;
        return alreadyOpen ? { ...prev, drawerTeam: undefined, drawerCell: undefined } : { ...prev, drawerTeam: teamNumber, drawerCell: cellId };
      },
      resetScroll: false,
    });
  }

  function changeAt(id: string): void {
    // `replace`: stepping through milestones should not fill the history.
    void navigate({ search: (prev) => ({ ...prev, at: id === DISTRICT_TIMELINE_NOW_ID ? undefined : id }), replace: true, resetScroll: false });
  }

  const data = useDistrictLedgerData({
    artifact,
    activeEventKeys,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    pointsFinalByEvent: finalByEvent,
    allowedEventKeys,
    tierByEvent,
    asOf,
    skipEventKeys,
    finalsMayBeAbsent,
  });

  const runProgress = ledgerRunProgress({ artifactsLoading: artifacts.isLoading, runPending: data.runPending, runState: data.runState });

  // The one pending condition. The cells, the tier passes and the Status column
  // all read it, so they cannot disagree.
  const distributionsPending = artifacts.isLoading || data.isLoading || data.runPending;

  const passOptions = useMemo(
    () => ({
      artifact,
      distributions: data.distributions,
      // Rewound, rows read the number and the field stage separately. At Now the builder derives both.
      stageByEvent: atNow ? undefined : finalByEvent,
      fieldStageByEvent: atNow ? undefined : stageByEvent,
      unavailableEvents: data.unavailableEvents,
      gaps: { ...data.gaps, missingEventArtifacts: artifacts.missingEventArtifacts },
      distributionsPending,
    }),
    [artifact, data.distributions, atNow, stageByEvent, finalByEvent, data.unavailableEvents, data.gaps, artifacts.missingEventArtifacts, distributionsPending]
  );

  // The district pass. It is the District Locks table, and the field chance on Champ Locks.
  const districtRows = useMemo(() => buildDistrictLedgerRows({ ...passOptions, tier: "district" }), [passOptions]);
  const districtStatuses = useMemo(() => computeDistrictLedgerStatuses({ artifact, teams: districtRows.teams }), [artifact, districtRows.teams]);

  // A `null` run signature suppresses the chance run while the per event run is
  // in flight. "idle" is not in flight (nothing to simulate), so it passes "".
  const positionId = timeline.positions[positionIndex]?.id ?? DISTRICT_TIMELINE_NOW_ID;
  // While a rewound stop loads, the idle run is in flight, not "nothing to simulate".
  const runSignature =
    asOf?.status === "loading" ? null : data.runState.status === "complete" ? data.runState.signature : data.runState.status === "idle" ? "" : null;

  const districtChanceRun = useMemo(
    () =>
      buildAdvancementChanceRun({
        artifact,
        teams: districtRows.teams,
        statuses: districtStatuses,
        runSignature,
        positionId,
        // The same map the rows were built from, so every event is drawn jointly.
        distributions: data.distributions,
      }),
    [artifact, districtRows.teams, districtStatuses, runSignature, positionId, data.distributions]
  );
  const districtChanceState = useDistrictAdvancementChance(districtChanceRun);
  /** A result for a stale signature is still pending. */
  const districtRunCurrent = districtChanceState.status === "complete" && districtChanceState.signature === districtChanceRun?.signature;

  // The midpoint rule's reading. It prints only where nothing is predicted (final,
  // absent, capacity unknown) or in the excluded team fallback. Its kind tells
  // the range state whether there is a prediction to make.
  const districtBoundary = useMemo(
    () =>
      predictedCutoff({
        teams: districtRows.teams,
        capacity: artifact.dcmpSlots,
        qualifiers: { awardQualified: new Set(districtStatuses.awardQualified), prequalified: new Set(districtStatuses.prequalified) },
        reservedSlots: districtStatuses.reservedSlots,
      }),
    [districtRows.teams, artifact.dcmpSlots, districtStatuses]
  );

  /**
   * Read by the district chips, counts, stat line and every dashed rule. While
   * the boundary rule would predict:
   * 1. The chance run left no team out: the median of the simulated cutoff, with
   *    its 10 to 90 range.
   * 2. It left a team out: the cutoff would be over a smaller field, so the
   *    midpoint stands with no range, and other teams still get chances.
   * 3. Otherwise no figure (pending, or No call with its reason). Never print a
   *    cutoff from fallback projections.
   */
  const districtRange = useMemo(
    () =>
      districtRangeState({
        boundaryKind: districtBoundary.kind,
        // Not the bare `runSignature`: before the run starts and while data loads
        // it looks like "nothing to run" and would flash No call.
        perEventRunSignature: distributionsPending ? null : (runSignature ?? ""),
        perEventRunFailed: data.runState.status === "error",
        run: {
          built: districtChanceRun !== undefined,
          status: districtChanceState.status,
          current: districtRunCurrent,
          excludedTeams: districtChanceRun?.excludedTeams ?? [],
          ...(districtChanceState.status === "complete" && districtChanceState.cutoffByRun !== undefined ? { cutoffByRun: districtChanceState.cutoffByRun } : {}),
          ...(districtChanceState.status === "complete" ? { draws: districtChanceState.draws } : {}),
        },
      }),
    [districtBoundary.kind, distributionsPending, data.runState.status, runSignature, districtChanceRun, districtChanceState, districtRunCurrent]
  );

  return {
    search,
    isMobile,
    query,
    setQuery,
    filter,
    setFilter,
    events,
    dcmpEventKeys,
    isRookieByTeam,
    startedDcmpKeysNow,
    artifacts,
    milestoneEvents,
    timeline,
    positionIndex,
    positionId,
    atNow,
    fieldProven,
    finalsMayBeAbsent,
    stageByEvent,
    allDistrictTeamKeys,
    candidates,
    asOf,
    startedDcmpEventKeys,
    toggleCell,
    changeAt,
    data,
    runProgress,
    distributionsPending,
    passOptions,
    runSignature,
    districtRows,
    districtStatuses,
    districtChanceRun,
    districtChanceState,
    districtRunCurrent,
    districtBoundary,
    districtRange,
  };
}

export type LocksModel = ReturnType<typeof useLocksModel>;

/**
 * The tail both tabs share: the counts, the search box, the order and folding,
 * and the Locked count the tab strip prints. `teams` is every team the tab
 * lists; the counts describe all of them and ignore the search box.
 */
export function useLocksView<T extends { readonly teamKey: string; readonly teamNumber: number; readonly projection: number; readonly position: number; readonly hasOpenCategory: boolean }>(
  model: Pick<LocksModel, "query" | "filter">,
  options: {
    teams: readonly T[];
    statusOf: (teamKey: string) => DistrictLedgerShownState | undefined;
    /** One cutoff, for the stat line and every dashed rule. It describes the whole district, not the filtered view. */
    cutoff: LedgerCutoffView;
    districtKey: string;
    locked: number;
    onLockedCount: ((report: LocksTabLockedReport) => void) | undefined;
  }
) {
  const { teams, statusOf, cutoff, districtKey, locked, onLockedCount } = options;
  useEffect(() => {
    onLockedCount?.({ districtKey, locked });
  }, [onLockedCount, districtKey, locked]);

  const counts = useMemo(() => countTeams(teams.map((team) => ({ group: teamGroupOf(statusOf(team.teamKey)) }))), [teams, statusOf]);
  const openNote = useMemo(() => openGroupNote(teams.map((team) => ({ group: teamGroupOf(statusOf(team.teamKey)), hasOpenCategory: team.hasOpenCategory, projection: team.projection }))), [teams, statusOf]);
  const visibleTeams = useMemo(() => {
    const trimmed = model.query.trim();
    return trimmed.length === 0 ? teams : teams.filter((team) => String(team.teamNumber).startsWith(trimmed));
  }, [teams, model.query]);
  // Grouped once, for the order and folding both widths share.
  const placed = useMemo(
    () => visibleTeams.map((team) => ({ team, teamKey: team.teamKey, group: teamGroupOf(statusOf(team.teamKey)), median: team.projection, position: team.position })),
    [visibleTeams, statusOf]
  );
  const zone = useMemo(() => cutoffZoneOf(cutoff), [cutoff]);
  const layout = useTeamLayout(placed, zone, model.filter);
  // Whether a blue number is listed, so the key that explains it shows only then.
  const showsGuess = useMemo(() => placed.some((entry) => (model.filter === "all" || entry.group === model.filter) && entry.team.hasOpenCategory), [placed, model.filter]);
  return { counts, openNote, visibleTeams, placed, zone, layout, showsGuess };
}
