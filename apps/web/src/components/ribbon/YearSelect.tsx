import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SEASONS } from "@/lib/seasons";
import { isRosterOnlySeason } from "@/lib/seasonGame";
import { applyYearChange, type YearChangeableSearch } from "@/lib/searchParams";
import { teamQueryOptions } from "@/lib/api/team";
import { toTeamKey } from "../../../../../packages/client/teamKey";
import { algorithmsManifestQueryOptions } from "@/lib/api/manifests";
import { eventsQueryOptions } from "@/lib/api/events";
import { eventKeyForSeason, isValidEventKey, seasonFromEventKey } from "@/lib/eventKey";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";

/**
 * A narrow cast: no search updater type covers "any route". `to`/`params` are
 * set only on an event or match page, where a year change rewrites the path.
 */
type CrossRouteNavigate = (opts: {
  to?: "/event/$eventKey" | "/events";
  params?: { eventKey: string };
  search: (prev: YearChangeableSearch) => YearChangeableSearch;
}) => Promise<void>;

/** `/team/{number}`, the plain number, never `frc{number}`. */
const TEAM_ROUTE_PATTERN = /^\/team\/(\d+)(?:\/|$)/;

/**
 * An event page or a match page; the capture is the event key. A match key is
 * `{eventKey}_{match}`, so the capture stops at the underscore.
 */
const EVENT_DETAIL_ROUTE_PATTERN = /^\/(?:event|match)\/([^/_]+)(?:[/_]|$)/;

/**
 * The season an event or match page is about. It is in the key, and `?year=`
 * can disagree with it (a link with no year opens on the default).
 */
export function seasonFromPathname(pathname: string): number | undefined {
  const eventKey = EVENT_DETAIL_ROUTE_PATTERN.exec(pathname)?.[1];
  return eventKey !== undefined && isValidEventKey(eventKey) ? seasonFromEventKey(eventKey) : undefined;
}

type YearChangeTarget = { to: "/event/$eventKey"; params: { eventKey: string } } | { to: "/events" };

/**
 * The same event in the target season (from a match page too), but only if that season's published
 * events list contains it. Every other case, errors included, goes to the
 * events list: better than a 404. Fetches happen on click, under the same query
 * keys the routes use.
 */
export async function resolveYearChangeTarget(
  pathname: string,
  currentSearch: { algorithm: PublishedAlgorithmId },
  newYear: number,
  queryClient: QueryClient,
): Promise<YearChangeTarget> {
  const match = EVENT_DETAIL_ROUTE_PATTERN.exec(pathname);
  const currentEventKey = match?.[1];
  if (currentEventKey === undefined) return { to: "/events" };

  try {
    const candidate = eventKeyForSeason(currentEventKey, newYear);

    const manifest = await queryClient.fetchQuery(algorithmsManifestQueryOptions());
    const version = manifest.algorithms.find((entry) => entry.id === currentSearch.algorithm)?.version;
    if (version === undefined) return { to: "/events" };

    const events = await queryClient.fetchQuery(eventsQueryOptions({ year: newYear, algorithmId: currentSearch.algorithm, version }));
    const exists = events.events.some((event) => event.eventKey === candidate);
    if (!exists) return { to: "/events" };

    return { to: "/event/$eventKey", params: { eventKey: candidate } };
  } catch {
    return { to: "/events" };
  }
}

/**
 * The years to offer. On a team page this narrows to the team's `activeYears`;
 * otherwise, or while unknown, every season.
 *
 * Reads the team route's own query with `enabled: false`, so it never fetches
 * the artifact itself. The version lookup is inlined because
 * `useAlgorithmVersion` cannot be disabled off a team route.
 */
export function useConstrainedYears(): readonly number[] {
  const location = useLocation();
  const search = useSearch({ strict: false }) as YearChangeableSearch;
  const match = TEAM_ROUTE_PATTERN.exec(location.pathname);
  const isTeamRoute = match !== null;
  const teamNumber = match !== null ? Number(match[1]) : Number.NaN;
  const teamKey = isTeamRoute ? toTeamKey(teamNumber) : "";

  const { data: manifest } = useQuery({ ...algorithmsManifestQueryOptions(), enabled: isTeamRoute });
  const version = manifest?.algorithms.find((entry) => entry.id === search.algorithm)?.version;

  const { data } = useQuery({
    ...teamQueryOptions({ teamKey, year: search.year, algorithmId: search.algorithm, version: version ?? "" }),
    enabled: false,
  });

  if (!isTeamRoute || data === undefined) return SEASONS;
  const { activeYears } = data;
  if (activeYears === undefined || activeYears.length === 0) return SEASONS;
  // A season whose game is not out is always offered: a team file from an earlier
  // season was written before sign ups for it existed. The published order is not guaranteed.
  return [...new Set([...SEASONS.filter(isRosterOnlySeason), ...activeYears])].sort((a, b) => b - a);
}

/** The year dropdown. `SEASONS` needs no fetch. Mounted once in the ribbon, on every route. */
export function YearSelect() {
  const search = useSearch({ strict: false }) as YearChangeableSearch & { algorithm: PublishedAlgorithmId };
  const location = useLocation();
  const navigate = useNavigate() as unknown as CrossRouteNavigate;
  const queryClient = useQueryClient();
  const years = useConstrainedYears();
  // The page's own season wins, so the menu never names a year the page is not showing.
  const shownYear = seasonFromPathname(location.pathname) ?? search.year;

  function handleChange(value: string) {
    const newYear = Number(value);
    // Reselecting adds no history entry.
    if (newYear === shownYear) return;

    // Every other route must stay synchronous and fetch nothing.
    if (!EVENT_DETAIL_ROUTE_PATTERN.test(location.pathname)) {
      void navigate({
        // `applyYearChange` keeps filters and sort.
        search: (prev) => applyYearChange(prev, newYear),
      });
      return;
    }

    void (async () => {
      const target = await resolveYearChangeTarget(location.pathname, search, newYear, queryClient);
      if (target.to === "/event/$eventKey") {
        void navigate({ to: target.to, params: target.params, search: (prev) => applyYearChange(prev, newYear) });
      } else {
        void navigate({ to: target.to, search: (prev) => applyYearChange(prev, newYear) });
      }
    })();
  }

  return (
    <Select value={String(shownYear)} onValueChange={handleChange}>
      <SelectTrigger
        aria-label="Year"
        className="data-[size=default]:h-9 w-[5rem] md:w-[6rem] border-[var(--ribbon-control-border)] bg-[var(--ribbon-control-bg)] text-role-lead text-[var(--ribbon-ink)] [&_svg]:text-[var(--ribbon-ink-muted)]"
      >
        {/* Explicit children: a routed year outside `years` has no `SelectItem`,
              so Radix would render the closed trigger blank. */}
        <SelectValue>{shownYear}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {years.map((season) => (
          <SelectItem key={season} value={String(season)}>
            {season}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
