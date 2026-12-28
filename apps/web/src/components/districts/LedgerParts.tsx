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
 * decision of 2026-10-12). No event total, Subtotal, grand total or Team cell
 * median is PRINTED below what the lock math already counts for that row or
 * team. The rule is in one place, `openCellLines`' median form, and beside it
 * `heldTeamMedian` for the Team cell's own line. Each takes an optional least
 * and prints the larger of its figure and that least: the low end the larger
 * of the 10th percentile and the least, the median the larger of the 50th and
 * the least, and the high end never below the printed median.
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
import { useIsMobile } from "@/lib/breakpoints";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { TableCell } from "@/components/ui/table";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import {
  districtLedgerRookieBonusLine,
  DISTRICT_LEDGER_CAPACITY_NOT_PUBLISHED,
  DISTRICT_LEDGER_CHANCE_WORDS,
  DISTRICT_LEDGER_CUTOFF_LABELS,
  DISTRICT_LEDGER_LEGEND_EARNED,
  DISTRICT_LEDGER_LEGEND_EXPLAINER,
  DISTRICT_LEDGER_LEGEND_OPEN,
  DISTRICT_LEDGER_RUN_PROGRESS_LABEL,
  DISTRICT_LEDGER_SEARCH_LABEL,
  DISTRICT_LEDGER_SEARCH_PLACEHOLDER,
  DISTRICT_LEDGER_DECLINED_LABEL,
  DISTRICT_LEDGER_FIELD_STATUS_DEFINITIONS,
  DISTRICT_LEDGER_LOCKED_AWARD_LABEL,
  DISTRICT_LEDGER_STAGE_WORDS,
  DISTRICT_LEDGER_STATUS_DEFINITIONS,
  DISTRICT_LEDGER_STATUS_LABELS,
  DISTRICT_LEDGER_NOT_PICKED_WORDS,
  DISTRICT_LEDGER_SELECTION_ROUTE_WORDS,
  DISTRICT_LEDGER_PENDING_CELL,
  DISTRICT_LEDGER_UNAVAILABLE_CELL,
  CHAMP_LEDGER_CUTOFF_PENDING_FIGURE,
  CHAMP_LEDGER_NO_CALL_REASONS,
  CHAMP_LEDGER_RANGE_CALL_LABELS,
  CHAMP_LEDGER_RANGE_PENDING_DESCRIPTION,
  champLedgerNoCallDescription,
  districtLedgerCellChance,
  districtLedgerFinalFigure,
  districtLedgerCellLikelyText,
  districtLedgerCutoffFigure,
  districtLedgerCutoffLikelyText,
  districtLedgerCutoffRange,
  DISTRICT_LEDGER_CUTOFF_WARNING,
  districtLedgerPaysLine,
  districtLedgerPlayoffBestGuessLines,
  districtLedgerRunProgressText,
  districtLedgerSecuredLine,
  districtLedgerSelectionSettledLine,
} from "./districtLedgerCopy.js";
import { pointPercentiles } from "../../../../../packages/core/districts/pointSummary.js";
import type { LedgerRunProgress } from "./ledgerRunProgress.js";
import {
  districtCellPay,
  districtPlayoffBestGuess,
  districtSelectionHeadline,
  districtSelectionSettledRoute,
  type DistrictCellPricing,
} from "./districtLedgerOutcomes.js";
import type { DistrictLedgerStatusKey } from "./districtLedgerStatus.js";
import {
  DISTRICT_LEDGER_SHOWN_STATUS_KEYS,
  type DistrictLedgerShownCounts,
  type DistrictLedgerShownResult,
  type DistrictLedgerShownStatusKey,
} from "./districtFieldOverlay.js";
import type { DistrictCellKind, DistrictEventStage, DistrictLedgerCell } from "./districtLedgerRows.js";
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

/** The two chips whose counts a withheld call replaces with an em dash. */
const WITHHELD_STATUS_KEYS: ReadonlySet<DistrictLedgerShownStatusKey> = new Set(["inRange", "outOfRange"]);

