/**
 * Route-level coverage for `/districts` — the Locks page (quick task
 * 260905-lic Task 3; narrowed to the two locks tabs 2026-09-10, when the
 * Insights and Breakdown tabs were removed).
 *
 * Builds a small, SELF-CONTAINED route tree the same way
 * `routes/event.$eventKey.test.tsx` does — `Route.update({...})` mirrors
 * exactly what the auto-generated `routeTree.gen.ts` does at `vite
 * build`/`vite dev` time, so the REAL exported `Route` object from
 * `districts.tsx` is under test, not a re-implementation of it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import { Route as DistrictsRouteImport } from "./districts.js";

function districtsIndexResponse() {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-09-05T00:00:00.000Z",
      year: 2026,
      districts: [
        { districtKey: "2026fnc", abbreviation: "fnc", displayName: "FIRST North Carolina", dcmpSlots: 54, cmpSlots: 19, teamCount: 90, eventCount: 7 },
        { districtKey: "2026fim", abbreviation: "fim", displayName: "FIRST Michigan", dcmpSlots: 80, cmpSlots: 25, teamCount: 200, eventCount: 12 },
      ],
    }),
    { status: 200 },
  );
}

function districtDetailResponse(districtKey: string) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      generation: "gen-1",
      computedAt: "2026-09-05T00:00:00.000Z",
      districtKey,
      year: 2026,
      abbreviation: "fnc",
      displayName: "FIRST North Carolina",
      dcmpSlots: 54,
      cmpSlots: 19,
      teams: [
        {
          teamKey: "frc4561",
          teamNumber: 4561,
          nickname: "The Fighting Pi",
          rank: 1,
          pointTotal: 350,
          rookieBonus: 0,
          adjustments: 0,
          eventPoints: [],
          remainingEvents: [],
          maxRemainingDistrict: 0,
          maxRemainingChamp: 0,
          qualifyingAwards: [],
          districtLock: { status: "locked", pointsToLock: 0, threatCount: 0, cutLinePoints: 100, allocationNote: null },
          champLock: { status: "locked", pointsToLock: 0, threatCount: 0, cutLinePoints: 200, allocationNote: null },
        },
        {
          teamKey: "frc4562",
          teamNumber: 4562,
          nickname: "No Algorithm Data Yet",
          rank: 2,
          pointTotal: 200,
          rookieBonus: 0,
          adjustments: 0,
          eventPoints: [],
          remainingEvents: [],
          maxRemainingDistrict: 0,
          maxRemainingChamp: 0,
          qualifyingAwards: [],
          districtLock: { status: "contending", pointsToLock: 10, threatCount: 1, cutLinePoints: 100, allocationNote: null },
          champLock: { status: "contending", pointsToLock: 10, threatCount: 1, cutLinePoints: 200, allocationNote: null },
        },
      ],
      insights: {
        teamCount: 2,
        eventCount: 7,
        dcmpCutLinePoints: 100,
        cmpCutLinePoints: 200,
        districtLockedCount: 1,
        districtEliminatedCount: 0,
        champLockedCount: 1,
        champEliminatedCount: 0,
      },
    }),
    { status: 200 },
  );
}

function renderDistrictsRoute(initialEntry: string) {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const districtsRoute = DistrictsRouteImport.update({
    id: "/districts",
    path: "/districts",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([districtsRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [initialEntry] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("/districts route", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
    vi.restoreAllMocks();
  });

  it("with no ?district= shows the district picker and an empty state, never a fabricated default", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      return new Promise<Response>(() => {}); // detail fetch must never fire
    });
    renderDistrictsRoute("/districts?algorithm=spr");

    await waitFor(() => expect(screen.getByRole("combobox", { name: "District" })).toBeDefined());
    expect(screen.getByText("Pick a district")).toBeDefined();
    // Nothing is picked until the reader picks it.
    expect((screen.getByRole("combobox", { name: "District" }) as HTMLSelectElement).value).toBe("");
  });

  it("selecting a district navigates and puts ?district= in the URL", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    const router = renderDistrictsRoute("/districts?algorithm=spr");

    const picker = (await screen.findByRole("combobox", { name: "District" })) as HTMLSelectElement;
    expect(within(picker).getByRole("option", { name: "FIRST NC" })).toBeDefined();
    fireEvent.change(picker, { target: { value: "2026fnc" } });

    await waitFor(() => expect((router.state.location.search as Record<string, unknown>).district).toBe("2026fnc"));
    await waitFor(() => expect((screen.getByRole("combobox", { name: "District" }) as HTMLSelectElement).value).toBe("2026fnc"));
  });

  it("a link carrying a district's old key moves to the key this year's list carries", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    // TBA keyed North Carolina "nc" before it keyed it "fnc".
    const router = renderDistrictsRoute("/districts?algorithm=spr&district=2026nc");
    await waitFor(() => expect((router.state.location.search as Record<string, unknown>).district).toBe("2026fnc"));
  });

  it("?tab= carrying the PRE-RENAME first-tab id still lands on the District Locks panel — the rename costs no shared link", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc&tab=district-locks");

    await waitFor(() => expect(screen.getByTestId("road-to-district-champs-panel")).toBeDefined());
    expect(screen.getByTestId("road-to-district-champs-panel").hasAttribute("hidden")).toBe(false);
    expect(screen.getByTestId("champ-locks-panel").hasAttribute("hidden")).toBe(true);
    expect(screen.queryByTestId("district-locks-panel")).toBeNull();
  });

  it("the first tab's trigger reads exactly the District Locks label", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc");
    expect(await screen.findByRole("tab", { name: /^District Locks/ })).toBeDefined();
    // Exactly two triggers, in order, so the 2026-09-26 rename REPLACED the
    // first tab's label rather than adding a third tab beside it. Each
    // trigger's text STARTS with its label; the slot count follows it.
    const tabs = screen.getAllByRole("tab");
    expect(tabs.length).toBe(2);
    expect(tabs[0]!.textContent!.startsWith("District Locks")).toBe(true);
    expect(tabs[1]!.textContent!.startsWith("Champ Locks")).toBe(true);
  });

  it("the open tab's count is the Locked count its own table's chip prints; the other tab's count comes from the published verdicts", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc");

    // The District Locks ledger is mounted, and its own model locks BOTH
    // fixture teams (nothing left to play, 54 slots), where the published
    // verdicts lock one. The tab follows the chip, not the verdicts.
    // The Locked in count above the table is the number the tab prints.
    const chip = await screen.findByTestId("locks-count-locked");
    const chipLocked = Number(/\d+$/.exec(chip.textContent!)![0]);
    expect(chipLocked).toBe(2);
    await waitFor(() => expect(screen.getByTestId("district-locks-tab-count").textContent).toBe(`${chipLocked} of 54 slots called`));
    // The Champ Locks ledger never mounted, so its count is the published
    // verdicts' own: one `locked` team of 19 slots.
    expect(screen.getByTestId("champ-locks-tab-count").textContent).toBe("1 of 19 slots called");
    const tabs = screen.getAllByRole("tab");
    expect(within(tabs[0]!).getByTestId("district-locks-tab-count")).toBeDefined();
    expect(within(tabs[1]!).getByTestId("champ-locks-tab-count")).toBeDefined();
  });

  it("the unmounted tab's fallback counts lockedAward as a held slot and prequalified as none, and prints a bare locked count when the capacity is unpublished", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) {
        return districtDetailResponse("2026fnc")
          .json()
          .then((body: { dcmpSlots: number | null; cmpSlots: number | null; teams: { districtLock: { status: string }; champLock: { status: string } }[] }) => {
            body.cmpSlots = null;
            body.teams[1]!.districtLock.status = "lockedAward";
            body.teams[1]!.champLock.status = "prequalified";
            return new Response(JSON.stringify(body), { status: 200 });
          });
      }
      return new Promise<Response>(() => {});
    });
    // Landing on the Champ Locks tab leaves the District Locks ledger
    // unmounted, so the district count is the fallback: `locked` plus
    // `lockedAward`. The champ count is the mounted champ ledger's own chip.
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc&tab=champ-locks");

    expect((await screen.findByTestId("district-locks-tab-count")).textContent).toBe("2 of 54 slots called");
    // The Locked in count above the table is the number the tab prints.
    const chip = await screen.findByTestId("locks-count-locked");
    const chipLocked = Number(/\d+$/.exec(chip.textContent!)![0]);
    await waitFor(() => expect(screen.getByTestId("champ-locks-tab-count").textContent).toBe(`${chipLocked} locked`));
  });

  it("?tab=champ-locks still deep-links directly to the Champ Locks tab, which renders the two row ledger", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc&tab=champ-locks");

    await waitFor(() => expect(screen.getByTestId("champ-locks-panel")).toBeDefined());
    expect(screen.getByTestId("champ-locks-panel").hasAttribute("hidden")).toBe(false);
    expect(screen.getByTestId("road-to-district-champs-panel").hasAttribute("hidden")).toBe(true);
    // Positively asserted, so the deep link is provably reaching the SKETCH 022
    // ledger and not merely an empty panel: its root and at least one of its
    // two rows per team are on the page.
    await waitFor(() => expect(screen.getByTestId("champ-ledger-tab")).toBeDefined());
    await waitFor(() => expect(screen.getAllByTestId("champ-ledger-row").length).toBeGreaterThan(0));
  });

  it("with no ?tab= the page lands on District Locks — Insights is gone, not merely hidden", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc");

    await waitFor(() => expect(screen.getByTestId("road-to-district-champs-panel")).toBeDefined());
    expect(screen.getByTestId("road-to-district-champs-panel").hasAttribute("hidden")).toBe(false);
    expect(screen.queryByTestId("district-insights-panel")).toBeNull();
    expect(screen.queryByTestId("district-breakdown-panel")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Insights" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Breakdown" })).toBeNull();
  });

  it("a stale ?tab=insights URL falls back to District Locks rather than rendering nothing", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    });
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc&tab=insights");

    await waitFor(() => expect(screen.getByTestId("road-to-district-champs-panel")).toBeDefined());
    expect(screen.getByTestId("road-to-district-champs-panel").hasAttribute("hidden")).toBe(false);
  });

  // Phase 10 review, WR-10: `?district=` used to be an unchecked `z.string()`
  // that flowed into `districtDetailKey` and then into a fetch URL PATH
  // SEGMENT, unencoded, while the Worker validated the very same value with
  // `DISTRICT_KEY_PATTERN` before it could become an R2 key.
  it("a malformed ?district= resolves to no selection, and fires no detail fetch at all", async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      return Promise.resolve(districtDetailResponse("2026fnc"));
    });
    global.fetch = fetchSpy as unknown as typeof fetch;
    const router = renderDistrictsRoute("/districts?algorithm=spr&district=..%2F..%2Fetc%2Fpasswd");

    await waitFor(() => expect(screen.getByText("Pick a district")).toBeDefined());
    expect((router.state.location.search as Record<string, unknown>).district).toBeUndefined();
    // The malformed value reached NO key builder and NO artifact URL.
    for (const call of fetchSpy.mock.calls) {
      expect(String(call[0])).not.toContain("passwd");
      expect(String(call[0])).not.toContain("/v1/district/");
    }
  });

  it("an uppercase or otherwise off-shape district key is refused the same way, never encoded and hoped", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const router = renderDistrictsRoute("/districts?algorithm=spr&district=2026FNC");

    await waitFor(() => expect(screen.getByText("Pick a district")).toBeDefined());
    expect((router.state.location.search as Record<string, unknown>).district).toBeUndefined();
  });

  it("a well formed ?district= still loads its detail artifact unchanged", async () => {
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/")) return Promise.resolve(districtsIndexResponse());
      if (url.includes("/v1/district/")) return Promise.resolve(districtDetailResponse("2026fnc"));
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    renderDistrictsRoute("/districts?algorithm=spr&district=2026fnc");

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/v1/district/2026fnc.json")));
  });

  it("a year change carries ?district= to the same district in the new year, or clears it when that year has none", async () => {
    const indexFor = (year: number, abbreviations: string[]) =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          generation: "gen-1",
          computedAt: "2026-09-05T00:00:00.000Z",
          year,
          districts: abbreviations.map((abbreviation) => ({
            districtKey: `${year}${abbreviation}`,
            abbreviation,
            displayName: abbreviation,
            dcmpSlots: 54,
            cmpSlots: 19,
            teamCount: 90,
            eventCount: 7,
          })),
        }),
        { status: 200 },
      );
    global.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/districts/2026")) return Promise.resolve(indexFor(2026, ["fnc", "fim"]));
      if (url.includes("/v1/districts/2025")) return Promise.resolve(indexFor(2025, ["fnc"]));
      if (url.includes("/v1/districts/2024")) return Promise.resolve(indexFor(2024, ["fim"]));
      const detail = /\/v1\/district\/(\w+)\.json/.exec(url);
      if (detail?.[1] !== undefined) return Promise.resolve(districtDetailResponse(detail[1]));
      return new Promise<Response>(() => {});
    });
    const router = renderDistrictsRoute("/districts?year=2026&algorithm=spr&district=2026fnc");
    const districtOf = () => (router.state.location.search as Record<string, unknown>).district;
    await waitFor(() => expect(screen.getByTestId("road-to-district-champs-panel")).toBeDefined());

    void router.navigate({ to: "/districts", search: (prev: Record<string, unknown>) => ({ ...prev, year: 2025 }) } as never);
    await waitFor(() => expect(districtOf()).toBe("2025fnc"));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/v1/district/2025fnc.json")));

    void router.navigate({ to: "/districts", search: (prev: Record<string, unknown>) => ({ ...prev, year: 2024 }) } as never);
    await waitFor(() => expect(districtOf()).toBeUndefined());
    expect(await screen.findByText("Pick a district")).toBeDefined();
  });
});
