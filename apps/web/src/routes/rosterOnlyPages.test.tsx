/**
 * The Teams, Team, Locks and Events pages for a listed roster-only season. `../lib/seasons.js` is
 * mocked one season past the newest game season, as `lib/seasonReveal.test.ts` does, so these
 * tests hold whichever season `CURRENT_SEASON` names.
 *
 * - Teams lists the signed up teams with the earlier season's ratings, highest first.
 * - A team page shows that rating, labelled with its season, and the events signed up for.
 * - The Events page lists the roster season's events with their roster team counts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import { CURRENT_SEASON, DEFAULT_SEASON } from "../lib/seasons.js";
import {
  GAME_NOT_OUT_LOCKS_BODY,
  gameNotOutHeading,
  gameNotOutTeamsBody,
  isRosterOnlySeason,
  NOT_SIGNED_UP_BODY,
  notSignedUpHeading,
  rosterRatingBasis,
  rosterRatingsNote,
  signedUpEventsHeading,
} from "../lib/seasonGame.js";
import { mockNarrowViewport } from "../test/helpers.js";
import { Route as TeamRouteImport } from "./team.$teamNumber.js";
import { Route as TeamsRouteImport } from "./teams.js";
import { Route as DistrictsRouteImport } from "./districts.js";
import { Route as EventsRouteImport } from "./events.js";

vi.mock("../lib/seasons.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/seasons.js")>();
  const { NEWEST_GAME_SEASON } = await import("../../../../packages/harness/rosterOnlySeason.js");
  const revealed = NEWEST_GAME_SEASON + 1;
  return {
    ...original,
    CURRENT_SEASON: revealed,
    // The same descending rule `seasons.ts` uses, rebuilt from the revealed bound.
    SEASONS: Array.from({ length: revealed - original.FIRST_SEASON + 1 }, (_, index) => revealed - index).filter(
      (season) => !original.EXCLUDED_SEASONS.includes(season)
    ),
  };
});

const ROSTER_SEASON = CURRENT_SEASON;
const VERSION = "2.0.0+tuned-2026-09";

function manifestResponse() {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-10-24T00:00:00.000Z",
      algorithms: [{ id: "spr", version: VERSION, codeVersion: "2.0.0", paramSetName: "tuned-2026-09" }],
    }),
    { status: 200 }
  );
}

function teamsArtifactResponse(season: number) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-10-24T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: VERSION,
      season,
      teams: [
        {
          teamKey: "frc1",
          teamNumber: 1,
          nickname: "One",
          eventCount: 1,
          matchCount: 10,
          record: { wins: 6, losses: 4, ties: 0 },
          metrics: { total: { value: 50, tier: "rare" }, sigma: { value: 3.5 } },
          country: "USA",
        },
      ],
    }),
    { status: 200 }
  );
}

function districtsIndexResponse(season: number) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-10-24T00:00:00.000Z",
      year: season,
      districts: [{ districtKey: `${season}fnc`, abbreviation: "fnc", displayName: "FIRST North Carolina", dcmpSlots: 54, cmpSlots: 19, teamCount: 90, eventCount: 7 }],
    }),
    { status: 200 }
  );
}

function districtRosterResponse(season: number) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-10-24T00:00:00.000Z",
      districtKey: `${season}fnc`,
      year: season,
      abbreviation: "fnc",
      displayName: "FIRST North Carolina",
      dcmpSlots: 54,
      cmpSlots: 19,
      ratingsSeason: season - 1,
      events: [{ eventKey: `${season}ncash`, name: "FNC District Asheville Event", startDate: `${season}-03-05`, week: 0, tier: "district" }],
      teams: [{ teamKey: "frc900", teamNumber: 900, nickname: "Zebracorns", eventKeys: [`${season}ncash`], ratings: { spr: { value: 301.4 } } }],
    }),
    { status: 200 }
  );
}

const RATINGS_SEASON = ROSTER_SEASON - 1;

/** Shaped like the roster-only publisher's teams list: last season's Total and Sigma, none for a rookie. */
function rosterTeamsResponse(teams?: readonly unknown[]) {
  const row = (teamNumber: number, nickname: string, eventCount: number, metrics: Record<string, unknown>, country: string) => ({
    teamKey: `frc${teamNumber}`,
    teamNumber,
    nickname,
    eventCount,
    matchCount: 0,
    record: { wins: 0, losses: 0, ties: 0 },
    metrics,
    country,
  });
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-12-29T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: VERSION,
      season: ROSTER_SEASON,
      ratingsSeason: RATINGS_SEASON,
      teams: teams ?? [
        row(11000, "New Team", 1, {}, "USA"),
        row(118, "Robonauts", 2, { total: { value: 180.4, tier: "epic" }, sigma: { value: 20.2 } }, "USA"),
        row(1114, "Simbotics", 3, { total: { value: 240.6, tier: "legendary" }, sigma: { value: 30.4 } }, "Canada"),
      ],
    }),
    { status: 200 }
  );
}

