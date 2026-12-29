/**
 * The district's interleaved timeline: every event's qualification matches in
 * `sortTime` order, plus stage steps (quals done, alliance selection, playoff
 * rounds, playoffs, awards), and the stage of each event at any position. Pure.
 *
 * - Order is `sortTime`, then event key, then match key, so step ids are stable.
 * - A position is a step that has happened: a category is final at S when its
 *   stage step is at or before S.
 * - Step ids depend on the data; an unknown id resolves to now.
 * - Round steps exist only for a loaded eight alliance bracket, once the round
 *   has a played row. Playoff rows never become `match` steps.
 */
import { BRACKET_REGISTERED_SEASONS, BRACKET_ROUNDS, bracketRoundOfSet, bracketSetIdFor } from "../../../../../packages/core/districts/bracket.js";
import { sortTimeToEpochMs } from "../../lib/liveEvent.js";
import { buildQualRows } from "../../lib/simulationInputs.js";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import { DISTRICT_CATEGORIES, type DistrictCategory, type DistrictStageFinality } from "./districtLedgerRows.js";

/** Step kinds in order within one event; the ordinal breaks ties. */
export const DISTRICT_STEP_KINDS = ["match", "qualsDone", "alliance", "round", "playoffs", "awards"] as const;

export type DistrictStepKind = (typeof DISTRICT_STEP_KINDS)[number];

/** Which category each stage step decides. Match and round steps decide nothing. */
const CATEGORY_BY_STEP_KIND: Partial<Record<DistrictStepKind, DistrictCategory>> = {
  qualsDone: "qual",
  alliance: "alliance",
  playoffs: "elim",
  awards: "award",
};

/** The position before anything has happened. */
export const DISTRICT_TIMELINE_SEASON_START_ID = "season-start";

/** The live position, read from the artifact's `state` blocks. */
export const DISTRICT_TIMELINE_NOW_ID = "now";

export interface DistrictTimelineStep {
  readonly kind: DistrictStepKind;
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly matchKey: string | undefined;
  /** The event's tier, for the same week tie break in `compareSteps`. */
  readonly tier?: DistrictTier;
  /** Playoff round 1 to 5, on round steps only. */
  readonly round?: number;
  /** Epoch milliseconds, or `null` when no row carries a time. */
  readonly sortMs: number | null;
  /**
   * The row this step's instant comes from, where a rewound view cuts the as-of
   * state (`cutAtPosition`). `undefined` with no artifact, or for a stage step
   * whose playoffs are unplayed.
   */
  readonly anchor: DistrictTimelineAnchor | undefined;
}

/** A step's anchor row. */
export interface DistrictTimelineAnchor {
  readonly matchKey: string;
  readonly played: boolean;
}

/** One position: `positions[0]` is season start, the last is now, the rest are steps. */
export interface DistrictTimelinePosition {
  /** A stable id from the event key and match key or stage name. */
  readonly id: string;
  readonly label: string;
  readonly week: number | null;
  /** `undefined` for the two reserved positions. */
  readonly step: DistrictTimelineStep | undefined;
}

export interface DistrictTimelineGaps {
  /** Events with no loaded artifact: stage steps only. */
  readonly eventsWithoutArtifact: readonly string[];
  /** Events with qualification rows lacking `sortTime`. */
  readonly eventsWithUntimedRows: readonly string[];
}

export interface DistrictTimeline {
  readonly positions: readonly DistrictTimelinePosition[];
  readonly nowIndex: number;
  readonly gaps: DistrictTimelineGaps;
  /**
   * Per event with a loaded eight alliance artifact: how many leading rounds
   * have every set decided. A tie decides nothing; its replay does.
   */
  readonly playoffRoundsDecided: ReadonlyMap<string, number>;
  /**
   * Per event, the earliest timed playoff row. TBA records no time for alliance
   * selection, so this is the first proof it happened.
   */
  readonly firstPlayoffMs: ReadonlyMap<string, number>;
}

export interface BuildDistrictTimelineOptions {
  /**
   * District tier events in any order. `playoffsDone: false` with no played
   * playoff row puts Playoffs and Awards after every timed step.
   */
  readonly events: readonly {
    readonly eventKey: string;
    readonly eventName: string;
    readonly week: number | null;
    readonly playoffsDone?: boolean;
    /**
     * The event's tier, where the rail spans both. See `compareSteps`.
     */
    readonly tier?: DistrictTier;
  }[];
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
}

