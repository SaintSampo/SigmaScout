/**
 * Every fixture is a hand-written `EventArtifact`-shaped object literal,
 * never a network response and never a helper that reads a real artifact
 * off disk — the same fixture discipline every event tab test follows.
 *
 * Covers the tracer path: `combineAlliancePicks`'s arithmetic (both
 * hand-computed fixtures), `buildAllianceRows`'s ordering, and the
 * rendered six-column table with the independence caveat; the
 * all-or-nothing absence contracts, the incomplete notice, and the
 * identity guarantees; and `hasAllianceData`.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema, TeamSearchSchema } from "@/lib/searchParams";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { makeEventArtifact, mockNarrowViewport } from "@/test/helpers";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { allianceSigmaBandVariance, SIGMA_METRIC_KEY, sigmaMatchBandVariance } from "../../../../../packages/harness/sigmaScore.js";
import {
  ALLIANCE_APPROX_TIER_DISCLOSURE,
  ALLIANCE_COMBINED_PICK_COUNT,
  AlliancesTab,
  alliancesIncompleteNotice,
  buildAllianceRows,
  combineAlliancePicks,
  formatAllianceRecord,
  hasAllianceData,
} from "./AlliancesTab";

type ArtifactTeam = EventArtifact["teams"][number];
type ArtifactAlliance = NonNullable<EventArtifact["alliances"]>[number];

const ChildrenContext = createContext<ReactNode>(null);

function RouteBody() {
  return <>{useContext(ChildrenContext)}</>;
}

function TestHarness({ children }: { children: ReactNode }) {
  const [router] = useState(() => {
    const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
    const eventRoute = createRoute({ path: "/event/$eventKey", getParentRoute: () => rootRoute, component: RouteBody });
    const teamRoute = createRoute({ path: "/team/$teamNumber", getParentRoute: () => rootRoute, validateSearch: TeamSearchSchema, component: () => null });
    const routeTree = rootRoute.addChildren([eventRoute, teamRoute]);
    return createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/event/2024casf"] }) });
  });
  return (
    <ChildrenContext.Provider value={children}>
      <RouterProvider router={router} />
    </ChildrenContext.Provider>
  );
}

function team(overrides: Partial<ArtifactTeam> = {}): ArtifactTeam {
  return {
    teamKey: "frc1",
    teamNumber: 1,
    nickname: "Alpha",
    metrics: { [TOTAL_KEY]: { value: 10, spread: 10 } },
    ...overrides,
  };
}

function alliance(overrides: Partial<ArtifactAlliance> = {}): ArtifactAlliance {
  return {
    allianceNumber: 1,
    picks: ["frc1", "frc2", "frc3"],
    ...overrides,
  };
}

/** Thin local wrapper over the shared `makeEventArtifact`: only adds `alliances` to `overrides` when it is defined, so the key stays absent otherwise, exactly as before this file used the shared helper. */
function makeArtifact(teams: ArtifactTeam[], alliances: ArtifactAlliance[] | undefined, overrides: Partial<EventArtifact> = {}): EventArtifact {
  return makeEventArtifact(teams, { ...(alliances === undefined ? {} : { alliances }), ...overrides });
}

/** Four teams whose keys/numbers/nicknames match `alliance()`'s default four-pick shape. */
const FOUR_TEAMS: ArtifactTeam[] = [
  team({ teamKey: "frc1", teamNumber: 1, nickname: "Alpha" }),
  team({ teamKey: "frc2", teamNumber: 2, nickname: "Beta" }),
  team({ teamKey: "frc3", teamNumber: 3, nickname: "Gamma" }),
  team({ teamKey: "frc4", teamNumber: 4, nickname: "Delta" }),
];

function renderAlliances(artifact: EventArtifact, algorithmId = "spr", season = 2024) {
  return render(
    <TestHarness>
      <AlliancesTab artifact={artifact} algorithmId={algorithmId} season={season} />
    </TestHarness>,
  );
}

afterEach(() => {
  cleanup();
});

describe("combineAlliancePicks — combination arithmetic", () => {
  // The values sum, and this function makes no uncertainty claim: spread is
  // the algorithm's own confidence and must never reach the screen in any
  // form, including summed. The real Sigma replacement wires in alongside
  // this function, at `buildAllianceRows`'s own `combinedSigma` field — see
  // the "Combined Total renders the neutral Sigma band" describe block below.
  it("sums the picks' values and returns NO combined ± — the spread-derived one was removed", () => {
    const totals = [
      { value: 10, spread: 10 },
      { value: 10, spread: 10 },
      { value: 10, spread: 10 },
    ];
    const combined = combineAlliancePicks(totals);
    expect(combined?.value.toFixed(2)).toBe("30.00");
    expect(combined?.spread).toBeUndefined();
  });

  it("the exact-integer fixture: values 10.50/20.25/30.10 sum to exactly 60.85, and no spread survives the combination", () => {
    const totals = [
      { value: 10.5, spread: 3 },
      { value: 20.25, spread: 4 },
      { value: 30.1, spread: 12 },
    ];
    const combined = combineAlliancePicks(totals);
    expect(combined?.value).toBe(60.85);
    expect(combined?.spread).toBeUndefined();
  });

  it("returns undefined when the FIRST of the three positions is undefined", () => {
    expect(combineAlliancePicks([undefined, { value: 1, spread: 1 }, { value: 1, spread: 1 }])).toBeUndefined();
  });

  it("returns undefined when the SECOND of the three positions is undefined", () => {
    expect(combineAlliancePicks([{ value: 1, spread: 1 }, undefined, { value: 1, spread: 1 }])).toBeUndefined();
  });

  it("returns undefined when the THIRD of the three positions is undefined", () => {
    expect(combineAlliancePicks([{ value: 1, spread: 1 }, { value: 1, spread: 1 }, undefined])).toBeUndefined();
  });

  it("returns a metric with NO spread when all three values are present but one entry publishes no spread", () => {
    const combined = combineAlliancePicks([{ value: 1 }, { value: 2, spread: 1 }, { value: 3, spread: 1 }]);
    expect(combined?.value).toBe(6);
    expect(combined?.spread).toBeUndefined();
  });
});

