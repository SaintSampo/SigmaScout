/**
 * Keyboard navigable search for teams and events: an inline box on desktop, an
 * icon and dialog on phones. `shouldFilter={false}` everywhere:
 * `buildSearchResults` decides matching, cmdk only handles selection.
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import { StatusChip } from "@/components/kit/StatusChip";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { useIsMobile } from "@/lib/breakpoints";
import { useAlgorithmVersion } from "@/components/ribbon/AlgorithmSelect";
import { teamsQueryOptions } from "@/lib/api/teams";
import { searchIndexQueryOptions } from "@/lib/api/searchIndex";
import { isRealTeamKey } from "../../../../../packages/client/teamKey";
import { eventsQueryOptions } from "@/lib/api/events";
import { buildSearchResults, type EventMatch, type TeamMatch } from "@/lib/search-index";
import { markSearchKeystroke, markSearchResultsRendered, measureSearchKeystrokeToRender } from "@/lib/perfMarks";
import { DEFAULT_EVENT_TAB, type YearChangeableSearch } from "@/lib/searchParams";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";

/**
 * As in `Ribbon.tsx`: mounted on every route with varying targets, so a narrow
 * `navigate` cast. `params.teamNumber` is the plain number, not `frc{n}`.
 */
type SearchNavigate = (opts: {
  to: "/team/$teamNumber" | "/event/$eventKey";
  params: { teamNumber: string } | { eventKey: string };
  search: (prev: Record<string, unknown>) => Record<string, unknown>;
}) => Promise<void>;

/** Short: a longer one clips in the 256px box. */
const SEARCH_PLACEHOLDER = "Search teams or events";

// `data-[selected=true]:`, never bare `data-selected:`: cmdk writes
// `data-selected="false"` on every other row, which the bare form also matches.
const HIGHLIGHT_CLASS = "data-[selected=true]:bg-[var(--color-accent)]/10 data-[selected=true]:text-[var(--color-text-primary)]";

/**
 * Turns shadcn's `InputGroup` inside `CommandInput` into an invisible full
 * height box, so the `Command` root is the one visible surface.
 * - Target `data-slot="input-group"`; `[&>div]` hits the wrapper instead.
 * - The `!` is needed to beat `InputGroup`'s own important utilities.
 * - The focus ring is on the root: `InputGroup`'s selector never matches here.
 */
const INPUT_GROUP_SEAM_FIX =
  "[&_[data-slot=input-group]]:h-full! [&_[data-slot=input-group]]:border-transparent! [&_[data-slot=input-group]]:bg-transparent! " +
  // The wrapper needs `h-full` too: percent heights need a definite parent height.
  "[&_[data-slot=command-input-wrapper]]:h-full! [&_[data-slot=command-input-wrapper]]:py-0! " +
  "has-[[data-slot=command-input]:focus-visible]:border-ring has-[[data-slot=command-input]:focus-visible]:ring-3 has-[[data-slot=command-input]:focus-visible]:ring-ring/50";

function TeamResultItem({ team, onSelect }: { team: TeamMatch; onSelect: () => void }) {
  return (
    <CommandItem value={`team-${team.teamKey}`} onSelect={onSelect} className={HIGHLIGHT_CLASS}>
      <span className="numeric-cell shrink-0 text-role-body">{team.teamNumber}</span>
      <span className="truncate" title={team.nickname}>
        {team.nickname}
      </span>
    </CommandItem>
  );
}

function EventResultItem({ event, onSelect }: { event: EventMatch; onSelect: () => void }) {
  return (
    <CommandItem value={`event-${event.eventKey}`} onSelect={onSelect} className={HIGHLIGHT_CLASS}>
      <span className="min-w-0 flex-1 truncate" title={event.name}>
        {event.name}
      </span>
      {/* A null week has no chip. */}
      {event.week !== null && (
        <StatusChip tone="neutral" className="shrink-0">
          Week {event.week}
        </StatusChip>
      )}
    </CommandItem>
  );
}

interface ResultsListProps {
  query: string;
  teams: TeamMatch[];
  events: EventMatch[];
  eventsStatus: "loaded" | "loading" | "failed";
  onSelectTeam: (team: TeamMatch) => void;
  onSelectEvent: (event: EventMatch) => void;
}