/** Fills each event's `playoffsDone` from the caller's state facts. */
export function timelineEventsOf<T extends { readonly eventKey: string }>(
  events: readonly T[],
  states: readonly { readonly eventKey: string; readonly state: { readonly playoffsDone: boolean } | undefined }[]
): (T & { readonly playoffsDone?: boolean })[] {
  const byKey = new Map(states.map((entry) => [entry.eventKey, entry.state] as const));
  return events.map((event) => {
    const state = byKey.get(event.eventKey);
    return state === undefined ? event : { ...event, playoffsDone: state.playoffsDone };
  });
}

/** The instant of a Playoffs or Awards step still ahead: after every timed step. */
const PLAYOFFS_AHEAD_MS = Number.POSITIVE_INFINITY;

function stepOrdinal(kind: DistrictStepKind): number {
  return DISTRICT_STEP_KINDS.indexOf(kind);
}

/** The id of a round step and its Locks milestone. The one spelling of it. */
export function districtRoundMilestoneId(eventKey: string, round: number): string {
  return `${eventKey}:round:${String(round)}`;
}

function stepId(step: DistrictTimelineStep): string {
  if (step.kind === "match") return `${step.eventKey}:m:${step.matchKey ?? ""}`;
  if (step.kind === "round") return districtRoundMilestoneId(step.eventKey, step.round ?? 0);
  return `${step.eventKey}:${step.kind}`;
}

function stepLabel(step: DistrictTimelineStep): string {
  if (step.kind === "match") return `${step.eventName} ${step.matchKey ?? ""}`;
  if (step.kind === "qualsDone") return `${step.eventName} quals done`;
  if (step.kind === "alliance") return `${step.eventName} alliance selection`;
  if (step.kind === "round") return `${step.eventName} round ${String(step.round ?? 0)}`;
  if (step.kind === "playoffs") return `${step.eventName} playoffs`;
  return `${step.eventName} awards`;
}