/** The em dash, built from its codepoint so this file never types the glyph. */
const EM_DASH = String.fromCharCode(0x2014);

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
 * The five chips above the table, doubling as filters, and a sixth, Declined,
 * between Locked and In range ONLY where some team reads Declined (quick task
 * 261005-04t, D-06), so no season shows Declined 0. Its definition line follows
 * the same rule. While the Live view shows the District Championship field
 * (`fieldOverlay`), the In range and Out of range chips are dropped too: the
 * overlay reads every team as Locked, Declined or Locked out, so both would
 * print 0 on every finished season. Their definition lines go with them.
 *
 * A CHIP'S COUNT DESCRIBES THE DISTRICT, NOT THE FILTERED VIEW. Recomputing a
 * count over the visible rows is the obvious-looking bug, and it would make
 * every count read 0 the moment its own chip was switched off.
 */
export function StatusChips({
  counts,
  active,
  onToggle,
  withheld = false,
  fieldOverlay = false,
  definitions = DISTRICT_LEDGER_STATUS_DEFINITIONS,
}: {
  counts: DistrictLedgerShownCounts;
  active: ReadonlySet<DistrictLedgerShownStatusKey>;
  onToggle: (status: DistrictLedgerShownStatusKey) => void;
  /**
   * THE WITHHELD COUNTS (quick tasks 260927-6bf and 261004-uw4): while the In
   * range and Out of range calls are withheld, their two chips print an em
   * dash for the count, never a number the tab's verdict level rule produced.
   * Both tabs pass it.
   */
  withheld?: boolean;
  /** True while the Live view shows the District Championship field: the In range and Out of range chips are not drawn. Only the district tab passes it. */
  fieldOverlay?: boolean;
  /**
   * The line under each chip. The champ tab passes
   * `CHAMP_LEDGER_STATUS_DEFINITIONS`, whose In range cuts at the predicted
   * cutoff; the district tab passes its simulated set wherever its chips cut
   * at the predicted cutoff too, and this default where they cut at the
   * median projections, and its field set while the Live view shows the
   * District Championship field. Only that set carries a `declined` line.
   */
  definitions?: Readonly<Record<DistrictLedgerStatusKey, string>> & { readonly declined?: string };
}) {
  const shownKeys = DISTRICT_LEDGER_SHOWN_STATUS_KEYS.filter(
    (status) => (status !== "declined" || (counts.declined ?? 0) > 0) && !(fieldOverlay && WITHHELD_STATUS_KEYS.has(status))
  );
  const definitionOf = (status: DistrictLedgerShownStatusKey): string =>
    status === "declined" ? (definitions.declined ?? DISTRICT_LEDGER_FIELD_STATUS_DEFINITIONS.declined) : definitions[status];
  const countOf = (status: DistrictLedgerShownStatusKey): number => (status === "declined" ? (counts.declined ?? 0) : counts[status]);
  const isMobile = useIsMobile();
  const definitionsBlock = (
    <div className="district-ledger-defs flex flex-wrap gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)]" data-testid="district-ledger-status-definitions">
      {shownKeys.map((status) => (
        <span key={status} id={`district-ledger-status-definition-${status}`}>
          <b>{shownStatusLabel(status)}</b> {definitionOf(status)}
        </span>
      ))}
    </div>
  );
  return (
    <div className="flex flex-col gap-[var(--spacing-sm)]" data-testid="district-ledger-status-chips">
      {/* The chips and the cell key share ONE wrapping row, the sketch's
          own legend line. */}
      <div className="flex flex-wrap items-center gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)]">
        {shownKeys.map((status) => (
          <button
            key={status}
            type="button"
            data-testid="district-ledger-status-chip"
            data-status={status}
            aria-pressed={active.has(status)}
            aria-describedby={`district-ledger-status-definition-${status}`}
            onClick={() => onToggle(status)}
            className="district-ledger-chip-button"
          >
            <span className={statusChipClass(status)}>
              {shownStatusLabel(status)} {withheld && WITHHELD_STATUS_KEYS.has(status) ? EM_DASH : countOf(status)}
            </span>
          </button>
        ))}
        {!isMobile && <CellKey />}
      </div>
      {/* On a phone the key and the definitions fold away: they are five lines a returning reader does not need above the list. */}
      {isMobile ? (
        <details className="text-[13px]">
          <summary className="tap-target flex cursor-pointer items-center font-semibold text-[var(--color-accent)]">What the colours and words mean</summary>
          <div className="flex flex-col gap-[var(--spacing-sm)] pb-[var(--spacing-sm)]">
            <CellKey />
            {definitionsBlock}
          </div>
        </details>
      ) : (
        definitionsBlock
      )}
    </div>
  );
}

