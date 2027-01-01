import { useEffect, useMemo, useRef } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { TeamsSearchSchema } from "../lib/searchParams.js";
import { teamsQueryOptions } from "../lib/api/teams.js";
import { markFirstRowsRendered, measureParseToPaint } from "../lib/perfMarks.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { GROUP_METRIC_KEYS, hasGroupedTeamsView, TOTAL_KEY } from "../lib/metricKeys.js";
import { SIGMA_METRIC_KEY } from "../../../../packages/harness/sigmaScore.js";
import { resolveSortKey } from "../lib/resolveSortKey.js";
import { buildTeamRows, sortTeamRows } from "../components/teams-table/rowModel.js";
import { sortableColumnIds, type TeamsTableView } from "../components/teams-table/columns.js";
import { TeamsTable, type TeamsTableStatus } from "../components/teams-table/TeamsTable.js";
import { TeamsFilters } from "../components/teams-table/TeamsFilters.js";
import { applyTeamFilters, type TeamFilters as TeamFiltersModel } from "../components/teams-table/teamFilterModel.js";
import { TeamsBubbleChart } from "../components/teams-table/TeamsBubbleChart.js";
import { PageHeader } from "@/components/kit/PageHeader";
import { useIsMobile } from "@/lib/breakpoints";
import { TeamsPhoneList } from "../components/teams-table/TeamsPhoneList.js";
import { isRealTeamKey } from "../../../../packages/client/teamKey.js";
import { TierKeyRow } from "../components/team/TierKeyRow.js";
import { GameNotOutState, RosterRatingsNote } from "../components/StateViews.js";
import { gameNotOutTeamsBody, isRosterOnlySeason } from "../lib/seasonGame.js";
import type { BubbleColorBy, BubblePoint } from "../components/teams-table/teamsBubbleModel.js";

export const Route = createFileRoute("/teams")({
  validateSearch: TeamsSearchSchema,
  component: TeamsPage,
});

