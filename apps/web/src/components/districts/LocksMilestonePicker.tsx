/**
 * The Locks milestone picker (sketch 024 variant Q): pick an event, then
 * one of its thirteen milestones, instead of dragging through every match of
 * the season. Both the District Locks and the Champ Locks tab render this one
 * component.
 *
 * THE GEOMETRY FOLLOWS THE STOP COUNT (quick task 261007-3g2). The stepper sets
 * `--locks-picker-stops` from `DISTRICT_MILESTONE_KEYS.length`; `theme.css`
 * reads it for the grid columns and the line inset, and the fill and the now
 * mark below divide by the same count, so a new stop never needs a literal
 * changed in two files. At phone width a stop with a narrow word
 * (`DISTRICT_LEDGER_MILESTONE_NARROW_SUB_WORDS`) prints it through
 * `data-short`; its accessible name keeps the long words.
 *
 * THE URL IS THE ONLY SELECTION. The picker keeps no local state at all. The
 * pressed stop, the pills, the arrows, the Next text AND the event the menu
 * shows are all derived from `at` on every render. Through `milestoneFocusKey`
 * the menu shows a stop's own event, the season's first event at Season start,
 * and the live event (else the latest started one) at Live. This departs from
 * sketch 024 on purpose: the sketch left the menu alone on Season start and
 * Live, so on a finished district the menu kept naming the last event while the
 * Next text named the first, which Jacob reported on 2026-10-07 as "the event
 * does not update" (quick task 261007-3ik).
 *
 * A CLICK COMMITS AT ONCE. Every control here is discrete, so the delayed
 * commit a dragged control needs has no job to do and is gone on purpose.
 *
 * NO REWIND NOTE. Quick task 261005-04t printed one below the arrows row,
 * saying a rewound view's predictions knew later results; since 261005-5g0 a
 * rewound view is an as-of forecast and the note is gone.
 *
 * Every class below is a plain string bound to the `.locks-picker*` rules in
 * `theme.css`, never passed through `cn()`, and this file writes no colour.
 */
import { useId, useMemo, type CSSProperties, type KeyboardEvent } from "react";
import {
  DISTRICT_LEDGER_MILESTONE_GROUPS,
  DISTRICT_LEDGER_MILESTONE_NARROW_SUB_WORDS,
  DISTRICT_LEDGER_MILESTONE_SUB_WORDS,
  LOCKS_PICKER_EVENT_LABEL,
  LOCKS_PICKER_LIVE,
  LOCKS_PICKER_NEXT_LABEL,
  LOCKS_PICKER_NOW_MARK,
  LOCKS_PICKER_PREV_LABEL,
  LOCKS_PICKER_SEASON_START,
  locksPickerEventName,
  locksPickerGroupLabel,
  locksPickerLiveCaption,
  locksPickerMilestoneTitle,
  locksPickerNextText,
  locksPickerOptionLabel,
  locksPickerStopLabel,
  locksPickerUpCaption,
  LOCKS_PICKER_FINISHED,
  LOCKS_PICKER_HINT,
  LOCKS_PICKER_READOUT_LIVE,
  LOCKS_PICKER_READOUT_START,
  LOCKS_PICKER_TITLE,
  LOCKS_PICKER_WEEK_LABEL,
  LOCKS_PICKER_GROUP_STATUS_WORDS,
  DISTRICT_LEDGER_MILESTONE_LONG_WORDS,
  locksPickerAlsoThen,
  locksPickerReadout,
  locksPickerWeekName,
  locksPickerWeekSub,
} from "./districtLedgerCopy.js";
import {
  DISTRICT_MILESTONE_KEYS,
  buildDistrictMilestones,
  districtMilestoneSelection,
  milestoneFocusKey,
  milestoneFocusTarget,
  milestoneStopStates,
  milestoneWalkNeighbours,
  walkItemAtId,
  type DistrictMilestoneEvent,
  type DistrictMilestoneEventInput,
  type DistrictMilestoneEventStatus,
  type DistrictMilestoneWalkItem,
} from "./districtMilestones.js";
import { useIsMobile } from "@/lib/breakpoints";
import { DISTRICT_TIMELINE_NOW_ID, DISTRICT_TIMELINE_SEASON_START_ID, type DistrictTimeline } from "./districtTimeline.js";

/** How many stops every event carries; the stepper's columns, line and marks all derive from it. */
const STOP_COUNT = DISTRICT_MILESTONE_KEYS.length;

/** The stepper's inline style: the stop count as the custom property `theme.css` reads. */
const STEPPER_STYLE = { "--locks-picker-stops": String(STOP_COUNT) } as CSSProperties;

