/**
 * Route-level coverage for `/event/$eventKey`.
 *
 * Builds a small, SELF-CONTAINED route tree the same way
 * `routes/team.$teamNumber.test.tsx` does — `Route.update({...})` mirrors
 * exactly what the auto-generated `routeTree.gen.ts` does at `vite
 * build`/`vite dev` time, so the REAL exported `Route` object from
 * `event.$eventKey.tsx` is under test, not a re-implementation of it.
 *
 * The per-tab 404/500/pending/panel/scroll-sibling/click-preserves-search
 * coverage is collapsed into `it.each(TAB_CASES)` below, rather than
 * copied once per registered tab. `stubFetch` replaces the repeated
 * `global.fetch = vi.fn(...)` literals with one shared mock, and a single
 * file-level `afterEach` replaces the per-describe `originalFetch`/
 * `afterEach` blocks (they all captured and restored the exact same
 * `global.fetch` regardless of which describe they lived in, so collapsing
 * to one is behavior-preserving).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { DEFAULT_EVENT_TAB, RootSearchSchema } from "../lib/searchParams.js";
import { PAGE_ARTIFACT_SCHEMA_VERSION } from "../../../../packages/harness/pageArtifacts.js";
import { Route as EventRouteImport } from "./event.$eventKey.js";
import { DEFAULT_SEASON } from "../lib/seasons.js";
import {
  GAME_NOT_OUT_MATCHES_BODY,
  GAME_NOT_OUT_SIMULATION_BODY,
  gameNotOutHeading,
  NO_TEAMS_SIGNED_UP_HEADING,
  noTeamsSignedUpBody,
  rosterRatingsNote,
} from "../lib/seasonGame.js";

const EPA_MANIFEST_ENTRY = { id: "epa", version: "7.0.0+baseline", codeVersion: "7.0.0", paramSetName: "baseline" };

function manifestResponse(extraAlgorithms: readonly (typeof EPA_MANIFEST_ENTRY)[] = []) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-08-24T00:00:00.000Z",
      algorithms: [{ id: "spr", version: "2.0.0+tuned-2026-08", codeVersion: "2.0.0", paramSetName: "tuned-2026-08" }, ...extraAlgorithms],
    }),
    { status: 200 },
  );
}

const VPR_2024_COMPONENT_KEYS = [
  "autoLeave",
  "autoAmpNote",
  "autoSpeakerNote",
  "teleopAmpNote",
  "teleopSpeakerNote",
  "teleopSpeakerNoteAmplified",
  "endGameOnStage",
  "endGamePark",
  "endGameHarmony",
  "endGameNoteInTrap",
  "endGameSpotLightBonus",
  "adjust",
  "foulsCommitted",
];

function eventArtifactResponse(overrides: Record<string, unknown> = {}) {
  const metrics: Record<string, { value: number; spread?: number }> = { total: { value: 48.33, spread: 2.32 } };
  for (const key of VPR_2024_COMPONENT_KEYS) {
    metrics[key] = { value: 10, spread: 1 };
  }
  return new Response(
    JSON.stringify({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-24T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics }],
      ...overrides,
    }),
    { status: 200 },
  );
}

function renderEventRoute(initialEntry: string) {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const eventRoute = EventRouteImport.update({
    id: "/event/$eventKey",
    path: "/event/$eventKey",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([eventRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [initialEntry] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  vi.restoreAllMocks();
});

/**
 * The one shared fetch stub every it.each case below drives. The manifest
 * URL always resolves through `manifestResponse()`; the event-artifact
 * request resolves per `resolved`: `"pending"` never resolves, a `number`
 * resolves a `Response` at that HTTP status, and a `() => Response` factory
 * resolves whatever it returns (almost always `eventArtifactResponse(...)`).
 */
function stubFetch(resolved: "pending" | number | (() => Response)): void {
  global.fetch = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("manifest")) return Promise.resolve(manifestResponse());
    if (resolved === "pending") return new Promise<Response>(() => {});
    if (typeof resolved === "number") return Promise.resolve(new Response(resolved === 404 ? "not found" : "boom", { status: resolved }));
    return Promise.resolve(resolved());
  });
}

