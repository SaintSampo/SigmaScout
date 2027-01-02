/**
 * Presentational parts shared by both Locks tabs: cells, Team and Status cells,
 * chips, cutoff display and progress bar.
 *
 * The stat line and the grand total's dashed rule read the same
 * `LedgerCutoffView` through `ledgerCutoffDisplay`, so they cannot disagree.
 *
 * The least a total may print: no total is printed below what the lock math
 * already counts for that row or team (`openCellLines`). A total can otherwise
 * sit a point or two under, because the run ranks the field with its own tie
 * break, not TBA's. This is print only. No distribution, sort, status, range
 * state or cutoff reads a printed figure, so a printed median can sit slightly
 * above the projection its chip was cut at. The verdict drawer shows the raw
 * distribution. At Now during an event, the published total holds interim
 * points that can still fall, so the print is held at what the lock math
 * counts, never at the published total.
 *
 * A class list mixing `text-role-*` with a colour custom property must be a
 * plain string: `cn()` drops the role class.
 */
import { payoutPercentiles } from "../../../../../packages/core/districts/pointSummary.js";
import { Link } from "@tanstack/react-router";
import { TableCell } from "@/components/ui/table";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import {
  districtLedgerRookieBonusLine,
  DISTRICT_LEDGER_CAPACITY_NOT_PUBLISHED,
  DISTRICT_LEDGER_CUTOFF_LABELS,
  DISTRICT_LEDGER_RUN_PROGRESS_LABEL,
  DISTRICT_LEDGER_DECLINED_LABEL,
  DISTRICT_LEDGER_LOCKED_AWARD_LABEL,
  DISTRICT_LEDGER_STAGE_WORDS,
  DISTRICT_LEDGER_STATUS_LABELS,
  DISTRICT_LEDGER_SELECTION_ROUTE_WORDS,
  DISTRICT_LEDGER_PENDING_CELL,
  DISTRICT_LEDGER_UNAVAILABLE_CELL,
  CHAMP_LEDGER_CUTOFF_PENDING_FIGURE,
  CHAMP_LEDGER_NO_CALL_REASONS,
  CHAMP_LEDGER_RANGE_CALL_LABELS,
  CHAMP_LEDGER_RANGE_PENDING_DESCRIPTION,
  champLedgerNoCallDescription,
  districtLedgerFinalFigure,
  districtLedgerCutoffFigure,
  districtLedgerCutoffLikelyText,
  districtLedgerCutoffRange,
  DISTRICT_LEDGER_CUTOFF_WARNING,
  DISTRICT_LEDGER_CUTOFF_RANGE_WARNING,
  districtLedgerRunProgressText,
  districtLedgerSelectionSettledLine,
  DISTRICT_LEDGER_NOT_PICKED_ALLIANCE_LINE,
  DISTRICT_LEDGER_NOT_PICKED_LINE,
  DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS,
  districtLedgerOutcomeRunCount,
  districtLedgerRangeWords,
} from "./districtLedgerCopy.js";
import type { LedgerRunProgress } from "./ledgerRunProgress.js";
import {
  districtPlayoffBestGuess,
  districtSelectionHeadline,
  districtSelectionSettledRoute,
  type DistrictCellPricing,
} from "../../../../../packages/client/locks/districtLedgerOutcomes.js";
import {
  type DistrictLedgerShownResult,
  type DistrictLedgerShownStatusKey,
} from "../../../../../packages/client/locks/districtFieldOverlay.js";
import type { DistrictEventStage, DistrictLedgerCell } from "../../../../../packages/client/locks/districtLedgerRows.js";
import type { LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";

/**
 * Boxed cell classes; the fills are in `theme.css`. The open cell is sky, not
 * the award blue: sky stays distinct from epic purple under deuteranopia. Plain
 * strings, never through `cn()`.
 */
export const FINAL_CELL_CLASS = "district-ledger-cell district-ledger-cell--final";
export const OPEN_CELL_CLASS =
  "district-ledger-cell district-ledger-cell--open focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";
export const OPEN_CELL_BOLD_CLASS = "district-ledger-cell__figure whitespace-nowrap";
export const OPEN_CELL_SMALL_CLASS = "district-ledger-cell__small";
export const UNAVAILABLE_CELL_CLASS = "district-ledger-cell--unavailable";

/** The first column. It scrolls with the table; it is not pinned. */
const TEAM_CELL_CLASS = "bg-[var(--color-bg-surface)] align-middle";

/** The status word always shows beside the colour. */
const STATUS_CHIP_MODIFIER: Record<DistrictLedgerShownStatusKey, string> = {
  prequalified: "lock-status-chip--prequalified",
  locked: "lock-status-chip--locked",
  // Styled by the Out of range rule in `theme.css`.
  declined: "lock-status-chip--declined",
  inRange: "lock-status-chip--in-range",
  outOfRange: "lock-status-chip--out-of-range",
  lockedOut: "lock-status-chip--locked-out",
};

export function statusChipClass(status: DistrictLedgerShownStatusKey): string {
  return `lock-status-chip ${STATUS_CHIP_MODIFIER[status]}`;
}

/** Declined sits outside `DISTRICT_LEDGER_STATUS_LABELS` because tests iterate that record and Declined shows only on the Live view. */
function shownStatusLabel(status: DistrictLedgerShownStatusKey): string {
  return status === "declined" ? DISTRICT_LEDGER_DECLINED_LABEL : DISTRICT_LEDGER_STATUS_LABELS[status];
}

/** A withheld In range or Out of range call. */
export interface StatusPlaceholder {
  readonly kind: "pending" | "no-call";
  readonly label: string;
  readonly description: string;
}

/** The withheld chip for one team, or `undefined`. One mapping for both tabs. */
export function ledgerRangeCallChip(
  rangeCall: "pending" | "noCall" | undefined,
  noCallReason: keyof typeof CHAMP_LEDGER_NO_CALL_REASONS | undefined
): StatusPlaceholder | undefined {
  if (rangeCall === "pending") {
    return { kind: "pending", label: CHAMP_LEDGER_RANGE_CALL_LABELS.pending, description: CHAMP_LEDGER_RANGE_PENDING_DESCRIPTION };
  }
  if (rangeCall === "noCall" && noCallReason !== undefined) {
    return { kind: "no-call", label: CHAMP_LEDGER_RANGE_CALL_LABELS.noCall, description: champLedgerNoCallDescription(noCallReason) };
  }
  return undefined;
}


/**
 * The Status cell's content, shared with the phone list. The chance line arrives
 * already decided (`districtLedgerChances.ts`), so a guarantee never carries a
 * number. `awardLabel` names the award; the default is `Locked · award`.
 */
export function StatusBadge({ status, chanceLine, awardLabel, placeholder }: Omit<Parameters<typeof StatusCell>[0], "rowSpan">) {
  if (placeholder !== undefined) {
    return (
      <div className="flex flex-col items-start gap-[var(--spacing-xs)]">
        <span className="lock-status-chip lock-status-chip--withheld" title={placeholder.description}>
          {placeholder.label}
          <span className="sr-only">. {placeholder.description}</span>
        </span>
      </div>
    );
  }
  if (status === undefined || status.status === "capacityUnknown") {
    return <span className="text-[var(--color-text-muted)]">{DISTRICT_LEDGER_CAPACITY_NOT_PUBLISHED}</span>;
  }
  // An open team with a chance shows the chance alone: "In range" beside "under 5%" read as a contradiction.
  if (chanceLine !== undefined && (status.status === "inRange" || status.status === "outOfRange")) {
    const percent = /^(\d+)%/.exec(chanceLine);
    return (
      <div className="flex w-24 flex-col gap-1 md:w-[112px]">
        <span className="font-semibold whitespace-nowrap" data-testid="district-ledger-chance">
          {chanceLine}
        </span>
        {/* Never drawn full: a chance is never a promise. */}
        <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-inset)]">
          <span className="block h-1.5 rounded-full bg-[var(--color-text-muted)]" style={{ width: `${percent === null ? 2 : Math.min(99, Number(percent[1]))}%` }} />
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-[var(--spacing-xs)]">
      <span className={statusChipClass(status.status)}>{status.byAward ? (awardLabel ?? DISTRICT_LEDGER_LOCKED_AWARD_LABEL) : shownStatusLabel(status.status)}</span>
      {chanceLine !== undefined && (
        <span className="district-ledger-team-meta whitespace-nowrap" data-testid="district-ledger-chance">
          {chanceLine}
        </span>
      )}
    </div>
  );
}