describe("buildAllianceRows — ordering", () => {
  it("orders rows by ascending allianceNumber even when the fixture's own array is declared in the order 3, 1, 2", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [
      alliance({ allianceNumber: 3, picks: ["frc1"] }),
      alliance({ allianceNumber: 1, picks: ["frc2"] }),
      alliance({ allianceNumber: 2, picks: ["frc3"] }),
    ]);
    const rows = buildAllianceRows(artifact, "spr");
    expect(rows.map((row) => row.allianceNumber)).toEqual([1, 2, 3]);
  });

  it("buildAllianceRows called on a shuffled copy of the same input returns the same mapped allianceNumber sequence", () => {
    const alliances = [
      alliance({ allianceNumber: 2, picks: ["frc1"] }),
      alliance({ allianceNumber: 1, picks: ["frc2"] }),
      alliance({ allianceNumber: 3, picks: ["frc3"] }),
    ];
    const a = makeArtifact(FOUR_TEAMS, alliances);
    const b = makeArtifact(FOUR_TEAMS, [...alliances].reverse());
    expect(buildAllianceRows(a, "spr").map((r) => r.allianceNumber)).toEqual(buildAllianceRows(b, "spr").map((r) => r.allianceNumber));
  });
});

describe("AlliancesTab — seven-column anatomy", () => {
  it("renders exactly SIX column headers (no Pick 3) for a spr/2024 fixture where no alliance has a backup pick (measured on 2026iscmp, pickBackup was 240px and empty in all 8 of 8 rows); Combined Total reads 'Combined Total ± Sigma' under a Sigma-enabled algorithm", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]), "spr", 2024);
    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(6));
    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual([
      "#",
      "Captain",
      "Pick 1",
      "Pick 2",
      "Combined Total ± Sigma",
      "Record",
    ]);
  });

  it("renders exactly SIX column headers for a no-backup opr/2024 fixture — the column's absence is algorithm-independent, the same as its presence", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance()], { algorithmId: "opr", algorithmVersion: "2.0.0+baseline" });
    renderAlliances(artifact, "opr", 2024);
    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(6));
    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual([
      "#",
      "Captain",
      "Pick 1",
      "Pick 2",
      "Combined Total",
      "Record",
    ]);
  });

  it("renders exactly SEVEN column headers, Pick 3 included, when at least one alliance in the table has a backup pick (the other direction: a column that disappears when it should appear is the worse bug)", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { algorithmId: "opr", algorithmVersion: "2.0.0+baseline" });
    renderAlliances(artifact, "opr", 2024);
    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(7));
    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual([
      "#",
      "Captain",
      "Pick 1",
      "Pick 2",
      "Pick 3",
      "Combined Total",
      "Record",
    ]);
  });

  it("the # column is 40px wide and Record is 72px wide — for a Sigma-enabled (SPR) fixture the pick columns hold the split pill at 214px and Combined Total is 180px", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
    const allianceHeader = await screen.findByTestId("alliances-header-allianceNumber");
    const recordHeader = await screen.findByTestId("alliances-header-record");
    expect(allianceHeader.style.width).toBe("40px");
    expect(recordHeader.style.width).toBe("72px");
    // Spot-check the Sigma-widened columns landed where expected.
    expect((await screen.findByTestId("alliances-header-pick0")).style.width).toBe("214px");
    expect((await screen.findByTestId("alliances-header-combined")).style.width).toBe("180px");
  });

  it("for a spread-less (EPA) fixture the pick columns shrink to 150px and Combined Total to 128px (header-bound, not value-bound — see COMBINED_COLUMN_WIDTH_SPREADLESS_PX's own doc comment) — the measured, algorithm-dependent reduction VPR's own worst case does not allow", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance()], { algorithmId: "epa", algorithmVersion: "2.0.0+baseline" });
    renderAlliances(artifact, "epa", 2024);
    expect((await screen.findByTestId("alliances-header-pick0")).style.width).toBe("150px");
    expect((await screen.findByTestId("alliances-header-pick1")).style.width).toBe("150px");
    expect((await screen.findByTestId("alliances-header-pick2")).style.width).toBe("150px");
    expect((await screen.findByTestId("alliances-header-combined")).style.width).toBe("128px");
  });

  it("the table itself is pinned to the sum of its own column sizes (934px on this no-backup SPR fixture: 3 * 214 pick columns + 180 combined + 40 # + 72 record), not stretched to `100%` of its container (live-measured — `width:100%` was silently undoing the column tightening the moment the column sum fell below the page's available width, table-layout:fixed then redistributing the freed space proportionally back across every column)", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
    const scrollRegion = await screen.findByTestId("alliances-table-scroll");
    const table = scrollRegion.querySelector("table");
    expect(table?.style.width).toBe("934px");
  });

  it("a fourth pick renders in the Backup cell with a (backup) suffix, and its total is excluded from the combined value", async () => {
    const withBackup = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })]);
    const withoutBackup = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]);

    renderAlliances(withBackup);
    const combinedWith = await screen.findByTestId("alliances-cell-combined");
    const combinedWithText = combinedWith.textContent;
    const backupCell = screen.getByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("4");
    expect(backupCell.textContent).toContain("(backup)");
    cleanup();

    renderAlliances(withoutBackup);
    const combinedWithoutText = (await screen.findByTestId("alliances-cell-combined")).textContent;
    expect(combinedWithText).toBe(combinedWithoutText);
  });

  it("an alliance with exactly three picks renders an empty Backup cell (the placeholder span present, no text) when a SIBLING alliance in the table has a backup pick — the backup-pick column only hides when NO row has one", async () => {
    renderAlliances(
      makeArtifact(FOUR_TEAMS, [
        alliance({ allianceNumber: 1, picks: ["frc1", "frc2", "frc3", "frc4"] }), // forces the column to render
        alliance({ allianceNumber: 2, picks: ["frc1", "frc2", "frc3"] }),
      ]),
    );
    const rows = await screen.findAllByTestId("alliances-row");
    const backupCell = within(rows[1]!).getByTestId("alliances-cell-pickBackup");
    expect(backupCell.querySelector("span.numeric-cell")).not.toBeNull();
    expect(backupCell.textContent).toBe("");
  });

  it("the Combined Total cell has NO tier box when the event artifact carries no tierCuts", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.querySelector(".metric-tier")).toBeNull();
    expect(screen.queryByTestId("alliances-combined-approx-marker")).toBeNull();
  });

  it("the Combined Total cell renders the 3x-heuristic APPROXIMATE tier — no visible marker, the disclosure riding the cell title instead", async () => {
    // FOUR_TEAMS carries no percentile on any team. Combined 30 / 3 = 10, exactly on the
    // Legendary cut of the tierCuts Total entry below, so the tier is Legendary regardless of
    // what any event team publishes.
    renderAlliances(
      makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { tierCuts: { [TOTAL_KEY]: { cuts: [4, 6, 10] } } }),
    );
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.querySelector(".metric-tier--legendary")).not.toBeNull();
    expect(screen.queryByTestId("alliances-combined-approx-marker")).toBeNull();
    expect(cell.textContent).not.toContain("≈");
    const disclosed = cell.querySelector("[title]");
    expect(disclosed?.getAttribute("title")).toContain("Approximate");
    expect(disclosed?.getAttribute("aria-label")).toBe(disclosed?.getAttribute("title"));
  });

  it("the approximate-tier disclosure carries a ROLE, so the aria-label is legal and actually exposed", async () => {
    // `aria-label` is a PROHIBITED attribute on `role="generic"` — a bare
    // <span>'s implicit role — so browsers drop it from the accessibility
    // tree entirely and the disclosure reaches no screen-reader user. The
    // visible "≈" glyph stays removed; this pins only that the remaining
    // disclosure is exposed, the same way
    // `BonusRpDots.tsx` exposes its own title+aria-label pairing.
    // FOUR_TEAMS carries no percentile on any team; combined 30 / 3 = 10 sits exactly on the
    // Legendary cut of the tierCuts Total entry below.
    renderAlliances(
      makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { tierCuts: { [TOTAL_KEY]: { cuts: [4, 6, 10] } } }),
    );
    const cell = await screen.findByTestId("alliances-cell-combined");
    const disclosed = within(cell).getByRole("group", { name: ALLIANCE_APPROX_TIER_DISCLOSURE });
    expect(disclosed.getAttribute("title")).toBe(ALLIANCE_APPROX_TIER_DISCLOSURE);
    expect(cell.textContent).not.toContain("≈");
  });

  it("an unboxed Combined Total exposes no group and no label — there is no approximation to disclose", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.querySelector(".metric-tier")).toBeNull();
    expect(within(cell).queryByRole("group")).toBeNull();
    expect(cell.querySelector("[aria-label]")).toBeNull();
  });

  it("the Combined Total cell renders the common tier ring AND the approximation disclosure when the per team equivalent lands in Common (sketch 008 winner C)", async () => {
    // FOUR_TEAMS carries no percentile on any team. Combined 30 / 3 = 10, under the Rare cut
    // of 20 in the tierCuts Total entry below -> Common -> the hairline ring, per MetricValue's
    // own contract. The disclosure tracks "a box is drawn", and Common draws one, so it is
    // exposed here too.
    renderAlliances(
      makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { tierCuts: { [TOTAL_KEY]: { cuts: [20, 30, 40] } } }),
    );
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.querySelector(".metric-tier--common")).not.toBeNull();
    const disclosed = within(cell).getByRole("group", { name: ALLIANCE_APPROX_TIER_DISCLOSURE });
    expect(disclosed.getAttribute("title")).toBe(ALLIANCE_APPROX_TIER_DISCLOSURE);
  });

  it("does not render TierKeyRow — there is no tier box on this tab to explain", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
    await screen.findByTestId("alliances-table-scroll");
    expect(screen.queryByTestId("tier-key-row")).toBeNull();
  });

  it("no independence-caveat element renders anywhere on the tab (the caveat is retired)", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
    await screen.findByTestId("alliances-table-scroll");
    expect(screen.queryByTestId("alliances-independence-caveat")).toBeNull();
    expect(screen.queryByText(/independent of its alliance partners/i)).toBeNull();
  });

  it("a pick's team number links to /team/{number} with year/algorithm/tab=overview, matching the sibling tables", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]), "spr", 2024);
    const cell = await screen.findByTestId("alliances-cell-pick0");
    const link = within(cell).getByRole("link");
    await waitFor(() => expect(link.getAttribute("href")).toContain("/team/1"));
    expect(link.getAttribute("href")).toContain("algorithm=spr");
    expect(link.getAttribute("href")).toContain("year=2024");
  });

  it("no nickname text renders anywhere on the tab, even though every fixture team carries one", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    await screen.findByTestId("alliances-table-scroll");
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("Gamma")).toBeNull();
    expect(screen.queryByText("Delta")).toBeNull();
  });

  it("each pick cell shows the team's own total metric, tiered by its OWN exact published percentile", async () => {
    const teams = [
      team({ teamKey: "frc1", teamNumber: 1, metrics: { [TOTAL_KEY]: { value: 74.76, spread: 3.47, percentile: 99.6, tier: "legendary" as const } } }),
      team({ teamKey: "frc2", teamNumber: 2, metrics: { [TOTAL_KEY]: { value: 67.89, spread: 3.49, percentile: 99, tier: "legendary" as const } } }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 50.37, spread: 3.48, percentile: 92.5, tier: "epic" as const } } }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const captainCell = await screen.findByTestId("alliances-cell-pick0");
    expect(captainCell.textContent).toContain("74.76");
    // The pick's published `spread` (3.47) must NOT render — it is the
    // algorithm's own confidence. The tier box, which is a percentile
    // claim rather than an uncertainty one, is unaffected.
    expect(captainCell.textContent).not.toContain("±");
    expect(captainCell.textContent).not.toContain("3.47");
    expect(captainCell.querySelector(".metric-tier--legendary")).not.toBeNull();

    const pick2Cell = screen.getByTestId("alliances-cell-pick2");
    expect(pick2Cell.textContent).toContain("50.37");
    expect(pick2Cell.querySelector(".metric-tier--epic")).not.toBeNull();
  });
});

