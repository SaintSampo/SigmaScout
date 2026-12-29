import { Fragment, useState } from "react";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SkeletonRows } from "@/components/Skeletons";
import { FilterChips } from "@/components/kit/FilterChips";
import { Surface } from "@/components/kit/Surface";
import { useIsMobile } from "@/lib/breakpoints";
import {
  formatBrierDisplay,
  formatWinnerAccuracyDisplay,
  resolveBrierLeaders,
  resolveWinnerAccuracyLeaders,
  type BrierCandidate,
  type WinnerAccuracyCandidate,
} from "@/lib/compareTie";
import { algorithmDisplayLabel } from "../ribbon/AlgorithmSelect.js";
import { COMPARE_SEASONS, type CompareCompLevelView } from "../../lib/api/compare.js";
import { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import type { CompareArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * The Compare accuracy table: one row per season, a column group per algorithm.
 * A cell is emphasised only when `lib/compareTie.ts` names a real leader, never
 * by a plain max or min.
 */

export const COMPARE_ACCURACY_SCROLL_TESTID = "compare-accuracy-scroll";

/** The two header strings, exported so nothing retypes them. */
export const WINNER_ACCURACY_HEADER_LABEL = "Winner Accuracy";
export const BRIER_HEADER_LABEL = "Brier Score (lower is better)";

const ACCURACY_TABLE_ROW_COUNT = 5;
/** Year plus two columns per algorithm. Derived so the skeleton keeps the real table's width. */
const ACCURACY_TABLE_COLUMN_COUNT = 1 + PUBLISHED_ALGORITHM_IDS.length * 2;

/**
 * One season, algorithm and comp level. `hasSlice` tells a published null apart
 * from a missing slice; both render blank.
 */
export interface AccuracyCell {
  readonly hasSlice: boolean;
  readonly brierScore: number | null;
  readonly winnerAccuracy: number | null;
  /** Used by the accuracy tie test for this cell's standard error. Never rendered. */
  readonly scoredCount: number;
}

export interface AccuracyRow {
  readonly season: number;
  readonly cells: Readonly<Record<PublishedAlgorithmId, AccuracyCell>>;
}

const ABSENT_CELL: AccuracyCell = { hasSlice: false, brierScore: null, winnerAccuracy: null, scoredCount: 0 };

/** One row per season from that season's artifact. A missing slice gives the absent cell, never a zero. */
export function buildAccuracyRows(
  artifactsByYear: ReadonlyMap<number, CompareArtifact>,
  compLevelView: CompareCompLevelView,
): AccuracyRow[] {
  return COMPARE_SEASONS.map((season): AccuracyRow => {
    const artifact = artifactsByYear.get(season);
    const cells = {} as Record<PublishedAlgorithmId, AccuracyCell>;
    for (const algorithmId of PUBLISHED_ALGORITHM_IDS) {
      const slice = artifact?.slices.find(
        (candidate) => candidate.algorithmId === algorithmId && candidate.season === season && candidate.compLevelView === compLevelView,
      );
      cells[algorithmId] =
        slice === undefined
          ? ABSENT_CELL
          : {
              hasSlice: true,
              brierScore: slice.brierScore,
              winnerAccuracy: slice.winnerAccuracy,
              scoredCount: slice.scoredCount,
            };
    }
    return { season, cells };
  });
}

// Printing goes through `compareTie.ts`, so the Brier tie test (on the
// displayed value) and the digits shown cannot disagree. Null prints blank.
function formatBrier(value: number | null): string {
  return value === null ? "" : formatBrierDisplay(value);
}

function formatWinnerAccuracy(value: number | null): string {
  return value === null ? "" : formatWinnerAccuracyDisplay(value);
}

/** Which algorithms are emphasised in a row, per metric. Empty means too close to call. */
export interface RowEmphasis {
  readonly brierLeaders: readonly PublishedAlgorithmId[];
  readonly winnerAccuracyLeaders: readonly PublishedAlgorithmId[];
}

export function buildRowEmphasis(row: AccuracyRow): RowEmphasis {
  const brierCandidates: BrierCandidate[] = PUBLISHED_ALGORITHM_IDS.map((algorithmId) => ({
    algorithmId,
    value: row.cells[algorithmId].brierScore,
  }));
  const accuracyCandidates: WinnerAccuracyCandidate[] = PUBLISHED_ALGORITHM_IDS.map((algorithmId) => ({
    algorithmId,
    value: row.cells[algorithmId].winnerAccuracy,
    scoredCount: row.cells[algorithmId].scoredCount,
  }));
  return {
    brierLeaders: resolveBrierLeaders(brierCandidates),
    winnerAccuracyLeaders: resolveWinnerAccuracyLeaders(accuracyCandidates),
  };
}

/** Two header rows. Every group has a left border, so headers and body columns line up. */
function AccuracyTableHeader() {
  return (
    <TableHeader>
      <TableRow>
        <TableHead rowSpan={2} className="text-role-label align-bottom">
          Year
        </TableHead>
        {PUBLISHED_ALGORITHM_IDS.map((algorithmId) => (
          <TableHead key={algorithmId} colSpan={2} className="text-role-label border-l text-center">
            {algorithmDisplayLabel(algorithmId)}
          </TableHead>
        ))}
      </TableRow>
      <TableRow>
        {PUBLISHED_ALGORITHM_IDS.map((algorithmId) => (
          <Fragment key={algorithmId}>
            <TableHead className="text-role-label border-l">{WINNER_ACCURACY_HEADER_LABEL}</TableHead>
            <TableHead className="text-role-label">{BRIER_HEADER_LABEL}</TableHead>
          </Fragment>
        ))}
      </TableRow>
    </TableHeader>
  );
}

export interface AccuracyTableProps {
  artifactsByYear: ReadonlyMap<number, CompareArtifact>;
  compLevelView: CompareCompLevelView;
}

export const COMPARE_ACCURACY_PHONE_TESTID = "compare-accuracy-phone";

type PhoneMetric = "accuracy" | "brier";
export const PHONE_METRIC_OPTIONS = [
  { value: "accuracy", label: "Winner accuracy" },
  { value: "brier", label: "Brier score" },
] as const;
export const PHONE_BRIER_NOTE = "Brier score measures how good the win odds were. Lower is better.";

/** A sideways scrolling table would hide SPR on a phone, so a phone shows one measure at a time. */
function AccuracyPhoneTable({ rows }: { rows: readonly AccuracyRow[] }) {
  const [metric, setMetric] = useState<PhoneMetric>("accuracy");
  const columns = "grid grid-cols-[3.5rem_repeat(3,minmax(0,1fr))] items-center px-[var(--spacing-md)] py-[var(--spacing-sm)]";
  return (
    <div data-testid={COMPARE_ACCURACY_PHONE_TESTID} className="flex flex-col gap-[var(--spacing-sm)]">
      <FilterChips label="Measure" options={PHONE_METRIC_OPTIONS} value={metric} onChange={setMetric} />
      <Surface className="overflow-hidden">
        <div className={`${columns} bg-[var(--color-bg-inset)] text-role-label text-[var(--color-text-muted)]`}>
          <span>Year</span>
          {PUBLISHED_ALGORITHM_IDS.map((algorithmId) => (
            <span key={algorithmId} className="text-right">
              {algorithmDisplayLabel(algorithmId)}
            </span>
          ))}
        </div>
        <ul>
          {rows.map((row) => {
            const emphasis = buildRowEmphasis(row);
            const leaders = metric === "accuracy" ? emphasis.winnerAccuracyLeaders : emphasis.brierLeaders;
            return (
              <li key={row.season} className={`${columns} border-t border-[var(--color-border)] text-role-body`}>
                <span className="numeric-cell">{row.season}</span>
                {PUBLISHED_ALGORITHM_IDS.map((algorithmId) => {
                  const cell = row.cells[algorithmId];
                  const text = metric === "accuracy" ? formatWinnerAccuracy(cell.winnerAccuracy) : formatBrier(cell.brierScore);
                  return (
                    <span key={algorithmId} className="numeric-cell text-right">
                      {leaders.includes(algorithmId) ? (
                        <span className="compare-leader-pill" data-emphasis="true">
                          {text}
                        </span>
                      ) : (
                        text
                      )}
                    </span>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </Surface>
      {metric === "brier" && <p className="text-role-label text-[var(--color-text-muted)]">{PHONE_BRIER_NOTE}</p>}
    </div>
  );
}

export function AccuracyTable({ artifactsByYear, compLevelView }: AccuracyTableProps) {
  const rows = buildAccuracyRows(artifactsByYear, compLevelView);
  const isNarrow = useIsMobile();
  if (isNarrow) return <AccuracyPhoneTable rows={rows} />;

  return (
    <div
      data-testid={COMPARE_ACCURACY_SCROLL_TESTID}
      className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain"
    >
      {/* A raw <table>: shadcn's <Table> adds its own scroll wrapper, so this region would never overflow. */}
      <table data-slot="table" className="zebra-rows w-auto caption-bottom text-sm">
        <AccuracyTableHeader />
        <TableBody>
          {rows.map((row) => {
            const emphasis = buildRowEmphasis(row);
            return (
              <TableRow key={row.season}>
                <TableCell className="numeric-cell">{row.season}</TableCell>
                {PUBLISHED_ALGORITHM_IDS.map((algorithmId) => {
                  const cell = row.cells[algorithmId];
                  // A near tie withholds the emphasis. Other cells are never dimmed.
                  const accuracyIsLeader = emphasis.winnerAccuracyLeaders.includes(algorithmId);
                  const brierIsLeader = emphasis.brierLeaders.includes(algorithmId);
                  return (
                    <Fragment key={algorithmId}>
                      <TableCell className="numeric-cell border-l">
                        {accuracyIsLeader ? (
                          <span className="compare-leader-pill" data-emphasis="true">
                            {formatWinnerAccuracy(cell.winnerAccuracy)}
                          </span>
                        ) : (
                          formatWinnerAccuracy(cell.winnerAccuracy)
                        )}
                      </TableCell>
                      <TableCell className="numeric-cell">
                        {brierIsLeader ? (
                          <span className="compare-leader-pill" data-emphasis="true">
                            {formatBrier(cell.brierScore)}
                          </span>
                        ) : (
                          formatBrier(cell.brierScore)
                        )}
                      </TableCell>
                    </Fragment>
                  );
                })}
              </TableRow>
            );
          })}
        </TableBody>
      </table>
    </div>
  );
}

/** The loading state: the real header over skeleton rows, so the size matches. */
export function AccuracyTableSkeleton() {
  return (
    <div
      data-testid={COMPARE_ACCURACY_SCROLL_TESTID}
      className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain"
    >
      <table data-slot="table" className="zebra-rows w-auto caption-bottom text-sm">
        <AccuracyTableHeader />
        <TableBody>
          <SkeletonRows rows={ACCURACY_TABLE_ROW_COUNT} columns={ACCURACY_TABLE_COLUMN_COUNT} />
        </TableBody>
      </table>
    </div>
  );
}