export function StatusCell(props: {
  status: DistrictLedgerShownResult | undefined;
  rowSpan: number;
  chanceLine: string | undefined;
  awardLabel?: string;
  /** Replaces In range or Out of range while the call is withheld. It wins over `status`. */
  placeholder?: StatusPlaceholder;
}) {
  const { status, rowSpan, placeholder } = props;
  const dataStatus = placeholder !== undefined ? placeholder.kind : status === undefined || status.status === "capacityUnknown" ? undefined : status.status;
  return (
    <TableCell rowSpan={rowSpan} data-testid="district-ledger-status-cell" data-status={dataStatus} className={`whitespace-nowrap align-middle${dataStatus === undefined ? " text-[var(--color-text-muted)]" : ""}`}>
      <StatusBadge {...props} />
    </TableCell>
  );
}

/** The stage key a row prints: the earliest category still open, or "done". */
export function stageWordKey(stage: DistrictEventStage): keyof typeof DISTRICT_LEDGER_STAGE_WORDS {
  if (!stage.started && !stage.final.qual) return "unstarted";
  if (!stage.final.qual) return "quals";
  if (!stage.final.alliance) return "selection";
  if (!stage.final.elim) return "playoffs";
  if (!stage.final.award) return "awards";
  return "done";
}

/** The stage word for that key. */
export function stageWord(stage: DistrictEventStage): string {
  return DISTRICT_LEDGER_STAGE_WORDS[stageWordKey(stage)];
}

