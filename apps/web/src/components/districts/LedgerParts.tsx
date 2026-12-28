/**
 * The ledger's SHARED presentational parts: the class constants, the two cell
 * renderers, the Team and Status cells, the chips and the cell key, the cutoff
 * display, and the controls card.
 *
 * A MECHANICAL EXTRACTION from `DistrictLedger.tsx` with no behaviour change
 * (quick task 260925-xab). The Champ Locks tab is the same ledger with two rows
 * per team instead of one row per event, so every one of these parts is shared
 * rather than copied; `DistrictLedger.test.tsx`'s 1958-line suite passes
 * UNTOUCHED, which is the proof the District Locks tab's rendered
 * output did not move.
 *
 * `StatusCell` takes an `awardLabel`, so the champ tier can print
 * `Locked · winner` for the DCMP winning alliance. Absent keeps the shipped
 * `Locked · award`.
 *
 * THE DRAWER IS ONE VERDICT PANE (sketch 025 variant A, quick task 261006-lxp),
 * built in `ledgerVerdict.ts` and rendered by `LedgerVerdictDrawer.tsx`. Its
 * tier follows the row the clicked cell came from, so the DCMP's outcome lists
 * are priced at the 3x weight by the outcome builders themselves rather than by
 * a second table of point values.
 *
 * ONE CUTOFF FEEDS TWO SURFACES (quick task 260926-37q). `ControlsCard` and the
 * verdict drawer both take the SAME `LedgerCutoffView`, and both read it
 * through the one `ledgerCutoffDisplay` below, so the stat line's figure and
 * the grand total's dashed rule are one value rendered twice. They previously
 * printed two different quantities and neither of them sat between the teams
 * the tab had just called In range and Out of range. On BOTH tabs that view
 * and the chips beside it now come from one range state (`ledgerRangeState.ts`,
 * quick tasks 260927-6bf and 261004-uw4), so the withheld chip, the withheld
 * counts and the two non figure arms below are shared parts as well.
 *
 * THE LEAST A TOTAL MAY PRINT (quick task 261012-mw2, the orchestrator's
 * decision of 2026-10-12). No event total, Subtotal or grand total is PRINTED
 * below what the lock math already counts for that row or team. The rule is
 * in one place, `openCellLines`, which takes an optional least and prints a
 * low end no lower than it and a high end never below the low end.
 *   WHAT THE LEAST IS, handed in by the two tab components. For an event
 *   total, its row's `rowCountedPoints` (`districtLedgerRows.ts`): the earned
 *   points of every category final in the row's stage, and its Playoffs
 *   category at its floor. For a Champ Locks row's Subtotal, that row's
 *   `countedAtPosition`. For a grand total and the Team cell's median, what
 *   the lock math counts for the team: on the District Locks tab the sum of
 *   `rowCountedPoints` over the team's rows, on the Champ Locks tab the status
 *   model's own floor. It is a proven least and not a prediction.
 *   WHY A TOTAL CAN SIT UNDER IT AT ALL. Not because of the secured playoff
 *   points: the run ranks the field itself, with a tie break that is not
 *   TBA's, so for some teams its qualification points sit a point or two
 *   under the number TBA has already posted. On the local 2026 PNW fixture's
 *   48 playoff stops, 1,512 team stops with an open grand total, a low end
 *   printed below the earned figure 154 times and a median 110 times on each
 *   tab, and an event total and a Champ Locks District points Subtotal below
 *   their own row's counted points as often. With the rule each count is 0
 *   (`LedgerParts.test.tsx`, gated on the local event files).
 *   IT IS PRINT ONLY. No distribution, cell summary, projection, status,
 *   range state or predicted cutoff is handed the least or reads a printed
 *   figure: the sort, In range and Out of range, and the cutoff all still
 *   read the run's own median. So a row's printed median can read above the
 *   projection its chip was cut at, by the point or two the rule adds. The
 *   verdict drawer is not handed it either: its tiles and its histogram show
 *   the distribution itself.
 *   AT NOW, WHILE AN EVENT IS UNDER WAY, the earned figure a Team cell prints
 *   is the published total, which holds TBA's interim numbers for categories
 *   that are still open and can still fall. The print is held at what the
 *   lock math counts, never at the published total, so there the median can
 *   read below the earned figure as it could before. At every rewound stop
 *   and on a finished event the two are one number.
 *
 * Every `data-testid`, every class string and every text-role class is
 * unchanged, and every class list that mixes a `text-role-*` class with a
 * colour custom property stays a PLAIN STRING — tailwind-merge drops the role
 * class when such a list goes through `cn()` and only a screenshot catches it
 * (project memory `project_cn_drops_text_role_classes`).
 */
