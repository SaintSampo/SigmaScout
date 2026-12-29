import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { algorithmsManifestQueryOptions } from "@/lib/api/manifests";
import { useIsMobile } from "@/lib/breakpoints";
import { teamsSortKeyUniverse } from "@/lib/metricKeys";
import { resolveSortKey } from "@/lib/resolveSortKey";
import type { YearChangeableSearch } from "@/lib/searchParams";
import { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";

/** Display labels for the published ids. The only place model names are written; others read `algorithmDisplayLabel`. */
const ALGORITHM_DISPLAY_LABELS: Readonly<Record<PublishedAlgorithmId, string>> = {
  opr: "OPR",
  epa: "EPA",
  spr: "SPR",
};

/** `"4.0.0+baseline"` to `"4.0"`. Derived from the served version so the site never names one R2 does not serve. */
function shortVersion(version: string): string {
  const [major, minor] = version.split("+")[0]!.split(".");
  const majorNumber = Number.parseInt(major ?? "", 10);
  const minorNumber = Number.parseInt(minor ?? "", 10);
  if (!Number.isInteger(majorNumber) || !Number.isInteger(minorNumber)) return version;
  return `${majorNumber}.${minorNumber}`;
}

interface AlgorithmOption {
  id: PublishedAlgorithmId;
  label: string;
}

/**
 * The manifest merged over the build time id list. Order and membership always
 * come from `PUBLISHED_ALGORITHM_IDS`; an id with no manifest version shows
 * without one.
 */
export function useAlgorithmOptions(): AlgorithmOption[] {
  const { data } = useQuery(algorithmsManifestQueryOptions());
  return PUBLISHED_ALGORITHM_IDS.map((id): AlgorithmOption => {
    const entry = data?.algorithms.find((candidate) => candidate.id === id);
    const baseLabel = ALGORITHM_DISPLAY_LABELS[id];
    return { id, label: entry === undefined ? baseLabel : `${baseLabel} ${shortVersion(entry.version)}` };
  });
}

/** The label without a version, for callers that should not fetch the manifest. */
export function algorithmDisplayLabel(algorithmId: PublishedAlgorithmId): string {
  return ALGORITHM_DISPLAY_LABELS[algorithmId];
}

/** The served version, or `undefined` while unknown. Callers keep their artifact query disabled until then. */
export function useAlgorithmVersion(algorithmId: PublishedAlgorithmId): string | undefined {
  const { data } = useQuery(algorithmsManifestQueryOptions());
  return data?.algorithms.find((candidate) => candidate.id === algorithmId)?.version;
}

/** As in `YearSelect.tsx`: mounted at the root, so no route specific search type fits. */
type CrossRouteNavigate = (opts: { search: (prev: YearChangeableSearch) => YearChangeableSearch }) => Promise<void>;

/**
 * The algorithm dropdown. Changing it keeps the route, filters and sort
 * direction, and resolves the sort key against the new key set.
 */
export function AlgorithmSelect() {
  const search = useSearch({ strict: false }) as YearChangeableSearch & { algorithm: PublishedAlgorithmId };
  const navigate = useNavigate() as unknown as CrossRouteNavigate;
  const options = useAlgorithmOptions();
  const isMobile = useIsMobile();

  function handleChange(value: string) {
    // Every item value comes from `PUBLISHED_ALGORITHM_IDS`.
    const newAlgorithm = value as PublishedAlgorithmId;
    // Reselecting adds no history entry.
    if (newAlgorithm === search.algorithm) return;
    // The same key universe as `applyYearChange`, so grouped keys like `phaseAuto` survive.
    const nextSort = search.sort === undefined ? undefined : resolveSortKey(search.sort, teamsSortKeyUniverse(newAlgorithm, search.year));
    navigate({
      search: (prev) => ({ ...prev, algorithm: newAlgorithm, sort: nextSort }),
    });
  }

  return (
    <Select value={search.algorithm} onValueChange={handleChange}>
      <SelectTrigger
        aria-label="Algorithm"
        className="data-[size=default]:h-9 min-w-0 max-w-[18rem] shrink border-[var(--ribbon-control-border)] bg-[var(--ribbon-control-bg)] text-[15px] text-[var(--ribbon-ink)] [&_svg]:text-[var(--ribbon-ink-muted)]"
      >
        {/* A phone's ribbon has no room for the version; the open list still shows it. */}
        <SelectValue>{isMobile ? ALGORITHM_DISPLAY_LABELS[search.algorithm] : undefined}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
