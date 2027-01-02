import { useMemo } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/kit/PageHeader";
import { Surface } from "@/components/kit/Surface";
import { DEFAULT_EVENT_TAB, MatchSearchSchema } from "../lib/searchParams.js";
import { eventKeyFromMatchKey, isValidMatchKey } from "../lib/matchKey.js";
import { seasonFromEventKey } from "../lib/eventKey.js";
import { eventQueryOptions } from "../lib/api/event.js";
import { teamQueryOptions } from "../lib/api/team.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { EmptyState, ErrorState } from "../components/StateViews.js";
import { EventMatchList, EventMatchTableSkeleton } from "../components/event/EventMatchTable.js";
import { mergeEventMatches } from "../../../../packages/client/eventMatchRows.js";
import { computeEventAxisDomain } from "../components/event/eventMatchAxis.js";
import { formatScheduledTime, matchLabel } from "../components/team/MatchTable.js";
import { MatchVideoCell } from "../components/MatchVideoCell.js";
import { parseMatchVideoKey } from "../lib/matchVideo.js";
import { preMatchMetrics } from "../lib/preMatchMetrics.js";
import { MatchRobotGrid, type MatchRobotRecord } from "../components/match/MatchRobotGrid.js";
import type { AxisDomain } from "../components/team/matchAxis.js";
import type { EventMatchRow } from "../../../../packages/client/eventMatchRows.js";
import type { PublishedAlgorithmId } from "../../../../packages/wire/publishedAlgorithms.js";
import type { EventArtifact } from "../../../../packages/wire/pageArtifacts.js";

/** The `/match/{matchKey}` route. Uses the event page's query, so arriving from there hits a warm cache. */
export const Route = createFileRoute("/match/$matchKey")({
  validateSearch: MatchSearchSchema,
  component: MatchPage,
});

const MATCH_PAGE_EMPTY_STATE_BODY = "This usually means results haven't published yet. Check back shortly.";

/** Pending state, shaped like the one row table. */
function MatchPageSkeleton() {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <Surface data-testid="match-table-scroll" className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <EventMatchTableSkeleton rowCount={1} />
      </Surface>
    </div>
  );
}

function MatchPage() {
  const { matchKey } = Route.useParams();
  const { algorithm } = Route.useSearch();

  const isValidKey = isValidMatchKey(matchKey);
  // `eventKeyFromMatchKey` and `seasonFromEventKey` throw on a bad key, and both
  // values are needed before the early return.
  const eventKey = isValidKey ? eventKeyFromMatchKey(matchKey) : "";
  const season = isValidKey ? seasonFromEventKey(eventKey) : 0;

  // Wait for the real version, and never fetch for a bad key.
  const version = useAlgorithmVersion(algorithm);

  const { data, isPending, error, refetch } = useQuery({
    ...eventQueryOptions({ eventKey, algorithmId: algorithm, version: version ?? "" }),
    enabled: isValidKey && version !== undefined,
  });

  // The scale comes from all of the event's rows, so this match draws on the
  // same scale as the others.
  const rows = useMemo(() => (data === undefined ? [] : mergeEventMatches(data.matches, data.upcoming, () => true)), [data]);
  const domain = useMemo(() => computeEventAxisDomain(rows), [rows]);
  const row = rows.find((candidate) => candidate.matchKey === matchKey);

  // One `useQueries`, above every early return: its array may change length, but
  // the hook count may not (React error 310).
  const rosterKeys = useMemo(() => (row === undefined ? [] : [...row.redTeams, ...row.blueTeams]), [row]);
  const teamQueries = useQueries({
    queries: rosterKeys.map((teamKey) => ({
      ...teamQueryOptions({ teamKey, year: season, algorithmId: algorithm, version: version ?? "" }),
      enabled: isValidKey && version !== undefined,
    })),
  });

  // A failed team file leaves that card without metrics; it never fails the page.
  const byTeamKey: Record<string, MatchRobotRecord> = {};
  rosterKeys.forEach((teamKey, index) => {
    const result = teamQueries[index];
    if (result === undefined) return;
    const teamArtifact = result.data;
    byTeamKey[teamKey] = {
      artifact: teamArtifact,
      preMatch: teamArtifact !== undefined && row !== undefined ? preMatchMetrics(teamArtifact.metricHistory, matchKey, { played: row.played }) : undefined,
      isPending: result.isPending,
    };
  });

  if (!isValidKey) {
    return (
      <div className="p-[var(--spacing-lg)]">
        <p className="text-role-heading text-[var(--color-text-primary)]">{`"${matchKey}" is not a valid match key.`}</p>
      </div>
    );
  }

  // 404 means nothing was published for this event.
  const is404 = error instanceof ArtifactFetchError && error.status === 404;

  const loadedRow = !error && data !== undefined ? row : undefined;

  return (
    <>
      {/* Until the event file loads, the key stands in for the match's name. */}
      <PageHeader
        title={loadedRow === undefined ? matchKey : matchLabel(loadedRow)}
        meta={
          loadedRow === undefined || data === undefined ? (
            "\u00a0"
          ) : (
            <>
              <Link to="/event/$eventKey" params={{ eventKey: data.eventKey }} search={{ year: season, algorithm, tab: DEFAULT_EVENT_TAB }} className="text-[var(--color-accent)] hover:underline">
                {data.name ?? data.eventKey}
              </Link>
              {loadedRow.sortTime !== undefined && ` · ${formatScheduledTime(loadedRow.sortTime)}`}
            </>
          )
        }
      />
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        {is404 ? (
          <EmptyState heading={`No published results for ${eventKey} yet`} body={MATCH_PAGE_EMPTY_STATE_BODY} />
        ) : error ? (
          <ErrorState resource={`match ${matchKey}`} year={season} onRetry={() => void refetch()} />
        ) : isPending || data === undefined ? (
          <MatchPageSkeleton />
        ) : row === undefined ? (
          <EmptyState heading={`No match ${matchKey} published for this event`} body={MATCH_PAGE_EMPTY_STATE_BODY} />
        ) : (
          <MatchPageBody data={data} row={row} domain={domain} season={season} algorithm={algorithm} byTeamKey={byTeamKey} />
        )}
      </div>
    </>
  );
}

function MatchPageBody({
  data,
  row,
  domain,
  season,
  algorithm,
  byTeamKey,
}: {
  data: EventArtifact;
  row: EventMatchRow;
  domain: AxisDomain;
  season: number;
  algorithm: PublishedAlgorithmId;
  byTeamKey: Readonly<Record<string, MatchRobotRecord>>;
}) {
  // The only video key parser: never build a video URL here.
  const parsedVideo = parseMatchVideoKey(row.video);

  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      {/* `data.season`, the published field, not the `?year=` in the URL. A phone gets the match as a card, with no name: the page title has it. */}
      <EventMatchList scrollTestId="match-table-scroll" named={false} rows={[row]} domain={domain} season={data.season} algorithm={algorithm} />

      {parsedVideo !== undefined && (
        // The label is the button's, so the whole row opens the video, not a 20px icon.
        <label className="tap-target text-role-body flex w-fit cursor-pointer items-center gap-[var(--spacing-sm)] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] font-semibold text-[var(--color-accent)]">
          <MatchVideoCell matchKey={row.matchKey} matchLabel={matchLabel(row)} videoKey={row.video} />
          Watch the match video
        </label>
      )}

      {/* This grid has its own pending state and does not block the table above. */}
      <MatchRobotGrid redTeams={row.redTeams} blueTeams={row.blueTeams} byTeamKey={byTeamKey} season={season} algorithm={algorithm} tierCuts={data.tierCuts} />
    </div>
  );
}
