import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { eventsQueryOptions } from "../lib/api/events.js";
import { officialSnapshotRow } from "../lib/officialSnapshot.js";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { LineTabsList, LineTabsTrigger } from "@/components/kit/LineTabs";
import { PageHeader } from "@/components/kit/PageHeader";
import { TEAM_TABS, TeamSearchSchema } from "../lib/searchParams.js";
import { toTeamKey } from "../../../../packages/client/teamKey.js";
import { teamQueryOptions } from "../lib/api/team.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { EmptyState, ErrorState, RosterRatingsNote } from "../components/StateViews.js";
import { RosterEventList } from "../components/team/RosterEventList.js";
import { isRosterOnlySeason, NOT_SIGNED_UP_BODY, notSignedUpHeading } from "../lib/seasonGame.js";
import { EventSectionSkeleton } from "../components/Skeletons.js";
import { EventSectionList } from "../components/team/EventSectionList.js";
import { MetricHistoryTab } from "../components/team/MetricHistoryTab.js";
import { TeamHeader } from "../components/team/TeamHeader.js";
import { NoEventDataState, YearMismatchEmptyState } from "../components/team/TeamStates.js";

/** The `/team/{number}` route. */
export const Route = createFileRoute("/team/$teamNumber")({
  validateSearch: TeamSearchSchema,
  component: TeamPage,
});

/** A non numeric param gets an explanation and no fetch, not a redirect. */
const TEAM_NUMBER_PATTERN = /^\d+$/;

const PENDING_EVENT_SECTION_SKELETON_COUNT = 3;

type TeamTab = (typeof TEAM_TABS)[number];

function TeamPage() {
  const { teamNumber: teamNumberParam } = Route.useParams();
  const { year, algorithm, tab } = Route.useSearch();
  const navigate = Route.useNavigate();

  const isValidTeamNumber = TEAM_NUMBER_PATTERN.test(teamNumberParam) && Number.parseInt(teamNumberParam, 10) > 0;
  const teamNumber = isValidTeamNumber ? Number.parseInt(teamNumberParam, 10) : Number.NaN;
  const teamKey = isValidTeamNumber ? toTeamKey(teamNumber) : "";

  // Wait for the real version, and never fetch for a bad team number.
  const version = useAlgorithmVersion(algorithm);

  const { data, isPending, error, refetch } = useQuery({
    ...teamQueryOptions({ teamKey, year, algorithmId: algorithm, version: version ?? "" }),
    enabled: isValidTeamNumber && version !== undefined,
    placeholderData: keepPreviousData,
  });

  // The header shows numbers as of the last official match. Only the events file
  // says which events are official. Without it, or with no official match, the
  // header labels its numbers as season final.
  const eventsQuery = useQuery({
    ...eventsQueryOptions({ year, algorithmId: algorithm, version: version ?? "" }),
    // A roster-only season has no official matches to look for.
    enabled: isValidTeamNumber && version !== undefined && !isRosterOnlySeason(year),
  });
  const officialMetrics = data !== undefined && eventsQuery.data !== undefined ? officialSnapshotRow(data.metricHistory, eventsQuery.data.events)?.metrics : undefined;

  if (!isValidTeamNumber) {
    return (
      <div className="p-[var(--spacing-lg)]">
        <p className="text-role-heading text-[var(--color-text-primary)]">{`"${teamNumberParam}" is not a valid team number.`}</p>
      </div>
    );
  }

  // 404 means no file for this team and year: the team did not play.
  const is404 = error instanceof ArtifactFetchError && error.status === 404;
  const loaded = data !== undefined && !is404 && !error ? data : undefined;

  // A roster-only season has no matches and no rating history, so no tabs:
  // the header with last season's rating, then the events signed up for.
  if (isRosterOnlySeason(year)) {
    // Another season's file held over a year switch must not show as this one.
    const roster = loaded !== undefined && loaded.season === year ? loaded : undefined;
    return (
      <>
        {roster !== undefined ? <TeamHeader artifact={roster} algorithmId={algorithm} season={year} teamNumber={teamNumber} /> : <PageHeader title={`Team ${teamNumber}`} />}
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
          {/* No file means the team is on no roster yet. */}
          {is404 || (roster !== undefined && roster.events.length === 0) ? (
            <EmptyState heading={notSignedUpHeading(teamNumber, year)} body={NOT_SIGNED_UP_BODY} />
          ) : error ? (
            <ErrorState resource={`team ${teamNumber}`} year={year} onRetry={() => void refetch()} />
          ) : roster === undefined ? (
            <EventSectionSkeleton />
          ) : (
            <>
              <RosterRatingsNote season={year} ratingsSeason={roster.ratingsSeason} />
              <RosterEventList events={roster.events} season={year} algorithmId={algorithm} />
            </>
          )}
        </div>
      </>
    );
  }

  // Tabs show from first paint.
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
      {/* 1200px holds the wide match table (about 905px) with margins. */}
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