const ELIMS_PLAYED_MATCH = {
  matchKey: "2024casf_qf1m1",
  compLevel: "qf",
  setNumber: 1,
  matchNumber: 1,
  redTeams: ["frc254"],
  blueTeams: ["frc118"],
  predictedWinner: "red",
  pRedWin: 0.6,
  predictedRedScore: 120,
  predictedBlueScore: 100,
  actualWinner: "red",
  actualRedScore: 130,
  actualBlueScore: 90,
};

/** Retired event tab ids, which existed once and now land on the default Teams tab: `insights` was renamed to `teams`, `breakdown` was removed (quick task 261024-jvv). */
const RETIRED_EVENT_TAB_IDS = ["insights", "breakdown"] as const;

interface TabCase {
  readonly tab: "teams" | "quals" | "alliances" | "elims";
  readonly triggerName: string;
  readonly scrollTestId: string;
  readonly artifact: () => Response;
}

/** One case per registered tab whose 404/500/pending/panel/scroll-sibling/click-preserves-search behaviour is otherwise byte-identical. Simulation is excluded — its SPR-gating gets its own describe block below. */
const TAB_CASES: readonly TabCase[] = [
  { tab: "teams", triggerName: "Teams", scrollTestId: "teams-table-scroll", artifact: () => eventArtifactResponse() },
  { tab: "quals", triggerName: "Qualifications", scrollTestId: "quals-table-scroll", artifact: () => eventArtifactResponse({ matches: [], upcoming: [] }) },
  {
    tab: "alliances",
    triggerName: "Alliances",
    scrollTestId: "alliances-table-scroll",
    artifact: () => eventArtifactResponse({ alliances: [{ allianceNumber: 1, picks: ["frc254"] }] }),
  },
  { tab: "elims", triggerName: "Playoffs", scrollTestId: "elims-table-scroll", artifact: () => eventArtifactResponse({ matches: [ELIMS_PLAYED_MATCH] }) },
];

describe("/event/$eventKey route — invalid event key", () => {
  it("renders the invalid-event-key message and fires no event artifact fetch", async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL) => Promise.resolve(manifestResponse()));
    global.fetch = fetchMock;

    renderEventRoute("/event/notanevent?algorithm=spr");

    await waitFor(() => expect(screen.getByText('"notanevent" is not a valid event key.')).toBeDefined());
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/v1/event/"))).toBe(false);
  });
});

