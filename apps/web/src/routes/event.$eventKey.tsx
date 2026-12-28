import { useEffect, useRef, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { LineTabsList, LineTabsTrigger } from "@/components/kit/LineTabs";
import { DEFAULT_EVENT_TAB, EventSearchSchema, type EventTab } from "../lib/searchParams.js";
import { isValidEventKey, seasonFromEventKey } from "../lib/eventKey.js";
import { eventQueryOptions } from "../lib/api/event.js";
import { preScheduleQueryOptions } from "../lib/api/preSchedule.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { useAlgorithmVersion } from "../components/ribbon/AlgorithmSelect.js";
import { EmptyState, ErrorState, GameNotOutState } from "../components/StateViews.js";
import { GAME_NOT_OUT_MATCHES_BODY, GAME_NOT_OUT_SIMULATION_BODY, isRosterOnlySeason } from "../lib/seasonGame.js";
import { EventHeader } from "../components/event/EventHeader.js";
import { TeamsTab, TeamsTabSkeleton } from "../components/event/TeamsTab.js";
import { QualsTab, QualsTabSkeleton } from "../components/event/QualsTab.js";
import { AlliancesTab, AlliancesTabSkeleton, hasAllianceData } from "../components/event/AlliancesTab.js";
import { ElimsTab, ElimsTabSkeleton } from "../components/event/ElimsTab.js";
import { SimulationTab, SimulationTabSkeleton } from "../components/event/SimulationTab.js";
import { simulationAsOfFetchers } from "../components/event/simulationAsOfFetchers.js";
import { publishesRankingPoints } from "../../../../packages/harness/sigmaScore.js";
import type { EventArtifact } from "../../../../packages/harness/pageArtifacts.js";

/** The `/event/{eventKey}` route: one artifact fetch, the header with its tabs, and the five tab panels. */
export const Route = createFileRoute("/event/$eventKey")({
  validateSearch: EventSearchSchema,
  component: EventPage,
});

const TABS: readonly { id: EventTab; label: string }[] = [
  { id: "teams", label: "Teams" },
  { id: "quals", label: "Qualifications" },
  { id: "alliances", label: "Alliances" },
  { id: "elims", label: "Playoffs" },
  { id: "simulation", label: "Simulation" },
];

/**
 * A link to a tab that is switched off lands on the default tab, so it never
 * opens an empty panel. The URL is left alone: it stays right for a reader
 * whose algorithm or data does have that tab.
 */
function resolveActiveTab(tab: EventTab, disabled: Partial<Record<EventTab, string>>): EventTab {
  return TABS.some((entry) => entry.id === tab) && disabled[tab] === undefined ? tab : DEFAULT_EVENT_TAB;
}

function EventPage() {
  const { eventKey } = Route.useParams();
  const { algorithm, tab } = Route.useSearch();
  const navigate = Route.useNavigate();

  const isValidKey = isValidEventKey(eventKey);
  // A season listed before its game is out: its event pages carry a roster
  // and nothing the game decides. `seasonFromEventKey` throws on a bad key.
  const rosterOnly = isValidKey && isRosterOnlySeason(seasonFromEventKey(eventKey));

  // No fetch until the algorithms manifest gives a real version, and none at all for a bad key.
  const version = useAlgorithmVersion(algorithm);
  const queryClient = useQueryClient();
  const { data, isPending, error, refetch, isPlaceholderData } = useQuery({
    ...eventQueryOptions({ eventKey, algorithmId: algorithm, version: version ?? "" }),
    enabled: isValidKey && version !== undefined,
    placeholderData: keepPreviousData,
  });

  // Each entry is the reason a tab is switched off, shown on hover.
  const disabled: Partial<Record<EventTab, string>> = {};
  // Alliances is a claim about THIS event's data, so it waits for this
  // event's own file. Mid-navigation `data` can still be the last event's.
  if (!isPending && !error && !isPlaceholderData && data !== undefined && !hasAllianceData(data)) {
    disabled.alliances = "Alliance selection results haven't been published for this event yet.";
  }
  // Simulation depends only on the algorithm, so it never waits on a fetch.
  if (!publishesRankingPoints(algorithm)) {
    disabled.simulation = "Simulation is available on SPR and EPA. Switch the algorithm selector to SPR or EPA.";
  }
  const activeTab = resolveActiveTab(tab, disabled);

  // The pre-schedule file is about 160KB, so it loads only while the
  // Simulation tab is open. The gate lives here, not in `SimulationTab`:
  // every panel stays mounted, so a query inside it would run on every event
  // page. No file exists for OPR or for a season without its game.
  const isPreScheduleEnabled = isValidKey && version !== undefined && disabled.simulation === undefined && !rosterOnly && activeTab === "simulation";
  const { data: preSchedule, isPending: isPreScheduleQueryPending } = useQuery({
    ...preScheduleQueryOptions({ eventKey, algorithmId: algorithm, version: version ?? "" }),
    enabled: isPreScheduleEnabled,
  });
  // A switched-off query reports "pending" for ever; only a running one is really pending.
  const preScheduleIsPending = isPreScheduleEnabled && isPreScheduleQueryPending;

  // On a phone the tabs are one row that scrolls sideways, so the open tab
  // is brought into view when the page opens on one that starts off screen.
  // It runs again when the file lands: the first pass can come before the
  // strip has its final width.
  const stripRef = useRef<HTMLDivElement>(null);
  const hasData = data !== undefined;
  useEffect(() => {
    stripRef.current?.querySelector('[data-state="active"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTab, hasData]);

  if (!isValidKey) {
    return (
      <div className="p-[var(--spacing-lg)]">
        <p className="text-role-heading text-[var(--color-text-primary)]">{`"${eventKey}" is not a valid event key.`}</p>
      </div>
    );
  }

  const season = seasonFromEventKey(eventKey);
  // A 404 means nothing was ever published for this event. Every other failure is the ordinary page error.
  const is404 = error instanceof ArtifactFetchError && error.status === 404;
  // The header names an event only from that event's own file, never the last one's.
  const loaded = data !== undefined && !error && data.eventKey === eventKey ? data : undefined;

  /** One order of states for every tab: not published, failed, loading, loaded. */
  function panel(pending: ReactNode, populated: (artifact: EventArtifact) => ReactNode): ReactNode {
    if (is404) return <EmptyState heading={`No published results for ${eventKey} yet`} body="This usually means results haven't published yet. Check back shortly." />;
    if (error) return <ErrorState resource={`event ${eventKey}`} year={season} onRetry={() => void refetch()} />;
    if (isPending || data === undefined) return pending;
    return populated(data);
  }

  // Columns follow `artifact.season`, the published field, never the `?year=` in the URL.
  const panels: Record<EventTab, ReactNode> = {
    teams: panel(<TeamsTabSkeleton algorithmId={algorithm} season={season} />, (artifact) => <TeamsTab artifact={artifact} algorithmId={algorithm} season={artifact.season} />),
    quals: panel(<QualsTabSkeleton />, (artifact) =>
      rosterOnly ? <GameNotOutState season={artifact.season} body={GAME_NOT_OUT_MATCHES_BODY} /> : <QualsTab artifact={artifact} algorithmId={algorithm} season={artifact.season} />,
    ),
    alliances: panel(<AlliancesTabSkeleton algorithmId={algorithm} season={season} />, (artifact) => <AlliancesTab artifact={artifact} algorithmId={algorithm} season={artifact.season} />),
    elims: panel(<ElimsTabSkeleton />, (artifact) =>
      rosterOnly ? <GameNotOutState season={artifact.season} body={GAME_NOT_OUT_MATCHES_BODY} /> : <ElimsTab artifact={artifact} algorithmId={algorithm} season={artifact.season} />,
    ),
    simulation: panel(<SimulationTabSkeleton />, (artifact) =>
      rosterOnly ? (
        <GameNotOutState season={artifact.season} body={GAME_NOT_OUT_SIMULATION_BODY} />
      ) : (
        <SimulationTab
          artifact={artifact}
          algorithmId={algorithm}
          season={artifact.season}
          // "Not fetched yet" and "no file for this event" both mean there is
          // no baked result to show. The pending flag tells them apart.
          preSchedule={preSchedule ?? null}
          preScheduleIsPending={preScheduleIsPending}
          // Fetched only when Run is pressed, never on a page load.
          asOfFetchers={simulationAsOfFetchers(queryClient, artifact)}
        />
      ),
    ),
  };

  const tabs = (
    // Its own sideways scroller, never an ancestor of a table's scroller, so
    // the two cannot trap each other. It runs to the screen edge on a phone,
    // where a cut off label is the sign that there is more.
    <div
      ref={stripRef}
      data-testid="event-tab-strip-scroll"
      className="-mx-[var(--spacing-md)] min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain scroll-px-[var(--spacing-md)] px-[var(--spacing-md)] [scrollbar-width:none] md:mx-0 md:px-0"
    >
      <LineTabsList className="w-max flex-nowrap gap-x-[var(--spacing-md)] border-b-0 md:w-full md:gap-x-[var(--spacing-lg)]">
        {TABS.map(({ id, label }) => (
          // The reason sits on a wrapper: a switched-off tab takes no pointer events, so it could never show its own.
          <span key={id} className="inline-flex" title={disabled[id]}>
            <LineTabsTrigger value={id} disabled={disabled[id] !== undefined}>
              {label}
            </LineTabsTrigger>
          </span>
        ))}
      </LineTabsList>
    </div>
  );

  return (
    <Tabs value={activeTab} onValueChange={(value) => void navigate({ search: (prev) => ({ ...prev, tab: value as EventTab }) })} className="gap-0">
      <EventHeader eventKey={eventKey} artifact={loaded} tabs={tabs} />
      {/* One width for every tab, so nothing jumps on a switch. A wider table scrolls inside its own card. */}
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        {TABS.map(({ id }) => (
          <TabsContent key={id} value={id} data-testid={`${id}-panel`} className="min-w-0">
            {panels[id]}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}
