import { InfoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { gameNotOutHeading, rosterRatingsNote } from "@/lib/seasonGame";

/** The shared empty state. "Clear filters" shows only when `onClearFilters` is given. */
export function EmptyState({
  heading,
  body,
  onClearFilters,
}: {
  heading: string;
  body: string;
  onClearFilters?: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-[var(--spacing-sm)] px-[var(--spacing-lg)] py-[var(--spacing-2xl)] text-center">
      <p className="text-role-heading">{heading}</p>
      <p className="text-role-body text-muted-foreground">{body}</p>
      {onClearFilters !== undefined && (
        <Button type="button" variant="link" onClick={onClearFilters} className="p-0">
          Clear filters
        </Button>
      )}
    </div>
  );
}

/** The empty state for a season listed before its game is out (`lib/seasonGame.ts`). */
export function GameNotOutState({ season, body }: { season: number; body: string }) {
  return <EmptyState heading={gameNotOutHeading(season)} body={body} />;
}

/** The line above a roster-only page's ratings, saying which season they come from. */
export function RosterRatingsNote({ season, ratingsSeason }: { season: number; ratingsSeason: number | undefined }) {
  return (
    <div
      data-testid="teams-roster-only-banner"
      className="flex items-center gap-[var(--spacing-sm)] rounded-[var(--radius)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-body text-[var(--color-text-muted)]"
    >
      <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
      <span>{rosterRatingsNote(season, ratingsSeason)}</span>
    </div>
  );
}

/** The shared error state for a failed fetch. Omit `year` for pages not tied to one season. */
export function ErrorState({
  resource,
  year,
  onRetry,
}: {
  resource: string;
  year?: string | number;
  onRetry: () => void;
}) {
  const message = year === undefined ? `Couldn't load ${resource}.` : `Couldn't load ${resource} for ${year}.`;
  return (
    <div className="flex flex-col items-center gap-[var(--spacing-sm)] px-[var(--spacing-lg)] py-[var(--spacing-2xl)] text-center">
      <p className="text-role-body text-destructive">{message}</p>
      <p className="text-role-body text-muted-foreground">Check your connection and try again.</p>
      <Button type="button" variant="outline" onClick={onRetry} className="border-destructive text-destructive">
        Retry
      </Button>
    </div>
  );
}