describe("/event/$eventKey route — per-tab 404/500/pending/panel/scroll-sibling/click-preserves-search", () => {
  it.each(TAB_CASES)("$tab: a mocked 404 artifact response renders the empty state naming the event key, with no button", async ({ tab }) => {
    stubFetch(404);
    renderEventRoute(`/event/2024casf?algorithm=spr&tab=${tab}`);

    await waitFor(() => expect(screen.getByText("No published results for 2024casf yet")).toBeDefined());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each(TAB_CASES)("$tab: a mocked 500 artifact response renders the ErrorState with the event key substituted, plus Retry", async ({ tab }) => {
    stubFetch(500);
    renderEventRoute(`/event/2024casf?algorithm=spr&tab=${tab}`);

    await waitFor(() => expect(screen.getByText("Couldn't load event 2024casf for 2024.")).toBeDefined());
    expect(screen.getByRole("button", { name: /retry/i })).toBeDefined();
  });

  // The event Teams tab renders `[data-slot="skeleton"]` without a
  // `-table-scroll` testid in its pending state; Quals/Alliances/Elims
  // (all built on `EventMatchTableSkeleton`) render both. Waiting on the
  // skeleton slot rather than `scrollTestId` covers every case without
  // weakening either original assertion (both are still true where the
  // testid also renders — see the DOM-siblings case below for that check).
  it.each(TAB_CASES)("$tab: the pending state renders at least one skeleton and zero progressbar elements", async ({ tab }) => {
    stubFetch("pending");
    renderEventRoute(`/event/2024casf?algorithm=spr&tab=${tab}`);

    await waitFor(() => expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it.each(TAB_CASES)("$tab: the resolved artifact renders the $tab panel visible, with a different registered panel hidden", async ({ tab, artifact }) => {
    stubFetch(artifact);
    renderEventRoute(`/event/2024casf?algorithm=spr&tab=${tab}`);

    await waitFor(() => expect(screen.getByTestId(`${tab}-panel`).hasAttribute("hidden")).toBe(false));
    const otherTab = tab === "teams" ? "quals" : "teams";
    expect(screen.getByTestId(`${otherTab}-panel`).hasAttribute("hidden")).toBe(true);
  });

  it.each(TAB_CASES)(
    "$tab: the tab-strip scroll region and the $tab table's own scroll region are DOM siblings, never nested in either direction",
    async ({ tab, scrollTestId, artifact }) => {
      stubFetch(artifact);
      renderEventRoute(`/event/2024casf?algorithm=spr&tab=${tab}`);

      await waitFor(() => expect(screen.getByTestId(scrollTestId)).toBeDefined());
      const tabStrip = screen.getByTestId("event-tab-strip-scroll");
      const tableScroll = screen.getByTestId(scrollTestId);
      expect(tabStrip.contains(tableScroll)).toBe(false);
      expect(tableScroll.contains(tabStrip)).toBe(false);
    },
  );

  it.each(TAB_CASES)("$tab: clicking the trigger navigates to ?tab=$tab while preserving the existing year and algorithm search params", async ({ tab, triggerName, artifact }) => {
    stubFetch(artifact);
    const startTab = tab === "teams" ? "quals" : "teams";
    const router = renderEventRoute(`/event/2024casf?algorithm=spr&year=2024&tab=${startTab}`);

    const trigger = await screen.findByRole("tab", { name: triggerName });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    // Radix's `TabsTrigger` activates on `onMouseDown` (not `onClick`) —
    // `fireEvent.mouseDown` is the event that actually drives its
    // `onValueChange`, matching the primary-button, no-ctrl-key branch its
    // own source checks (`event.button === 0`).
    fireEvent.mouseDown(trigger, { button: 0 });

    await waitFor(() => {
      const search = router.state.location.search as Record<string, unknown>;
      expect(search.tab).toBe(tab);
      expect(search.algorithm).toBe("spr");
      expect(search.year).toBe(2024);
    });
  });
});

describe("/event/$eventKey route — tab strip and states", () => {
  // Merges what were once four duplicated "tabs in order from first
  // paint" tests into one.
  it("exactly five tabs exist, named Teams, Qualifications, Alliances, Playoffs and Simulation IN THAT ORDER, before any artifact data resolves (Simulation is the last of EVENT_TABS)", async () => {
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(5));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Teams", "Qualifications", "Alliances", "Playoffs", "Simulation"]);
  });

  it("DEFAULT_EVENT_TAB is the string 'teams'", () => {
    expect(DEFAULT_EVENT_TAB).toBe("teams");
  });

  // A bare event URL renders the Teams panel — the default tab.
  it("Test 5: a bare event URL (no ?tab=) renders the Teams panel, not the Qualifications panel", async () => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(false));
    expect(screen.getByTestId("quals-panel").hasAttribute("hidden")).toBe(true);
  });

  // The registration invariant, pinned as a test rather than merely relied
  // upon. `?algorithm=spr` is required: the Simulation trigger exists (has
  // role "tab") whether enabled or disabled (presentation, not DOM
  // absence), so this count assertion is unaffected either way.
  it("Test 6: REGISTERED_EVENT_TABS and EVENT_TABS hold the same five ids", async () => {
    const { EVENT_TABS } = await import("../lib/searchParams.js");
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr");
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(5));
    const registeredNames = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(registeredNames).toHaveLength(EVENT_TABS.length);
  });

  // A link carrying a retired tab id resolves to the default tab through
  // `EventSearchSchema`'s `.catch()`, never to an empty panel.
  it.each(RETIRED_EVENT_TAB_IDS)("Test 7: a retired ?tab=%s link renders the Teams panel as active", async (retiredId) => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute(`/event/2024casf?algorithm=spr&tab=${retiredId}`);

    await waitFor(() => expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(false));
    expect(screen.getByTestId("quals-panel").hasAttribute("hidden")).toBe(true);
  });
});

