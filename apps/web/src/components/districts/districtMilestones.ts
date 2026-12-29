/**
 * The Locks milestone picker's model: thirteen milestones per event, which have
 * happened, what the URL's `at` selects and the walk the arrows follow. Pure.
 *
 * - Happened reads state blocks, never timeline positions: future events' stage
 *   steps sort before now.
 * - Quartile ids are qualification match numbers, so they can be built with no
 *   artifact loaded.
 * - Schedule is stored as the `<eventKey>:schedule` alias; its position is some
 *   other step (`resolveDistrictTimelinePosition`).
 */
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { BRACKET_REGISTERED_SEASONS } from "../../../../../packages/core/districts/bracket.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import {
  districtEventCategoryFinality,
  districtEventStateFinished,
  districtEventStateStarted,
  type DistrictEventStateFacts,
} from "../../../../../packages/core/districts/reservedSlots.js";
import { tierEvents } from "./districtLedgerRows.js";
import {
  DISTRICT_TIMELINE_NOW_ID,
  DISTRICT_TIMELINE_SEASON_START_ID,
  districtRoundMilestoneId,
  districtScheduleMilestoneId,
  type DistrictTimeline,
} from "./districtTimeline.js";

/** The thirteen milestones of one event, in order. `playoffs` is the Finals stop. */
export const DISTRICT_MILESTONE_KEYS = [
  "schedule",
  "q1",
  "q2",
  "q3",
  "qualsDone",
  "alliance",
  "round1",
  "round2",
  "round3",
  "round4",
  "round5",
  "playoffs",
  "awards",
] as const;

export type DistrictMilestoneKey = (typeof DISTRICT_MILESTONE_KEYS)[number];

/** The share of qualification each quartile stop marks. */
export const DISTRICT_MILESTONE_QUAL_FRACTIONS = { q1: 0.25, q2: 0.5, q3: 0.75 } as const;

/** The FIRST round number each round stop marks (`BRACKET_ROUNDS` in `packages/core/districts/bracket.ts`). */
export const DISTRICT_MILESTONE_ROUNDS = { round1: 1, round2: 2, round3: 3, round4: 4, round5: 5 } as const;

type DistrictRoundMilestoneKey = keyof typeof DISTRICT_MILESTONE_ROUNDS;

function isRoundKey(key: DistrictMilestoneKey): key is DistrictRoundMilestoneKey {
  return key in DISTRICT_MILESTONE_ROUNDS;
}

/** One event as the picker needs to see it. */
export interface DistrictMilestoneEventInput {
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly isDcmp: boolean;
  readonly state: DistrictEventStateFacts | undefined;
  /**
   * Whether the season plays the eight alliance double elimination bracket the
   * round stops name (2023 on). `false` means no round stop happens. Absent
   * reads as true.
   */
  readonly playoffRounds?: boolean;
}

/** The district's events at these tiers, one per key. A missing state block is filled from a later team. */
export function districtMilestoneEvents(artifact: DistrictArtifact, tiers: readonly DistrictTier[]): DistrictMilestoneEventInput[] {
  const byKey = new Map<string, DistrictMilestoneEventInput>();
  const playoffRounds = BRACKET_REGISTERED_SEASONS.includes(artifact.year);
  for (const tier of tiers) {
    for (const team of artifact.teams) {
      for (const entry of tierEvents(team, tier)) {
        const existing = byKey.get(entry.eventKey);
        if (existing === undefined) {
          byKey.set(entry.eventKey, {
            eventKey: entry.eventKey,
            eventName: entry.eventName,
            week: entry.week,
            isDcmp: tier === "dcmp",
            state: entry.state,
            playoffRounds,
          });
        } else if (existing.state === undefined && entry.state !== undefined) {
          byKey.set(entry.eventKey, { ...existing, state: entry.state });
        }
      }
    }
  }
  return [...byKey.values()];
}

export type DistrictMilestoneEventStatus = "done" | "live" | "up";

/** Done when every category is final, live when started, otherwise up. */
export function districtMilestoneEventStatus(state: DistrictEventStateFacts | undefined): DistrictMilestoneEventStatus {
  if (state === undefined) return "up";
  if (districtEventStateFinished(state)) return "done";
  return districtEventStateStarted(state) ? "live" : "up";
}

/** A comparison key: a position index, then a tie-break. Two keys compare lexicographically. */
export type DistrictMilestoneOrder = readonly [number, number];

/**
 * Tie breaks above the stop indexes, at one position: resolved Schedule, bare
 * position, Live. A resolved Schedule stop sits on another event's step, so it
 * must sort after that step's stop or Next would step backwards. An unresolved
 * one keeps index 0.
 */