import { payoutPercentiles } from "../../../../../packages/core/districts/pointSummary.js";
import { Link } from "@tanstack/react-router";
import { TableCell } from "@/components/ui/table";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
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
} from "./districtLedgerOutcomes.js";
import {
  type DistrictLedgerShownResult,
  type DistrictLedgerShownStatusKey,
} from "./districtFieldOverlay.js";
import type { DistrictEventStage, DistrictLedgerCell } from "./districtLedgerRows.js";
import type { LedgerCutoffView } from "./predictedCutoff.js";

/**
 * THE BOXED CELL (sketch 021 variant A, restyled 2026-09-25 by 260925-hr9).
 *
 * Both fills live in `theme.css` under `.district-ledger-cell*`, which adds NO
 * palette entry: the grey is `--color-bg-inset` under `--color-text-muted`, and
 * the blue is the SHIPPED SKY rare pair. Sky rather than the
 * `--lock-status-locked-award-*` blue this cell wore before: the sketch's blue
 * is sky, and the tier palette's own note makes sky load-bearing against the
 * epic purple under deuteranopia. On THIS tab the rare pair carries no tier
 * meaning (an award-locked team wears the locked GREEN pair), so it is free to
 * mean "still open, click to see".
 *
 * Written as PLAIN STRINGS, never passed through `cn()`: tailwind-merge drops a
 * `text-role-*` class sitting beside an arbitrary `var()` colour class, and only a
 * screenshot catches it (project memory `project_cn_drops_text_role_classes`).
 */
export const FINAL_CELL_CLASS = "district-ledger-cell district-ledger-cell--final";
export const OPEN_CELL_CLASS =
  "district-ledger-cell district-ledger-cell--open focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";
export const OPEN_CELL_BOLD_CLASS = "district-ledger-cell__figure whitespace-nowrap";
export const OPEN_CELL_SMALL_CLASS = "district-ledger-cell__small";
export const UNAVAILABLE_CELL_CLASS = "district-ledger-cell--unavailable";

/**
 * The first column. NOT PINNED since sketch 025 (Jacob, 2026-10-06): the Team
 * cell scrolls with the table's own horizontal scroller like every other cell.
 * It keeps the surface background and the vertical alignment.
 */
export const TEAM_CELL_CLASS = "bg-[var(--color-bg-surface)] align-middle";

/**
 * The chip modifier per status, in the shipped `statusChipClass` shape: a
 * `Record` lookup plus a base class. Every value is a CSS class bound to a
 * shipped custom property in `theme.css`; this file writes no colour at all.
 *
 * The status WORD always stays visible beside the colour — colour is never the
 * only encoding, which is the shipped champ tab's own stated rule.
 */
const STATUS_CHIP_MODIFIER: Record<DistrictLedgerShownStatusKey, string> = {
  prequalified: "lock-status-chip--prequalified",
  locked: "lock-status-chip--locked",
  // Drawn by the Out of range rule itself in `theme.css`: one declaration block, a second selector.
  declined: "lock-status-chip--declined",
  inRange: "lock-status-chip--in-range",
  outOfRange: "lock-status-chip--out-of-range",
  lockedOut: "lock-status-chip--locked-out",
};

export function statusChipClass(status: DistrictLedgerShownStatusKey): string {
  return `lock-status-chip ${STATUS_CHIP_MODIFIER[status]}`;
}

/**
 * The word a shown status prints. Declined (quick task 261005-04t, D-06) lives
 * beside the five labels rather than inside them, because tests iterate that
 * record's values and Declined is shown only on the Live view's field.
 */
function shownStatusLabel(status: DistrictLedgerShownStatusKey): string {
  return status === "declined" ? DISTRICT_LEDGER_DECLINED_LABEL : DISTRICT_LEDGER_STATUS_LABELS[status];
}

/** A withheld In range or Out of range call, on either tab, as `StatusCell` renders it: the neutral chip's word and its accessible description. */
export interface StatusPlaceholder {
  readonly kind: "pending" | "no-call";
  readonly label: string;
  readonly description: string;
}

