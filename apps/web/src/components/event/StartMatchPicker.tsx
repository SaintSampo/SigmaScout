import { useState } from "react";
import { cn } from "@/lib/utils";
import { formatScheduledTime, matchLabel } from "../team/MatchTable.js";
import { teamLabel } from "../team/TeamLink.js";
import { SIMULATION_DRAWS, type SimulationInputs } from "../../../../../packages/client/simulation/simulationInputs.js";
import type { EventMatchRow } from "../../../../../packages/client/eventMatchRows.js";

/**
 * The start match picker. `SimulationTab` owns the selection. No Worker and no
 * simulation here.
 */

/** The copy says "after it", but the chosen match is simulated too; `simulationScopeText` says so exactly. */
export const START_MATCH_PICKER_HINT = `Pick a match to start from. Every match after it is played out ${SIMULATION_DRAWS.toLocaleString("en-US")} times.`;

export const START_MATCH_STATUS_PLAYED = "Played";
export const START_MATCH_STATUS_UPCOMING = "Upcoming";

export const START_MATCH_PICKER_TESTID = "start-match-picker";
export const START_MATCH_ROW_TESTID_PREFIX = "start-match-row-";
export const START_MATCH_SLIDER_TESTID = "start-match-slider";
export const START_MATCH_NUMBER_INPUT_TESTID = "start-match-number";
const START_MATCH_SCOPE_TESTID = "start-match-scope";
/** The pre-schedule stop's summary. */
export const START_MATCH_PRE_SCHEDULE_TESTID = "start-match-pre-schedule";

/**
 * A union, not `string | null`, so "before the schedule" differs from "nothing
 * selected".
 */
export type StartSelection = { readonly kind: "preSchedule" } | { readonly kind: "match"; readonly matchKey: string };

/** The leftmost stop's label. */
export const PRE_SCHEDULE_STOP_LABEL = "Before the schedule is out";

/** The scope line for the pre-schedule stop. No ±: that glyph means one standard deviation. */
export function preScheduleScopeText(scheduleCount: number, draws: number): string {
  return `Before the schedule is out, nobody knows who plays whom. So we tried ${scheduleCount.toLocaleString("en-US")} random schedules, ${draws.toLocaleString("en-US")} runs in total, and ranked the field in each.`;
}

/**
 * The scope line once a match is chosen. The chosen match is itself simulated.
 * Each gap count shows only when above zero. This is the only place the site
 * discloses them.
 */
export function simulationScopeText(inputs: SimulationInputs, startMatchNumber: number): string {
  let text = `Starts at Qual ${startMatchNumber}. That match and every one after it are played out ${SIMULATION_DRAWS.toLocaleString("en-US")} times.`;

  if (inputs.excludedMatchKeys.length > 0) {
    text += ` ${inputs.excludedMatchKeys.length} later match(es) have no ranking point odds and are left out.`;
  }

  if (inputs.incompleteBaselineTeamKeys.length > 0) {
    text += ` ${inputs.incompleteBaselineTeamKeys.length} team(s) are missing ranking points from an earlier match, so their starting totals are short.`;
  }

  return text;
}

export interface StartMatchPickerProps {
  /** Every qual row, already ordered (`buildQualRows`). */
  rows: readonly EventMatchRow[];
  selection: StartSelection | null;
  onSelect: (selection: StartSelection) => void;
  /** Whether there is a sidecar, and so a leftmost stop. */
  hasPreScheduleStop: boolean;
  /** Read only when `hasPreScheduleStop` is true. */
  preScheduleScheduleCount?: number;
  preScheduleDraws?: number;
  inputs: SimulationInputs | null;
  startMatchNumber: number | null;
  /** True during a run. Rows stay readable while inert. */
  disabled: boolean;
}

/**
 * The selected match spelled out. `selected` is false while the slider only
 * previews row 0, so it does not look chosen. The left border keeps its width so
 * nothing shifts.
 */
function StartMatchSummary({ row, selected }: { row: EventMatchRow; selected: boolean }) {
  return (
    <div
      data-testid={`${START_MATCH_ROW_TESTID_PREFIX}${row.matchKey}`}
      data-selected={selected}
      className={cn(
        "flex items-center justify-between gap-[var(--spacing-sm)] rounded-lg border-l-[3px] px-[var(--spacing-sm)] py-[var(--spacing-xs)]",
        selected ? "border-l-[var(--color-accent)] bg-[var(--sim-picker-selected-bg)]" : "border-l-transparent",
      )}
    >
      <span className="flex min-w-0 flex-col gap-[1px]">
        <span className="text-role-label text-[var(--color-text-primary)]">{matchLabel(row)}</span>
        <span className="numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]">
          {row.redTeams.map((key, index) => (
            <span key={key}>
              {index > 0 ? " " : ""}
              {teamLabel(key)}
            </span>
          ))}
        </span>
        <span className="numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-primary)]">
          {row.blueTeams.map((key, index) => (
            <span key={key}>
              {index > 0 ? " " : ""}
              {teamLabel(key)}
            </span>
          ))}
        </span>
      </span>
      <span className="flex flex-col items-end gap-[1px]">
        <span className="text-role-label text-[var(--color-text-muted)]">{row.played ? START_MATCH_STATUS_PLAYED : START_MATCH_STATUS_UPCOMING}</span>
        <span className="numeric-cell text-role-body whitespace-nowrap text-[var(--color-text-muted)]">
          {row.sortTime !== undefined ? formatScheduledTime(row.sortTime) : ""}
        </span>
      </span>
    </div>
  );
}

