import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { EventsSearchSchema } from "../lib/searchParams.js";
import { eventsQueryOptions } from "../lib/api/events.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { PageHeader } from "@/components/kit/PageHeader";
import { EventsList } from "../components/events-list/EventsList.js";
import { EventFilters } from "../components/events-list/EventFilters.js";
import { applyEventFilters, isDisplayableEvent, sortEvents, type EventFilters as EventFiltersModel, type EventSortKey } from "../components/events-list/filterModel.js";

/** The Events page: one events query for the year, then filter, sort and list. */
export const Route = createFileRoute("/events")({
  validateSearch: EventsSearchSchema,
  component: EventsPage,
});

function EventsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { year, algorithm, week, country, state, district, eventSort, eventSortDir } = search;

  // Wait for the manifest's real version rather than fetch with a placeholder.
  const version = useAlgorithmVersion(algorithm);

  const { data, status, refetch } = useQuery({
    ...eventsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    enabled: version !== undefined,
  });

  // A disabled query reads as "pending", which `EventsList` already covers.

  // Drop past unofficial events with no results first, so the dropdowns never
  // offer a week only those rows would fill. en-CA gives a local YYYY-MM-DD;
  // `startDate` is the event's local date, so do not use UTC.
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