/** What one `LedgerCutoffView` puts on screen, for both the stat line and the grand total plot. */
export interface LedgerCutoffDisplay {
  readonly label: string;
  /** The tilde figure, the bare integer, or a placeholder where there is no cutoff. */
  readonly figure: string;
  /** Absent while running, at a settled or missing cutoff, and where the rounded ends match. */
  readonly likelyText: string | undefined;
  /** Where the dashed rule goes, if anywhere. */
  readonly markedPosition: number | undefined;
  /** Why no cutoff can be drawn (`unavailable` only). */
  readonly reason: string | undefined;
}

export function ledgerCutoffDisplay(view: LedgerCutoffView): LedgerCutoffDisplay {
  const { cutoff, likely, districtOnly } = view;
  const predictedLabel = districtOnly ? DISTRICT_LEDGER_CUTOFF_LABELS.predictedDistrictOnly : DISTRICT_LEDGER_CUTOFF_LABELS.predicted;
  if (cutoff.kind === "capacityUnknown") {
    return {
      label: DISTRICT_LEDGER_CUTOFF_LABELS.capacityUnknown,
      figure: "—",
      likelyText: undefined,
      markedPosition: undefined,
      reason: undefined,
    };
  }
  if (cutoff.kind === "absent") {
    return {
      label: predictedLabel,
      figure: "—",
      likelyText: undefined,
      markedPosition: undefined,
      reason: undefined,
    };
  }
  // Pending and unavailable draw no rule and never print the midpoint meanwhile.
  if (cutoff.kind === "pending") {
    return {
      label: DISTRICT_LEDGER_CUTOFF_LABELS.predicted,
      figure: CHAMP_LEDGER_CUTOFF_PENDING_FIGURE,
      likelyText: undefined,
      markedPosition: undefined,
      reason: undefined,
    };
  }
  if (cutoff.kind === "unavailable") {
    return {
      label: DISTRICT_LEDGER_CUTOFF_LABELS.predicted,
      figure: DISTRICT_LEDGER_UNAVAILABLE_CELL,
      likelyText: undefined,
      markedPosition: undefined,
      reason: CHAMP_LEDGER_NO_CALL_REASONS[cutoff.reason],
    };
  }
  const isFinal = cutoff.kind === "final";
  return {
    label: isFinal ? DISTRICT_LEDGER_CUTOFF_LABELS.settled : predictedLabel,
    figure: districtLedgerCutoffFigure(cutoff.points, isFinal),
    // A settled cutoff carries no range, whatever was passed in.
    likelyText: isFinal || likely === undefined ? undefined : districtLedgerCutoffLikelyText(likely.p10, likely.p90),
    markedPosition: cutoff.points,
    reason: undefined,
  };
}