function TeamsPage() {
  const { year, algorithm, sort, sortDir, cols, country, state, district, chart, tint } = Route.useSearch();
  const navigate = Route.useNavigate();
  const isMobile = useIsMobile();

  // A roster-only season lists who is signed up, with last season's ratings.
  // It has no matches, so no chart and no scoring parts.
  const rosterOnly = isRosterOnlySeason(year);

  const isChart = chart === "bubble" && !rosterOnly;

  const colorBy: BubbleColorBy = tint === "sigma" ? "sigma" : "total";

  const filters: TeamFiltersModel = { country, state, district };
  const hasActiveFilter = country !== undefined || state !== undefined || district !== undefined;

  // Stay disabled until the manifest gives a real version.
  const version = useAlgorithmVersion(algorithm);

  // Keep the old rows during a year or algorithm switch: a skeleton would
  // collapse the virtualized list and reset the scroll position.
  const query = useQuery({
    ...teamsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    enabled: version !== undefined,
    placeholderData: keepPreviousData,
  });
  const { error, refetch } = query;
  // Another season's rows held over a year switch would read as signed up
  // teams, so a roster-only season waits for its own file.
  const heldOver = rosterOnly && query.data !== undefined && query.data.season !== year;
  const data = heldOver ? undefined : query.data;
  const isPending = query.isPending || heldOver;

  // SPR publishes no single scoring parts, so offer that view only when the file
  // has some.
  const hasComponents = useMemo(
    () => data?.teams.slice(0, 50).some((team) => Object.keys(team.metrics).some((key) => key !== TOTAL_KEY && key !== SIGMA_METRIC_KEY && !GROUP_METRIC_KEYS.includes(key))) ?? false,
    [data],
  );
  const canToggleView = hasGroupedTeamsView(algorithm) && hasComponents && !rosterOnly;
  // OPR has no phases; `displayedMetricKeys` falls back by itself.
  const view: TeamsTableView = cols === "components" && (hasComponents || data === undefined) ? "components" : "grouped";

  // A sort on a column the current view hides falls back to Total.
  const validSortKeys = useMemo(() => sortableColumnIds(algorithm, year, view), [algorithm, year, view]);
  const effectiveSortKey = resolveSortKey(sort, validSortKeys);

  // Fix a stale `sort` in the URL. An absent one is left alone to avoid a redirect on every visit.
  useEffect(() => {
    if (sort !== undefined && sort !== effectiveSortKey) {
      navigate({ search: (prev) => ({ ...prev, sort: effectiveSortKey }), replace: true });
    }
  }, [sort, effectiveSortKey, navigate]);

  // Once per artifact, never on the skeleton.
  const markedDataRef = useRef<typeof data>(undefined);
  useEffect(() => {
    if (!data || markedDataRef.current === data) return;
    markedDataRef.current = data;
    markFirstRowsRendered();
    const durationMs = measureParseToPaint();
    console.log(JSON.stringify({ event: "teams-parse-to-paint", season: data.season, durationMs }));
  }, [data]);

  // Clicking the active column flips direction; a new column starts descending.
  function handleSortChange(columnId: string) {
    navigate({
      search: (prev) => {
        const nextDirection: "asc" | "desc" = prev.sort === columnId && prev.sortDir === "desc" ? "asc" : "desc";
        return { ...prev, sort: columnId, sortDir: nextDirection };
      },
    });
  }

  const rows = useMemo(() => {
    if (!data) return [];
    // Filter before `buildTeamRows`, so rank means rank within the filter.
    const filteredTeams = applyTeamFilters(data.teams, filters);
    return sortTeamRows(buildTeamRows({ ...data, teams: filteredTeams }, algorithm), effectiveSortKey, sortDir);
  }, [data, algorithm, effectiveSortKey, sortDir, filters]);

  let status: TeamsTableStatus;
  if (isPending) status = "loading";
  else if (error) status = "error";
  else if (rows.length === 0) status = "empty";
  else status = "success";

  function handleViewToggle() {
    navigate({
      search: (prev) => ({ ...prev, cols: view === "components" ? undefined : "components" }),
    });
  }

  function handleChartToggle() {
    navigate({
      search: (prev) => ({ ...prev, chart: prev.chart === "bubble" ? undefined : "bubble" }),
    });
  }

  // `undefined` keeps the default colour out of the URL.
  function handleColorByChange(next: BubbleColorBy) {
    navigate({
      search: (prev) => ({ ...prev, tint: next === "sigma" ? "sigma" : undefined }),
    });
  }

  // Same search as a table row link. See `TeamsBubbleChart.tsx` for why not `<Link>`.
  function handleSelectTeam(point: BubblePoint) {
    void navigate({
      to: "/team/$teamNumber",
      params: { teamNumber: String(point.teamNumber) },
      search: { year, algorithm, tab: "overview" },
    });
  }

  function handleFiltersChange(nextFilters: TeamFiltersModel) {
    navigate({
      search: (prev) => ({
        ...prev,
        country: nextFilters.country,
        state: nextFilters.state,
        district: nextFilters.district,
      }),
    });
  }

  function handleClearFilters() {
    navigate({
      search: (prev) => ({
        ...prev,
        country: undefined,
        state: undefined,
        district: undefined,
      }),
    });
  }

  // Excludes keys that are not real teams.
  const total = data?.teams.filter((team) => isRealTeamKey(team.teamKey)).length;

  return (
    <>
      <PageHeader
        title={`Teams ${year}`}
        meta={
          total !== undefined &&
          (hasActiveFilter
            ? `${rows.length.toLocaleString()} of ${total.toLocaleString()} teams`
            : rosterOnly
              ? `${total.toLocaleString()} teams signed up`
              : `${total.toLocaleString()} teams, ranked by rating`)
        }
        aside={
          !rosterOnly && (
            <>
              <div role="group" aria-label="View" className="flex rounded-lg bg-[var(--color-bg-inset)] p-[3px]">
                {(["table", "chart"] as const).map((mode) => {
                  const on = (mode === "chart") === isChart;
                  return (
                    <button
                      key={mode}
                      type="button"
                      data-testid={mode === "chart" ? "teams-chart-toggle" : "teams-table-toggle"}
                      aria-pressed={on}
                      onClick={() => !on && handleChartToggle()}
                      className={`text-role-nav min-h-10 rounded-md px-[var(--spacing-md)] md:min-h-8 ${on ? "bg-[var(--color-bg-surface)] shadow-sm" : "font-normal text-[var(--color-text-muted)]"}`}
                    >
                      {mode === "chart" ? "Chart" : "Table"}
                    </button>
                  );
                })}
              </div>
            </>
          )
        }
      />
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        {rosterOnly && data !== undefined && data.teams.length === 0 ? (
          <GameNotOutState season={year} body={gameNotOutTeamsBody(year)} />
        ) : (
          <>
            {rosterOnly && data !== undefined && <RosterRatingsNote season={year} ratingsSeason={data.ratingsSeason} />}
            {/* Stays when a filter leaves no rows, so it can be undone. Options come from the unfiltered list. */}
            {data && <TeamsFilters rows={data.teams} filters={filters} onFiltersChange={handleFiltersChange} onClearFilters={handleClearFilters} />}
            {data && !isChart && (
              <div className="flex flex-wrap items-center justify-between gap-[var(--spacing-sm)]">
                <TierKeyRow ratingsSeason={rosterOnly ? data.ratingsSeason : undefined} />
                {/* Table only, so phones do not get it. */}
                {canToggleView && !isMobile && (
                  <button type="button" data-testid="teams-view-toggle" onClick={handleViewToggle} className="font-semibold text-[var(--color-accent)] hover:underline">
                    {view === "components" ? "Show the three parts only" : "Show every scoring part"}
                  </button>
                )}
              </div>
            )}
            {isChart && status === "success" ? (
              <TeamsBubbleChart rows={rows} onSelectTeam={handleSelectTeam} colorBy={colorBy} onColorByChange={handleColorByChange} />
            ) : isMobile && status === "success" ? (
              <TeamsPhoneList rows={rows} season={year} algorithm={algorithm} sortKey={effectiveSortKey} sortKeys={validSortKeys} onSortChange={(key) => navigate({ search: (prev) => ({ ...prev, sort: key, sortDir: "desc" }) })} ratingsSeason={rosterOnly ? data?.ratingsSeason : undefined} />
            ) : (
              <TeamsTable
                status={status}
                rows={rows}
                algorithmId={algorithm}
                season={year}
                view={view}
                sortKey={effectiveSortKey}
                sortDirection={sortDir}
                onSortChange={handleSortChange}
                onRetry={() => void refetch()}
                hasActiveFilter={hasActiveFilter}
                onClearFilters={handleClearFilters}
                ratingsSeason={rosterOnly ? data?.ratingsSeason : undefined}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