export interface LocksMilestonePickerProps {
  readonly timeline: DistrictTimeline;
  readonly events: readonly DistrictMilestoneEventInput[];
  readonly at: string | undefined;
  readonly positionIndex: number;
  readonly onAtChange: (id: string) => void;
}

/** The name the picker prints: "DCMP" for a district championship (Jacob, 2026-10-04: the full name made the menu too wide), else the ledger's own short form of TBA's district event name. */
function displayName(input: { readonly eventName: string; readonly isDcmp: boolean }): string {
  return locksPickerEventName(input.eventName, input.isDcmp);
}

function walkItemTitle(item: DistrictMilestoneWalkItem, isDcmp: (eventKey: string) => boolean): string {
  if (item.kind === "start") return LOCKS_PICKER_SEASON_START;
  if (item.kind === "live") return LOCKS_PICKER_LIVE;
  const { eventKey, eventName, key } = item.milestone;
  return locksPickerMilestoneTitle(displayName({ eventName, isDcmp: isDcmp(eventKey) }), key);
}

interface MenuGroup {
  readonly id: string;
  readonly week: number | null;
  readonly isDcmp: boolean;
  readonly events: DistrictMilestoneEvent[];
}

/** Numeric weeks ascending, then a null week, then the DCMP tier; events inside a group keep model order. */
function menuGroups(events: readonly DistrictMilestoneEvent[]): MenuGroup[] {
  const byId = new Map<string, MenuGroup>();
  for (const event of events) {
    const { isDcmp, week } = event.input;
    const id = isDcmp ? "dcmp" : week === null ? "none" : `w${String(week)}`;
    let group = byId.get(id);
    if (group === undefined) {
      group = { id, week: isDcmp ? null : week, isDcmp, events: [] };
      byId.set(id, group);
    }
    group.events.push(event);
  }
  const rank = (group: MenuGroup) => (group.isDcmp ? 2 : group.week === null ? 1 : 0);
  return [...byId.values()].sort((a, b) => rank(a) - rank(b) || (a.week ?? 0) - (b.week ?? 0));
}

/** A group reads live while any event in it is live or the week is part played, done when every event is done, and not played yet when none has started. */
function groupStatus(group: MenuGroup): DistrictMilestoneEventStatus {
  const statuses = group.events.map((event) => event.status);
  if (statuses.every((status) => status === "done")) return "done";
  if (statuses.every((status) => status === "up")) return "up";
  return "live";
}