describe("AlliancesTab — Combined Total tier from the season cut points (260927-wnh)", () => {
  it("a live folded roster (no team publishes a percentile) still tiers the Combined Total from tierCuts", async () => {
    // FOUR_TEAMS carries values only, no percentile anywhere — exactly what a live fold leaves
    // behind. Combined 30 (frc1..frc3), per team 10, sits exactly on the Epic cut below.
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], {
      tierCuts: { [TOTAL_KEY]: { cuts: [5, 8, 12] } },
    });
    renderAlliances(artifact);
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.querySelector(".metric-tier--epic")).not.toBeNull();
    expect(within(cell).getByRole("group", { name: ALLIANCE_APPROX_TIER_DISCLOSURE })).toBeDefined();
    expect(buildAllianceRows(artifact, "spr")[0]?.combinedApproxTier).toBe("epic");
  });

  it("no clamp at the event's range: an alliance drawing on allianceTeams tiers above every standings team", async () => {
    // When all three picks are percentile-carrying standings teams, their average can never
    // leave the standings range — the old clamp bound only when a pick came through
    // allianceTeams (this case) or when the roster's strongest teams had been live folded (the
    // tracer case above).
    const teams = [
      team({ teamKey: "frc1", teamNumber: 1, nickname: "Alpha", metrics: { [TOTAL_KEY]: { value: 10, spread: 10, percentile: 20 } } }),
      team({ teamKey: "frc2", teamNumber: 2, nickname: "Beta", metrics: { [TOTAL_KEY]: { value: 10, spread: 10, percentile: 20 } } }),
      team({ teamKey: "frc3", teamNumber: 3, nickname: "Gamma", metrics: { [TOTAL_KEY]: { value: 10, spread: 10, percentile: 20 } } }),
      team({ teamKey: "frc4", teamNumber: 4, nickname: "Delta", metrics: { [TOTAL_KEY]: { value: 10, spread: 10, percentile: 20 } } }),
    ];
    const allianceTeams = [
      team({ teamKey: "frc5", teamNumber: 5, nickname: "Epsilon", metrics: { [TOTAL_KEY]: { value: 70 } } }),
      team({ teamKey: "frc6", teamNumber: 6, nickname: "Zeta", metrics: { [TOTAL_KEY]: { value: 70 } } }),
    ];
    const artifact = makeArtifact(teams, [alliance({ picks: ["frc1", "frc5", "frc6"] })], {
      allianceTeams,
      tierCuts: { [TOTAL_KEY]: { cuts: [20, 30, 45] } },
    });
    renderAlliances(artifact);
    const combinedCell = await screen.findByTestId("alliances-cell-combined");
    expect(combinedCell.querySelector(".metric-tier--legendary")).not.toBeNull(); // combined 150, per team 50
    const captainCell = screen.getByTestId("alliances-cell-pick0");
    expect(captainCell.querySelector(".metric-tier--common")).not.toBeNull(); // frc1's own published percentile, 20 -> Common
  });

  it("published percentiles without cuts render no fallback: the combined cell stays untiered while pick cells still tier from their own percentile", async () => {
    const highPercentileTeams = FOUR_TEAMS.map((t) => ({
      ...t,
      metrics: { [TOTAL_KEY]: { value: 10, spread: 10, percentile: 99 } },
    }));
    const artifact = makeArtifact(highPercentileTeams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]);
    renderAlliances(artifact);
    const combinedCell = await screen.findByTestId("alliances-cell-combined");
    expect(combinedCell.querySelector(".metric-tier")).toBeNull();
    expect(within(combinedCell).queryByRole("group")).toBeNull();
    expect(buildAllianceRows(artifact, "spr")[0]?.combinedApproxTier).toBeUndefined();
    const captainCell = screen.getByTestId("alliances-cell-pick0");
    expect(captainCell.querySelector(".metric-tier--legendary")).not.toBeNull();
  });

  it("tierCuts present but with no Total entry renders the combined cell untiered", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], {
      tierCuts: { autoPoints: { cuts: [1, 2, 3] } },
    });
    renderAlliances(artifact);
    const combinedCell = await screen.findByTestId("alliances-cell-combined");
    expect(combinedCell.querySelector(".metric-tier")).toBeNull();
    expect(within(combinedCell).queryByRole("group")).toBeNull();
  });

  it("the disclosure text compares to the season's single-team totals, not the event's own", () => {
    expect(ALLIANCE_APPROX_TIER_DISCLOSURE).toContain("the season's single-team totals");
  });
});