const ORDER_TIE_SCHEDULE_RESOLVED = DISTRICT_MILESTONE_KEYS.length;
const ORDER_TIE_POSITION = DISTRICT_MILESTONE_KEYS.length + 1;
const ORDER_TIE_LIVE = DISTRICT_MILESTONE_KEYS.length + 2;

export interface DistrictMilestone {
  readonly eventKey: string;
  readonly eventName: string;
  readonly key: DistrictMilestoneKey;
  /** 0 to 12, the stop's column. */
  readonly index: number;
  /** What `?at=` stores for this stop. */
  readonly atId: string;
  /** The stop's position in the current timeline, or `null` when its step is not in it (its event's artifact is not loaded). */
  readonly positionIndex: number | null;
  readonly happened: boolean;
  /**
   * `[positionIndex, index]` when resolved. Unresolved: the event's quals done
   * position, or its Finals position for a round stop.
   */
  readonly order: DistrictMilestoneOrder;
}

export interface DistrictMilestoneEvent {
  readonly input: DistrictMilestoneEventInput;
  readonly status: DistrictMilestoneEventStatus;
  /** Always thirteen, in `DISTRICT_MILESTONE_KEYS` order. */
  readonly milestones: readonly DistrictMilestone[];
  /** The index of the event's first step in `positions`, which orders the events. */
  readonly firstIndex: number;
}

export type DistrictMilestoneWalkItem = { readonly kind: "start" } | { readonly kind: "live" } | { readonly kind: "milestone"; readonly milestone: DistrictMilestone };

export interface DistrictMilestoneModel {
  /** Sorted by `firstIndex`, then event name. */
  readonly events: readonly DistrictMilestoneEvent[];
  readonly byEvent: ReadonlyMap<string, DistrictMilestoneEvent>;
  /** Season start, every happened milestone of every event in timeline order, then Live. */
  readonly walk: readonly DistrictMilestoneWalkItem[];
  readonly nowIndex: number;
}

export type DistrictMilestoneSelection =
  | { readonly kind: "live" }
  | { readonly kind: "start" }
  | { readonly kind: "milestone"; readonly milestone: DistrictMilestone }
  | { readonly kind: "position"; readonly eventKey: string | null; readonly positionIndex: number };

/** The at id a walk item navigates to. */
export function walkItemAtId(item: DistrictMilestoneWalkItem): string {
  if (item.kind === "start") return DISTRICT_TIMELINE_SEASON_START_ID;
  if (item.kind === "live") return DISTRICT_TIMELINE_NOW_ID;
  return item.milestone.atId;
}

function compareOrder(a: DistrictMilestoneOrder, b: DistrictMilestoneOrder): number {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
}

/** Qualification match NUMBER `k` for a quartile stop; a null total builds a placeholder that never happens. */
function quartileMatchNumber(total: number | null, fraction: number): number {
  return Math.max(1, Math.round((total ?? 0) * fraction));
}

/**
 * Whether one stop has happened. A round needs a finished bracket on an event
 * with its own qualification schedule (a divisioned DCMP parent has none and
 * never gets round stops), or the loaded artifact deciding that round and all
 * before it.
 */
function milestoneHappened(
  key: DistrictMilestoneKey,
  state: DistrictEventStateFacts | undefined,
  roundsDecided: number,
  playoffRounds: boolean
): boolean {
  if (state === undefined) return false;
  if (isRoundKey(key)) {
    if (!playoffRounds) return false;
    return (state.playoffsDone && state.qualMatchesTotal !== null) || roundsDecided >= DISTRICT_MILESTONE_ROUNDS[key];
  }
  switch (key) {
    case "schedule":
      return districtEventStateStarted(state);
    case "q1":
    case "q2":
    case "q3":
      return state.qualMatchesTotal !== null && state.qualMatchesPlayed >= quartileMatchNumber(state.qualMatchesTotal, DISTRICT_MILESTONE_QUAL_FRACTIONS[key]);
    // These read the cascading finality so a done event never shows a half state
    // (some events posted awards with matches never played).
    case "qualsDone":
      return districtEventCategoryFinality(state).qual;
    case "alliance":
      return districtEventCategoryFinality(state).alliance;
    case "playoffs":
      return districtEventCategoryFinality(state).elim;
    case "awards":
      return state.awardsPosted;
  }
}

function milestoneAtId(key: DistrictMilestoneKey, input: DistrictMilestoneEventInput): string {
  const eventKey = input.eventKey;
  if (key === "schedule") return districtScheduleMilestoneId(eventKey);
  if (key === "q1" || key === "q2" || key === "q3") {
    const k = quartileMatchNumber(input.state?.qualMatchesTotal ?? null, DISTRICT_MILESTONE_QUAL_FRACTIONS[key]);
    return `${eventKey}:m:${eventKey}_qm${String(k)}`;
  }
  if (isRoundKey(key)) return districtRoundMilestoneId(eventKey, DISTRICT_MILESTONE_ROUNDS[key]);
  return `${eventKey}:${key}`;
}