export function LocksMilestonePicker({ timeline, events, at, positionIndex, onAtChange }: LocksMilestonePickerProps) {
  const selectId = useId();
  const model = useMemo(() => buildDistrictMilestones(timeline, events), [timeline, events]);
  const selection = districtMilestoneSelection(model, timeline, at, positionIndex);
  const focusKey = milestoneFocusKey(model, selection);
  const focused = focusKey === undefined ? undefined : model.byEvent.get(focusKey);
  const focusedName = focused === undefined ? "" : displayName(focused.input);

  const stops = milestoneStopStates(model, focusKey, selection);
  const { prev, next } = milestoneWalkNeighbours(model, selection);
  const groups = useMemo(() => menuGroups(model.events), [model]);

  // Every enabled option is a started event, whose Schedule stop has happened,
  // so its target is never null. A null target is a deliberate no op: the
  // controlled select snaps back to the event the selection derives.
  function handleEventChange(eventKey: string): void {
    const target = milestoneFocusTarget(model, eventKey, selection);
    if (target !== null) onAtChange(target);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const tag = (event.target as HTMLElement).tagName;
    if (tag === "SELECT" || tag === "INPUT") return;
    if (event.key === "ArrowLeft" && prev !== undefined) {
      event.preventDefault();
      onAtChange(walkItemAtId(prev));
    } else if (event.key === "ArrowRight" && next !== undefined) {
      event.preventDefault();
      onAtChange(walkItemAtId(next));
    } else if (event.key === "Home") {
      event.preventDefault();
      onAtChange(DISTRICT_TIMELINE_SEASON_START_ID);
    } else if (event.key === "End") {
      event.preventDefault();
      onAtChange(DISTRICT_TIMELINE_NOW_ID);
    }
  }

  const caption =
    focused?.status === "up" ? locksPickerUpCaption(focusedName) : focused?.status === "live" ? locksPickerLiveCaption(focusedName) : "";

  const isMobile = useIsMobile();
  const isDcmp = (eventKey: string): boolean => model.byEvent.get(eventKey)?.input.isDcmp === true;
  const focusedGroup = groups.find((group) => group.events.some((event) => event.input.eventKey === focusKey));

  /** How far an event had got at the chosen moment, in words: its last stop at or before that moment. */
  function reachedAt(event: DistrictMilestoneEvent): string {
    if (selection.kind === "start") return LOCKS_PICKER_GROUP_STATUS_WORDS.up;
    const reached = selection.kind === "live" ? event.milestones.findLast((milestone) => milestone.happened) : event.milestones.findLast((milestone) => milestone.positionIndex !== null && milestone.positionIndex <= positionIndex);
    if (reached === undefined) return LOCKS_PICKER_GROUP_STATUS_WORDS.up;
    return reached.key === "awards" ? LOCKS_PICKER_FINISHED : DISTRICT_LEDGER_MILESTONE_LONG_WORDS[reached.key];
  }

  const selectedTitle =
    selection.kind === "milestone" ? locksPickerMilestoneTitle(displayName({ eventName: selection.milestone.eventName, isDcmp: isDcmp(selection.milestone.eventKey) }), selection.milestone.key) : undefined;
  // The other events that were part way through at the chosen moment, so a reader knows what else the numbers below include.
  const alsoThen =
    selection.kind === "start" || selection.kind === "live"
      ? []
      : model.events
          .filter((event) => event.input.eventKey !== focusKey)
          .map((event) => ({ name: displayName(event.input), reached: reachedAt(event) }))
          .filter((entry) => entry.reached !== LOCKS_PICKER_GROUP_STATUS_WORDS.up && entry.reached !== LOCKS_PICKER_FINISHED);

  const chip = "flex min-w-0 flex-col items-start rounded-lg border px-[var(--spacing-sm)] py-1 text-left disabled:cursor-not-allowed disabled:opacity-50";
  const chipOn = "border-[var(--color-accent)] bg-[var(--locks-picker-accent-soft)]";
  const chipOff = "border-[var(--color-border)] bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-inset)]";
  const stepLabel = "w-[72px] shrink-0 text-role-label text-[var(--color-text-muted)]";

  return (
    <div className="locks-picker" data-testid="district-ledger-rewind" onKeyDown={handleKeyDown}>
      <div className="locks-picker-row">
        <span className="font-semibold">{LOCKS_PICKER_TITLE}</span>
        <span className="hidden text-[13px] text-[var(--color-text-muted)] md:inline">{LOCKS_PICKER_HINT}</span>
        <span className="locks-picker-spacer" />
        <button
          type="button"
          className="locks-picker-pill"
          data-testid="locks-picker-season-start"
          aria-pressed={selection.kind === "start"}
          onClick={() => onAtChange(DISTRICT_TIMELINE_SEASON_START_ID)}
        >
          {LOCKS_PICKER_SEASON_START}
        </button>
        <button
          type="button"
          className="locks-picker-pill"
          data-testid="locks-picker-live"
          aria-pressed={selection.kind === "live"}
          onClick={() => onAtChange(DISTRICT_TIMELINE_NOW_ID)}
        >
          <span className="locks-picker-live-dot" />
          {LOCKS_PICKER_LIVE}
        </button>
      </div>
      {/* A phone picks the event from one menu: the two rows of buttons do not fit it. */}
      {isMobile ? (
        <div className="locks-picker-row">
          <label className="locks-picker-lbl" htmlFor={selectId}>
            {LOCKS_PICKER_EVENT_LABEL}
          </label>
          <select id={selectId} className="locks-picker-select" data-testid="locks-picker-event" value={focusKey ?? ""} onChange={(event) => handleEventChange(event.target.value)}>
            {groups.map((group) => (
              <optgroup key={group.id} label={locksPickerGroupLabel(group, groupStatus(group))}>
                {group.events.map((event) => (
                  <option key={event.input.eventKey} value={event.input.eventKey} disabled={event.status === "up"}>
                    {locksPickerOptionLabel(displayName(event.input), event.status === "live")}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-[var(--spacing-sm)]" role="group" aria-label={LOCKS_PICKER_WEEK_LABEL} data-testid="locks-picker-weeks">
            <span className={stepLabel}>1 · {LOCKS_PICKER_WEEK_LABEL}</span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {groups.map((group) => {
                const status = groupStatus(group);
                const first = group.events.find((event) => event.status !== "up");
                return (
                  <button
                    key={group.id}
                    type="button"
                    data-week={group.id}
                    aria-pressed={group === focusedGroup}
                    disabled={first === undefined}
                    onClick={() => first !== undefined && handleEventChange(first.input.eventKey)}
                    className={`${chip} flex-1 ${group === focusedGroup ? chipOn : chipOff}`}
                  >
                    <span className="text-[13px] font-semibold whitespace-nowrap">{locksPickerWeekName(group)}</span>
                    <span className="text-[11px] whitespace-nowrap text-[var(--color-text-muted)]">{locksPickerWeekSub(group.events.length, status)}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-[var(--spacing-sm)]" role="group" aria-label={LOCKS_PICKER_EVENT_LABEL} data-testid="locks-picker-event">
            <span className={stepLabel}>2 · {LOCKS_PICKER_EVENT_LABEL}</span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {(focusedGroup?.events ?? []).map((event) => (
                <button
                  key={event.input.eventKey}
                  type="button"
                  data-event={event.input.eventKey}
                  aria-pressed={event.input.eventKey === focusKey}
                  disabled={event.status === "up"}
                  onClick={() => handleEventChange(event.input.eventKey)}
                  className={`${chip} ${event.input.eventKey === focusKey ? chipOn : chipOff}`}
                >
                  <span className="text-[13px] font-semibold whitespace-nowrap">{displayName(event.input)}</span>
                  <span className="text-[11px] whitespace-nowrap text-[var(--color-text-muted)]">{reachedAt(event)}</span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="locks-picker-stepper" style={STEPPER_STYLE}>
        <div className="locks-picker-groups">
          {DISTRICT_LEDGER_MILESTONE_GROUPS.map((group) => (
            <span key={group.label} style={{ gridColumn: `${String(group.from)} / ${String(group.to)}` }}>
              {group.label}
            </span>
          ))}
        </div>
        <div className="locks-picker-track">
          <div className="locks-picker-line">
            <span className="locks-picker-line-fill" style={{ width: `${String(stops.fillStop >= 0 ? (stops.fillStop / (STOP_COUNT - 1)) * 100 : 0)}%` }} />
          </div>
          {(focused?.milestones ?? []).map((milestone, index) => (
            <button
              key={milestone.key}
              type="button"
              className={stops.done[index] === true ? "locks-picker-stop locks-picker-stop--done" : "locks-picker-stop"}
              aria-pressed={stops.pressed[index] === true}
              aria-label={locksPickerStopLabel(focusedName, milestone.key, milestone.happened)}
              disabled={!milestone.happened}
              data-milestone={milestone.key}
              onClick={() => onAtChange(milestone.atId)}
            >
              <span className="locks-picker-dot" />
              <span className="locks-picker-stop-label" data-short={DISTRICT_LEDGER_MILESTONE_NARROW_SUB_WORDS[milestone.key]}>
                {DISTRICT_LEDGER_MILESTONE_SUB_WORDS[milestone.key]}
              </span>
            </button>
          ))}
          <span
            className="locks-picker-now"
            data-testid="locks-picker-now"
            hidden={stops.nowBoundary === null}
            style={stops.nowBoundary === null ? undefined : { left: `calc(${String(stops.nowBoundary)} * 100% / ${String(STOP_COUNT)})` }}
          >
            {LOCKS_PICKER_NOW_MARK}
          </span>
        </div>
        <p className="locks-picker-caption" data-testid="locks-picker-caption">
          {caption}
        </p>
      </div>
      <div className="locks-picker-row locks-picker-row--nav">
        <div className="locks-picker-nav">
          <button
            type="button"
            className="locks-picker-ibtn"
            data-testid="locks-picker-prev"
            aria-label={LOCKS_PICKER_PREV_LABEL}
            disabled={prev === undefined}
            onClick={() => {
              if (prev !== undefined) onAtChange(walkItemAtId(prev));
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M11 2v12L3 8z" />
            </svg>
          </button>
          <button
            type="button"
            className="locks-picker-ibtn"
            data-testid="locks-picker-next"
            aria-label={LOCKS_PICKER_NEXT_LABEL}
            disabled={next === undefined}
            onClick={() => {
              if (next !== undefined) onAtChange(walkItemAtId(next));
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M5 2v12l8-6z" />
            </svg>
          </button>
          <span className="order-last flex w-full min-w-0 flex-col text-[13px] md:order-none md:w-auto md:flex-1" data-testid="locks-picker-readout">
            <span>{selection.kind === "start" ? LOCKS_PICKER_READOUT_START : selection.kind === "live" ? LOCKS_PICKER_READOUT_LIVE : locksPickerReadout(selectedTitle)}</span>
            {alsoThen.length > 0 && <span className="text-[var(--color-text-muted)]">{locksPickerAlsoThen(alsoThen)}</span>}
          </span>
          <span className="locks-picker-next" data-testid="locks-picker-next-text">
            {locksPickerNextText(next === undefined ? undefined : walkItemTitle(next, (eventKey) => model.byEvent.get(eventKey)?.input.isDcmp === true))}
          </span>
        </div>
      </div>
    </div>
  );
}
