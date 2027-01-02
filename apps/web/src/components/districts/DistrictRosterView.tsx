import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { StatusChip } from "@/components/kit/StatusChip";
import { Surface } from "@/components/kit/Surface";
import { MetricValue } from "@/components/MetricValue";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile } from "@/lib/breakpoints";
import { formatEventDate } from "@/lib/eventDates";
import { EmptyState } from "../StateViews.js";
import type { DistrictRosterArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { districtLedgerShortEventName } from "./districtLedgerCopy.js";

// Copy rule: very plain words, short sentences, no hyphens or dashes.
export const ROSTER_SLOTS_NOT_PUBLISHED = "Not published yet";
export const ROSTER_NO_RATING = "No rating";
export const ROSTER_NO_TEAMS_HEADING = "No teams yet";
export const ROSTER_NO_EVENTS = "No events are listed yet.";
export const ROSTER_TIER_WORDS = { district: "District event", dcmp: "District Championship" } as const;

export function rosterNoTeamsBody(displayName: string, season: number): string {
  return `No teams are listed for ${displayName} in ${season} yet. Check back later.`;
}

/** The one note on the page. The ratings sentences drop out when the file carries no ratings. */
export function rosterNote(season: number, ratingsSeason: number | undefined): string {
  const points = `The ${season} game is not out yet. Points and the cutoff start when it is.`;
  return ratingsSeason === undefined ? points : `${points} Ratings are from the end of ${ratingsSeason}. New teams have none.`;
}

type RosterTeam = DistrictRosterArtifact["teams"][number];
type RosterEvent = DistrictRosterArtifact["events"][number];

/** Rating high to low, unrated teams last, ties by team number. */
export function sortRosterTeams(teams: readonly RosterTeam[], algorithm: string): RosterTeam[] {
  return [...teams].sort((a, b) => {
    const ratingA = a.ratings[algorithm]?.value;
    const ratingB = b.ratings[algorithm]?.value;
    if (ratingA !== ratingB) {
      if (ratingA === undefined) return 1;
      if (ratingB === undefined) return -1;
      return ratingB - ratingA;
    }
    return a.teamNumber - b.teamNumber;
  });
}

function byDate(a: RosterEvent, b: RosterEvent): number {
  return a.startDate.localeCompare(b.startDate) || a.eventKey.localeCompare(b.eventKey);
}

function SlotStat({ testId, label, slots }: { testId: string; label: string; slots: number | null }) {
  return (
    <Surface className="flex flex-col gap-0.5 px-[var(--spacing-md)] py-[var(--spacing-sm)]" data-testid={testId}>
      <span className="text-role-small text-[var(--color-text-muted)]">{label}</span>
      {slots === null ? (
        <span className="text-role-small text-[var(--color-text-muted)]">{ROSTER_SLOTS_NOT_PUBLISHED}</span>
      ) : (
        <span className="text-role-heading tabular-nums">
          {slots} <span className="block text-[length:var(--type-label)] font-normal text-[var(--color-text-muted)] md:inline md:text-[length:var(--type-small)]">places</span>
        </span>
      )}
    </Surface>
  );
}

/**
 * A district before its game is out: its teams, where they play and how many
 * places it has. No points, no cutoff and no lock words, since none exist yet.
 */
export function DistrictRosterView({ artifact, algorithm }: { artifact: DistrictRosterArtifact; algorithm: PublishedAlgorithmId }) {
  const isMobile = useIsMobile();
  const season = artifact.year;
  const { ratingsSeason } = artifact;

  const events = useMemo(() => [...artifact.events].sort(byDate), [artifact.events]);
  const eventByKey = useMemo(() => new Map(events.map((event) => [event.eventKey, event])), [events]);
  const teams = useMemo(() => sortRosterTeams(artifact.teams, algorithm), [artifact.teams, algorithm]);
  const teamCountByEvent = useMemo(() => {
    const counts = new Map<string, number>();
    for (const team of artifact.teams) for (const eventKey of team.eventKeys) counts.set(eventKey, (counts.get(eventKey) ?? 0) + 1);
    return counts;
  }, [artifact.teams]);

  const ratingLabel = ratingsSeason === undefined ? undefined : `${ratingsSeason} ${algorithmDisplayLabel(algorithm)}`;

  const teamLink = (team: RosterTeam) => (
    <Link to="/team/$teamNumber" params={{ teamNumber: String(team.teamNumber) }} search={{ year: season, algorithm, tab: "overview" }} className="min-w-0 truncate">
      <span className="district-ledger-team-number">{team.teamNumber}</span> <span className="district-ledger-team-name">{team.nickname}</span>
    </Link>
  );

  // The spread on the published rating is never drawn: on this site a ± is Sigma Score, and this file carries none.
  const rating = (team: RosterTeam) => {
    const metric = team.ratings[algorithm];
    if (metric === undefined) return <span className="text-role-small whitespace-nowrap text-[var(--color-text-muted)]">{ROSTER_NO_RATING}</span>;
    return <MetricValue metric={metric} tier={metric.tier ?? "common"} whole className="min-w-0!" />;
  };

  const eventChips = (team: RosterTeam) => {
    const keys = [...team.eventKeys].sort((a, b) => {
      const eventA = eventByKey.get(a);
      const eventB = eventByKey.get(b);
      return eventA !== undefined && eventB !== undefined ? byDate(eventA, eventB) : a.localeCompare(b);
    });
    return (
      <span className="flex flex-wrap gap-1">
        {keys.map((eventKey) => {
          const event = eventByKey.get(eventKey);
          return (
            <Link
              key={eventKey}
              to="/event/$eventKey"
              params={{ eventKey }}
              search={{ year: season, algorithm, tab: "teams" }}
              title={event?.name}
              className="inline-flex max-w-full hover:underline"
            >
              <StatusChip tone="neutral" className="inline-block truncate">
                {event === undefined ? eventKey : districtLedgerShortEventName(event.name)}
              </StatusChip>
            </Link>
          );
        })}
      </span>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-[var(--spacing-md)]" data-testid="district-roster-view">
      <div className="flex flex-col gap-[var(--spacing-xs)]">
        <h2 className="text-role-heading">{artifact.displayName}</h2>
        <p className="text-[var(--color-text-muted)]" data-testid="district-roster-note">
          {rosterNote(season, ratingsSeason)}
        </p>
      </div>

      <div className="grid grid-cols-3 gap-[var(--spacing-sm)]" data-testid="district-roster-stats">
        <Surface className="flex flex-col gap-0.5 px-[var(--spacing-md)] py-[var(--spacing-sm)]" data-testid="district-roster-team-count">
          <span className="text-role-small text-[var(--color-text-muted)]">Signed up</span>
          <span className="text-role-heading tabular-nums">
            {artifact.teams.length} <span className="block text-[length:var(--type-label)] font-normal text-[var(--color-text-muted)] md:inline md:text-[length:var(--type-small)]">teams</span>
          </span>
        </Surface>
        <SlotStat testId="district-roster-dcmp-slots" label="District Championship" slots={artifact.dcmpSlots} />
        <SlotStat testId="district-roster-cmp-slots" label="FIRST Championship" slots={artifact.cmpSlots} />
      </div>

      {teams.length === 0 ? (
        <EmptyState heading={ROSTER_NO_TEAMS_HEADING} body={rosterNoTeamsBody(artifact.displayName, season)} />
      ) : isMobile ? (
        <Surface className="overflow-hidden" data-testid="district-roster-list">
          <ul>
            {teams.map((team) => (
              <li key={team.teamKey} data-testid="district-roster-row" data-team={team.teamKey} className="flex flex-col gap-[var(--spacing-xs)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0">
                <div className="flex min-w-0 items-center justify-between gap-[var(--spacing-sm)]">
                  {teamLink(team)}
                  {ratingLabel !== undefined && <span className="shrink-0">{rating(team)}</span>}
                </div>
                {eventChips(team)}
              </li>
            ))}
          </ul>
        </Surface>
      ) : (
        <Surface className="w-full min-w-0 overflow-x-auto" data-testid="district-roster-table">
          <Table>
            <TableHeader>
              <TableRow className="border-[var(--color-border)]">
                <TableHead>Team</TableHead>
                {ratingLabel !== undefined && <TableHead className="text-right">{ratingLabel}</TableHead>}
                <TableHead>Events</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teams.map((team) => (
                <TableRow key={team.teamKey} data-testid="district-roster-row" data-team={team.teamKey} className="border-[var(--color-border)]">
                  <TableCell className="max-w-[320px]">
                    <span className="flex min-w-0">{teamLink(team)}</span>
                  </TableCell>
                  {ratingLabel !== undefined && <TableCell className="text-right">{rating(team)}</TableCell>}
                  <TableCell>{eventChips(team)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Surface>
      )}

      <section className="flex flex-col gap-[var(--spacing-sm)]" data-testid="district-roster-events">
        <h3 className="text-role-heading">Events</h3>
        {events.length === 0 ? (
          <p className="text-[var(--color-text-muted)]">{ROSTER_NO_EVENTS}</p>
        ) : (
          <Surface className="overflow-hidden">
            <ul>
              {events.map((event) => {
                const signedUp = teamCountByEvent.get(event.eventKey) ?? 0;
                return (
                  <li key={event.eventKey} data-testid="district-roster-event" className="flex flex-wrap items-center gap-x-[var(--spacing-md)] gap-y-1 border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0">
                    <Link to="/event/$eventKey" params={{ eventKey: event.eventKey }} search={{ year: season, algorithm, tab: "teams" }} className="min-w-0 flex-1 basis-[200px] font-medium text-[var(--color-accent)] hover:underline">
                      {event.name}
                    </Link>
                    <span className="flex flex-wrap items-center gap-x-[var(--spacing-sm)] gap-y-1 text-role-small text-[var(--color-text-muted)]">
                      <StatusChip tone={event.tier === "dcmp" ? "strong" : "neutral"}>{ROSTER_TIER_WORDS[event.tier]}</StatusChip>
                      {event.week !== null && <span className="whitespace-nowrap">Week {event.week + 1}</span>}
                      <span className="whitespace-nowrap">{formatEventDate(event.startDate)}</span>
                      <span className="whitespace-nowrap tabular-nums">
                        {signedUp} {signedUp === 1 ? "team" : "teams"}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Surface>
        )}
      </section>
    </div>
  );
}
