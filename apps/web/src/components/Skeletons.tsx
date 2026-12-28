import { Skeleton } from "@/components/ui/skeleton";
import { TableCell, TableRow } from "@/components/ui/table";

/**
 * The first-load state: header, ribbon and column headers render
 * immediately from the shell while the artifact downloads — only the body
 * rows are placeholders. `SkeletonRows` renders just that placeholder body,
 * meant to be dropped inside a `<TableBody>` the caller's own column headers
 * already sit above.
 *
 * Both the Teams table and the Events list consume this, which is why it
 * takes a row and column count rather than hard-coding either — the two
 * surfaces have different column sets and row-count guesses.
 */
export function SkeletonRows({ rows, columns }: { rows: number; columns: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, rowIndex) => (
        <TableRow key={rowIndex}>
          {Array.from({ length: columns }, (_, columnIndex) => (
            <TableCell key={columnIndex}>
              <Skeleton className="h-4 w-full" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

/**
 * One event-section-shaped skeleton card — a header bar plus a few
 * skeleton rows, joining `SkeletonRows`' family. The route renders 2-3 of
 * these during the pending state so the page's overall shape is visible
 * immediately rather than a single spinner.
 */
export function EventSectionSkeleton() {
  return (
    <div data-testid="event-section-skeleton" className="flex flex-col gap-[var(--spacing-sm)]">
      <Skeleton className="h-5 w-64" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}
