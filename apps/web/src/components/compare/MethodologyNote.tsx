/**
 * The always visible note under the accuracy table. It only says what the
 * highlight means. Make no significance or tuning claims here: the highlight
 * rule in `lib/compareTie.ts` is a threshold, not a paired test.
 */
export const METHODOLOGY_NOTE_TESTID = "compare-methodology-note";

export const HIGHLIGHT_NOTE =
  "A highlighted number is clearly ahead of the next best. When two are too close to call, nothing is highlighted.";

export function MethodologyNote() {
  return (
    <div data-testid={METHODOLOGY_NOTE_TESTID} className="flex flex-col gap-[var(--spacing-xs)]">
      <p className="text-role-body text-[var(--color-text-muted)]">{HIGHLIGHT_NOTE}</p>
    </div>
  );
}