function rosterTeamResponse(overrides: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-12-29T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: VERSION,
      teamKey: "frc1114",
      teamNumber: 1114,
      nickname: "Simbotics",
      season: ROSTER_SEASON,
      ratingsSeason: RATINGS_SEASON,
      seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: { total: { value: 240.6, percentile: 99 }, sigma: { value: 30.4 } } },
      events: [
        { eventKey: `${ROSTER_SEASON}oncmp`, eventName: "Ontario Championship", startDate: `${ROSTER_SEASON}-04-01`, matches: [] },
        { eventKey: `${ROSTER_SEASON}onham`, eventName: "Hamilton Event", startDate: `${ROSTER_SEASON}-03-05`, matches: [] },
      ],
      metricHistory: [],
      activeYears: [RATINGS_SEASON, ROSTER_SEASON],
      ...overrides,
    }),
    { status: 200 }
  );
}

/** Two rows shaped like the roster-only publisher's output: roster team counts, no matches, future dates. */
function rosterEventsResponse(season: number) {
  const row = (eventKey: string, name: string, startDate: string, teamCount: number, districtKey: string | null, eventType: number) => ({
    eventKey,
    name,
    eventType,
    isOffseason: false,
    startDate,
    week: 1,
    teamCount,
    matchCount: 0,
    playedMatchCount: 0,
    country: "USA",
    stateProv: null,
    districtKey,
  });
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-10-24T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: VERSION,
      season,
      events: [
        row(`${season}abca`, "Alberta Regional", `${season}-03-05`, 4, null, 0),
        row(`${season}micmp`, "Michigan Championship", `${season}-04-01`, 0, "fim", 2),
      ],
    }),
    { status: 200 }
  );
}

/** Records every requested URL; answers the manifest and whatever `extra` matches, and leaves the rest pending. */
function fetchSpy(extra: (url: string) => Response | undefined = () => undefined) {
  const urls: string[] = [];
  const spy = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("manifest")) return Promise.resolve(manifestResponse());
    const answer = extra(url);
    return answer !== undefined ? Promise.resolve(answer) : new Promise<Response>(() => {});
  });
  global.fetch = spy as unknown as typeof fetch;
  return urls;
}

