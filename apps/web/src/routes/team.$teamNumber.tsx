import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { eventsQueryOptions } from "../lib/api/events.js";
import { officialSnapshotRow } from "../lib/officialSnapshot.js";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { LineTabsList, LineTabsTrigger } from "@/components/kit/LineTabs";
import { PageHeader } from "@/components/kit/PageHeader";
import { TEAM_TABS, TeamSearchSchema } from "../lib/searchParams.js";
import { toTeamKey } from "../lib/teamKey.js";
import { teamQueryOptions } from "../lib/api/team.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { ErrorState } from "../components/StateViews.js";
import { EventSectionSkeleton } from "../components/Skeletons.js";
import { EventSectionList } from "../components/team/EventSectionList.js";
import { MetricHistoryTab } from "../components/team/MetricHistoryTab.js";
import { TeamHeader } from "../components/team/TeamHeader.js";
import { NoEventDataState, YearMismatchEmptyState } from "../components/team/TeamStates.js";

/**
 * The `/team/{number}` route: the single artifact-fetch path, the tab
 * shell, and the page's four non-populated states (loading, error,
 * year-mismatch, zero-events).
 */
export const Route = createFileRoute("/team/$teamNumber")({
  validateSearch: TeamSearchSchema,
  component: TeamPage,
});

/** A route param that is not a bare positive-integer string never fires a fetch — "explain, don't silently redirect" applied one level up from the year-mismatch case (this is the path segment itself being nonsense). */
const TEAM_NUMBER_PATTERN = /^\d+$/;

/** How many event-section skeleton cards render during the pending state. */
const PENDING_EVENT_SECTION_SKELETON_COUNT = 3;

type TeamTab = (typeof TEAM_TABS)[number];

function TeamPage() {
  const { teamNumber: teamNumberParam } = Route.useParams();
  const { year, algorithm, tab } = Route.useSearch();
  const navigate = Route.useNavigate();

  const isValidTeamNumber = TEAM_NUMBER_PATTERN.test(teamNumberParam) && Number.parseInt(teamNumberParam, 10) > 0;
  const teamNumber = isValidTeamNumber ? Number.parseInt(teamNumberParam, 10) : Number.NaN;
  const teamKey = isValidTeamNumber ? toTeamKey(teamNumber) : "";

  // The established pattern, mirrored across the app: the artifact query
  // stays DISABLED until the algorithms manifest resolves a real version,
  // and disabled entirely for an invalid team number so no fetch ever fires
  // against a nonsense key.
  const version = useAlgorithmVersion(algorithm);

  const { data, isPending, error, refetch } = useQuery({
    ...teamQueryOptions({ teamKey, year, algorithmId: algorithm, version: version ?? "" }),
    enabled: isValidTeamNumber && version !== undefined,
    placeholderData: keepPreviousData,
  });

  // The header shows the team's numbers after its LAST OFFICIAL match, not
  // the season-final values, which keep learning through offseason play. The
  // team file does not say which events are official; the small events file
  // does. Until it loads, or when no official match is found, this stays
  // undefined and the header labels its numbers as season-final instead.
  const eventsQuery = useQuery({
    ...eventsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    enabled: isValidTeamNumber && version !== undefined,
  });
  const officialMetrics = data !== undefined && eventsQuery.data !== undefined ? officialSnapshotRow(data.metricHistory, eventsQuery.data.events)?.metrics : undefined;

  if (!isValidTeamNumber) {
    return (
      <div className="p-[var(--spacing-lg)]">
        <p className="text-role-heading text-[var(--color-text-primary)]">{`"${teamNumberParam}" is not a valid team number.`}</p>
      </div>
    );
  }

  // A 404 means no file was ever published for this team and year: the team
  // did not play. Every other failure is the ordinary page error.
  const is404 = error instanceof ArtifactFetchError && error.status === 404;
  const loaded = data !== undefined && !is404 && !error ? data : undefined;

  // The tabs sit on the header's bottom edge and show from first paint,
  // whatever the query is doing.
  const tabs = (
    <LineTabsList className="border-b-0">
      <LineTabsTrigger value="overview">Matches</LineTabsTrigger>
      <LineTabsTrigger value="history">Rating history</LineTabsTrigger>
    </LineTabsList>
  );

  function renderMatches() {
    if (is404) return <YearMismatchEmptyState teamNumber={teamNumber} nickname="" year={year} activeYears={undefined} />;
    if (error) return <ErrorState resource={`team ${teamNumber}`} year={year} onRetry={() => void refetch()} />;
    if (isPending || data === undefined) {
      return (
        <div className="flex flex-col gap-[var(--spacing-xl)]">
          {Array.from({ length: PENDING_EVENT_SECTION_SKELETON_COUNT }, (_, index) => (
            <EventSectionSkeleton key={index} />
          ))}
        </div>
      );
    }
    if (data.events.length === 0) {
      return data.activeYears !== undefined && !data.activeYears.includes(year) ? (
        <YearMismatchEmptyState teamNumber={teamNumber} nickname={data.nickname} year={year} activeYears={data.activeYears} />
      ) : (
        <NoEventDataState teamNumber={teamNumber} nickname={data.nickname} year={year} />
      );
    }
    return <EventSectionList artifact={data} algorithmId={algorithm} season={year} />;
  }

  return (
    <Tabs value={tab} onValueChange={(value) => void navigate({ search: (prev) => ({ ...prev, tab: value as TeamTab }) })} className="gap-0">
      {loaded !== undefined ? (
        <TeamHeader artifact={loaded} algorithmId={algorithm} season={year} teamNumber={teamNumber} officialMetrics={officialMetrics} tabs={tabs} />
      ) : (
        <PageHeader title={`Team ${teamNumber}`} tabs={tabs} />
      )}
      {/* The wide match table is about 905px, so 1200px holds it with margins and centres the page on a big screen. */}
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        <TabsContent value="overview" data-testid="overview-panel" className="min-w-0">
          {renderMatches()}
        </TabsContent>
        <TabsContent value="history">
          <div data-testid="metric-history-panel">{loaded !== undefined ? <MetricHistoryTab artifact={loaded} algorithmId={algorithm} season={year} /> : null}</div>
        </TabsContent>
      </div>
    </Tabs>
  );
}