/** The pre-schedule stop's summary. It has no match to describe. */
function PreScheduleSummary() {
  return (
    <div
      data-testid={START_MATCH_PRE_SCHEDULE_TESTID}
      data-selected={true}
      className="flex items-center justify-between gap-[var(--spacing-sm)] rounded-lg border-l-[3px] border-l-[var(--color-accent)] bg-[var(--sim-picker-selected-bg)] px-[var(--spacing-sm)] py-[var(--spacing-xs)]"
    >
      <span className="text-role-label text-[var(--color-text-primary)]">{PRE_SCHEDULE_STOP_LABEL}</span>
    </div>
  );
}

/**
 * A slider over the qual schedule, a match number input and a summary. The input
 * takes the match's own number, not the array index, and keeps a local draft so
 * a half typed value does not snap back.
 */
export function StartMatchPicker({
  rows,
  selection,
  onSelect,
  hasPreScheduleStop,
  preScheduleScheduleCount,
  preScheduleDraws,
  inputs,
  startMatchNumber,
  disabled,
}: StartMatchPickerProps) {
  const isPreScheduleSelected = selection?.kind === "preSchedule";
  const disclosureText = isPreScheduleSelected
    ? preScheduleScopeText(preScheduleScheduleCount ?? 0, preScheduleDraws ?? 0)
    : inputs !== null && startMatchNumber !== null
      ? simulationScopeText(inputs, startMatchNumber)
      : START_MATCH_PICKER_HINT;
  const [draft, setDraft] = useState<string | null>(null);

  const selectedMatchKey = selection?.kind === "match" ? selection.matchKey : null;
  const selectedIndex = rows.findIndex((row) => row.matchKey === selectedMatchKey);
  // The slider parks on row 0 with no selection; that is a preview, not a choice.
  const hasSelection = selectedIndex >= 0;
  const activeIndex = hasSelection ? selectedIndex : 0;
  const activeRow = rows[activeIndex];

  // Position 0 is the pre-schedule stop (only when it exists); `i + 1` is `rows[i]`.
  const sliderMin = hasPreScheduleStop ? 0 : 1;
  const sliderValue = isPreScheduleSelected ? 0 : activeIndex + 1;

  // Guarded here too: a programmatic change event gets past `inert` and `disabled`.
  function selectPosition(position: number): void {
    if (disabled) return;
    setDraft(null);
    if (position === 0) {
      // A programmatic event can get past the slider's `min`.
      if (hasPreScheduleStop) onSelect({ kind: "preSchedule" });
      return;
    }
    const row = rows[position - 1];
    if (row) onSelect({ kind: "match", matchKey: row.matchKey });
  }

  function typeMatchNumber(text: string): void {
    if (disabled) return;
    setDraft(text);
    const parsed = Number.parseInt(text, 10);
    if (Number.isNaN(parsed)) return;
    // 0 means the pre-schedule stop, as on the slider.
    if (parsed === 0) {
      if (hasPreScheduleStop) onSelect({ kind: "preSchedule" });
      return;
    }
    // By match number, not position: a schedule can have gaps.
    const row = rows.find((candidate) => candidate.matchNumber === parsed);
    if (row) onSelect({ kind: "match", matchKey: row.matchKey });
  }

  return (
    <div className="flex flex-col gap-[var(--spacing-xs)]">
      <p data-testid={START_MATCH_SCOPE_TESTID} className="text-role-body text-muted-foreground">
        {disclosureText}
      </p>
      <div
        data-testid={START_MATCH_PICKER_TESTID}
        inert={disabled ? true : undefined}
        className={cn("flex flex-col gap-[var(--spacing-sm)]", disabled && "pointer-events-none opacity-60")}
      >
        {activeRow !== undefined && (
          <>
            <div className="flex items-center gap-[var(--spacing-md)]">
              <input
                type="range"
                data-testid={START_MATCH_SLIDER_TESTID}
                aria-label="Start match"
                min={sliderMin}
                max={rows.length}
                step={1}
                value={sliderValue}
                disabled={disabled}
                onChange={(event) => selectPosition(Number(event.target.value))}
                className="min-w-0 flex-1 accent-[var(--color-accent)]"
              />
              <label className="text-role-label flex shrink-0 items-center gap-[var(--spacing-xs)] text-[var(--color-text-muted)]">
                Qual
                <input
                  type="number"
                  data-testid={START_MATCH_NUMBER_INPUT_TESTID}
                  min={sliderMin}
                  value={draft ?? (isPreScheduleSelected ? "0" : String(activeRow.matchNumber))}
                  disabled={disabled}
                  onChange={(event) => typeMatchNumber(event.target.value)}
                  onBlur={() => setDraft(null)}
                  className="numeric-cell text-role-body w-[4.5rem] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-sm)] py-[var(--spacing-xs)] text-[var(--color-text-primary)]"
                />
              </label>
            </div>
            {isPreScheduleSelected ? <PreScheduleSummary /> : <StartMatchSummary row={activeRow} selected={hasSelection} />}
          </>
        )}
        {/* A scheduleless event has no rows, so show the pre-schedule summary alone. */}
        {activeRow === undefined && isPreScheduleSelected && <PreScheduleSummary />}
      </div>
    </div>
  );
}
