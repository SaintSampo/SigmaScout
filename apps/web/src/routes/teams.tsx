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
import { buildTeamRows, sortTeamRows, WIN_RATE_SORT_KEY } from "../components/teams-table/rowModel.js";
import { displayedMetricKeys, type TeamsTableView } from "../components/teams-table/columns.js";
import { TeamsTable, type TeamsTableStatus } from "../components/teams-table/TeamsTable.js";
import { TeamsFilters } from "../components/teams-table/TeamsFilters.js";
import { applyTeamFilters, type TeamFilters as TeamFiltersModel } from "../components/teams-table/teamFilterModel.js";
import { TeamsBubbleChart } from "../components/teams-table/TeamsBubbleChart.js";
import { PageHeader } from "@/components/kit/PageHeader";
import { useIsMobile } from "@/lib/breakpoints";
import { TeamsPhoneList } from "../components/teams-table/TeamsPhoneList.js";
import { isRealTeamKey } from "../lib/teamKey.js";
import { TierKeyRow } from "../components/team/TierKeyRow.js";
import { GameNotOutState } from "../components/StateViews.js";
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

  // The bubble-chart toggle's state lives entirely in `chart` — no local
  // view state to hold or fall out of sync.
  const isChart = chart === "bubble";

  // The "Colour by" control's state lives entirely in `tint` — same
  // discipline as `isChart` above.
  const colorBy: BubbleColorBy = tint === "sigma" ? "sigma" : "total";

  // The three region filter dimensions, read from the URL exactly like
  // every other search-param-backed piece of state on this route.
  const filters: TeamFiltersModel = { country, state, district };
  const hasActiveFilter = country !== undefined || state !== undefined || district !== undefined;

  // Until the algorithms manifest resolves a real version, the artifact
  // query below stays DISABLED rather than firing with a placeholder
  // version.
  const version = useAlgorithmVersion(algorithm);

  // A ROSTER-ONLY season (2027 until its game is out, quick task 261024-lfa) has no ratings, and the
  // teams list the publisher writes for it is empty. The query stays off and the page shows the plain
  // game not out state instead. The ribbon search box still loads that empty list on its own.
  const rosterOnly = isRosterOnlySeason(year);

  // `placeholderData: keepPreviousData` keeps the PREVIOUS artifact on
  // screen while a year/algorithm switch's new query resolves, rather than
  // dropping to the loading skeleton (which collapses the virtualized
  // container's height and, verified against the deployed page, resets
  // scroll position to the top) — a real UX regression this plan's own
  // "keeps the scroll position" requirement rules out. A row whose stale
  // metrics don't match the new column set simply renders an em-dash
  // (`MetricValue`'s own absent-metric case) until fresh data lands.
  const { data, isPending, error, refetch } = useQuery({
    ...teamsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    enabled: version !== undefined && !rosterOnly,
    placeholderData: keepPreviousData,
  });

  // Whether this file carries single scoring parts at all. SPR publishes only
  // the rating and its three phases, so "every scoring part" would be a row
  // of empty columns there: the switch is offered only where it shows numbers.
  const hasComponents = useMemo(
    () => data?.teams.slice(0, 50).some((team) => Object.keys(team.metrics).some((key) => key !== TOTAL_KEY && key !== SIGMA_METRIC_KEY && !GROUP_METRIC_KEYS.includes(key))) ?? false,
    [data],
  );
  const canToggleView = hasGroupedTeamsView(algorithm) && hasComponents;
  // An algorithm with no phase metrics (OPR) resolves to the components view by itself; `displayedMetricKeys` handles that.
  const view: TeamsTableView = cols === "components" && (hasComponents || data === undefined) ? "components" : "grouped";

  // The DISPLAYED metric key set PLUS the reserved win-rate sentinel — the
  // valid sort keys for the current view. A sort naming a column the other
  // view shows (e.g. `phaseAuto` while components are expanded) resolves to
  // Total via the same `resolveSortKey` fallback as any stale key.
  const validSortKeys = useMemo(() => [...displayedMetricKeys(algorithm, year, view), WIN_RATE_SORT_KEY], [algorithm, year, view]);
  const effectiveSortKey = resolveSortKey(sort, validSortKeys);

  // The URL never claims a sort the table is not showing — fires only when
  // an EXPLICIT, stale `sort` param needs correcting (a hand-edited URL, or
  // a key valid for a different year/algo pair). A plain ABSENT `sort` (the
  // common first-visit case) resolves to the total key locally without
  // forcing a redirect on every load.
  useEffect(() => {
    if (sort !== undefined && sort !== effectiveSortKey) {
      navigate({ search: (prev) => ({ ...prev, sort: effectiveSortKey }), replace: true });
    }
  }, [sort, effectiveSortKey, navigate]);

  // The render side of the parse-to-paint measurement split. Fires once per
  // artifact load (guarded on the specific `data` reference, not a
  // boolean), never on the skeleton render.
  const markedDataRef = useRef<typeof data>(undefined);
  useEffect(() => {
    if (!data || markedDataRef.current === data) return;
    markedDataRef.current = data;
    markFirstRowsRendered();
    const durationMs = measureParseToPaint();
    console.log(JSON.stringify({ event: "teams-parse-to-paint", season: data.season, durationMs }));
  }, [data]);

  // Clicking a sortable header writes the new key/direction back to the URL
  // with the updater form so year/algorithm survive. Re-clicking the ACTIVE
  // column toggles direction; clicking a different column starts it at
  // descending (the common "biggest first" reading for this project's
  // metrics).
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
    // Rows are filtered BEFORE buildTeamRows, so the rank column is the rank
    // WITHIN the active filter, not the World rank filtered down after the
    // fact — a District rank card reading "#3 of 60" must land on a table
    // where the team shows "#3", not its World rank. It is also what a
    // reader coming from Statbotics expects a filtered ranking to mean.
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

  // Mirrors `handleViewToggle`'s updater form exactly so year, algorithm,
  // sort and the three region filters all survive a chart-view toggle.
  function handleChartToggle() {
    navigate({
      search: (prev) => ({ ...prev, chart: prev.chart === "bubble" ? undefined : "bubble" }),
    });
  }

  // Mirrors `handleChartToggle`'s updater form exactly. Writing `undefined`
  // rather than `"total"` is what keeps the default colour state out of the
  // URL, same discipline as `chart`'s own toggle above.
  function handleColorByChange(next: BubbleColorBy) {
    navigate({
      search: (prev) => ({ ...prev, tint: next === "sigma" ? "sigma" : undefined }),
    });
  }

  // `columns.tsx`'s link shape verbatim — a team opened from a bubble-chart
  // dot lands in exactly the state a team opened from a table row lands in.
  // `navigate` rather than a `<Link>` deliberately; see
  // `TeamsBubbleChart.tsx`'s header comment for the full tradeoff.
  function handleSelectTeam(point: BubblePoint) {
    void navigate({
      to: "/team/$teamNumber",
      params: { teamNumber: String(point.teamNumber) },
      search: { year, algorithm, tab: "overview" },
    });
  }

  // The updater form so year/algorithm/sort/cols all survive, mirroring
  // `events.tsx`'s `handleFiltersChange`/`handleClearFilters`.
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

  // Teams the list can show: a second robot's key at an offseason event is not a team.
  const total = data?.teams.filter((team) => isRealTeamKey(team.teamKey)).length;

  return (
    <>
      <PageHeader
        title={`Teams ${year}`}
        meta={
          !rosterOnly &&
          total !== undefined &&
          (hasActiveFilter ? `${rows.length.toLocaleString()} of ${total.toLocaleString()} teams` : `${total.toLocaleString()} teams, ranked by rating`)
        }
        aside={
          !rosterOnly && (
            <>
              {/* Table or chart, as one switch. Always shown, whatever the algorithm. */}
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
        {/* Decided before anything reads `data`: with the query off, `keepPreviousData` can still hand back last year's file. */}
        {rosterOnly ? (
          <GameNotOutState season={year} body={gameNotOutTeamsBody(year)} />
        ) : (
          <>
            {/* Shown whenever the file loaded, even when a filter leaves no rows, so the reader can undo the filter. Options come from the unfiltered list. */}
            {data && <TeamsFilters rows={data.teams} filters={filters} onFiltersChange={handleFiltersChange} onClearFilters={handleClearFilters} />}
            {/* The bubble chart carries its own tier legend. */}
            {data && !isChart && (
              <div className="flex flex-wrap items-center justify-between gap-[var(--spacing-sm)]">
                <TierKeyRow />
                {/* It changes table columns only, so a phone, which has no table, does not get it. */}
                {canToggleView && !isMobile && (
                  <button type="button" data-testid="teams-view-toggle" onClick={handleViewToggle} className="font-semibold text-[var(--color-accent)] hover:underline">
                    {view === "components" ? "Show the three parts only" : "Show every scoring part"}
                  </button>
                )}
              </div>
            )}
            {/* Loading, error and empty all fall through to `TeamsTable`, which owns those three states. */}
            {isChart && status === "success" ? (
              <TeamsBubbleChart rows={rows} onSelectTeam={handleSelectTeam} colorBy={colorBy} onColorByChange={handleColorByChange} />
            ) : isMobile && status === "success" ? (
              <TeamsPhoneList rows={rows} season={year} algorithm={algorithm} sortKey={effectiveSortKey} sortKeys={validSortKeys} onSortChange={(key) => navigate({ search: (prev) => ({ ...prev, sort: key, sortDir: "desc" }) })} />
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
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
