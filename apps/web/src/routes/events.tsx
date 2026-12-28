import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { EventsSearchSchema } from "../lib/searchParams.js";
import { eventsQueryOptions } from "../lib/api/events.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { PageHeader } from "@/components/kit/PageHeader";
import { EventsList } from "../components/events-list/EventsList.js";
import { EventFilters } from "../components/events-list/EventFilters.js";
import { applyEventFilters, isDisplayableEvent, sortEvents, type EventFilters as EventFiltersModel, type EventSortKey } from "../components/events-list/filterModel.js";

/**
 * The Events page. Reads the validated params, issues the single events query
 * for the year, derives filter options from the fetched rows, applies the
 * filters and sort, and renders the list. A year change preserves filters
 * and sort — `applyYearChange`'s cross-route spread already does this, and
 * `eventSort`/`eventSortDir` (not `sort`/`sortDir`) is exactly why it does
 * so correctly rather than being silently corrupted by the Teams-specific
 * metric-key resolution (see `searchParams.ts`'s own doc comment).
 */
export const Route = createFileRoute("/events")({
  validateSearch: EventsSearchSchema,
  component: EventsPage,
});

function EventsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { year, algorithm, week, country, state, district, eventSort, eventSortDir } = search;

  // Same disabled-until-resolved seam `teams.tsx` uses: the artifact query
  // stays off until the algorithms manifest resolves a real version, rather
  // than firing with a placeholder.
  const version = useAlgorithmVersion(algorithm);

  const { data, status, refetch } = useQuery({
    ...eventsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    enabled: version !== undefined,
  });

  // `status` stays "pending" while the query is disabled (no version yet) —
  // EventsList's own "pending" branch (skeleton + real headers) covers that
  // wait identically to the "fetch in flight" case, so no extra state is
  // needed here.

  // `isDisplayableEvent` drops PAST resultless unofficial events before ANY
  // other derivation, so the filter dropdowns never offer a week that only
  // those hidden rows would populate. Upcoming offseason events stay. Local
  // date, not UTC: en-CA formats as "YYYY-MM-DD", and `startDate` is the
  // event's own local date.
  const todayIso = new Date().toLocaleDateString("en-CA");
  const allEvents = (data?.events ?? []).filter((event) => isDisplayableEvent(event, todayIso));
  const filters: EventFiltersModel = { week, country, state, district };
  const hasActiveFilter = week !== undefined || country !== undefined || state !== undefined || district !== undefined;

  const filteredEvents = applyEventFilters(allEvents, filters);
  const sortedEvents = sortEvents(filteredEvents, eventSort, eventSortDir);

  function handleFiltersChange(nextFilters: EventFiltersModel) {
    navigate({
      search: (prev) => ({
        ...prev,
        week: nextFilters.week,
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
        week: undefined,
        country: undefined,
        state: undefined,
        district: undefined,
      }),
    });
  }

  function handleSortChange(key: EventSortKey) {
    navigate({
      search: (prev) => ({
        ...prev,
        eventSort: key,
        eventSortDir: prev.eventSort === key && prev.eventSortDir === "asc" ? "desc" : "asc",
      }),
    });
  }

  function handleRetry() {
    void refetch();
  }

  return (
    <>
      <PageHeader
        title={`Events ${year}`}
        meta={
          status === "success" &&
          (hasActiveFilter ? `${filteredEvents.length.toLocaleString()} of ${allEvents.length.toLocaleString()} events` : `${allEvents.length.toLocaleString()} events`)
        }
      />
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        {/* No filters when the fetch failed: the list's own error state is the one place that shows. */}
        {status === "success" && <EventFilters events={allEvents} filters={filters} onFiltersChange={handleFiltersChange} onClearFilters={handleClearFilters} />}
        <EventsList
          status={status}
          events={sortedEvents}
          year={year}
          algorithm={algorithm}
          hasActiveFilter={hasActiveFilter}
          onClearFilters={handleClearFilters}
          onRetry={handleRetry}
          sortKey={eventSort}
          sortDir={eventSortDir}
          onSortChange={handleSortChange}
        />
      </div>
    </>
  );
}