// ---------------------------------------------------------------------------
// D-01: the "(backup)" suffix is wrong at a Championship division (event_type
// 3) or Championship finals/Einstein (event_type 4) alliance, whose fourth
// pick is a real fourth member, not a reserve robot. Every other event type,
// and an artifact with no eventType at all, keeps the suffix unchanged.
// ---------------------------------------------------------------------------

describe("AlliancesTab — backup suffix gated on Championship event types (D-01)", () => {
  it("eventType 3 (Championship division): a fourth pick renders with NO (backup) suffix", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { eventType: 3 });
    renderAlliances(artifact);
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("4");
    expect(backupCell.textContent).not.toContain("(backup)");
  });

  it("eventType 4 (Championship finals/Einstein): a fourth pick renders with NO (backup) suffix", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { eventType: 4 });
    renderAlliances(artifact);
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("4");
    expect(backupCell.textContent).not.toContain("(backup)");
  });

  it.each([0, 1, 2])("eventType %s: the (backup) suffix still renders", async (eventType) => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { eventType });
    renderAlliances(artifact);
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("(backup)");
  });

  it("an artifact carrying no eventType at all still renders the (backup) suffix — the safe reading of absence is 'not a championship'", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })]));
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("(backup)");
  });

  it("the pickBackup column id and every header label are unchanged at a Championship event", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { eventType: 3 });
    renderAlliances(artifact);
    await screen.findByTestId("alliances-cell-pickBackup");
    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual([
      "#",
      "Captain",
      "Pick 1",
      "Pick 2",
      "Pick 3",
      "Combined Total ± Sigma",
      "Record",
    ]);
  });

  it("the table's total width is 1208px off-championship (934 no-backup width + 274 labelled backup) and 1148px at a Championship event (934 + 214, the unlabelled cell matching a plain pick column)", async () => {
    const offChampionship = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })]);
    renderAlliances(offChampionship);
    let scrollRegion = await screen.findByTestId("alliances-table-scroll");
    expect(scrollRegion.querySelector("table")?.style.width).toBe("1208px");
    expect((await screen.findByTestId("alliances-header-pickBackup")).style.width).toBe("274px");
    cleanup();

    const championship = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { eventType: 3 });
    renderAlliances(championship);
    scrollRegion = await screen.findByTestId("alliances-table-scroll");
    expect(scrollRegion.querySelector("table")?.style.width).toBe("1148px");
    expect((await screen.findByTestId("alliances-header-pickBackup")).style.width).toBe("214px");
  });
});