/** A null week sorts last. */
function compareWeeks(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/**
 * The week decides first when either side is untimed (usually an artifact not
 * yet loaded), so a missing time never reorders the season. Within a week,
 * district sorts before DCMP, then untimed after timed.
 */
/** District before dcmp when both tiers are known and differ, else zero. */
function compareTiers(a: DistrictTier | undefined, b: DistrictTier | undefined): number {
  if (a === undefined || b === undefined || a === b) return 0;
  return a === "district" ? -1 : 1;
}

function compareSteps(a: DistrictTimelineStep, b: DistrictTimelineStep): number {
  const aTimed = a.sortMs !== null;
  const bTimed = b.sortMs !== null;

  if (aTimed && bTimed) {
    if (a.sortMs !== b.sortMs) return a.sortMs! - b.sortMs!;
  } else {
    const weekDelta = compareWeeks(a.week, b.week);
    if (weekDelta !== 0) return weekDelta;
    const tierDelta = compareTiers(a.tier, b.tier);
    if (tierDelta !== 0) return tierDelta;
    if (aTimed !== bTimed) return aTimed ? -1 : 1;
  }

  const weekDelta = compareWeeks(a.week, b.week);
  if (weekDelta !== 0) return weekDelta;
  if (a.eventKey !== b.eventKey) return a.eventKey < b.eventKey ? -1 : 1;
  const ordinalDelta = stepOrdinal(a.kind) - stepOrdinal(b.kind);
  if (ordinalDelta !== 0) return ordinalDelta;
  // Two rounds at one instant keep round order.
  const roundDelta = (a.round ?? 0) - (b.round ?? 0);
  if (roundDelta !== 0) return roundDelta;
  const aMatch = a.matchKey ?? "";
  const bMatch = b.matchKey ?? "";
  return aMatch < bMatch ? -1 : aMatch > bMatch ? 1 : 0;
}

export function buildDistrictTimeline(options: BuildDistrictTimelineOptions): DistrictTimeline {
  const { events, eventArtifacts } = options;
  const steps: DistrictTimelineStep[] = [];
  const eventsWithoutArtifact: string[] = [];
  const eventsWithUntimedRows: string[] = [];
  const playoffRoundsDecided = new Map<string, number>();
  const firstPlayoffMs = new Map<string, number>();

  for (const event of events) {
    const artifact = eventArtifacts.get(event.eventKey);
    let lastQualMs: number | null = null;
    let lastQual: DistrictTimelineAnchor | undefined;
    let playoffMs: number | null = null;
    let playoffAnchor: DistrictTimelineAnchor | undefined;
    let earliestPlayoffMs: number | null = null;
    if (artifact === undefined) {
      // Still add its stage steps, so the timeline spans the whole season.
      eventsWithoutArtifact.push(event.eventKey);
    } else {
      const rows = buildQualRows(artifact);
      let sawUntimed = false;
      for (const row of rows) {
        const sortMs = row.sortTime === undefined ? null : sortTimeToEpochMs(row.sortTime);
        if (sortMs === null) sawUntimed = true;
        // `>=`: of two rows at one instant, the later one in row order anchors.
        else if (lastQualMs === null || sortMs >= lastQualMs) {
          lastQualMs = sortMs;
          lastQual = { matchKey: row.matchKey, played: row.played };
        }
        steps.push({
          kind: "match",
          eventKey: event.eventKey,
          eventName: event.eventName,
          week: event.week,
          matchKey: row.matchKey,
          sortMs,
          anchor: { matchKey: row.matchKey, played: row.played },
          ...(event.tier === undefined ? {} : { tier: event.tier }),
        });
      }
      if (sawUntimed) eventsWithUntimedRows.push(event.eventKey);
      // The last played playoff row. Every `matches[]` row is played; a row
      // with no published time cannot place a step and is skipped.
      for (const match of artifact.matches) {
        if (match.compLevel === "qm" || match.sortTime === undefined) continue;
        const sortMs = sortTimeToEpochMs(match.sortTime);
        if (playoffMs === null || sortMs >= playoffMs) {
          playoffMs = sortMs;
          playoffAnchor = { matchKey: match.matchKey, played: true };
        }
        if (earliestPlayoffMs === null || sortMs < earliestPlayoffMs) earliestPlayoffMs = sortMs;
      }
      if (earliestPlayoffMs !== null) firstPlayoffMs.set(event.eventKey, earliestPlayoffMs);
      // Round steps only for the eight alliance bracket: divisioned DCMP parents
      // and seasons before 2023 ran different brackets.
      if (artifact.alliances?.length === 8 && BRACKET_REGISTERED_SEASONS.includes(artifact.season)) {
        const lastByRound = new Map<number, { sortMs: number; matchKey: string }>();
        const decidedSets = new Set<string>();
        for (const match of artifact.matches) {
          const setId = bracketSetIdFor(match.compLevel, match.setNumber);
          if (setId === undefined) continue;
          const round = bracketRoundOfSet(setId);
          if (round === undefined) continue;
          // A tie decides nothing; its replay, a later row of the same set, does.
          if (match.actualWinner === "red" || match.actualWinner === "blue") decidedSets.add(setId);
          if (match.sortTime === undefined) continue;
          const sortMs = sortTimeToEpochMs(match.sortTime);
          const prior = lastByRound.get(round);
          // `>=`: the same tie rule as the Playoffs anchor above.
          if (prior === undefined || sortMs >= prior.sortMs) lastByRound.set(round, { sortMs, matchKey: match.matchKey });
        }
        for (const [round, last] of lastByRound) {
          steps.push({
            kind: "round",
            eventKey: event.eventKey,
            eventName: event.eventName,
            week: event.week,
            matchKey: undefined,
            round,
            sortMs: last.sortMs,
            anchor: { matchKey: last.matchKey, played: true },
            ...(event.tier === undefined ? {} : { tier: event.tier }),
          });
        }
        let decidedRounds = 0;
        for (const setIds of BRACKET_ROUNDS) {
          if (!setIds.every((setId) => decidedSets.has(setId))) break;
          decidedRounds++;
        }
        playoffRoundsDecided.set(event.eventKey, decidedRounds);
      }
    }
    // Where the stage steps sit. Quals done and Alliance selection take the last
    // qualification instant. Playoffs and Awards take the last played playoff
    // row, because a stop is a cut in the as-of state: otherwise another event's
    // later matches would count as remaining after this event's playoff points
    // were final. With playoffs still ahead both go after every timed step; with
    // no playoff row and no such state they fall back to the last qualification.
    const playoffsAhead = artifact !== undefined && playoffMs === null && event.playoffsDone === false;
    const late: { sortMs: number | null; anchor: DistrictTimelineAnchor | undefined } =
      playoffMs !== null
        ? { sortMs: playoffMs, anchor: playoffAnchor }
        : playoffsAhead
          ? { sortMs: PLAYOFFS_AHEAD_MS, anchor: undefined }
          : { sortMs: lastQualMs, anchor: lastQual };
    for (const kind of ["qualsDone", "alliance", "playoffs", "awards"] as const) {
      const placement = kind === "qualsDone" || kind === "alliance" ? { sortMs: lastQualMs, anchor: lastQual } : late;
      steps.push({
        kind,
        eventKey: event.eventKey,
        eventName: event.eventName,
        week: event.week,
        matchKey: undefined,
        sortMs: placement.sortMs,
        anchor: placement.anchor,
        ...(event.tier === undefined ? {} : { tier: event.tier }),
      });
    }
  }

  steps.sort(compareSteps);

  const positions: DistrictTimelinePosition[] = [
    { id: DISTRICT_TIMELINE_SEASON_START_ID, label: "Season start", week: null, step: undefined },
    ...steps.map((step) => ({ id: stepId(step), label: stepLabel(step), week: step.week, step })),
    { id: DISTRICT_TIMELINE_NOW_ID, label: "Now", week: null, step: undefined },
  ];
  const nowIndex = positions.length - 1;

  return {
    positions,
    nowIndex,
    gaps: { eventsWithoutArtifact: [...eventsWithoutArtifact].sort(), eventsWithUntimedRows: [...eventsWithUntimedRows].sort() },
    playoffRoundsDecided,
    firstPlayoffMs,
  };
}

/** The suffix of the Schedule milestone's alias id. No step id ends in it, so the alias can never shadow a real step. */
const SCHEDULE_ALIAS_SUFFIX = ":schedule";

/** The `?at=` id of an event's Schedule stop: an alias, not a step id (`resolveDistrictTimelinePosition`). */
export function districtScheduleMilestoneId(eventKey: string): string {
  return `${eventKey}${SCHEDULE_ALIAS_SUFFIX}`;
}

/**
 * An id to a position index. An exact id wins. `<eventKey>:schedule` resolves to
 * just before that event's first match step; storing that other step's id would
 * reopen a shared link as a different event. Anything else resolves to now,
 * never to a neighbor.
 */
export function resolveDistrictTimelinePosition(timeline: DistrictTimeline, id: string | undefined): number {
  if (id === undefined) return timeline.nowIndex;
  const index = timeline.positions.findIndex((position) => position.id === id);
  if (index !== -1) return index;
  if (id.endsWith(SCHEDULE_ALIAS_SUFFIX)) {
    const eventKey = id.slice(0, -SCHEDULE_ALIAS_SUFFIX.length);
    const firstMatch = timeline.positions.findIndex((position) => position.step?.kind === "match" && position.step.eventKey === eventKey);
    if (firstMatch !== -1) return firstMatch - 1;
  }
  return timeline.nowIndex;
}

/** Each event's category finality at a position. At now it is `nowStageByEvent` unchanged. */
export function districtStageAtPosition(
  timeline: DistrictTimeline,
  positionIndex: number,
  nowStageByEvent: ReadonlyMap<string, DistrictStageFinality>
): Map<string, DistrictStageFinality> {
  if (positionIndex >= timeline.nowIndex) return new Map(nowStageByEvent);

  const final = new Map<string, Record<DistrictCategory, boolean>>();
  for (const eventKey of nowStageByEvent.keys()) {
    final.set(eventKey, { qual: false, alliance: false, elim: false, award: false });
  }
  for (let i = 1; i <= positionIndex; i++) {
    const step = timeline.positions[i]?.step;
    if (step === undefined) continue;
    const category = CATEGORY_BY_STEP_KIND[step.kind];
    if (category === undefined) continue;
    let record = final.get(step.eventKey);
    if (record === undefined) {
      record = { qual: false, alliance: false, elim: false, award: false };
      final.set(step.eventKey, record);
    }
    record[category] = true;
  }
  // Alliance selection counts as done at another event's stop only if this event
  // has a playoff row at or before the stop. TBA records no selection time, so
  // otherwise the run would read alliances that were still in the future. The
  // test is "at or before the stop", so a world truncated there reads the same
  // (`scripts/asOfRewindWeb.test.ts`). Not applied to the event's own stops, to
  // events whose Playoffs are already placed, or to stops with no instant.
  const stop = timeline.positions[positionIndex]?.step;
  if (stop !== undefined && stop.sortMs !== null) {
    for (const [eventKey, record] of final) {
      if (!record.alliance || record.elim || stop.eventKey === eventKey) continue;
      const firstPlayoff = timeline.firstPlayoffMs.get(eventKey);
      if (firstPlayoff === undefined || firstPlayoff > stop.sortMs) record.alliance = false;
    }
  }
  // A category open at now is never final at an earlier stop: the last played
  // playoff row does not close a bracket in progress or unposted awards.
  const out = new Map<string, DistrictStageFinality>();
  for (const [eventKey, record] of final) {
    const now = nowStageByEvent.get(eventKey);
    if (now !== undefined) for (const category of DISTRICT_CATEGORIES) record[category] = record[category] && now[category];
    out.set(eventKey, { ...record });
  }
  return out;
}

/**
 * The as-of cut a position names: the season start, or the step's anchor row
 * (`asOfRewind.ts` reads its `[t, i]`). `stage` cuts also take later rows of the
 * same event at that instant. `null` when there is no anchor, and the caller
 * walks back to an earlier position.
 */
export type DistrictTimelineCut =
  | { readonly kind: "seasonStart" }
  | { readonly kind: "row"; readonly eventKey: string; readonly matchKey: string; readonly played: boolean; readonly stage: boolean };

export function cutAtPosition(timeline: DistrictTimeline, positionIndex: number): DistrictTimelineCut | null {
  if (positionIndex <= 0) return { kind: "seasonStart" };
  const step = timeline.positions[positionIndex]?.step;
  if (step === undefined || step.anchor === undefined) return null;
  return { kind: "row", eventKey: step.eventKey, matchKey: step.anchor.matchKey, played: step.anchor.played, stage: step.kind !== "match" };
}

/** How many of one event's qualification rows lie strictly after a position. */
export function remainingQualRowsAtPosition(timeline: DistrictTimeline, positionIndex: number, eventKey: string): string[] {
  const out: string[] = [];
  for (let i = Math.max(positionIndex + 1, 1); i < timeline.nowIndex; i++) {
    const step = timeline.positions[i]?.step;
    if (step === undefined || step.kind !== "match" || step.eventKey !== eventKey) continue;
    if (step.matchKey !== undefined) out.push(step.matchKey);
  }
  return out;
}

/**
 * The first qualification row strictly after a position, or `null` when
 * qualification is finished there. Only `scripts/measureChampCutoff.ts` and
 * tests read it.
 */
export function startMatchKeyAtPosition(timeline: DistrictTimeline, positionIndex: number, eventKey: string): string | null {
  return remainingQualRowsAtPosition(timeline, positionIndex, eventKey)[0] ?? null;
}

/**
 * Whether any of an event's steps is at or before a rewound position. Not for
 * the live position: a finished event has no artifact and so no steps there.
 * Use `deriveStageFromState(...).started` at now.
 */
export function eventStartedAtPosition(timeline: DistrictTimeline, positionIndex: number, eventKey: string): boolean {
  const last = Math.min(positionIndex, timeline.positions.length - 1);
  for (let i = 1; i <= last; i++) {
    if (timeline.positions[i]?.step?.eventKey === eventKey) return true;
  }
  return false;
}

/** Every district-tier event with at least one OPEN category at a position — the superset the fetch and simulation gates narrow from. */
export function eventsWithOpenCategoriesAt(stageByEvent: ReadonlyMap<string, DistrictStageFinality>): string[] {
  const out: string[] = [];
  for (const [eventKey, final] of stageByEvent) {
    if (DISTRICT_CATEGORIES.some((category) => !final[category])) out.push(eventKey);
  }
  return out.sort();
}