/**
 * THE WITHHELD CHIP for one team, or `undefined` where its call is not
 * withheld. ONE mapping for both tabs (quick task 261004-uw4): `pending` is
 * the neutral word while the simulated line is still being computed, and
 * `noCall` names the terminal reason no line can be drawn.
 */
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
 * The Status cell: a chip for the five statuses, plain text with NO chip for
 * the honest capacity-not-published state, and — for an In range or Out of
 * range team alone — one line underneath carrying its chance of qualifying on
 * district points.
 *
 * THE CHANCE LINE IS PASSED IN ALREADY DECIDED. Whether a status prints one at
 * all is `districtLedgerChances.ts`'s call and the wording is
 * `districtLedgerCopy.ts`'s; this component neither compares a status nor
 * formats a percentage, so the rule that a guarantee never carries a number
 * beside it lives in one tested place rather than in a JSX condition.
 *
 * `awardLabel` NAMES THE KIND OF AWARD. Absent it reads the shipped
 * `Locked · award`, which is the only variant the district tier has; the champ
 * tier supplies `Locked · winner` for the DCMP winning alliance.
 *
 * The line wears the Team cell's own small muted meta class, as a PLAIN STRING
 * rather than through `cn()` — the recorded tailwind-merge trap.
 */
/** What the Status cell holds, without the table cell around it, so the phone list prints the same chip and line. */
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
  // A team still open with a chance shows the chance alone: which side of the line it sits on is drawn by the list, and "In range" beside "under 5%" read as a contradiction.
  if (chanceLine !== undefined && (status.status === "inRange" || status.status === "outOfRange")) {
    const percent = /^(\d+)%/.exec(chanceLine);
    return (
      <div className="flex w-[112px] flex-col gap-1">
        <span className="font-semibold whitespace-nowrap" data-testid="district-ledger-chance">
          {chanceLine}
        </span>
        {/* Never drawn full: a chance is never a promise. A chance under the floor has no number to draw. */}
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
  /**
   * THE WITHHELD CALL (quick tasks 260927-6bf and 261004-uw4): a neutral chip
   * in place of In range or Out of range while the simulated line is pending,
   * or where no line can be drawn. It wins over `status` and carries no chance
   * line. Both tabs pass it, built by `ledgerRangeCallChip`.
   */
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

/**
 * WHICH stage word a row prints: the earliest category still open, or "final".
 *
 * The KEY rather than the word, so a caller that needs the key itself — the
 * champ tab's District points row folds several events' stages into one small
 * line through `champLedgerDistrictSourceLine`, which looks the word up in
 * `DISTRICT_LEDGER_STAGE_WORDS` itself — reads this rule rather than copying
 * its five branches (quick task 260925-xab).
 */
export function stageWordKey(stage: DistrictEventStage): keyof typeof DISTRICT_LEDGER_STAGE_WORDS {
  if (!stage.started && !stage.final.qual) return "unstarted";
  if (!stage.final.qual) return "quals";
  if (!stage.final.alliance) return "selection";
  if (!stage.final.elim) return "playoffs";
  if (!stage.final.award) return "awards";
  return "done";
}

/** The stage WORD the Event cell prints: the earliest category still open, or "final". */
export function stageWord(stage: DistrictEventStage): string {
  return DISTRICT_LEDGER_STAGE_WORDS[stageWordKey(stage)];
}

/** What one `LedgerCutoffView` puts on a screen: the same four strings on the stat line and on the grand total plot, derived ONCE. */
export interface LedgerCutoffDisplay {
  readonly label: string;
  /** The tilde prefixed figure, the bare integer, or the em dash where there is no cutoff. */
  readonly figure: string;
  /** The likely range, or `undefined` while the run is in flight, at a settled or absent cutoff, and where the two rounded ends coincide. */
  readonly likelyText: string | undefined;
  /** Where the dashed rule is drawn, or `undefined` where none is drawn at all. */
  readonly markedPosition: number | undefined;
  /** The stat line's small text naming why no cutoff can be drawn, for the `unavailable` arm alone. */
  readonly reason: string | undefined;
}

/**
 * The ONE derivation both surfaces read.
 *
 * The stat line and the dashed rule cannot print different words or different
 * numbers, because there is one function and one input — which is the whole
 * point of `LedgerCutoffView` (quick task 260926-37q).
 */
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
  // THE TWO NON FIGURES, on either tab (quick tasks 260927-6bf and
  // 261004-uw4): a line still being simulated prints a word and draws no rule,
  // and a line that cannot be drawn prints "not available" with its reason and
  // draws no rule. Neither ever prints the midpoint in the meantime.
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
    // A SETTLED CUTOFF CARRIES NO RANGE, whatever the caller passed: there is
    // nothing left to vary, and a range there would be stale by construction.
    likelyText: isFinal || likely === undefined ? undefined : districtLedgerCutoffLikelyText(likely.p10, likely.p90),
    markedPosition: cutoff.points,
    reason: undefined,
  };
}