/**
 * The two lines a blue cell prints. The top line is points: the range 8 of 10
 * runs land in, or one number. The small line appears only where one event
 * decides the points, and says that event in words.
 *
 * `least` is for totals only: the printed range never starts below it.
 */
export function openCellLines(
  cell: Extract<DistrictLedgerCell, { kind: "open" }>,
  pricing?: DistrictCellPricing,
  least?: number
): { bold: string; small: string | undefined } {
  if (cell.cell === "elim" && cell.notPicked === true) return { bold: "0", small: DISTRICT_LEDGER_NOT_PICKED_LINE };

  // A lumpy category prints payouts a run really paid; a smooth one prints percentiles.
  const lumpy = cell.cell === "elim" || cell.cell === "alliance" || cell.cell === "award";
  const raw = lumpy || cell.summary.form !== "median" ? payoutPercentiles(cell.distribution.counts, cell.distribution.denominator) : cell.summary.percentiles;
  const held = least === undefined || !Number.isFinite(least) ? raw : heldPercentiles(raw, least);
  const bold = districtLedgerRangeWords(held.p10, held.p90);
  // Never 0 or 100 runs: an unseen outcome can still happen.
  const inRuns = (chance: number): string => {
    const count = districtLedgerOutcomeRunCount(chance);
    return count < 1 ? "in under 1 of 100 runs" : `in ${String(Math.min(count, 99))} of 100 runs`;
  };

  if (cell.cell === "elim") {
    if (cell.securedAtLeast !== undefined && Math.round(cell.securedAtLeast) > 0) return { bold, small: `${String(Math.round(cell.securedAtLeast))} already won` };
    const guess = districtPlayoffBestGuess(cell, pricing);
    if (guess === undefined) return { bold, small: undefined };
    if (guess.id === "notPicked") {
      // 100 minus the not picked runs, so this line and the drawer's always add to 100.
      const onAlliance = 100 - districtLedgerOutcomeRunCount(guess.chance);
      return { bold, small: onAlliance < 1 ? "on an alliance in under 1 of 100 runs" : `on an alliance in ${String(onAlliance)} of 100 runs` };
    }
    return { bold, small: `most likely ${DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS[guess.id]}` };
  }
  if (cell.cell === "alliance") {
    const selection = cell.selection;
    if (selection !== undefined) {
      // Once alliances are announced, name the route that earned the points.
      const settled = districtSelectionSettledRoute(selection);
      if (settled !== undefined) return { bold, small: districtLedgerSelectionSettledLine(settled.id, settled.allianceNumber) };
      // On no announced alliance is a fact, so no run count.
      if (selection.draftFixed && selection.routes.notSelectedDraws >= selection.denominator) return { bold, small: DISTRICT_LEDGER_NOT_PICKED_ALLIANCE_LINE };
      const headline = districtSelectionHeadline(selection);
      return { bold, small: `${DISTRICT_LEDGER_SELECTION_ROUTE_WORDS[headline.id].bold} ${inRuns(headline.chance)}` };
    }
    return cell.summary.form === "chance" ? { bold, small: `picked ${inRuns(cell.summary.chance)}` } : { bold, small: undefined };
  }
  if (cell.cell === "award" && cell.summary.form === "chance") return { bold, small: `award ${inRuns(cell.summary.chance)}` };
  return { bold, small: undefined };
}

/**
 * Percentiles held at `least`. The high end moves only if the median did, and
 * then only up to it.
 */
function heldPercentiles(percentiles: { readonly p10: number; readonly p50: number; readonly p90: number }, least: number): { p10: number; p50: number; p90: number } {
  const p50 = Math.max(percentiles.p50, least);
  return {
    p10: Math.max(percentiles.p10, least),
    p50,
    p90: p50 > percentiles.p50 ? Math.max(percentiles.p90, p50) : percentiles.p90,
  };
}

export interface CellInteraction {
  readonly openCellId: string | undefined;
  readonly onToggle: (cellId: string) => void;
}

