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
 * The Compare accuracy table: one uniform table, five ascending season rows
 * against three `PUBLISHED_ALGORITHM_IDS`-ordered algorithm column-groups,
 * no tune/holdout tiering anywhere. A cell renders at weight 600 ONLY where
 * `buildRowEmphasis` (backed by `compareTie.ts`'s two computed tie tests)
 * names a real leader for that cell's metric — never a naive max/min, and
 * never by adding a treatment to the "losing" cell.
 */

export const COMPARE_ACCURACY_SCROLL_TESTID = "compare-accuracy-scroll";

/** The Copywriting Contract's two exact header strings — read rather than retyped elsewhere on the page. */
export const WINNER_ACCURACY_HEADER_LABEL = "Winner Accuracy";
export const BRIER_HEADER_LABEL = "Brier Score (lower is better)";

const ACCURACY_TABLE_ROW_COUNT = 5;
/**
 * Year + one two-metric group (winner accuracy, Brier) per published
 * algorithm. Derived rather than hardcoded: the skeleton must keep
 * the same width as the real table when an algorithm is added, and a literal
 * here silently desyncs the loading state from the loaded one.
 */
const ACCURACY_TABLE_COLUMN_COUNT = 1 + PUBLISHED_ALGORITHM_IDS.length * 2;

/**
 * One (season, algorithm, compLevelView) triple's figures. `hasSlice` is the
 * discriminator between "the artifact published a slice, and its own figure
 * is genuinely null" and "no matching slice exists for this triple at all"
 * — both render identically (an em-dash), but the discriminator lets a
 * future consumer (e.g. the near-tie rule) tell the two cases apart without
 * re-deriving the search.
 */
export interface AccuracyCell {
  readonly hasSlice: boolean;
  readonly brierScore: number | null;
  readonly winnerAccuracy: number | null;
  /**
   * The matched slice's own `scoredCount`. Exists solely so
   * `buildRowEmphasis`'s accuracy tie test can build each cell's standard
   * error from that cell's OWN count, per view, rather than a row- or
   * artifact-level count. Never rendered.
   */
  readonly scoredCount: number;
}

export interface AccuracyRow {
  readonly season: number;
  readonly cells: Readonly<Record<PublishedAlgorithmId, AccuracyCell>>;
}

const ABSENT_CELL: AccuracyCell = { hasSlice: false, brierScore: null, winnerAccuracy: null, scoredCount: 0 };

/**
 * Pure row model. Walks `COMPARE_SEASONS` in order, and for each season
 * walks `PUBLISHED_ALGORITHM_IDS` in order, selecting the single slice from
 * THAT season's own fetched artifact whose `algorithmId`/`season`/`compLevelView`
 * all match. A season with no fetched artifact, or an artifact carrying no
 * matching slice, yields the absent-cell discriminator — never a slice from
 * another season and never a fabricated zero. This function performs no
 * arithmetic on any published figure beyond this selection: the rendered
 * numbers ARE the artifact's numbers.
 */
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

/**
 * Display-precision formatting — `compareTie.ts`'s `formatBrierDisplay`/
 * `formatWinnerAccuracyDisplay` are the single home for how a Compare figure
 * is printed, so the Brier near-tie test (defined on the DISPLAYED value)
 * and the digits a reader sees can never disagree. This wrapper only adds
 * the em-dash for a null/absent figure; the underlying published figures
 * stay deliberately unrounded — this is display formatting only, never a
 * second rounding pass.
 */
function formatBrier(value: number | null): string {
  return value === null ? "" : formatBrierDisplay(value);
}

function formatWinnerAccuracy(value: number | null): string {
  return value === null ? "" : formatWinnerAccuracyDisplay(value);
}

/**
 * The emphasis for one row — the two leader arrays (Brier lower-is-better,
 * Winner Accuracy higher-is-better), each naming the `PublishedAlgorithmId`s
 * whose cell renders at weight 600 for that metric. Performs NO comparison
 * arithmetic of its own: it maps the row into `compareTie.ts`'s candidate
 * shapes and delegates entirely to `resolveBrierLeaders`/
 * `resolveWinnerAccuracyLeaders`, so the rule has exactly one implementation
 * and `compareTie.test.ts` is the test of record for it. An empty array
 * means no emphasis anywhere for that metric in that row — the near-tie
 * state, rendered as full-ink plain weight on both/all cells, never greyed.
 */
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

/**
 * The two-row grouped header: a row-label header spanning two rows, three
 * algorithm-group headers each spanning two columns, each carrying a left
 * border so the group header's span and its two body columns land on the
 * same boundary — including the first group, so no group drifts out of
 * alignment.
 */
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

/**
 * Seven columns do not fit a phone, and a table that scrolls sideways hides
 * SPR, the column most readers came for. So a phone shows one measure at a
 * time, with all three algorithms side by side.
 */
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
      {/* Raw <table>, NOT shadcn's <Table>: <Table> wraps its own
          [data-slot="table-container"] overflow-x-auto div, which absorbs
          all horizontal overflow and would leave this testid'd region never
          overflowing by construction. The row/cell primitives
          (TableBody/TableRow/...) stay shadcn. */}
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
                  // Weight ONLY, never colour — the near-tie state is
                  // expressed by WITHHOLDING weight from the leader; a
                  // non-leader cell renders exactly as it did before this
                  // rule existed (same class set, same ink, same opacity).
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

/**
 * The pending state's placeholder: the real two-row header (so the pending
 * and populated states share an identical footprint) above `SkeletonRows`
 * sized for five rows and seven columns — never a spinner, never headerless.
 */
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