describe("/event/$eventKey route — the event Teams tab registered", () => {
  it("?tab=teams in the pending state renders the Teams skeleton and zero progressbar elements", async () => {
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr&tab=teams");

    await waitFor(() => expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0));
    expect(screen.queryByRole("progressbar")).toBeNull();
    // Under spr (a Sigma-enabled algorithm) the Teams skeleton's Total
    // header reads "Total ± Sigma" (`TeamsTabSkeleton`'s own
    // `totalColumnHeader` call) — this route renders through the whole
    // route rather than `TeamsTab` directly.
    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual([
      "Rank",
      "Team #",
      "Team Name",
      "Record",
      "RP",
      "Total ± Sigma",
      "Auto",
      "Teleop",
      "Endgame",
    ]);
  });

  it("?tab=teams with a populated ranked artifact renders the nine Teams headers and no fallback banner; with an unranked artifact it renders the pending banner, and the fallback banner once a qualification match is played", async () => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr&tab=teams");
    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();
    cleanup();

    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("manifest")) return Promise.resolve(manifestResponse());
      const metrics: Record<string, { value: number }> = { total: { value: 48.33 } };
      return Promise.resolve(
        eventArtifactResponse({ teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics }] }),
      );
    });
    renderEventRoute("/event/2024casf?algorithm=spr&tab=teams");
    // Nothing played yet (quick task 261004-uyc): the pending banner, not the claim that TBA has no ranking.
    await waitFor(() => expect(screen.getByTestId("teams-pending-banner")).toBeDefined());
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();
    cleanup();

    // With a played qualification row and still no rank and no marker, the original sentence stands.
    const playedQual = {
      matchKey: "2024casf_qm1",
      compLevel: "qm",
      setNumber: 1,
      matchNumber: 1,
      redTeams: ["frc254"],
      blueTeams: ["frc1"],
      predictedWinner: "red",
      pRedWin: 0.6,
      predictedRedScore: 120,
      predictedBlueScore: 100,
      actualWinner: "red",
      actualRedScore: 130,
      actualBlueScore: 90,
    };
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("manifest")) return Promise.resolve(manifestResponse());
      const metrics: Record<string, { value: number }> = { total: { value: 48.33 } };
      return Promise.resolve(
        eventArtifactResponse({ matches: [playedQual], teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics }] }),
      );
    });
    renderEventRoute("/event/2024casf?algorithm=spr&tab=teams");
    await waitFor(() => expect(screen.getByTestId("teams-fallback-banner")).toBeDefined());
  });
});

describe("/event/$eventKey route — the Alliances tab registered, with its no-alliance-data disabled trigger", () => {
  it("with the artifact resolved and alliances absent, the Alliances trigger is disabled; with an empty array, likewise; with one alliance, it is enabled", async () => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr");
    await waitFor(() => expect(screen.getByRole("tab", { name: "Alliances" }).hasAttribute("disabled")).toBe(true));
    cleanup();

    stubFetch(() => eventArtifactResponse({ alliances: [] }));
    renderEventRoute("/event/2024casf?algorithm=spr");
    await waitFor(() => expect(screen.getByRole("tab", { name: "Alliances" }).hasAttribute("disabled")).toBe(true));
    cleanup();

    stubFetch(() => eventArtifactResponse({ alliances: [{ allianceNumber: 1, picks: ["frc254"] }] }));
    renderEventRoute("/event/2024casf?algorithm=spr");
    await waitFor(() => expect(screen.getByRole("tab", { name: "Alliances" }).hasAttribute("disabled")).toBe(false));
  });

  it("the disabled trigger's accessible name is still 'Alliances' with no icon, badge, title or aria-describedby", async () => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr");
    const trigger = await screen.findByRole("tab", { name: "Alliances" });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(true));
    expect(trigger.textContent).toBe("Alliances");
    expect(trigger.hasAttribute("title")).toBe(false);
    expect(trigger.hasAttribute("aria-describedby")).toBe(false);
  });

  it("while the query is pending, the Alliances trigger is NOT disabled — the state is unknown", async () => {
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr");
    const trigger = await screen.findByRole("tab", { name: "Alliances" });
    expect(trigger.hasAttribute("disabled")).toBe(false);
  });

  it("with a mocked error response, the Alliances trigger is NOT disabled", async () => {
    stubFetch(500);
    renderEventRoute("/event/2024casf?algorithm=spr");
    const trigger = await screen.findByRole("tab", { name: "Alliances" });
    await waitFor(() => expect(screen.getByRole("button", { name: /retry/i })).toBeDefined());
    expect(trigger.hasAttribute("disabled")).toBe(false);
  });

  it("while the query is serving placeholder data from a previously-loaded event whose alliances were absent, the trigger for the NEWLY-requested event is NOT disabled", async () => {
    let secondEventRequested = false;
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("manifest")) return Promise.resolve(manifestResponse());
      if (url.includes("2024cast")) {
        secondEventRequested = true;
        return new Promise<Response>(() => {}); // the new key's own fetch never resolves in this test
      }
      return Promise.resolve(eventArtifactResponse()); // 2024casf: resolved, alliances absent
    });
    const router = renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByRole("tab", { name: "Alliances" }).hasAttribute("disabled")).toBe(true));

    await router.navigate({ to: "/event/$eventKey", params: { eventKey: "2024cast" }, search: (prev: Record<string, unknown>) => prev } as never);

    await waitFor(() => expect(secondEventRequested).toBe(true));
    // `data` is still 2024casf's artifact here (placeholderData:
    // keepPreviousData) while 2024cast's own fetch is in flight — that
    // artifact belongs to a DIFFERENT event and must never decide this
    // event's trigger state.
    expect(screen.getByRole("tab", { name: "Alliances" }).hasAttribute("disabled")).toBe(false);
  });

  it("loading ?tab=alliances for an event whose alliances are absent renders the DEFAULT tab's panel, not the alliances-panel, without navigating (the tab search param is unchanged)", async () => {
    stubFetch(() => eventArtifactResponse());
    const router = renderEventRoute("/event/2024casf?algorithm=spr&tab=alliances");

    // The DEFAULT tab's panel is Teams.
    await waitFor(() => expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(false));
    // Radix keeps every `TabsContent` mounted (hidden via the `hidden`
    // attribute for the inactive ones) — matching this file's own
    // established convention of asserting on `hidden`, never on DOM
    // presence, for the inactive panel.
    expect(screen.getByTestId("alliances-panel").hasAttribute("hidden")).toBe(true);
    expect((router.state.location.search as Record<string, unknown>).tab).toBe("alliances");
  });
});