/**
 * The two lines a blue cell prints. ONE RULE for every cell:
 *
 * - The top line is always POINTS: the range 8 of 10 runs land in, or one
 *   number where the runs agree.
 * - The small line appears only where one event decides the points, and says
 *   that event in words: being picked, winning an award, the likeliest playoff
 *   finish. A cell with no such event (qualification, any total) has none.
 *
 * No tilde, no "likely", no "pays", no bare percent: the key above the table
 * says once what a blue range is.
 *
 * A team on no alliance once selection is final reads 0 and says why: only a
 * backup call can pay it. A playoff cell whose alliance has already won some
 * points says how many, since that part is proven.
 *
 * `least` is what the lock math already counts for the total this cell
 * belongs to. Only the print reads it: the range never starts below it.
 * Totals pass it; a category cell passes none.
 */
export function openCellLines(
  cell: Extract<DistrictLedgerCell, { kind: "open" }>,
  pricing?: DistrictCellPricing,
  least?: number
): { bold: string; small: string | undefined } {
  if (cell.cell === "elim" && cell.notPicked === true) return { bold: "0", small: DISTRICT_LEDGER_NOT_PICKED_LINE };

  // A lumpy category prints payouts a run really paid; a smooth one prints its published percentiles.
  const lumpy = cell.cell === "elim" || cell.cell === "alliance" || cell.cell === "award";
  const raw = lumpy || cell.summary.form !== "median" ? payoutPercentiles(cell.distribution.counts, cell.distribution.denominator) : cell.summary.percentiles;
  const held = least === undefined || !Number.isFinite(least) ? raw : heldPercentiles(raw, least);
  const bold = districtLedgerRangeWords(held.p10, held.p90);
  // A count the cell prints as a chance never reads 0 or 100: a run that never happened in the sample can still happen.
  const inRuns = (chance: number): string => {
    const count = districtLedgerOutcomeRunCount(chance);
    return count < 1 ? "in under 1 of 100 runs" : `in ${String(Math.min(count, 99))} of 100 runs`;
  };

  if (cell.cell === "elim") {
    if (cell.securedAtLeast !== undefined && Math.round(cell.securedAtLeast) > 0) return { bold, small: `${String(Math.round(cell.securedAtLeast))} already won` };
    const guess = districtPlayoffBestGuess(cell, pricing);
    if (guess === undefined) return { bold, small: undefined };
    if (guess.id === "notPicked") {
      // Counted as 100 less the not picked runs, so this line and the panel's "Not picked in N of 100 runs" always add to 100.
      const onAlliance = 100 - districtLedgerOutcomeRunCount(guess.chance);
      return { bold, small: onAlliance < 1 ? "on an alliance in under 1 of 100 runs" : `on an alliance in ${String(onAlliance)} of 100 runs` };
    }
    return { bold, small: `most likely ${DISTRICT_LEDGER_PLAYOFF_FINISH_WORDS[guess.id]}` };
  }
  if (cell.cell === "alliance") {
    const selection = cell.selection;
    if (selection !== undefined) {
      // Once the alliances are announced the draft is a fact, so the line names the route that earned the points.
      const settled = districtSelectionSettledRoute(selection);
      if (settled !== undefined) return { bold, small: districtLedgerSelectionSettledLine(settled.id, settled.allianceNumber) };
      // The alliances are announced and this team is on none of them: a fact, so no run count.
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
 * The three percentiles a median form total PRINTS, held at `least` (see this
 * module's header, THE LEAST A TOTAL MAY PRINT). The low end and the median
 * are each the larger of the run's own and the least. The high end moves only
 * where the median did, and then only up to it, so a least at or below all
 * three returns the three it was given.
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
  /** The row's season, tier and rookie flag, so a category cell's pays line reads the drawer's own outcome rows. Totals pass none. */
  pricing?: DistrictCellPricing;
  /** THE LEAST A TOTAL MAY PRINT (this module's header): what the lock math counts for the total's row. Totals only, and print only. */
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
    // STILL ARRIVING vs ABSENT (quick task 261007-4qr): a pending cell prints
    // the pending word in the same muted treatment, because the word carries
    // the meaning. Neither is a button; there is nothing to open yet.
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
      {/* A blue cell is a real <button>: focusable, two lines, never hue alone. */}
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

/**
 * THE MINIMUM the Team cell reads off a row model.
 *
 * Structural rather than the concrete `DistrictLedgerTeam`, for the same reason
 * `prepareChanceRanking`'s own input is: the champ tier's row model carries two
 * rows per team and an all-tier earned total rather than one row per event, and
 * one shared cell is what keeps the two tabs' team meta line from drifting
 * (quick task 260925-xab). `DistrictLedgerTeam` satisfies it unchanged.
 */
export interface LedgerTeamCellTeam {
  readonly teamNumber: number;
  readonly nickname: string;
  /** How many table rows this team spans — the district tier's event count, the champ tier's fixed two. */
  readonly rowCount: number;
  readonly position: number;
  /**
   * The EARNED total the meta line prints AT THE POSITION: district-tier only
   * on the district tab, all tiers on the champ tab. At "now" it is the
   * published total; rewound, only what was final there (quick task
   * 260927-6bf, finding 4).
   */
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
      {/* The rank sits in its own slot, so numbers and names line up down the column. The nickname truncates. */}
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

/** The narrow local cast this repo already uses for a control that does not own its route's search type. */
export type DistrictLedgerNavigate = (opts: {
  search: (prev: Record<string, unknown>) => Record<string, unknown>;
  replace?: boolean;
  /** Every ledger navigation is a control on a page the visitor has scrolled into; the router must NOT reset the scroll position (Jacob, 2026-09-25: a blue box click jumped the page to the top). */
  resetScroll?: boolean;
}) => Promise<void>;

/**
 * The Locks run progress bar (quick task 261007-481): determinate while the
 * per event run is in flight, an indeterminate sweep while the tab waits in any
 * other way. Every className is a plain string, never through `cn()` and never
 * beside a Tailwind colour utility: all colour lives in theme.css's
 * `.locks-progress*` rules, and the inline style carries geometry only.
 */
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

/** The cutoff as one line of words: its label, then the likely range or the one figure, the reason where there is none, and the warning beside any prediction. */
export function CutoffStatLine({ cutoff }: { cutoff: LedgerCutoffView }) {
  const display = ledgerCutoffDisplay(cutoff);
  const predicted = cutoff.cutoff.kind === "predicted";
  const range = predicted && display.likelyText !== undefined && cutoff.likely !== undefined ? districtLedgerCutoffRange(cutoff.likely.p10, cutoff.likely.p90) : undefined;
  return (
    <div data-testid="district-ledger-stat-line" className="district-ledger-note flex flex-wrap gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)]">
      <span>
        {display.label}{" "}
        {/* A predicted line prints as its likely range where there is one, never as one number that could read as a safe total. */}
        {range !== undefined ? (
          <b className="font-semibold text-[var(--color-text-primary)]" data-testid="district-ledger-cutoff-likely">
            {range}
          </b>
        ) : (
          <b className="font-semibold text-[var(--color-text-primary)]">{display.figure}</b>
        )}
        {display.reason !== undefined && (
          <span className="district-ledger-team-meta" data-testid="district-ledger-cutoff-reason">
            {" "}
            · {display.reason}
          </span>
        )}
      </span>
      {predicted && <span data-testid="district-ledger-cutoff-warning">{DISTRICT_LEDGER_CUTOFF_WARNING}</span>}
    </div>
  );
}

/** The grand total's own content, rendered inside a cell that carries the team's row span rather than inside `LedgerCell`'s own `<td>`. */
export function GrandTotalContent({
  cell,
  interaction,
  least,
}: {
  cell: DistrictLedgerCell;
  interaction: CellInteraction;
  /** THE LEAST THE TOTAL MAY PRINT (this module's header): what the lock math counts for the team. Print only. */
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