export function buildDistrictMilestones(timeline: DistrictTimeline, inputs: readonly DistrictMilestoneEventInput[]): DistrictMilestoneModel {
  const { positions, nowIndex } = timeline;
  const events: DistrictMilestoneEvent[] = [];
  for (const input of inputs) {
    const indexOf = (id: string): number | null => {
      const index = positions.findIndex((position) => position.id === id);
      return index === -1 ? null : index;
    };
    const firstMatch = positions.findIndex((position) => position.step?.kind === "match" && position.step.eventKey === input.eventKey);
    const qualsDoneIndex = indexOf(`${input.eventKey}:qualsDone`) ?? nowIndex;
    const finalsIndex = indexOf(`${input.eventKey}:playoffs`) ?? nowIndex;
    const firstStep = positions.findIndex((position) => position.step?.eventKey === input.eventKey);
    const roundsDecided = timeline.playoffRoundsDecided.get(input.eventKey) ?? 0;
    const playoffRounds = input.playoffRounds !== false;
    const milestones = DISTRICT_MILESTONE_KEYS.map((key, index): DistrictMilestone => {
      const atId = milestoneAtId(key, input);
      const positionIndex = key === "schedule" ? (firstMatch === -1 ? null : firstMatch - 1) : indexOf(atId);
      // The quals done fallback would put an unresolved round stop before Alliances.
      const unresolvedAt = isRoundKey(key) ? finalsIndex : qualsDoneIndex;
      return {
        eventKey: input.eventKey,
        eventName: input.eventName,
        key,
        index,
        atId,
        positionIndex,
        happened: milestoneHappened(key, input.state, roundsDecided, playoffRounds),
        order: positionIndex === null ? [unresolvedAt, index] : [positionIndex, key === "schedule" ? ORDER_TIE_SCHEDULE_RESOLVED : index],
      };
    });
    events.push({ input, status: districtMilestoneEventStatus(input.state), milestones, firstIndex: firstStep === -1 ? nowIndex : firstStep });
  }
  events.sort((a, b) => a.firstIndex - b.firstIndex || a.input.eventName.localeCompare(b.input.eventName));

  const happened = events
    .flatMap((event) => event.milestones.filter((milestone) => milestone.happened))
    .sort((a, b) => compareOrder(a.order, b.order) || (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
  const walk: DistrictMilestoneWalkItem[] = [
    { kind: "start" },
    ...happened.map((milestone) => ({ kind: "milestone" as const, milestone })),
    { kind: "live" },
  ];
  return { events, byEvent: new Map(events.map((event) => [event.input.eventKey, event])), walk, nowIndex };
}

/**
 * What the URL's `at` selects: Live for none or `now`; Start for `season-start`;
 * a happened milestone with that id, even while its step is unresolved; a bare
 * position for any other id that resolves to a step; else Live.
 */
export function districtMilestoneSelection(
  model: DistrictMilestoneModel,
  timeline: DistrictTimeline,
  at: string | undefined,
  positionIndex: number
): DistrictMilestoneSelection {
  if (at === undefined || at === DISTRICT_TIMELINE_NOW_ID) return { kind: "live" };
  if (at === DISTRICT_TIMELINE_SEASON_START_ID) return { kind: "start" };
  for (const event of model.events) {
    const milestone = event.milestones.find((candidate) => candidate.happened && candidate.atId === at);
    if (milestone !== undefined) return { kind: "milestone", milestone };
  }
  if (positionIndex > 0 && positionIndex < timeline.nowIndex) {
    return { kind: "position", eventKey: timeline.positions[positionIndex]?.step?.eventKey ?? null, positionIndex };
  }
  return { kind: "live" };
}

/** The event a milestone or position selection carries, or `null` for Live and Start. */
function selectionEventKey(selection: DistrictMilestoneSelection): string | null {
  if (selection.kind === "milestone") return selection.milestone.eventKey;
  if (selection.kind === "position") return selection.eventKey;
  return null;
}

function selectionKey(model: DistrictMilestoneModel, selection: DistrictMilestoneSelection): DistrictMilestoneOrder {
  if (selection.kind === "start") return [0, -1];
  if (selection.kind === "live") return [model.nowIndex, ORDER_TIE_LIVE];
  if (selection.kind === "milestone") return selection.milestone.order;
  return [selection.positionIndex, ORDER_TIE_POSITION];
}

/**
 * The event the menu shows at Live: the first live event in model order;
 * failing that, the started event that sorts last; failing that, the first event.
 */
export function defaultMilestoneFocus(model: DistrictMilestoneModel): string | undefined {
  const live = model.events.find((event) => event.status === "live");
  if (live !== undefined) return live.input.eventKey;
  const started = model.events.filter((event) => event.status !== "up");
  if (started.length > 0) return started[started.length - 1]!.input.eventKey;
  return model.events[0]?.input.eventKey;
}

/**
 * The event the menu shows: a milestone or position selection's own event;
 * Season start shows the first milestone's event; otherwise
 * `defaultMilestoneFocus`. Derived each render so Season start and Live move
 * the menu.
 */
export function milestoneFocusKey(model: DistrictMilestoneModel, selection: DistrictMilestoneSelection): string | undefined {
  const own = selectionEventKey(selection);
  if (own !== null && model.byEvent.has(own)) return own;
  if (selection.kind === "start") {
    const first = model.walk.find((item) => item.kind === "milestone");
    if (first?.kind === "milestone") return first.milestone.eventKey;
  }
  return defaultMilestoneFocus(model);
}

/**
 * Where choosing an event navigates: the same stop if it has happened there,
 * else its latest happened stop, else `null` (do nothing).
 */
export function milestoneFocusTarget(model: DistrictMilestoneModel, eventKey: string, selection: DistrictMilestoneSelection): string | null {
  const event = model.byEvent.get(eventKey);
  if (event === undefined) return null;
  if (selection.kind === "milestone") {
    const same = event.milestones[selection.milestone.index];
    if (same !== undefined && same.happened) return same.atId;
  }
  for (let i = event.milestones.length - 1; i >= 0; i--) {
    if (event.milestones[i]!.happened) return event.milestones[i]!.atId;
  }
  return null;
}

function sameWalkItem(item: DistrictMilestoneWalkItem, selection: DistrictMilestoneSelection): boolean {
  if (item.kind === "milestone") {
    return selection.kind === "milestone" && item.milestone.eventKey === selection.milestone.eventKey && item.milestone.key === selection.milestone.key;
  }
  return item.kind === selection.kind;
}

/** The walk items either side of a selection. A position selection sits between the last item below it and the first above it. */
export function milestoneWalkNeighbours(
  model: DistrictMilestoneModel,
  selection: DistrictMilestoneSelection
): { prev: DistrictMilestoneWalkItem | undefined; next: DistrictMilestoneWalkItem | undefined } {
  const { walk } = model;
  if (selection.kind !== "position") {
    const index = walk.findIndex((item) => sameWalkItem(item, selection));
    if (index !== -1) return { prev: walk[index - 1], next: walk[index + 1] };
  }
  const key = selectionKey(model, selection);
  let prev: DistrictMilestoneWalkItem | undefined;
  let next: DistrictMilestoneWalkItem | undefined;
  for (const item of walk) {
    const delta = compareOrder(selectionKey(model, item), key);
    if (delta < 0) prev = item;
    else if (delta > 0 && next === undefined) next = item;
  }
  return { prev, next };
}

export interface DistrictMilestoneStopStates {
  readonly happened: readonly boolean[];
  readonly done: readonly boolean[];
  readonly pressed: readonly boolean[];
  /** The last done stop, or -1 when the first stop is not done. */
  readonly fillStop: number;
  /** The number of happened stops when the event is live, which is where the red now line sits; `null` otherwise. */
  readonly nowBoundary: number | null;
}

/** Every stop's state for one event at a selection. A stop is done when it has happened and sits at or before the selection. */
export function milestoneStopStates(model: DistrictMilestoneModel, eventKey: string | undefined, selection: DistrictMilestoneSelection): DistrictMilestoneStopStates {
  const event = eventKey === undefined ? undefined : model.byEvent.get(eventKey);
  if (event === undefined) {
    const none = DISTRICT_MILESTONE_KEYS.map(() => false);
    return { happened: none, done: none, pressed: none, fillStop: -1, nowBoundary: null };
  }
  const key = selectionKey(model, selection);
  const happened = event.milestones.map((milestone) => milestone.happened);
  const done = event.milestones.map((milestone) => milestone.happened && compareOrder(milestone.order, key) <= 0);
  const pressed = event.milestones.map(
    (milestone) => selection.kind === "milestone" && selection.milestone.eventKey === milestone.eventKey && selection.milestone.key === milestone.key
  );
  const fillStop = done[0] === true ? done.lastIndexOf(true) : -1;
  const nowBoundary = event.status === "live" ? happened.filter(Boolean).length : null;
  return { happened, done, pressed, fillStop, nowBoundary };
}
