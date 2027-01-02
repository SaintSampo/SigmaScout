/**
 * Search matching over teams and events. It runs on every keystroke, so never
 * build a RegExp from the query (catastrophic backtracking): use `startsWith`
 * and `includes`. Compare with `toLowerCase`, never locale aware methods, so
 * results do not vary by browser or OS locale.
 */
import type { EventsArtifact, TeamsArtifact } from "../../../../packages/wire/pageArtifacts.js";

/** What a team match reads. Both the teams list and the search index supply it. */
export type SearchTeamRow = Pick<TeamsArtifact["teams"][number], "teamKey" | "teamNumber" | "nickname">;

export type SearchEventRow = EventsArtifact["events"][number];

export interface TeamMatch {
  kind: "team";
  teamKey: string;
  teamNumber: number;
  nickname: string;
}

export interface EventMatch {
  kind: "event";
  eventKey: string;
  name: string;
  /** `null` when the event has no week (offseason or preseason); no week chip then. */
  week: number | null;
}

/** Cap on teams and events combined. */
export const SEARCH_RESULT_CAP = 8;

/** An empty query matches nothing, not everything. */
function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

function compareTeamMatches(a: TeamMatch, b: TeamMatch): number {
  return a.teamNumber - b.teamNumber;
}

function compareEventMatches(a: { startDate: string; eventKey: string }, b: { startDate: string; eventKey: string }): number {
  if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
  if (a.eventKey !== b.eventKey) return a.eventKey < b.eventKey ? -1 : 1;
  return 0;
}

/** Matches a number prefix ("111" matches 1114, not 2111) or a nickname substring. Sorted by team number. */
export function matchTeams(teams: readonly SearchTeamRow[], query: string): TeamMatch[] {
  const q = normalizeQuery(query);
  if (q === "") return [];

  const matches: TeamMatch[] = [];
  for (const team of teams) {
    const numberText = String(team.teamNumber);
    const nameLower = team.nickname.toLowerCase();
    if (numberText.startsWith(q) || nameLower.includes(q)) {
      matches.push({ kind: "team", teamKey: team.teamKey, teamNumber: team.teamNumber, nickname: team.nickname });
    }
  }
  return matches.sort(compareTeamMatches);
}

/** Matches a substring of the name or key. Sorted by start date, then key. */
export function matchEvents(events: readonly SearchEventRow[], query: string): EventMatch[] {
  const q = normalizeQuery(query);
  if (q === "") return [];

  const matches: (EventMatch & { startDate: string })[] = [];
  for (const event of events) {
    const nameLower = event.name.toLowerCase();
    const keyLower = event.eventKey.toLowerCase();
    if (nameLower.includes(q) || keyLower.includes(q)) {
      matches.push({ kind: "event", eventKey: event.eventKey, name: event.name, week: event.week, startDate: event.startDate });
    }
  }
  matches.sort(compareEventMatches);
  return matches.map(({ kind, eventKey, name, week }) => ({ kind, eventKey, name, week }));
}

export type EventsSectionStatus = "loaded" | "loading" | "failed";

export interface BuildSearchResultsParams {
  teams: readonly SearchTeamRow[];
  events: readonly SearchEventRow[];
  query: string;
  eventsStatus: EventsSectionStatus;
}

export interface SearchResults {
  teams: TeamMatch[];
  events: EventMatch[];
  eventsStatus: EventsSectionStatus;
}

/** Teams take the cap first; events get what is left. Events are only searched once loaded, and teams never wait for them. */
export function buildSearchResults({ teams, events, query, eventsStatus }: BuildSearchResultsParams): SearchResults {
  const teamMatches = matchTeams(teams, query);
  const eventMatches = eventsStatus === "loaded" ? matchEvents(events, query) : [];

  const cappedTeams = teamMatches.slice(0, SEARCH_RESULT_CAP);
  const remaining = SEARCH_RESULT_CAP - cappedTeams.length;
  const cappedEvents = remaining > 0 ? eventMatches.slice(0, remaining) : [];

  return { teams: cappedTeams, events: cappedEvents, eventsStatus };
}