export function LedgerCell({
  cell,
  interaction,
  variant,
  pricing,
  least,
}: {
  cell: DistrictLedgerCell;
  interaction: CellInteraction;
  variant?: "total";
  /** Lets a category cell's small line read the drawer's outcome rows. Totals pass none. */
  pricing?: DistrictCellPricing;
  /** The least a total may print (module header). Totals only, print only. */
  least?: number | undefined;
}) {
  const box = variant === "total" ? ` district-ledger-cell--${variant}` : "";
  if (cell.kind === "final") {
    return (
      <TableCell data-cell="final" data-cell-id={cell.id} className="numeric-cell">
        <div className={`${FINAL_CELL_CLASS}${box}`}>{districtLedgerFinalFigure(cell.earned, cell.upTo === true)}</div>
      </TableCell>
    );
  }
  if (cell.kind === "unavailable") {
    // Pending (still arriving) and unavailable differ by word. Neither is a button.
    const pending = cell.pending === true;
    return (
      <TableCell data-cell={pending ? "pending" : "unavailable"} data-cell-id={cell.id} className="numeric-cell">
        <span className={UNAVAILABLE_CELL_CLASS}>{pending ? DISTRICT_LEDGER_PENDING_CELL : DISTRICT_LEDGER_UNAVAILABLE_CELL}</span>
      </TableCell>
    );
  }
  const lines = openCellLines(cell, pricing, least);
  return (
    <TableCell data-cell="open" data-cell-id={cell.id} className="numeric-cell">
      {/* A real button: focusable, two lines, never hue alone. */}
      <button
        type="button"
        aria-expanded={interaction.openCellId === cell.id}
        onClick={() => interaction.onToggle(cell.id)}
        className={`${OPEN_CELL_CLASS}${box}`}
      >
        <span className={OPEN_CELL_BOLD_CLASS}>{lines.bold}</span>
        {lines.small !== undefined && <span className={OPEN_CELL_SMALL_CLASS}>{lines.small}</span>}
      </button>
    </TableCell>
  );
}

/** What the Team cell reads off a row model. Structural, so both tabs' models fit. */
export interface LedgerTeamCellTeam {
  readonly teamNumber: number;
  readonly nickname: string;
  /** How many table rows the team spans. */
  readonly rowCount: number;
  readonly position: number;
  /** Points earned by the position: district tier on the district tab, all tiers on the champ tab. */
  readonly earnedAtPosition: number;
  readonly hasOpenCategory: boolean;
  readonly projection: number;
  readonly rookieBonus: number;
}

export function TeamCell({
  team,
  season,
  algorithm,
}: {
  team: LedgerTeamCellTeam;
  season: number;
  algorithm: PublishedAlgorithmId;
}) {
  return (
    <TableCell rowSpan={Math.max(team.rowCount, 1)} data-testid="district-ledger-team-cell" className={TEAM_CELL_CLASS}>
      {/* The rank has its own slot so numbers and names line up. */}
      <div className="flex min-w-0 max-w-[212px] items-center gap-[var(--spacing-sm)]">
        <span className="w-7 shrink-0 text-[13px] text-[var(--color-text-muted)] tabular-nums" data-testid="district-ledger-team-rank">
          {String(team.position)}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate">
            <span className="district-ledger-team-number">
              <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }}>
                {team.teamNumber}
              </Link>
            </span>{" "}
            <span className="district-ledger-team-name">{team.nickname}</span>
          </span>
          <span className="district-ledger-team-meta whitespace-nowrap">{String(Math.round(team.earnedAtPosition))} points earned</span>
          {team.rookieBonus > 0 && (
            <span className="district-ledger-team-meta whitespace-nowrap" data-testid="district-ledger-rookie-bonus">
              {districtLedgerRookieBonusLine(Math.round(team.rookieBonus))}
            </span>
          )}
        </div>
      </div>
    </TableCell>
  );
}

/** The navigate cast for a control that does not own its route's search type. */
export type DistrictLedgerNavigate = (opts: {
  search: (prev: Record<string, unknown>) => Record<string, unknown>;
  replace?: boolean;
  /** Always false here: otherwise clicking a cell jumps the page to the top. */
  resetScroll?: boolean;
}) => Promise<void>;

