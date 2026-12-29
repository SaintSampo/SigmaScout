/**
 * The home page. The podium is computed from the same `v1/compare/{year}.json`
 * files as the Compare page, never typed by hand. It hides on error so the
 * front page never fails over it.
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchBox } from "../components/search/SearchBox.js";
import { compareQueryOptions } from "../lib/api/compare.js";
import { PODIUM_SEASONS, pooledAccuracyPodium, type PodiumEntry } from "../lib/homePodium.js";
import { algorithmDisplayLabel } from "../components/ribbon/AlgorithmSelect.js";

export const Route = createFileRoute("/")({
  component: HomePage,
});

export const HOME_PODIUM_TESTID = "home-podium";

const MEDAL_CLASSES = ["podium-step--gold", "podium-step--silver", "podium-step--bronze"] as const;
const MEDAL_LABELS = ["1st", "2nd", "3rd"] as const;
/** Step heights, best tallest. */
const MEDAL_HEIGHTS_PX = [132, 104, 84] as const;

function PodiumStep({ entry, place }: { entry: PodiumEntry; place: 0 | 1 | 2 }) {
  return (
    <div className="flex w-[104px] flex-col items-center justify-end gap-[var(--spacing-xs)]" data-testid={`podium-${entry.algorithmId}`}>
      <span className="numeric-cell text-role-heading text-[var(--color-text-primary)]">{`${(entry.accuracy * 100).toFixed(1)}%`}</span>
      <div className={`podium-step ${MEDAL_CLASSES[place]} w-full`} style={{ height: MEDAL_HEIGHTS_PX[place] }}>
        <span className="text-role-label">{MEDAL_LABELS[place]}</span>
        <span className="text-role-body font-semibold">{algorithmDisplayLabel(entry.algorithmId)}</span>
      </div>
    </div>
  );
}

/** Exported for its test. */
export function Podium() {
  const results = useQueries({
    queries: PODIUM_SEASONS.map((year) => compareQueryOptions({ year })),
  });
  const pending = results.some((r) => r.isPending);
  const failed = results.some((r) => r.isError);

  if (pending) {
    return (
      <div data-testid={HOME_PODIUM_TESTID} className="flex items-end justify-center gap-[var(--spacing-sm)]" aria-hidden="true">
        <Skeleton className="h-[104px] w-[104px]" />
        <Skeleton className="h-[132px] w-[104px]" />
        <Skeleton className="h-[84px] w-[104px]" />
      </div>
    );
  }
  if (failed) return null;

  // `pooledAccuracyPodium` throws on malformed input, such as a missing combined
  // slice. Catch it here, not in the helper: Compare wants the loud failure. An
  // error boundary would also hide real render bugs.
  let podium: PodiumEntry[];
  try {
    // `useQueries` keeps input order, so index pairs each result with its season.
    podium = pooledAccuracyPodium(results.map((r, index) => ({ season: PODIUM_SEASONS[index]!, artifact: r.data! })));
  } catch {
    return null;
  }
  // The layout below indexes places 0 to 2, so check the length.
  if (podium.length < 3) return null;

  const ordered: { entry: PodiumEntry; place: 0 | 1 | 2 }[] = [
    { entry: podium[1]!, place: 1 },
    { entry: podium[0]!, place: 0 },
    { entry: podium[2]!, place: 2 },
  ];
  // Each algorithm's scored count is summed on its own, so say "each" only when
  // they all match. Otherwise show the range.
  const scoredCounts = podium.map((entry) => entry.scoredCount);
  const uniqueScoredCounts = Array.from(new Set(scoredCounts));
  const scoredCaption =
    uniqueScoredCounts.length === 1
      ? `${uniqueScoredCounts[0]!.toLocaleString("en-US")} matches each`
      : `${Math.min(...scoredCounts).toLocaleString("en-US")}–${Math.max(...scoredCounts).toLocaleString("en-US")} matches`;

  return (
    <div data-testid={HOME_PODIUM_TESTID} className="flex flex-col items-center gap-[var(--spacing-sm)]">
      <div className="flex items-end justify-center gap-[var(--spacing-sm)]">
        {ordered.map(({ entry, place }) => (
          <PodiumStep key={entry.algorithmId} entry={entry} place={place} />
        ))}
      </div>
      <p className="text-role-label text-[var(--color-text-muted)]">
        {`Winner accuracy, ${PODIUM_SEASONS[0]}–${PODIUM_SEASONS[PODIUM_SEASONS.length - 1]} pooled · ${scoredCaption}, scored walk-forward`}
      </p>
    </div>
  );
}

/** Passes search params through. Safe because the target params all have `.catch()` defaults. */
function preserveSearch(prev: Record<string, unknown>): never {
  return prev as never;
}

function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col items-center gap-[var(--spacing-2xl)] p-[var(--spacing-lg)] pt-[var(--spacing-2xl)] text-center">
      <div className="flex flex-col items-center gap-[var(--spacing-md)]">
        <h1 className="text-role-display text-[var(--color-text-primary)]" style={{ fontSize: "2rem", letterSpacing: "-0.015em", textWrap: "balance" }}>
          Scouting, plus the sigma.
        </h1>
        <p className="text-role-body max-w-[42rem] text-[var(--color-text-muted)]">
          With SPR (Sigma Power Rating), every team carries a mean and a variance. We show you both, as
          mean ± sigma. The mean is a robot&apos;s average score, but only half the story. How consistent
          is that robot? That&apos;s sigma.
        </p>
      </div>

      <div className="w-full max-w-[36rem]">
        <SearchBox className="w-full" />
      </div>

      <Podium />

      <div className="flex flex-wrap items-center justify-center gap-[var(--spacing-sm)]">
        <Link
          to="/teams"
          search={preserveSearch}
          className="rounded-[var(--radius)] bg-[var(--color-accent)] px-[var(--spacing-lg)] py-[var(--spacing-sm)] text-role-body font-semibold text-white"
        >
          Browse teams
        </Link>
        <Link
          to="/events"
          search={preserveSearch}
          className="rounded-[var(--radius)] bg-[var(--color-accent)] px-[var(--spacing-lg)] py-[var(--spacing-sm)] text-role-body font-semibold text-white"
        >
          Events
        </Link>
        <Link
          to="/compare"
          search={preserveSearch}
          className="rounded-[var(--radius)] bg-[var(--color-accent)] px-[var(--spacing-lg)] py-[var(--spacing-sm)] text-role-body font-semibold text-white"
        >
          Methodology
        </Link>
      </div>
    </main>
  );
}