// ---------------------------------------------------------------------------
// Task 2 — the all-or-nothing rule from both measured causes, the
// incomplete-combination notice, and the identity/adjacency guarantees.
// ---------------------------------------------------------------------------

const FIVE_TEAMS: ArtifactTeam[] = [
  ...FOUR_TEAMS,
  team({ teamKey: "frc5", teamNumber: 5, nickname: "Epsilon" }),
];

describe("AlliancesTab — the all-or-nothing rule, both measured causes", () => {
  it("a three-pick alliance whose third pick's team key has NO row in teams renders a blank Combined Total, never the two-term sum", async () => {
    // frc9 is never in the teams array at all — the live 2024cmptx shape.
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc9"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.textContent).toBe("");
    // frc1 (value 10) + frc2 (value 10) = 20 — the two-term sum a partial
    // implementation would plausibly render instead.
    expect(cell.textContent).not.toContain("20.00");
  });

  it("the same alliance where the third pick HAS a teams row but that row publishes no total metric renders the same blank cell", async () => {
    const teamsWithNoTotal = [...FOUR_TEAMS, team({ teamKey: "frc9", teamNumber: 9, nickname: "Zeta", metrics: {} })];
    renderAlliances(makeArtifact(teamsWithNoTotal, [alliance({ picks: ["frc1", "frc2", "frc9"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.textContent).toBe("");
    expect(cell.textContent).not.toContain("20.00");
  });

  it("a two-pick alliance (modelled on 2024vabrb) renders a blank Combined Total through the SAME rule, with no special case — Captain/Pick 1 filled, Pick 2 blank, no Pick 3 column at all (nothing in this fixture has a backup pick)", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2"] })]));
    expect((await screen.findByTestId("alliances-cell-combined")).textContent).toBe("");
    expect(screen.getByTestId("alliances-cell-pick2").textContent).toBe("");
    expect(screen.queryByTestId("alliances-cell-pickBackup")).toBeNull();
    // Team numbers render as the FIRST text node in each cell, immediately
    // before the metric value — a reliable prefix check given every fixture
    // team key here uses a single-digit team number.
    expect(screen.getByTestId("alliances-cell-pick0").textContent?.startsWith("1")).toBe(true);
    expect(screen.getByTestId("alliances-cell-pick1").textContent?.startsWith("2")).toBe(true);
  });

  it("a one-pick alliance renders a blank Combined Total and blank Pick 1/Pick 2 cells, no Pick 3 column at all, with the single pick in Captain (nothing in this fixture has a backup pick)", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1"] })]));
    expect((await screen.findByTestId("alliances-cell-combined")).textContent).toBe("");
    expect(screen.getByTestId("alliances-cell-pick1").textContent).toBe("");
    expect(screen.getByTestId("alliances-cell-pick2").textContent).toBe("");
    expect(screen.queryByTestId("alliances-cell-pickBackup")).toBeNull();
    expect(screen.getByTestId("alliances-cell-pick0").textContent?.startsWith("1")).toBe(true);
  });

  it("all three sum positions resolve but only two publish a spread — the summed value renders with NO plus-minus suffix", async () => {
    const teams = [
      team({ teamKey: "frc1", teamNumber: 1, nickname: "Alpha", metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc2", teamNumber: 2, nickname: "Beta", metrics: { [TOTAL_KEY]: { value: 2, spread: 1 } } }),
      team({ teamKey: "frc3", teamNumber: 3, nickname: "Gamma", metrics: { [TOTAL_KEY]: { value: 3, spread: 1 } } }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(cell.textContent).toContain("6.00");
    expect(cell.textContent).not.toContain("±");
  });
});

describe("AlliancesTab — the incomplete-combination notice", () => {
  it("a fixture where every alliance combines renders NO incomplete-notice element at all", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    await screen.findByTestId("alliances-table-scroll");
    expect(screen.queryByTestId("alliances-incomplete-notice")).toBeNull();
  });

  it("a 2024cmptx-shaped fixture (8 alliances, 2 unresolvable) renders exactly one notice naming 2, 8 and the algorithm label", async () => {
    const teams = [...FOUR_TEAMS, team({ teamKey: "frc5", teamNumber: 5, nickname: "Epsilon" }), team({ teamKey: "frc6", teamNumber: 6, nickname: "Zeta" })];
    const alliances = [
      alliance({ allianceNumber: 1, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 2, picks: ["frc1", "frc2", "frc9"] }), // frc9 unresolvable
      alliance({ allianceNumber: 3, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 4, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 5, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 6, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 7, picks: ["frc1", "frc2", "frc9"] }), // frc9 unresolvable
      alliance({ allianceNumber: 8, picks: ["frc1", "frc2", "frc3"] }),
    ];
    renderAlliances(makeArtifact(teams, alliances), "spr");
    const notice = await screen.findByTestId("alliances-incomplete-notice");
    expect(screen.getAllByTestId("alliances-incomplete-notice")).toHaveLength(1);
    expect(notice.textContent).toContain("2");
    expect(notice.textContent).toContain("8");
    expect(notice.textContent).toContain("SPR");
  });

  it("exactly one incomplete alliance renders the singular form; eight with two incomplete renders the plural form", () => {
    expect(alliancesIncompleteNotice(1, 5, "SPR")).toBe(
      "1 of 5 alliances is missing a combined value because one of its first three picks has no published SPR total.",
    );
    expect(alliancesIncompleteNotice(2, 8, "SPR")).toBe(
      "2 of 8 alliances are missing a combined value because one of their first three picks has no published SPR total.",
    );
    expect(alliancesIncompleteNotice(1, 5, "SPR")).not.toBe(alliancesIncompleteNotice(2, 8, "SPR"));
  });

  it("the notice's icon is aria-hidden, the notice carries no role attribute, and its subtree contains no button", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc9"] })]));
    const notice = await screen.findByTestId("alliances-incomplete-notice");
    expect(notice.hasAttribute("role")).toBe(false);
    expect(within(notice).queryByRole("button")).toBeNull();
    const icon = notice.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("the notice renders BENEATH the table's scroll region in document order", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc9"] })]));
    const scrollRegion = await screen.findByTestId("alliances-table-scroll");
    const notice = await screen.findByTestId("alliances-incomplete-notice");
    // DOM_POSITION_FOLLOWING means `notice` comes after `scrollRegion`.
    expect(scrollRegion.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("AlliancesTab — ordering, adjacency and identity", () => {
  it("two alliances sharing an identical allianceNumber render as two separate rows, in ascending first-pick team-key order, neither renumbered", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [
      alliance({ allianceNumber: 1, picks: ["frc3"] }),
      alliance({ allianceNumber: 1, picks: ["frc1"] }),
    ]);
    const rows = buildAllianceRows(artifact, "spr");
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.allianceNumber)).toEqual([1, 1]);
    expect(rows.map((row) => row.picks[0]?.teamKey)).toEqual(["frc1", "frc3"]);
  });

  it("two alliances whose Combined Totals are exactly equal render as two separate rows, never merged or de-duplicated", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [
      alliance({ allianceNumber: 1, picks: ["frc1", "frc2", "frc3"] }),
      alliance({ allianceNumber: 2, picks: ["frc1", "frc2", "frc3"] }),
    ]);
    const rows = buildAllianceRows(artifact, "spr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.combined?.value).toBe(rows[1]?.combined?.value);
  });

  it("a five-pick alliance renders entries at positions 3 AND 4 in the Backup cell, both as links, neither dropped", async () => {
    renderAlliances(makeArtifact(FIVE_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4", "frc5"] })]));
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(within(backupCell).getAllByRole("link")).toHaveLength(2);
  });

  it("a pick whose team key has no teams row still renders its team number as a link; its total metric renders an empty metric span", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc9", "frc1", "frc2"] })]));
    const captainCell = await screen.findByTestId("alliances-cell-pick0");
    expect(captainCell.textContent).toContain("9");
    const link = within(captainCell).getByRole("link");
    // The link's whole text is the team number: the MetricValue span is
    // still mounted (the cell keeps its box) but carries no text at all.
    expect(link.textContent).toBe("9");
    const metricSpan = link.querySelector("span.whitespace-nowrap");
    expect(metricSpan).not.toBeNull();
    expect(metricSpan!.textContent).toBe("");
  });

  it("a one-alliance fixture and an eight-alliance fixture render identical header rows and body-row counts of 1 and 8 — the count is never branched on", async () => {
    // Neither fixture has a backup pick anywhere, so both render SIX
    // headers, not seven — row count and column count are
    // two independent facts, and this test pins that column count tracks
    // backup presence, never row count.
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    await waitFor(() => expect(screen.getAllByTestId("alliances-row")).toHaveLength(1));
    expect(screen.getAllByRole("columnheader")).toHaveLength(6);
    cleanup();

    const eightAlliances = Array.from({ length: 8 }, (_, i) => alliance({ allianceNumber: i + 1, picks: ["frc1", "frc2", "frc3"] }));
    renderAlliances(makeArtifact(FOUR_TEAMS, eightAlliances));
    await waitFor(() => expect(screen.getAllByTestId("alliances-row")).toHaveLength(8));
    expect(screen.getAllByRole("columnheader")).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------
// The Record column: TBA's own playoff win-loss-tie record,
// published on EventAllianceSchema.record via packages/corpus/db.ts's
// parseAllianceRecord. Absence discipline: undefined renders blank,
// never a fabricated 0-0-0, and a REAL 0-0-0 is distinguishable from it.
// ---------------------------------------------------------------------------

describe("formatAllianceRecord — the wins-losses-ties formatter", () => {
  it("joins wins, losses and ties with hyphens", () => {
    expect(formatAllianceRecord({ wins: 4, losses: 3, ties: 0 })).toBe("4-3-0");
  });

  it("renders the empty string for an absent record", () => {
    expect(formatAllianceRecord(undefined)).toBe("");
  });

  it("a real 0-0-0 record formats as literal zeros, never the blank absence marker", () => {
    expect(formatAllianceRecord({ wins: 0, losses: 0, ties: 0 })).toBe("0-0-0");
    expect(formatAllianceRecord({ wins: 0, losses: 0, ties: 0 })).not.toBe("");
  });
});

describe("AlliancesTab — Record column", () => {
  it("renders the published wins-losses-ties record in the Record cell", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"], record: { wins: 4, losses: 3, ties: 0 } })]));
    expect((await screen.findByTestId("alliances-cell-record")).textContent).toBe("4-3-0");
  });

  it("renders a blank Record cell when this alliance has no published record", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    expect((await screen.findByTestId("alliances-cell-record")).textContent).toBe("");
  });

  it("buildAllianceRows carries the alliance's record straight through onto the row model, keyed by row not recomputed", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"], record: { wins: 4, losses: 3, ties: 0 } })]);
    const rows = buildAllianceRows(artifact, "spr");
    expect(rows[0]?.record).toEqual({ wins: 4, losses: 3, ties: 0 });
  });

  it("a row with no published record carries record: undefined on the row model, never a fabricated zero triple", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]);
    const rows = buildAllianceRows(artifact, "spr");
    expect(rows[0]?.record).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// hasAllianceData: the predicate the route's disabled-trigger state
// consults. Absent and empty are two separately named cases because they
// are distinguishable at the artifact level and this predicate
// deliberately collapses them — a test exercising only one would not prove
// the collapse.
// ---------------------------------------------------------------------------

describe("hasAllianceData — the collapse of two distinguishable absences", () => {
  it("returns false for an artifact with no alliances key at all", () => {
    const artifact = makeArtifact(FOUR_TEAMS, undefined);
    expect(hasAllianceData(artifact)).toBe(false);
  });

  it("returns false for an artifact whose alliances is an empty array", () => {
    const artifact = makeArtifact(FOUR_TEAMS, []);
    expect(hasAllianceData(artifact)).toBe(false);
  });

  it("returns true for an artifact with one alliance", () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance()]);
    expect(hasAllianceData(artifact)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Each pick's own Sigma Score renders as the right half of its total's
// split pill, and the Combined Total carries the all-or-nothing neutral
// √(3 * ΣSigma²) band.
// ---------------------------------------------------------------------------

/** A team fixture carrying both a published total and a published Sigma Score entry. */
function teamWithSigma(overrides: Partial<ArtifactTeam> & { total: number; sigma: number; sigmaPercentile?: number }): ArtifactTeam {
  const { total, sigma, sigmaPercentile, ...rest } = overrides;
  return team({
    ...rest,
    metrics: { [TOTAL_KEY]: { value: total }, [SIGMA_METRIC_KEY]: { value: sigma, ...(sigmaPercentile === undefined ? {} : { percentile: sigmaPercentile }) } },
  });
}

describe("AlliancesTab — each pick's own Sigma Score pill", () => {
  it("a pick whose team row publishes a sigma entry renders the split pill with that pick's own value and tier", async () => {
    const teams = [
      teamWithSigma({ teamKey: "frc1", teamNumber: 1, total: 74.76, sigma: 8.42, sigmaPercentile: 97 }),
      team({ teamKey: "frc2", teamNumber: 2 }),
      team({ teamKey: "frc3", teamNumber: 3 }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const captainCell = await screen.findByTestId("alliances-cell-pick0");
    const pill = within(captainCell).getByTestId("total-sigma-pill");
    expect(pill.textContent).toContain("74.76");
    expect(pill.textContent).toContain("±8.42");
    expect(pill.querySelector(".metric-tier--legendary")).not.toBeNull();
  });

  it("a pick whose team row publishes no sigma entry renders one plain tiered value, no pill", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const captainCell = await screen.findByTestId("alliances-cell-pick0");
    expect(within(captainCell).queryByTestId("total-sigma-pill")).toBeNull();
  });

  it("under opr, no pick renders a pill — opr's own artifacts never carry a sigma entry at all", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { algorithmId: "opr", algorithmVersion: "2.0.0+baseline" });
    renderAlliances(artifact, "opr", 2024);
    const captainCell = await screen.findByTestId("alliances-cell-pick0");
    expect(within(captainCell).queryByTestId("total-sigma-pill")).toBeNull();
  });

  it("a fourth (backup) pick's own sigma entry renders the same split pill BackupCell shares with PickCell", async () => {
    const teams = [
      team({ teamKey: "frc1", teamNumber: 1, nickname: "Alpha" }),
      team({ teamKey: "frc2", teamNumber: 2, nickname: "Beta" }),
      team({ teamKey: "frc3", teamNumber: 3, nickname: "Gamma" }),
      teamWithSigma({ teamKey: "frc4", teamNumber: 4, nickname: "Delta", total: 30, sigma: 12, sigmaPercentile: 60 }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })]));
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    const pill = within(backupCell).getByTestId("total-sigma-pill");
    expect(pill.textContent).toContain("30.00");
    expect(pill.textContent).toContain("±12.00");
    expect(backupCell.textContent).toContain("(backup)");
  });
});

describe("AlliancesTab — Combined Total's neutral Sigma band", () => {
  /** Recomputes the expected band through the SAME shipping helpers `buildAllianceRows` composes, never a re-typed sum of squares. */
  function expectedBand(sigmas: readonly number[]): number {
    const roster = sigmas.map((_, index) => `frcBand${index}`);
    const byTeam = new Map(roster.map((key, index) => [key, sigmas[index] as number]));
    const variance = sigmaMatchBandVariance(ALLIANCE_COMBINED_PICK_COUNT, allianceSigmaBandVariance(roster, byTeam));
    if (variance === undefined) throw new Error("expected a defined band for a full three-team roster");
    return Math.sqrt(variance);
  }

  it("all three first picks carry Sigma: the Combined Total cell renders the neutral band, computed by the shipping helper", async () => {
    const teams = [
      teamWithSigma({ teamKey: "frc1", teamNumber: 1, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc2", teamNumber: 2, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc3", teamNumber: 3, total: 10, sigma: 18 }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    const pill = within(cell).getByTestId("total-sigma-pill");
    const expected = expectedBand([6, 6, 18]);
    expect(pill.textContent).toContain("30.00"); // 10 + 10 + 10
    expect(pill.textContent).toContain(`±${expected.toFixed(2)}`);
    // Neutral, not tiered: no metric-tier class on the sigma half.
    const sigmaHalf = pill.querySelector(".metric-pill__sigma");
    expect(sigmaHalf?.className).toContain("metric-pill__sigma--neutral");
    expect(sigmaHalf?.className).not.toMatch(/metric-tier--/);
  });

  it("one of the first three picks carries no Sigma: the Combined Total is a bare box, no band, all or nothing", async () => {
    const teams = [
      teamWithSigma({ teamKey: "frc1", teamNumber: 1, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc2", teamNumber: 2, total: 10, sigma: 6 }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 10 } } }), // no sigma entry
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(within(cell).queryByTestId("total-sigma-pill")).toBeNull();
    expect(cell.textContent).toContain("30.00");
  });

  it("a fourth (backup) pick's Sigma never enters the band — only the first three picks count", async () => {
    const teams = [
      teamWithSigma({ teamKey: "frc1", teamNumber: 1, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc2", teamNumber: 2, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc3", teamNumber: 3, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc4", teamNumber: 4, nickname: "Delta", total: 999, sigma: 999 }),
    ];
    renderAlliances(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })]));
    const cell = await screen.findByTestId("alliances-cell-combined");
    const pill = within(cell).getByTestId("total-sigma-pill");
    const expectedAllSteady = expectedBand([6, 6, 6]);
    expect(pill.textContent).toContain(`±${expectedAllSteady.toFixed(2)}`);
    expect(pill.textContent).not.toContain("999.00");
  });

  it("under opr, the Combined Total never renders a band — opr's own artifacts never carry a sigma entry at all", async () => {
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { algorithmId: "opr", algorithmVersion: "2.0.0+baseline" });
    renderAlliances(artifact, "opr", 2024);
    const cell = await screen.findByTestId("alliances-cell-combined");
    expect(within(cell).queryByTestId("total-sigma-pill")).toBeNull();
  });

  it("buildAllianceRows: combinedSigma is undefined whenever combined itself is undefined, even with three Sigma-carrying picks", () => {
    const teams = [
      teamWithSigma({ teamKey: "frc1", teamNumber: 1, total: 10, sigma: 6 }),
      teamWithSigma({ teamKey: "frc2", teamNumber: 2, total: 10, sigma: 6 }),
      // frc9 is never in the teams array — combined cannot resolve.
    ];
    const rows = buildAllianceRows(makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc9"] })]), "spr");
    expect(rows[0]?.combined).toBeUndefined();
    expect(rows[0]?.combinedSigma).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// D-02: a playoff pick who never took the field at this event has no `teams`
// row. `artifact.allianceTeams` (additive, optional) is the fallback source
// for that pick's pill — read only after a `teams` lookup misses, so a real
// standings row always wins, and the combined arithmetic (D-03) treats an
// `allianceTeams` row no differently from a `teams` row.
// ---------------------------------------------------------------------------

describe("AlliancesTab — the allianceTeams fallback for a pick with no teams row (D-02)", () => {
  it("a pick with no teams row but an allianceTeams row renders that row's total pill and its Sigma half, and the alliance becomes combinable with no incomplete notice", async () => {
    const teams = [FOUR_TEAMS[0]!, FOUR_TEAMS[1]!]; // frc1, frc2 only — frc3 has no teams row
    const allianceTeams = [teamWithSigma({ teamKey: "frc3", teamNumber: 3, nickname: "Gamma", total: 10, sigma: 4 })];
    const artifact = makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { allianceTeams });
    renderAlliances(artifact);
    const pick2Cell = await screen.findByTestId("alliances-cell-pick2");
    expect(pick2Cell.textContent).toContain("10.00");
    const pill = within(pick2Cell).getByTestId("total-sigma-pill");
    expect(pill.textContent).toContain("±4.00");
    expect((await screen.findByTestId("alliances-cell-combined")).textContent).not.toBe("");
    expect(screen.queryByTestId("alliances-incomplete-notice")).toBeNull();
  });

  it("a teams row wins over an allianceTeams row for the same team key", async () => {
    const allianceTeams = [team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 999 } } })];
    const artifact = makeArtifact(FOUR_TEAMS, [alliance({ picks: ["frc1", "frc2", "frc3"] })], { allianceTeams });
    renderAlliances(artifact);
    const pick2Cell = await screen.findByTestId("alliances-cell-pick2");
    expect(pick2Cell.textContent).toContain("10.00"); // FOUR_TEAMS' own frc3 row, not the allianceTeams override
    expect(pick2Cell.textContent).not.toContain("999");
  });

  it("with allianceTeams absent the tab behaves exactly as it does today: bare number, no combined value, notice shown", async () => {
    const teams = [FOUR_TEAMS[0]!, FOUR_TEAMS[1]!];
    const artifact = makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3"] })]);
    renderAlliances(artifact);
    expect((await screen.findByTestId("alliances-cell-pick2")).textContent).toBe("3");
    expect((await screen.findByTestId("alliances-cell-combined")).textContent).toBe("");
    expect(await screen.findByTestId("alliances-incomplete-notice")).toBeDefined();
  });

  it("the Combined Total still sums exactly three picks, and a fourth pick resolved only through allianceTeams never enters the sum or the band", async () => {
    const teams = [FOUR_TEAMS[0]!, FOUR_TEAMS[1]!, FOUR_TEAMS[2]!]; // frc1/frc2/frc3, each value 10
    const allianceTeams = [teamWithSigma({ teamKey: "frc4", teamNumber: 4, nickname: "Delta", total: 999, sigma: 999 })];
    const artifact = makeArtifact(teams, [alliance({ picks: ["frc1", "frc2", "frc3", "frc4"] })], { allianceTeams });
    renderAlliances(artifact);
    const combinedCell = await screen.findByTestId("alliances-cell-combined");
    expect(combinedCell.textContent).toContain("30.00");
    expect(combinedCell.textContent).not.toContain("999");
    const backupCell = await screen.findByTestId("alliances-cell-pickBackup");
    expect(backupCell.textContent).toContain("4");
    expect(within(backupCell).getByTestId("total-sigma-pill").textContent).toContain("999.00");
  });
});

// ---------------------------------------------------------------------------
// No column on any event-page table stays frozen during horizontal scroll
// — see EventMatchTable.test.tsx's identical assertion.
// ---------------------------------------------------------------------------

describe("AlliancesTab — no sticky columns", () => {
  function assertNoStickyColumns() {
    const region = screen.getByTestId("alliances-table-scroll");
    const cells = within(region).getByRole("table").querySelectorAll("th, td");
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect((cell as HTMLElement).style.position).not.toBe("sticky");
      expect((cell as HTMLElement).style.left).toBe("");
      expect(cell.getAttribute("data-pinned")).toBeNull();
    }
  }

  it("wide layout: Alliance # is not sticky", async () => {
    renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
    await screen.findByTestId("alliances-header-allianceNumber");
    assertNoStickyColumns();
  });

  it("narrow layout: one block per alliance, and no table to scroll sideways", async () => {
    const restoreMatchMedia = mockNarrowViewport();
    try {
      renderAlliances(makeArtifact(FOUR_TEAMS, [alliance()]));
      const list = await screen.findByTestId("alliances-phone-list");
      expect(screen.queryByTestId("alliances-table-scroll")).toBeNull();
      expect(list.textContent).toContain("Alliance 1");
      expect(list.textContent).toContain("Captain");
      expect(list.textContent).toContain("Combined");
    } finally {
      restoreMatchMedia();
    }
  });
});