/** Status messages are plain text, not `CommandItem`s, so keyboard navigation skips them. */
function ResultsList({ query, teams, events, eventsStatus, onSelectTeam, onSelectEvent }: ResultsListProps) {
  const hasTeams = teams.length > 0;
  const hasEvents = events.length > 0;
  const noMatchesAtAll = eventsStatus === "loaded" && !hasTeams && !hasEvents;

  if (noMatchesAtAll) {
    return <CommandEmpty>{`No teams or events found for "${query}"`}</CommandEmpty>;
  }

  // Hidden only when loaded and empty.
  const showEventsSection = eventsStatus !== "loaded" || hasEvents;

  return (
    <>
      {hasTeams && (
        <CommandGroup heading="Teams">
          {teams.map((team) => (
            <TeamResultItem key={team.teamKey} team={team} onSelect={() => onSelectTeam(team)} />
          ))}
        </CommandGroup>
      )}
      {showEventsSection && (
        <CommandGroup heading="Events">
          {eventsStatus === "loading" && <div className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] text-role-body text-[var(--color-text-muted)]">Loading events…</div>}
          {eventsStatus === "failed" && (
            <div className="px-[var(--spacing-sm)] py-[var(--spacing-xs)] text-role-body text-[var(--color-text-muted)]">Team results only (couldn't load events)</div>
          )}
          {eventsStatus === "loaded" && events.map((event) => <EventResultItem key={event.eventKey} event={event} onSelect={() => onSelectEvent(event)} />)}
        </CommandGroup>
      )}
    </>
  );
}

/** `tone`: "ribbon" styles the closed control for the dark bar; the dropdown is light in both. */
export interface SearchBoxProps {
  tone?: "ribbon" | "page";
  /** Width class for the desktop wrapper. */
  className?: string;
}

export function SearchBox({ tone = "page", className }: SearchBoxProps = {}) {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as YearChangeableSearch & { year: number; algorithm: PublishedAlgorithmId };
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate() as unknown as SearchNavigate;
  const version = useAlgorithmVersion(search.algorithm);

  const isTeamsPage = pathname.startsWith("/teams");
  const isEventsPage = pathname.startsWith("/events");

  const [query, setQuery] = useState("");
  const [interacted, setInteracted] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Team names come from the small search index, fetched on focus or typing. The Teams page
  // already holds the whole list (deduped by query key), so there it is used as it is. A season
  // with no index falls back to the list.
  const indexQuery = useQuery({ ...searchIndexQueryOptions(search.year), enabled: interacted && !isTeamsPage });
  const teamsEnabled = version !== undefined && (isTeamsPage || (interacted && (indexQuery.data === null || indexQuery.isError)));
  const eventsEnabled = version !== undefined && (isEventsPage || interacted);

  const teamsQuery = useQuery({
    ...teamsQueryOptions({ year: search.year, algorithmId: search.algorithm, version: version ?? "" }),
    enabled: teamsEnabled,
  });
  const eventsQuery = useQuery({
    ...eventsQueryOptions({ year: search.year, algorithmId: search.algorithm, version: version ?? "" }),
    enabled: eventsEnabled,
  });

  const eventsStatus: "loaded" | "loading" | "failed" = !eventsEnabled ? "loading" : eventsQuery.isPending ? "loading" : eventsQuery.isError ? "failed" : "loaded";

  const results = useMemo(
    () =>
      buildSearchResults({
        // Same real team rule as the Teams table: no nameless offseason B teams.
        teams: (teamsQuery.data?.teams ?? indexQuery.data ?? []).filter((team) => isRealTeamKey(team.teamKey)),
        events: eventsQuery.data?.events ?? [],
        query,
        eventsStatus,
      }),
    [teamsQuery.data, indexQuery.data, eventsQuery.data, query, eventsStatus],
  );

  // Keystroke latency: marks the end once results commit, for a measurement script.
  useEffect(() => {
    if (query.trim() === "") return;
    markSearchResultsRendered();
    const durationMs = measureSearchKeystrokeToRender();
    if (durationMs !== undefined) {
      console.log(JSON.stringify({ event: "search-keystroke-to-render", durationMs }));
    }
  }, [results, query]);

  function markStartAndSetQuery(value: string) {
    markSearchKeystroke();
    setInteracted(true);
    setQuery(value);
  }

  function handleFocus() {
    setInteracted(true);
  }

  function closeAndReset() {
    setQuery("");
    setDialogOpen(false);
  }

  function handleSelectTeam(team: TeamMatch) {
    // The route takes the plain number, not `frc{number}`.
    void navigate({
      to: "/team/$teamNumber",
      params: { teamNumber: String(team.teamNumber) },
      search: (prev) => ({ ...prev, year: search.year, algorithm: search.algorithm }),
    });
    closeAndReset();
  }

  function handleSelectEvent(event: EventMatch) {
    // `week` is dropped: the event route would strip it anyway.
    void navigate({
      to: "/event/$eventKey",
      params: { eventKey: event.eventKey },
      search: (prev) => ({ ...prev, year: search.year, algorithm: search.algorithm, tab: DEFAULT_EVENT_TAB }),
    });
    closeAndReset();
  }

  const hasQuery = query.trim() !== "";

  if (isMobile) {
    return (
      <>
        {tone === "ribbon" ? (
          <button type="button" aria-label="Open search" className="tap-target flex items-center justify-center rounded-md" onClick={() => setDialogOpen(true)}>
            <SearchIcon aria-hidden="true" className="size-4 text-[var(--ribbon-ink)]" />
          </button>
        ) : (
          // On a phone, a button opening a dialog: an inline dropdown would sit under the keyboard.
          <button
            type="button"
            className={`flex h-11 items-center gap-[var(--spacing-sm)] rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] text-left text-role-body text-[var(--color-text-muted)] ${className ?? "w-64"}`}
            onClick={() => setDialogOpen(true)}
          >
            <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">{SEARCH_PLACEHOLDER}</span>
          </button>
        )}
        <CommandDialog
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) setQuery("");
          }}
          title="Search"
          description={SEARCH_PLACEHOLDER}
        >
          {/* `CommandDialog` gives no cmdk context, so nest a `Command`. */}
          <Command shouldFilter={false}>
            <CommandInput placeholder={SEARCH_PLACEHOLDER} value={query} onValueChange={markStartAndSetQuery} onFocus={handleFocus} />
            {hasQuery && (
              <CommandList className="max-h-none overflow-visible">
                <ResultsList query={query} teams={results.teams} events={results.events} eventsStatus={results.eventsStatus} onSelectTeam={handleSelectTeam} onSelectEvent={handleSelectEvent} />
              </CommandList>
            )}
          </Command>
        </CommandDialog>
      </>
    );
  }

  const closedControlClass =
    tone === "ribbon"
      ? // `h-9` and `py-0` collapse `Command`'s own base `p-1`'s vertical
        // component to 0, leaving the `h-full` from `INPUT_GROUP_SEAM_FIX` to fill.
        `h-9 py-0 overflow-visible rounded-md border border-[var(--ribbon-control-border)] bg-[var(--ribbon-control-bg)] text-[var(--ribbon-ink)] [&_input]:h-full [&_input]:text-[length:var(--type-lead)] [&_input]:text-[var(--ribbon-ink)] [&_input]:placeholder:text-[var(--ribbon-ink-muted)] ${INPUT_GROUP_SEAM_FIX}`
      : // `h-11`: an explicit height is required because `h-full` on a
        // still auto height root has nothing to resolve against.
        `h-11 py-0 overflow-visible rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] ${INPUT_GROUP_SEAM_FIX}`;

  return (
    <div className={`relative ${className ?? "w-64"}`}>
      <Command shouldFilter={false} className={closedControlClass}>
        <CommandInput placeholder={SEARCH_PLACEHOLDER} value={query} onValueChange={markStartAndSetQuery} onFocus={handleFocus} />
        {hasQuery && (
          // Reset the text colour: the ribbon sets white and this popover is light.
          <CommandList className="absolute top-full right-0 left-0 z-20 mt-[var(--spacing-xs)] max-h-none overflow-visible rounded-md border border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-md">
            <ResultsList query={query} teams={results.teams} events={results.events} eventsStatus={results.eventsStatus} onSelectTeam={handleSelectTeam} onSelectEvent={handleSelectEvent} />
          </CommandList>
        )}
      </Command>
    </div>
  );
}