/**
 * The cell key: the two fills as swatches beside their words, plus the
 * likely/tilde explainer. The swatches are drawn from the same two classes the
 * cells wear, so the key cannot drift away from the table.
 */
export function CellKey() {
  return (
    <span className="district-ledger-defs flex flex-wrap items-center gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)]" data-testid="district-ledger-legend">
      <span className="whitespace-nowrap">
        <span className="district-ledger-swatch district-ledger-swatch--final" aria-hidden="true" />
        {DISTRICT_LEDGER_LEGEND_EARNED}
      </span>
      <span className="whitespace-nowrap">
        <span className="district-ledger-swatch district-ledger-swatch--open" aria-hidden="true" />
        {DISTRICT_LEDGER_LEGEND_OPEN}
      </span>
      <span>{DISTRICT_LEDGER_LEGEND_EXPLAINER}</span>
    </span>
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
 * The outcome word a chance form cell prints after its chance. The Playoffs
 * cell never reaches the chance form: it names a best guess finish or prints the
 * median form (see `openCellLines`).
 */
export function chanceWordsFor(cell: DistrictCellKind): string {
  if (cell === "alliance") return DISTRICT_LEDGER_CHANCE_WORDS.alliance.bold;
  return DISTRICT_LEDGER_CHANCE_WORDS.award.bold;
}

/**
 * The two lines a blue cell prints, chosen by 10-04's form selector — this
 * component renders the words, that module decides the form and the numbers.
 *
 * ONE GRAMMAR (quick task 261008-3il): the chance first, then the outcome in
 * one or two words, and on the small line the points that outcome pays, from
 * `districtCellPay`, which reads the drawer's own outcome rows. The Playoffs
 * best guess is the one exception since 2026-10-15: the finish first, then its
 * chance, both in bold, so the small line is the pays line alone. `pricing` is
 * the row's season, tier and rookie flag; absent, the pays line is the cell's
 * own support.
 *
 * THE ORDER: a team on no alliance once selection is final reads not picked;
 * then the Playoffs best guess finish (`districtPlayoffBestGuess`), which is
 * `~not picked` over `N% on an alliance` where the runs left the team off every
 * alliance in more than half of them (quick task 261014-jfx), or, where
 * no single finish describes the cell, its median form; then the median form
 * of every other cell; then the Alliance selection route, where the run
 * reported routes; then the chance form every other open cell prints.
 *
 * THE SECURED LINE (quick task 261012-mw2, D4). A Playoffs cell of a team
 * whose alliance is still in the bracket carries `securedAtLeast`, the playoff
 * points its wins have already secured. Where that is above zero the small
 * line reads `at least N`, a middle dot, and then the small line the cell's
 * form prints anyway, unchanged (`districtLedgerSecuredLine`); where the form
 * has no small line it reads `at least N` alone. It is a proven least and not
 * a prediction, so it has no tilde. The bold line is never touched.
 *   WHERE IT PRINTS: the best guess form and the median fallback of a
 *   Playoffs cell, on a District Locks event row and on the Champ Locks
 *   District Championship row, whose cells are the championship pass's own.
 *   The verdict drawer's chips print through this function, so they read the
 *   same line.
 *   WHERE IT DOES NOT: a not picked cell (only a backup call can pay it, and
 *   no alliance list names it), nor a not picked best guess (a secured figure
 *   above zero proves the team is on an alliance, so the best guess never
 *   names not picked there); a cell of any other category, whatever it is
 *   handed; an event total or a grand total; a figure that is zero, below
 *   zero or rounds to zero. The Champ Locks District points row is a sum over
 *   several events and its Playoffs cell is the plain sum, built without the
 *   field (`champLedgerRows.ts`). A grey cell is not an open cell and never
 *   reaches this function: a knocked out team's value prints as it did.
 *
 * THE LEAST (quick task 261012-mw2, this module's header): `least` is what
 * the lock math already counts for the row or team this total belongs to. It
 * is a proven least and not a prediction, and ONLY PRINT reads it: the cell,
 * its summary and its distribution are untouched. It is read in the median
 * form alone, and not on the Alliance selection settled route, whose figure
 * is a point mass the announced alliances have decided. The two tab components hand
 * it in for totals only; a category cell is handed none.
 */
export function openCellLines(
  cell: Extract<DistrictLedgerCell, { kind: "open" }>,
  pricing?: DistrictCellPricing,
  least?: number
): { bold: string; small: string | undefined } {
  const paysLine = (): string | undefined => {
    const pay = districtCellPay(cell, pricing);
    return pay === undefined ? undefined : districtLedgerPaysLine(pay);
  };
  // THE SECURED LINE: `at least N` before the form's own small line, for a
  // Playoffs cell that carries a secured minimum above zero and for no other.
  // The not picked return below is ahead of every use of it.
  const securedPoints = cell.cell === "elim" && cell.securedAtLeast !== undefined && Math.round(cell.securedAtLeast) > 0 ? cell.securedAtLeast : undefined;
  const withSecured = (small: string | undefined): string | undefined => (securedPoints === undefined ? small : districtLedgerSecuredLine(securedPoints, small));
  // ON NO ALLIANCE once selection is final: no chance to print, because the
  // only open question is a backup call, and the cell stays open for it.
  if (cell.cell === "elim" && cell.notPicked === true) {
    return { bold: DISTRICT_LEDGER_NOT_PICKED_WORDS.bold, small: DISTRICT_LEDGER_NOT_PICKED_WORDS.small };
  }
  // THE PLAYOFFS CELL never falls through to the median, selection or chance
  // branches below, and it ignores `least`. It names a best guess finish, or
  // where no single finish describes it (a sum of events, a finals shift, no
  // bracket for the season) it prints the median form. The percentiles come from
  // the distribution, never from `cell.summary`, which is the chance form here.
  if (cell.cell === "elim") {
    const guess = districtPlayoffBestGuess(cell, pricing);
    if (guess !== undefined) {
      const lines = districtLedgerPlayoffBestGuessLines(guess);
      return { bold: lines.bold, small: withSecured(lines.small) };
    }
    const { p10, p50, p90 } = pointPercentiles(cell.distribution.counts, cell.distribution.denominator);
    return { bold: `~${String(Math.max(0, Math.round(p50)))}`, small: withSecured(districtLedgerCellLikelyText(p10, p90)) };
  }
  // THE ALLIANCE SELECTION CELL'S ROUTES, where the run reported them. A baked
  // event reports none and falls through to the shipped chance form below.
  const selection = cell.cell === "alliance" ? cell.selection : undefined;
  if (cell.summary.form === "median") {
    const { p10, p50, p90 } = cell.summary.percentiles;
    const bold = `~${String(Math.max(0, Math.round(p50)))}`;
    // ONCE THE ALLIANCES ARE ANNOUNCED the draft is a fact (quick task
    // 261014-ol6; a fixed ranking alone is not, because the picks are drawn),
    // so a cell whose points are a point mass can say WHICH route earned them
    // instead of printing a percentile range whose two ends are the same number.
    const settled = selection === undefined ? undefined : districtSelectionSettledRoute(selection);
    if (settled !== undefined) {
      return { bold, small: districtLedgerSelectionSettledLine(settled.id, settled.allianceNumber) };
    }
    if (least === undefined || !Number.isFinite(least)) return { bold, small: withSecured(districtLedgerCellLikelyText(p10, p90)) };
    // THE LEAST A TOTAL MAY PRINT: each figure is the larger of the run's own
    // and the least, and the high end is never under the printed median.
    const held = heldPercentiles({ p10, p50, p90 }, least);
    return { bold: `~${String(Math.max(0, Math.round(held.p50)))}`, small: withSecured(districtLedgerCellLikelyText(held.p10, held.p90)) };
  }
  if (selection !== undefined) {
    // THE LIKELIER ROUTE, named after its chance, over what that route pays.
    const headline = districtSelectionHeadline(selection);
    return { bold: `${districtLedgerCellChance(headline.chance)} ${DISTRICT_LEDGER_SELECTION_ROUTE_WORDS[headline.id].bold}`, small: paysLine() };
  }
  // The chance form: the chance, then the outcome, then what it pays. A
  // percentage never carries a tilde; the tilde marks this site's predictions,
  // a predicted point figure or a Playoffs best guess finish.
  return { bold: `${districtLedgerCellChance(cell.summary.chance)} ${chanceWordsFor(cell.cell)}`, small: withSecured(paysLine()) };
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

/**
 * THE TEAM CELL'S MEDIAN, as printed: the rounded larger of the projection
 * and the least it is handed, and the rounded projection where it is handed
 * none (or one that is not a finite number). Print only: the sort, the range
 * state and the predicted cutoff read `projection` itself.
 */
export function heldTeamMedian(projection: number, least: number | undefined): number {
  return Math.round(least === undefined || !Number.isFinite(least) ? projection : Math.max(projection, least));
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
  least,
}: {
  team: LedgerTeamCellTeam;
  season: number;
  algorithm: PublishedAlgorithmId;
  /** THE LEAST THE MEDIAN MAY PRINT (this module's header): what the lock math counts for the team. Print only. */
  least?: number | undefined;
}) {
  return (
    <TableCell rowSpan={Math.max(team.rowCount, 1)} data-testid="district-ledger-team-cell" className={TEAM_CELL_CLASS}>
      {/* Capped so the Team column stays narrow and the nine columns keep
          their room. The nickname truncates. */}
      <div className="flex min-w-0 max-w-[min(56vw,176px)] flex-col">
        <span className="district-ledger-team-number whitespace-nowrap">
          <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }}>
            {team.teamNumber}
          </Link>
        </span>
        <span className="district-ledger-team-name truncate">{team.nickname}</span>
        <span className="district-ledger-team-meta whitespace-nowrap">
          #{String(team.position)} · {String(Math.round(team.earnedAtPosition))} earned
          {team.hasOpenCategory ? ` · median ${String(heldTeamMedian(team.projection, least))}` : ""}
        </span>
        {team.rookieBonus > 0 && (
          <span className="district-ledger-team-meta whitespace-nowrap" data-testid="district-ledger-rookie-bonus">
            {districtLedgerRookieBonusLine(Math.round(team.rookieBonus))}
          </span>
        )}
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

/**
 * The ONE controls card: the team-number search, the stat line and the legend.
 * The Locks milestone picker joins this same card, as its first child, rather
 * than getting a second layout of its own. While the tab waits on its per
 * event simulation, the run progress bar is the card's last row (quick task
 * 261007-481).
 */
export function ControlsCard({
  query,
  onQueryChange,
  cutoff,
  progress,
  children,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  cutoff: LedgerCutoffView;
  /** The run progress to draw as the card's last row; undefined renders nothing and reserves no space. */
  progress?: LedgerRunProgress;
  children?: ReactNode;
}) {
  return (
    <div className="data-card flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]" data-testid="district-ledger-controls">
      {children}
      {/* The search box and the stat line share ONE row, the sketch's last
          control line. */}
      <div className="flex flex-wrap items-center gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-sm)]">
        <label className="flex items-center gap-[var(--spacing-sm)]">
          <span className="th-cell-label">{DISTRICT_LEDGER_SEARCH_LABEL}</span>
          <input
            type="text"
            inputMode="numeric"
            value={query}
            placeholder={DISTRICT_LEDGER_SEARCH_PLACEHOLDER}
            onChange={(event) => onQueryChange(event.target.value)}
            className="min-h-[32px] w-[150px] rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-sm)] py-[var(--spacing-xs)]"
          />
        </label>
        <CutoffStatLine cutoff={cutoff} />
      </div>
      {progress !== undefined && <LedgerRunProgressBar progress={progress} />}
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