describe("/event/$eventKey route — the header", () => {
  it("Test 13: a loaded event shows its name as the h1, with the tab strip inside the header band", async () => {
    stubFetch(() => eventArtifactResponse({ name: "San Francisco Regional", startDate: "2024-03-07", location: "CA, USA", week: 1 }));
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("San Francisco Regional"));
    expect(screen.getByTestId("page-header").contains(screen.getByTestId("event-tab-strip-scroll"))).toBe(true);
  });

  it("Test 14: while loading, the event key stands in for the name and the tabs are already there", async () => {
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2024casf"));
    expect(screen.getByRole("tab", { name: "Qualifications" })).toBeDefined();
  });

  it("Test 15: a 404 and a 500 keep the event key as the h1 above their own message", async () => {
    stubFetch(404);
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByText("No published results for 2024casf yet")).toBeDefined());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2024casf");
    cleanup();

    stubFetch(500);
    renderEventRoute("/event/2024casf?algorithm=spr");

    await waitFor(() => expect(screen.getByText("Couldn't load event 2024casf for 2024.")).toBeDefined());
    expect(screen.getByRole("button", { name: /retry/i })).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2024casf");
  });
});

describe("/event/$eventKey route — the Simulation tab, gated on ranking-point odds", () => {
  // `isSimulationDisabled` is `!publishesRankingPoints(algorithm)`, so the
  // trigger is enabled for SPR and EPA and disabled for OPR — the boolean
  // still resolves before any data does.
  it("with the artifact fetch left permanently pending, the Simulation trigger is enabled for spr and epa and disabled for opr", async () => {
    for (const [algorithm, expectedDisabled] of [
      ["spr", false],
      ["epa", false],
      ["opr", true],
    ] as const) {
      stubFetch("pending");
      renderEventRoute(`/event/2024casf?algorithm=${algorithm}`);
      await waitFor(() => expect(screen.getByRole("tab", { name: "Simulation" }).hasAttribute("disabled")).toBe(expectedDisabled));
      cleanup();
    }
  });

  it("the enabled spr trigger has no title, no aria-label and no aria-describedby, and its textContent is exactly 'Simulation'; for opr the wrapper span's title is the SPR and EPA sentence", async () => {
    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=spr");
    const trigger = await screen.findByRole("tab", { name: "Simulation" });
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    expect(trigger.textContent).toBe("Simulation");
    expect(trigger.hasAttribute("title")).toBe(false);
    expect(trigger.hasAttribute("aria-label")).toBe(false);
    expect(trigger.hasAttribute("aria-describedby")).toBe(false);
    cleanup();

    stubFetch("pending");
    renderEventRoute("/event/2024casf?algorithm=opr");
    const oprTrigger = await screen.findByRole("tab", { name: "Simulation" });
    await waitFor(() => expect(oprTrigger.hasAttribute("disabled")).toBe(true));
    expect(oprTrigger.parentElement?.getAttribute("title")).toBe("Simulation is available on SPR and EPA. Switch the algorithm selector to SPR or EPA.");
  });

  it("?algorithm=opr&tab=simulation shows the Teams panel while the URL's tab search param still reads 'simulation' (resolve-only, never rewritten); ?algorithm=spr&tab=simulation and ?algorithm=epa&tab=simulation show the Simulation panel", async () => {
    stubFetch(() => eventArtifactResponse());
    const oprRouter = renderEventRoute("/event/2024casf?algorithm=opr&tab=simulation");

    await waitFor(() => expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(false));
    expect(screen.getByTestId("simulation-panel").hasAttribute("hidden")).toBe(true);
    expect((oprRouter.state.location.search as Record<string, unknown>).tab).toBe("simulation");
    cleanup();

    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr&tab=simulation");

    await waitFor(() => expect(screen.getByTestId("simulation-panel").hasAttribute("hidden")).toBe(false));
    expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(true);
    cleanup();

    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=epa&tab=simulation");

    await waitFor(() => expect(screen.getByTestId("simulation-panel").hasAttribute("hidden")).toBe(false));
    expect(screen.getByTestId("teams-panel").hasAttribute("hidden")).toBe(true);
  });
});

