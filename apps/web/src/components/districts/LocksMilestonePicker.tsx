/**
 * The milestone picker on both Locks tabs: pick an event, then a milestone.
 *
 * The stop count drives the layout through `--locks-picker-stops`, so adding a
 * stop needs no literal changed. The URL is the only selection: everything is
 * derived from `at`, including which event the menu shows at Season start and
 * Live. Classes are plain strings, never through `cn()`.
 */
import { useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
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
  LOCKS_PICKER_READOUT_LIVE,
  LOCKS_PICKER_READOUT_START,
  LOCKS_PICKER_TITLE,
  LOCKS_PICKER_OPEN_LABEL,
  LOCKS_PICKER_CLOSE_LABEL,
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
} from "../../../../../packages/client/locks/districtMilestones.js";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/lib/breakpoints";
import { DISTRICT_TIMELINE_NOW_ID, DISTRICT_TIMELINE_SEASON_START_ID, type DistrictTimeline } from "../../../../../packages/client/locks/districtTimeline.js";

const STOP_COUNT = DISTRICT_MILESTONE_KEYS.length;

/** The stop count, as the property `theme.css` reads. */
const STEPPER_STYLE = { "--locks-picker-stops": String(STOP_COUNT) } as CSSProperties;

export interface LocksMilestonePickerProps {
  readonly timeline: DistrictTimeline;
  readonly events: readonly DistrictMilestoneEventInput[];
  readonly at: string | undefined;
  readonly positionIndex: number;
  readonly onAtChange: (id: string) => void;
}

/** "DCMP" for a district championship (the full name made the menu too wide), else the short event name. */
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

/** Weeks ascending, then no week, then the DCMP. */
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

/** Done if every event is done, up if none has started, else live. */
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

  // A null target does nothing: the controlled select snaps back.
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
  // A phone keeps the rewind behind one button, so the list starts on the first
  // screen. A link to an earlier moment opens it, so the chosen stop is in view.
  const [openOnPhone, setOpenOnPhone] = useState(at !== undefined && at !== DISTRICT_TIMELINE_NOW_ID);
  const open = !isMobile || openOnPhone;
  const isDcmp = (eventKey: string): boolean => model.byEvent.get(eventKey)?.input.isDcmp === true;
  const focusedGroup = groups.find((group) => group.events.some((event) => event.input.eventKey === focusKey));

  /** The last stop an event had reached at the chosen moment, in words. */
  function reachedAt(event: DistrictMilestoneEvent): string {
    if (selection.kind === "start") return LOCKS_PICKER_GROUP_STATUS_WORDS.up;
    const reached = selection.kind === "live" ? event.milestones.findLast((milestone) => milestone.happened) : event.milestones.findLast((milestone) => milestone.positionIndex !== null && milestone.positionIndex <= positionIndex);
    if (reached === undefined) return LOCKS_PICKER_GROUP_STATUS_WORDS.up;
    return reached.key === "awards" ? LOCKS_PICKER_FINISHED : DISTRICT_LEDGER_MILESTONE_LONG_WORDS[reached.key];
  }

  const selectedTitle =
    selection.kind === "milestone" ? locksPickerMilestoneTitle(displayName({ eventName: selection.milestone.eventName, isDcmp: isDcmp(selection.milestone.eventKey) }), selection.milestone.key) : undefined;
  // Other events part way through then, so a reader knows what else the numbers include.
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
  // The picker draws its own focus outline (`theme.css`), so the button's ring is off.
  const pill =
    "h-auto min-h-[34px] gap-1.5 rounded-full bg-[var(--color-bg-surface)] px-3 text-[length:var(--type-small)] font-normal text-[var(--color-text-muted)] focus-visible:ring-0 aria-pressed:border-[var(--color-accent)] aria-pressed:bg-[var(--locks-picker-accent-soft)] aria-pressed:font-semibold aria-pressed:text-[var(--color-accent)]";
  const stepButton = "bg-[var(--color-bg-surface)] focus-visible:ring-0 [&_svg]:size-3.5 [&_svg]:fill-current";
  const stepLabel = "w-[72px] shrink-0 text-role-label text-[var(--color-text-muted)]";

  // Which moment the page shows, in words. A phone prints it under the title, where it stays when the rewind is closed.
  const readout = (
    <span className="text-role-small flex w-full min-w-0 flex-col md:w-auto md:flex-1" data-testid="locks-picker-readout">
      <span>{selection.kind === "start" ? LOCKS_PICKER_READOUT_START : selection.kind === "live" ? LOCKS_PICKER_READOUT_LIVE : locksPickerReadout(selectedTitle)}</span>
      {alsoThen.length > 0 && open && <span className="text-[var(--color-text-muted)]">{locksPickerAlsoThen(alsoThen)}</span>}
    </span>
  );

  return (
    <div className="locks-picker" data-testid="district-ledger-rewind" onKeyDown={handleKeyDown}>
      <div className="locks-picker-row">
        <span className="font-semibold">{LOCKS_PICKER_TITLE}</span>
        <span className="locks-picker-spacer" />
        {isMobile && (
          <Button type="button" variant="outline" className={pill} data-testid="locks-picker-toggle" aria-expanded={openOnPhone} onClick={() => setOpenOnPhone((previous) => !previous)}>
            {openOnPhone ? LOCKS_PICKER_CLOSE_LABEL : LOCKS_PICKER_OPEN_LABEL}
          </Button>
        )}
        {open && (
          <>
            <Button
              type="button"
              variant="outline"
              className={pill}
              data-testid="locks-picker-season-start"
              aria-pressed={selection.kind === "start"}
              onClick={() => onAtChange(DISTRICT_TIMELINE_SEASON_START_ID)}
            >
              {LOCKS_PICKER_SEASON_START}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={pill}
              data-testid="locks-picker-live"
              aria-pressed={selection.kind === "live"}
              onClick={() => onAtChange(DISTRICT_TIMELINE_NOW_ID)}
            >
              <span className="locks-picker-live-dot" />
              {LOCKS_PICKER_LIVE}
            </Button>
          </>
        )}
      </div>
      {isMobile && readout}
      {open && (
        <>
          {/* A phone gets one menu: two rows of buttons do not fit. */}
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
                        <span className="text-role-small font-semibold whitespace-nowrap">{locksPickerWeekName(group)}</span>
                        <span className="text-role-micro whitespace-nowrap text-[var(--color-text-muted)]">{locksPickerWeekSub(group.events.length, status)}</span>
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
                      <span className="text-role-small font-semibold whitespace-nowrap">{displayName(event.input)}</span>
                      <span className="text-role-micro whitespace-nowrap text-[var(--color-text-muted)]">{reachedAt(event)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="locks-picker-stepper" style={STEPPER_STYLE}>
            <div className="locks-picker-groups">
              {DISTRICT_LEDGER_MILESTONE_GROUPS.map((group) => (
                <span key={group.label} data-stops={group.to - group.from} style={{ gridColumn: `${String(group.from)} / ${String(group.to)}` }}>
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
              <Button
                type="button"
                variant="outline"
                size="icon-lg"
                className={stepButton}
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
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-lg"
                className={stepButton}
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
              </Button>
              {!isMobile && readout}
              <span className="locks-picker-next" data-testid="locks-picker-next-text">
                {locksPickerNextText(next === undefined ? undefined : walkItemTitle(next, (eventKey) => model.byEvent.get(eventKey)?.input.isDcmp === true))}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