/** The run progress bar: determinate during the per event run, a sweep otherwise. Colour lives in `theme.css`. */
export function LedgerRunProgressBar({ progress }: { progress: LedgerRunProgress }) {
  if (progress.kind === "determinate") {
    return (
      <div
        role="progressbar"
        aria-label={DISTRICT_LEDGER_RUN_PROGRESS_LABEL}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.completed}
        aria-valuetext={districtLedgerRunProgressText(progress.completed, progress.total)}
        data-testid="district-ledger-run-progress"
        data-progress={progress.kind}
        className="locks-progress"
      >
        <div className="locks-progress-fill" style={{ width: `${String((progress.completed / progress.total) * 100)}%` }} />
      </div>
    );
  }
  return (
    <div
      role="progressbar"
      aria-label={DISTRICT_LEDGER_RUN_PROGRESS_LABEL}
      aria-busy="true"
      data-testid="district-ledger-run-progress"
      data-progress={progress.kind}
      className="locks-progress locks-progress--indeterminate"
    >
      <div className="locks-progress-fill" />
    </div>
  );
}

/** The cutoff: its label, the figure or range, any reason, and the warning beside a prediction. */
export function CutoffStatLine({ cutoff }: { cutoff: LedgerCutoffView }) {
  const display = ledgerCutoffDisplay(cutoff);
  const predicted = cutoff.cutoff.kind === "predicted";
  const range = predicted && display.likelyText !== undefined && cutoff.likely !== undefined ? districtLedgerCutoffRange(cutoff.likely.p10, cutoff.likely.p90) : undefined;
  const figure = "text-[20px] leading-tight font-semibold text-[var(--color-text-primary)] tabular-nums";
  return (
    <div data-testid="district-ledger-stat-line" className="flex flex-col gap-0.5 text-[13px] text-[var(--color-text-muted)]">
      <span className="flex flex-wrap items-baseline gap-x-[var(--spacing-sm)]">
        {display.label}{" "}
        {/* A range where there is one, never a single number that could read as a safe total. */}
        {range !== undefined ? (
          <b className={figure} data-testid="district-ledger-cutoff-likely">
            {range}
          </b>
        ) : (
          <b className={figure}>{display.figure}</b>
        )}
        {display.reason !== undefined && (
          <span className="district-ledger-team-meta" data-testid="district-ledger-cutoff-reason">
            {" "}
            · {display.reason}
          </span>
        )}
      </span>
      {predicted && <span data-testid="district-ledger-cutoff-warning">{range !== undefined ? DISTRICT_LEDGER_CUTOFF_RANGE_WARNING : DISTRICT_LEDGER_CUTOFF_WARNING}</span>}
    </div>
  );
}

/** The grand total's content, without its own `<td>`. */
export function GrandTotalContent({
  cell,
  interaction,
  least,
}: {
  cell: DistrictLedgerCell;
  interaction: CellInteraction;
  /** The least the total may print (module header). Print only. */
  least?: number | undefined;
}) {
  if (cell.kind === "final") {
    return (
      <span data-cell="final" data-cell-id={cell.id} className={`${FINAL_CELL_CLASS} district-ledger-cell--grand`}>
        {String(Math.round(cell.earned))}
      </span>
    );
  }
  if (cell.kind === "unavailable") {
    const pending = cell.pending === true;
    return (
      <span data-cell={pending ? "pending" : "unavailable"} data-cell-id={cell.id} className={UNAVAILABLE_CELL_CLASS}>
        {pending ? DISTRICT_LEDGER_PENDING_CELL : DISTRICT_LEDGER_UNAVAILABLE_CELL}
      </span>
    );
  }
  const lines = openCellLines(cell, undefined, least);
  return (
    <button
      type="button"
      data-cell="open"
      data-cell-id={cell.id}
      aria-expanded={interaction.openCellId === cell.id}
      onClick={() => interaction.onToggle(cell.id)}
      className={`${OPEN_CELL_CLASS} district-ledger-cell--grand`}
    >
      <span className={OPEN_CELL_BOLD_CLASS}>{lines.bold}</span>
      {lines.small !== undefined && <span className={OPEN_CELL_SMALL_CLASS}>{lines.small}</span>}
    </button>
  );
}