describe("/event/$eventKey route — the event Teams tab column sort (quick 261024-jvv)", () => {
  it("clicking a sortable header re-sorts the rows while the URL search keeps tab teams and gains no sort key", async () => {
    stubFetch(() =>
      eventArtifactResponse({
        teams: [
          { teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: { total: { value: 10 } } },
          { teamKey: "frc118", teamNumber: 118, nickname: "Robonauts", rank: 2, metrics: { total: { value: 30 } } },
        ],
      }),
    );
    const router = renderEventRoute("/event/2024casf?algorithm=spr&tab=teams");

    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(2));
    const order = () => screen.getAllByTestId("teams-row").map((row) => row.getAttribute("data-team-number"));
    expect(order()).toEqual(["254", "118"]);

    fireEvent.click(screen.getByTestId("teams-header-total").querySelector("button") as HTMLButtonElement);
    await waitFor(() => expect(order()).toEqual(["118", "254"]));

    const search = router.state.location.search as Record<string, unknown>;
    expect(search.tab).toBe("teams");
    expect("sort" in search).toBe(false);
    expect("sortDir" in search).toBe(false);
  });
});

describe("/event/$eventKey route — a roster-only season (2027)", () => {
  const ROSTER_EVENT_NAME = "Abca Regional";
  const ROSTER_TEAMS = [
    { teamKey: "frc1114", teamNumber: 1114, nickname: "Simbotics", metrics: {} },
    { teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: {} },
    { teamKey: "frc4414", teamNumber: 4414, nickname: "HighTide", metrics: {} },
  ];

  function rosterArtifact(teams: readonly unknown[] = ROSTER_TEAMS) {
    return eventArtifactResponse({
      eventKey: "2027abca",
      season: 2027,
      name: ROSTER_EVENT_NAME,
      startDate: "2027-03-04",
      matches: [],
      upcoming: [],
      teams,
    });
  }

  function fetchedUrls(): string[] {
    return (global.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((call) => String(call[0]));
  }

  it("the Teams tab of a file with no ratings lists the signed up teams by number under a plain no ratings banner, with no rating columns and no tier key", async () => {
    stubFetch(() => rosterArtifact());
    renderEventRoute("/event/2027abca?algorithm=spr");

    const banner = await screen.findByTestId("teams-roster-only-banner");
    expect(banner.textContent).toBe(rosterRatingsNote(2027, undefined));
    expect(screen.getByRole("heading", { name: ROSTER_EVENT_NAME })).toBeTruthy();

    const rows = screen.getAllByTestId("teams-row");
    expect(rows.map((row) => row.getAttribute("data-team-number"))).toEqual(["254", "1114", "4414"]);

    expect(screen.queryByTestId("teams-header-total")).toBeNull();
    expect(screen.queryByTestId("teams-header-rank")).toBeNull();
    expect(screen.queryByText("Auto")).toBeNull();
    expect(screen.queryByText("Teleop")).toBeNull();
    expect(screen.queryByText("Endgame")).toBeNull();
    expect(screen.queryByTestId("tier-key-row")).toBeNull();
    expect(screen.queryByTestId("teams-pending-banner")).toBeNull();
  });

  it("the Teams tab shows the earlier season's rating in a column named for that season, highest first with unrated teams last, and links to the roster season's team pages", async () => {
    stubFetch(() =>
      eventArtifactResponse({
        eventKey: "2027abca",
        season: 2027,
        ratingsSeason: 2026,
        name: ROSTER_EVENT_NAME,
        startDate: "2027-03-04",
        matches: [],
        upcoming: [],
        teams: [
          { teamKey: "frc11000", teamNumber: 11000, nickname: "New Team", metrics: {} },
          { teamKey: "frc4414", teamNumber: 4414, nickname: "HighTide", metrics: { total: { value: 150.2 }, sigma: { value: 21.4 } } },
          { teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: { total: { value: 260.7, tier: "legendary" }, sigma: { value: 33.3 } } },
        ],
      }),
    );
    renderEventRoute("/event/2027abca?algorithm=spr");

    const banner = await screen.findByTestId("teams-roster-only-banner");
    expect(banner.textContent).toBe(rosterRatingsNote(2027, 2026));

    const rows = screen.getAllByTestId("teams-row");
    expect(rows.map((row) => row.getAttribute("data-team-number"))).toEqual(["254", "4414", "11000"]);
    expect(screen.getByTestId("teams-header-total").textContent).toContain("2026 SPR");
    const cells = screen.getAllByTestId("teams-cell-total");
    expect(cells[0]!.textContent).toBe("261±33");
    expect(cells[0]!.innerHTML).toContain("metric-tier--legendary");
    expect(cells[2]!.querySelector("[data-testid='total-sigma-pill']")).toBeNull();

    for (const hidden of ["rank", "record", "rp", "phaseAuto"]) {
      expect(screen.queryByTestId(`teams-header-${hidden}`)).toBeNull();
    }
    expect(screen.queryByTestId("teams-pending-banner")).toBeNull();

    for (const cell of screen.getAllByTestId("teams-cell-teamNumber")) {
      expect(cell.querySelector("a")?.getAttribute("href")).toContain("year=2027");
    }
  });

  it("?tab=simulation shows the plain game not out state and never requests a presim sidecar", async () => {
    stubFetch(() => rosterArtifact());
    renderEventRoute("/event/2027abca?algorithm=spr&tab=simulation");

    const panel = await screen.findByTestId("simulation-panel");
    await waitFor(() => expect(panel.textContent).toContain(gameNotOutHeading(2027)));
    expect(panel.textContent).toContain(GAME_NOT_OUT_SIMULATION_BODY);
    expect(fetchedUrls().some((url) => url.includes("/event/2027abca/"))).toBe(true);
    expect(fetchedUrls().some((url) => url.includes("/presim/"))).toBe(false);
  });

  it("non vacuity: a 2024 event on the Simulation tab does request its presim sidecar", async () => {
    stubFetch(() => eventArtifactResponse());
    renderEventRoute("/event/2024casf?algorithm=spr&tab=simulation");

    await waitFor(() => expect(fetchedUrls().some((url) => url.includes("/presim/"))).toBe(true));
  });

  it.each(["quals", "elims"] as const)("?tab=%s shows the plain game not out state with the match predictions line", async (tab) => {
    stubFetch(() => rosterArtifact());
    renderEventRoute(`/event/2027abca?algorithm=spr&tab=${tab}`);

    const panel = await screen.findByTestId(`${tab}-panel`);
    await waitFor(() => expect(panel.textContent).toContain(gameNotOutHeading(2027)));
    expect(panel.textContent).toContain(GAME_NOT_OUT_MATCHES_BODY);
  });

  it("an empty roster shows the plain no teams signed up state with the event name", async () => {
    stubFetch(() => rosterArtifact([]));
    renderEventRoute("/event/2027abca?algorithm=spr");

    await screen.findByText(NO_TEAMS_SIGNED_UP_HEADING);
    expect(screen.getByText(noTeamsSignedUpBody(ROSTER_EVENT_NAME))).toBeTruthy();
    expect(screen.queryByTestId("teams-roster-only-banner")).toBeNull();
  });
});