function renderRoute(initialEntry: string) {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const teamsRoute = TeamsRouteImport.update({ id: "/teams", path: "/teams", getParentRoute: () => rootRoute } as never);
  const districtsRoute = DistrictsRouteImport.update({ id: "/districts", path: "/districts", getParentRoute: () => rootRoute } as never);
  const eventsRoute = EventsRouteImport.update({ id: "/events", path: "/events", getParentRoute: () => rootRoute } as never);
  // A stub so event links resolve somewhere.
  const eventRoute = createRoute({ getParentRoute: () => rootRoute, path: "/event/$eventKey", component: () => <div /> });
  const teamRoute = TeamRouteImport.update({ id: "/team/$teamNumber", path: "/team/$teamNumber", getParentRoute: () => rootRoute } as never);
  const routeTree = rootRoute.addChildren([teamsRoute, districtsRoute, eventsRoute, eventRoute, teamRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [initialEntry] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return router;
}

/** Lets the manifest resolve and any query it unlocks fire, so "nothing was requested" is a real observation. */
async function settle(urls: readonly string[]): Promise<void> {
  await waitFor(() => expect(urls.some((u) => u.includes("manifest"))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("roster-only season pages (revealed state)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
    vi.restoreAllMocks();
  });

  it("is rehearsing a real roster-only season", () => {
    expect(isRosterOnlySeason(ROSTER_SEASON)).toBe(true);
    expect(isRosterOnlySeason(DEFAULT_SEASON)).toBe(false);
  });

  it("Teams lists the signed up teams by the earlier season's rating, unrated teams last, with the event count and no match columns", async () => {
    // jsdom reports no layout, and the virtualized table renders no rows into a zero height box.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(960);
    const urls = fetchSpy((url) => (url.includes(`/v1/teams/${ROSTER_SEASON}/`) ? rosterTeamsResponse() : undefined));
    renderRoute(`/teams?year=${ROSTER_SEASON}&algorithm=spr&chart=bubble&cols=components`);

    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));
    expect(urls.some((u) => u.includes(`/v1/teams/${ROSTER_SEASON}/spr@${VERSION}.json`))).toBe(true);
    expect(screen.getByRole("heading", { level: 1, name: `Teams ${ROSTER_SEASON}` })).toBeDefined();
    expect(screen.getByText("3 teams signed up")).toBeDefined();
    expect(screen.getByTestId("teams-roster-only-banner").textContent).toBe(rosterRatingsNote(ROSTER_SEASON, RATINGS_SEASON));

    const rows = screen.getAllByTestId("teams-row");
    expect(rows.map((row) => row.getAttribute("data-team-number"))).toEqual(["1114", "118", "11000"]);
    expect(screen.getByTestId("teams-header-total").textContent).toContain(`${RATINGS_SEASON} SPR`);
    expect(screen.getByTestId("tier-key-row").textContent).toContain(`Colour shows where a number ranked in ${RATINGS_SEASON}:`);
    expect(within(rows[0]!).getByTestId("teams-cell-total").textContent).toBe("241±30");
    expect(within(rows[0]!).getByTestId("teams-cell-eventCount").textContent).toBe("3");
    expect(within(rows[2]!).queryByTestId("total-sigma-pill")).toBeNull();
    expect(within(rows[0]!).getByTestId("teams-cell-teamNumber").querySelector("a")?.getAttribute("href")).toContain(`year=${ROSTER_SEASON}`);

    for (const hidden of ["rank", "record", "winRate", "phaseAuto"]) {
      expect(screen.queryByTestId(`teams-header-${hidden}`)).toBeNull();
    }
    expect(screen.queryByTestId("teams-chart-toggle")).toBeNull();
    expect(screen.queryByTestId("teams-view-toggle")).toBeNull();
    expect(screen.getByTestId("teams-filter-row")).toBeDefined();
  });

  it("Teams on a phone lists the same order with the event count under each team", async () => {
    const restore = mockNarrowViewport();
    try {
      fetchSpy((url) => (url.includes(`/v1/teams/${ROSTER_SEASON}/`) ? rosterTeamsResponse() : undefined));
      renderRoute(`/teams?year=${ROSTER_SEASON}&algorithm=spr`);

      await waitFor(() => expect(screen.getAllByTestId("teams-phone-row")).toHaveLength(3));
      const rows = screen.getAllByTestId("teams-phone-row");
      expect(rows.map((row) => row.textContent)).toEqual(["1114 Simbotics3 events241 ± 30", "118 Robonauts2 events180 ± 20", "11000 New Team1 event"]);
      const list = screen.getByTestId("teams-phone-list");
      expect(list.textContent).toContain(`${RATINGS_SEASON} rating`);
      expect(list.textContent).not.toContain("record");
    } finally {
      restore();
    }
  });

  it("Teams shows the plain game not out state when no team is signed up yet", async () => {
    fetchSpy((url) => (url.includes(`/v1/teams/${ROSTER_SEASON}/`) ? rosterTeamsResponse([]) : undefined));
    renderRoute(`/teams?year=${ROSTER_SEASON}&algorithm=spr`);

    await waitFor(() => expect(screen.getByText(gameNotOutHeading(ROSTER_SEASON))).toBeDefined());
    expect(screen.getByText(gameNotOutTeamsBody(ROSTER_SEASON))).toBeDefined();
    expect(screen.queryByTestId("teams-table-scroll")).toBeNull();
    expect(screen.queryByTestId("teams-roster-only-banner")).toBeNull();
  });

  it("a team page shows the earlier season's rating under its own label and the events signed up for, with no record, tabs or plot", async () => {
    const urls = fetchSpy((url) => (url.includes(`/v1/team/frc1114/${ROSTER_SEASON}/`) ? rosterTeamResponse() : undefined));
    renderRoute(`/team/1114?year=${ROSTER_SEASON}&algorithm=spr&tab=history`);

    const list = await screen.findByTestId("roster-event-list");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("1114 Simbotics");
    expect(screen.getByTestId("team-rating-basis").textContent).toBe(rosterRatingBasis(RATINGS_SEASON));
    expect(screen.getByText("241")).toBeDefined();
    expect(screen.getByText("± 30")).toBeDefined();
    expect(screen.getByTestId("teams-roster-only-banner").textContent).toBe(rosterRatingsNote(ROSTER_SEASON, RATINGS_SEASON));

    expect(within(list).getByText(signedUpEventsHeading(ROSTER_SEASON))).toBeDefined();
    const links = within(list).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Hamilton EventMar 5", "Ontario ChampionshipApr 1"]);
    expect(links[0]!.getAttribute("href")).toContain(`/event/${ROSTER_SEASON}onham`);

    expect(screen.queryByTestId("team-record")).toBeNull();
    expect(screen.queryByTestId("team-rating-parts")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByTestId("metric-history-panel")).toBeNull();
    expect(urls.filter((u) => u.includes("/v1/events/"))).toEqual([]);
  });

  it("a new team's page shows its events and no rating", async () => {
    fetchSpy((url) =>
      url.includes(`/v1/team/frc1114/${ROSTER_SEASON}/`) ? rosterTeamResponse({ seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: {} } }) : undefined
    );
    renderRoute(`/team/1114?year=${ROSTER_SEASON}&algorithm=spr`);

    await screen.findByTestId("roster-event-list");
    expect(screen.queryByTestId("team-rating-basis")).toBeNull();
  });

  it("a team with no file for the roster season gets a plain not signed up state, not an error", async () => {
    fetchSpy((url) => (url.includes("/v1/team/") ? new Response("", { status: 404 }) : undefined));
    renderRoute(`/team/9999?year=${ROSTER_SEASON}&algorithm=spr`);

    await waitFor(() => expect(screen.getByText(notSignedUpHeading(9999, ROSTER_SEASON))).toBeDefined());
    expect(screen.getByText(NOT_SIGNED_UP_BODY)).toBeDefined();
    expect(screen.queryByText(/couldn.t load/i)).toBeNull();
    expect(screen.queryByText(/didn.t compete/i)).toBeNull();
  });

  it("Locks shows the picked district's roster for the roster season, with no Locks tabs and no points file", async () => {
    const urls = fetchSpy((url) => {
      if (url.includes("/v1/districts/")) return districtsIndexResponse(ROSTER_SEASON);
      if (url.includes("/v1/district-roster/")) return districtRosterResponse(ROSTER_SEASON);
      return undefined;
    });
    renderRoute(`/districts?year=${ROSTER_SEASON}&algorithm=spr&district=${ROSTER_SEASON}fnc`);

    await waitFor(() => expect(screen.getByTestId("district-roster-view")).toBeDefined());
    expect(screen.getByRole("heading", { level: 1, name: "Locks" })).toBeDefined();
    expect((screen.getByRole("combobox", { name: "District" }) as HTMLSelectElement).value).toBe(`${ROSTER_SEASON}fnc`);
    expect(screen.getByTestId("district-roster-dcmp-slots").textContent).toContain("54");
    expect(screen.getAllByTestId("district-roster-row")).toHaveLength(1);
    expect(screen.queryAllByRole("tab")).toEqual([]);
    expect(urls.some((u) => u.includes(`/v1/district-roster/${ROSTER_SEASON}fnc.json`))).toBe(true);
    expect(urls.filter((u) => u.includes("/v1/district/"))).toEqual([]);
  });

  it("Locks asks for a district first, and carries another year's district key to the roster season", async () => {
    const urls = fetchSpy((url) => {
      if (url.includes("/v1/districts/")) return districtsIndexResponse(ROSTER_SEASON);
      if (url.includes("/v1/district-roster/")) return districtRosterResponse(ROSTER_SEASON);
      return undefined;
    });
    renderRoute(`/districts?year=${ROSTER_SEASON}&algorithm=spr`);
    await waitFor(() => expect(screen.getByText("Pick a district")).toBeDefined());
    expect(urls.filter((u) => u.includes("/v1/district-roster/"))).toEqual([]);
    cleanup();

    const router = renderRoute(`/districts?year=${ROSTER_SEASON}&algorithm=spr&district=${DEFAULT_SEASON}fnc`);
    await waitFor(() => expect((router.state.location.search as Record<string, unknown>).district).toBe(`${ROSTER_SEASON}fnc`));
    await waitFor(() => expect(screen.getByTestId("district-roster-view")).toBeDefined());
  });

  it("Locks falls back to the plain game not out state while the roster season has no district list", async () => {
    fetchSpy((url) => (url.includes("/v1/districts/") ? new Response("", { status: 404 }) : undefined));
    renderRoute(`/districts?year=${ROSTER_SEASON}&algorithm=spr`);

    await waitFor(() => expect(screen.getByText(gameNotOutHeading(ROSTER_SEASON))).toBeDefined());
    expect(screen.getByText(GAME_NOT_OUT_LOCKS_BODY)).toBeDefined();
    expect(screen.queryByText("No published district data yet")).toBeNull();
  });

  it("the default season's Teams and Locks pages still request their artifacts", async () => {
    const teamUrls = fetchSpy((url) => (url.includes("/v1/teams/") ? teamsArtifactResponse(DEFAULT_SEASON) : undefined));
    renderRoute(`/teams?year=${DEFAULT_SEASON}&algorithm=spr`);
    await waitFor(() => expect(teamUrls.some((u) => u.includes(`/v1/teams/${DEFAULT_SEASON}/`))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("teams-filter-row")).toBeDefined());
    expect(screen.getByTestId("teams-table-scroll")).toBeDefined();
    expect(screen.queryByText(gameNotOutHeading(DEFAULT_SEASON))).toBeNull();
    cleanup();

    const districtUrls = fetchSpy((url) => (url.includes("/v1/districts/") ? districtsIndexResponse(DEFAULT_SEASON) : undefined));
    renderRoute(`/districts?year=${DEFAULT_SEASON}&algorithm=spr`);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "District" })).toBeDefined());
    expect(districtUrls.some((u) => u.includes(`/v1/districts/${DEFAULT_SEASON}.json`))).toBe(true);
    expect(screen.queryByText(gameNotOutHeading(DEFAULT_SEASON))).toBeNull();
  });

  it("Events lists the roster season's events with their roster team counts", async () => {
    const urls = fetchSpy((url) => (url.includes(`/v1/events/${ROSTER_SEASON}/`) ? rosterEventsResponse(ROSTER_SEASON) : undefined));
    renderRoute(`/events?year=${ROSTER_SEASON}&algorithm=spr`);

    await waitFor(() => expect(screen.getByText("Alberta Regional")).toBeDefined());
    expect(screen.getByRole("heading", { level: 1, name: `Events ${ROSTER_SEASON}` })).toBeDefined();
    expect(screen.getByText("Michigan Championship")).toBeDefined();
    expect(screen.getAllByText("4").length).toBeGreaterThan(0);
    expect(screen.queryByText(/couldn.t load|could not load|something went wrong/i)).toBeNull();
    expect(urls.some((u) => u.includes(`/v1/events/${ROSTER_SEASON}/spr@${VERSION}.json`))).toBe(true);
  });
});
