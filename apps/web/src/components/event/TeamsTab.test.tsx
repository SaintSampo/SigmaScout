/**
 * 07-VALIDATION.md's Wave 0 EVNT-02 test file, authored before the component
 * (07-11-PLAN.md Task 1, TDD). Every fixture is a hand-written
 * `EventArtifact`-shaped object, never a network response and never a
 * helper that reads a real artifact off disk — the same fixture discipline
 * every event tab test follows.
 *
 * This first describe-block set covers Task 1's pure data layer
 * (`buildTeamsRows`, `formatEventRecord`, `teamsFallbackNotice`) only.
 * Task 2 extends this same file with the rendered-table cases, using a
 * self-contained `TestHarness` router-context since the Team #/Nickname
 * cells are real router `Link`s here too.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema, TeamSearchSchema } from "@/lib/searchParams";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import { METRIC_GROUPS } from "@/lib/metricGroups";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { makeEventArtifact as makeArtifact, mockNarrowViewport } from "@/test/helpers";
import { EventArtifactSchema, PAGE_ARTIFACT_SCHEMA_VERSION, type EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/harness/sigmaScore.js";
import {
  buildTeamsRows,
  effectiveTeamsSort,
  formatEventRecord,
  nextTeamsSort,
  sortTeamsRows,
  teamsAwaitingOfficialNotice,
  teamsFallbackNotice,
  teamsLiveNotice,
  teamsNoticeFor,
  teamsPreEventNotice,
  TEAMS_SORTABLE_COLUMN_IDS,
  TeamsTab,
  TeamsTabSkeleton,
  type TeamsRow,
} from "./TeamsTab";

type ArtifactTeam = EventArtifact["teams"][number];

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

/** A metrics record carrying every Teams group key plus Total, so column-set/tier tests have real data behind every column. */
function fullTeamsMetrics(overrides: Record<string, { value: number; spread?: number; percentile?: number }> = {}) {
  const record: ArtifactTeam["metrics"] = { [TOTAL_KEY]: { value: 10 } };
  for (const group of METRIC_GROUPS) {
    record[group.metricKey] = { value: 10 };
  }
  return { ...record, ...overrides };
}

function renderTeams(artifact: EventArtifact, algorithmId = "spr", season = 2024) {
  return render(
    <TestHarness>
      <TeamsTab artifact={artifact} algorithmId={algorithmId} season={season} />
    </TestHarness>,
  );
}

function team(overrides: Partial<ArtifactTeam> = {}): ArtifactTeam {
  return {
    teamKey: "frc254",
    teamNumber: 254,
    nickname: "The Cheesy Poofs",
    metrics: { [TOTAL_KEY]: { value: 48.33, spread: 2.32 } },
    ...overrides,
  };
}

describe("buildTeamsRows — official vs fallback ordering", () => {
  it("every team carrying a rank returns orderSource 'official' and rows in ascending rank order, regardless of input order", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc3", teamNumber: 3, rank: 3, metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc1", teamNumber: 1, rank: 1, metrics: { [TOTAL_KEY]: { value: 3 } } }),
      team({ teamKey: "frc2", teamNumber: 2, rank: 2, metrics: { [TOTAL_KEY]: { value: 2 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.orderSource).toBe("official");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([1, 2, 3]);
  });

  it("no team carrying a rank returns orderSource 'fallback' and rows in descending TOTAL_KEY order", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, metrics: { [TOTAL_KEY]: { value: 10 } } }),
      team({ teamKey: "frc2", teamNumber: 2, metrics: { [TOTAL_KEY]: { value: 30 } } }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 20 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.orderSource).toBe("fallback");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([2, 3, 1]);
  });

  it("some teams ranked, some not: orderSource is 'official', ranked teams order ascending, every unranked team sorts after all ranked ones", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc2", teamNumber: 2, rank: 2, metrics: { [TOTAL_KEY]: { value: 2 } } }),
      team({ teamKey: "frc3", teamNumber: 3, rank: 1, metrics: { [TOTAL_KEY]: { value: 3 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.orderSource).toBe("official");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([3, 2, 1]);
    const firstUnrankedIndex = model.rows.findIndex((row) => row.displayRank === undefined);
    expect(firstUnrankedIndex).toBe(2);
  });

  it("two teams sharing the exact same rank return as two separate rows in ascending team-number order, row count unchanged, neither rank renumbered", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc9", teamNumber: 9, rank: 5, metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc3", teamNumber: 3, rank: 5, metrics: { [TOTAL_KEY]: { value: 2 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.rows).toHaveLength(2);
    expect(model.rows.map((row) => row.teamNumber)).toEqual([3, 9]);
    expect(model.rows.map((row) => row.displayRank)).toEqual([5, 5]);
  });

  it("two unranked teams with exactly equal TOTAL_KEY values return in ascending team-number order", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc9", teamNumber: 9, metrics: { [TOTAL_KEY]: { value: 15 } } }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 15 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([3, 9]);
  });

  it("in fallback mode a team whose metrics carries no TOTAL_KEY entry sorts last", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, metrics: {} }),
      team({ teamKey: "frc2", teamNumber: 2, metrics: { [TOTAL_KEY]: { value: -50 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.orderSource).toBe("fallback");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([2, 1]);
  });

  it("feeding the same roster twice, once shuffled, returns the identical ordered sequence of teamKey values — official mode", () => {
    const teamsA = [
      team({ teamKey: "frc9", teamNumber: 9, rank: 3, metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc3", teamNumber: 3, rank: 1, metrics: { [TOTAL_KEY]: { value: 2 } } }),
      team({ teamKey: "frc5", teamNumber: 5, rank: 2, metrics: { [TOTAL_KEY]: { value: 3 } } }),
    ];
    const teamsB = [teamsA[2] as ArtifactTeam, teamsA[0] as ArtifactTeam, teamsA[1] as ArtifactTeam];
    const modelA = buildTeamsRows(makeArtifact(teamsA), "spr");
    const modelB = buildTeamsRows(makeArtifact(teamsB), "spr");
    expect(modelA.rows.map((row) => row.teamKey)).toEqual(modelB.rows.map((row) => row.teamKey));
    expect(modelA.rows.map((row) => row.teamKey)).toEqual(["frc3", "frc5", "frc9"]);
  });

  it("feeding the same roster twice, once shuffled, returns the identical ordered sequence of teamKey values — fallback mode", () => {
    const teamsA = [
      team({ teamKey: "frc9", teamNumber: 9, metrics: { [TOTAL_KEY]: { value: 15 } } }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 40 } } }),
      team({ teamKey: "frc5", teamNumber: 5, metrics: { [TOTAL_KEY]: { value: 20 } } }),
    ];
    const teamsB = [teamsA[2] as ArtifactTeam, teamsA[0] as ArtifactTeam, teamsA[1] as ArtifactTeam];
    const modelA = buildTeamsRows(makeArtifact(teamsA), "spr");
    const modelB = buildTeamsRows(makeArtifact(teamsB), "spr");
    expect(modelA.rows.map((row) => row.teamKey)).toEqual(modelB.rows.map((row) => row.teamKey));
    expect(modelA.rows.map((row) => row.teamKey)).toEqual(["frc3", "frc5", "frc9"]);
  });

  it("displayRank equals the team's own published rank in official mode, undefined for an unranked team inside a ranked event", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, rank: 7, metrics: { [TOTAL_KEY]: { value: 1 } } }),
      team({ teamKey: "frc2", teamNumber: 2, metrics: { [TOTAL_KEY]: { value: 2 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    const ranked = model.rows.find((row) => row.teamNumber === 1);
    const unranked = model.rows.find((row) => row.teamNumber === 2);
    expect(ranked?.displayRank).toBe(7);
    expect(unranked?.displayRank).toBeUndefined();
  });

  it("displayRank in fallback mode is the 1-based position in the returned order, starting at 1 with no gaps", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, metrics: { [TOTAL_KEY]: { value: 10 } } }),
      team({ teamKey: "frc2", teamNumber: 2, metrics: { [TOTAL_KEY]: { value: 30 } } }),
      team({ teamKey: "frc3", teamNumber: 3, metrics: { [TOTAL_KEY]: { value: 20 } } }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.rows.map((row) => row.displayRank)).toEqual([1, 2, 3]);
  });

  it("an artifact with teams: [] returns zero rows and orderSource 'fallback' — no rank exists, so the discriminant is honest even with nothing to order", () => {
    const model = buildTeamsRows(makeArtifact([]), "spr");
    expect(model.rows).toHaveLength(0);
    expect(model.orderSource).toBe("fallback");
  });

  it("a one-team artifact returns one row through the same code path as a 43-team one", () => {
    const oneTeamModel = buildTeamsRows(makeArtifact([team({ rank: 1 })]), "spr");
    expect(oneTeamModel.rows).toHaveLength(1);

    const manyTeams = Array.from({ length: 43 }, (_, index) =>
      team({ teamKey: `frc${index + 1}`, teamNumber: index + 1, rank: index + 1, nickname: `Team ${index + 1}` }),
    );
    const manyTeamsModel = buildTeamsRows(makeArtifact(manyTeams), "spr");
    expect(manyTeamsModel.rows).toHaveLength(43);
  });
});

describe("buildTeamsRows — record/rp pass-through", () => {
  it("record passes through verbatim: a published record carries exactly that object; a team with no record carries undefined", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, record: { wins: 4, losses: 2, ties: 1 } }),
      team({ teamKey: "frc2", teamNumber: 2 }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    const withRecord = model.rows.find((row) => row.teamNumber === 1);
    const withoutRecord = model.rows.find((row) => row.teamNumber === 2);
    expect(withRecord?.record).toEqual({ wins: 4, losses: 2, ties: 1 });
    expect(withoutRecord?.record).toBeUndefined();
  });

  it("rp passes through verbatim including a real 0; a team with no rp carries undefined", () => {
    const artifact = makeArtifact([
      team({ teamKey: "frc1", teamNumber: 1, rp: 0 }),
      team({ teamKey: "frc2", teamNumber: 2 }),
    ]);
    const model = buildTeamsRows(artifact, "spr");
    const withRp = model.rows.find((row) => row.teamNumber === 1);
    const withoutRp = model.rows.find((row) => row.teamNumber === 2);
    expect(withRp?.rp).toBe(0);
    expect(withRp?.rp).not.toBeUndefined();
    expect(withoutRp?.rp).toBeUndefined();
  });

  it("teamNumber falls back to the team key's digits and nickname to a Team {number} string when either is absent", () => {
    const artifact = makeArtifact([{ teamKey: "frc42", metrics: { [TOTAL_KEY]: { value: 10 } } }]);
    const row = buildTeamsRows(artifact, "spr").rows[0];
    expect(row?.teamNumber).toBe(42);
    expect(row?.nickname).toBe("Team 42");
  });
});

describe("formatEventRecord", () => {
  it("returns wins-losses-ties hyphenated for a published record", () => {
    expect(formatEventRecord({ wins: 4, losses: 2, ties: 1 })).toBe("4-2-1");
  });

  it("returns an empty string for an absent record (blank, never an em-dash placeholder)", () => {
    expect(formatEventRecord(undefined)).toBe("");
    // The neighbouring all-zero test is what keeps this from being a weak
    // assertion: absence renders as nothing, a real 0-0-0 still renders.
  });

  it("returns the three-zero hyphenated string for a genuine all-zero record — never conflated with absence", () => {
    expect(formatEventRecord({ wins: 0, losses: 0, ties: 0 })).toBe("0-0-0");
  });
});

describe("teamsFallbackNotice — the no-ranking fallback notice copy", () => {
  it("begins with the hand-written literal leading clause and contains the given label", () => {
    const sentence = teamsFallbackNotice("SPR");
    expect(sentence.startsWith("This event has no official TBA ranking. Teams below are ordered by ")).toBe(true);
    expect(sentence).toContain("SPR");
  });
});

describe("TeamsTab — column set", () => {
  it("vpr/2024: exactly nine headers, in the declared order", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics() }],
    });
    renderTeams(artifact, "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent);
    // Quick task 260913-jkp: SPR's Total header reads "Total ± Sigma".
    expect(headers).toEqual(["Rank", "Team #", "Team Name", "Record", "RP", "Total ± Sigma", "Auto", "Teleop", "Endgame"]);
  });

  it("opr/2024: also exactly nine headers — the column count is algorithm independent", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: { [TOTAL_KEY]: { value: 20 } } }],
    });
    renderTeams(artifact, "opr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
  });

  it("column order is the fixed declared order even when the fixture's metrics literal declares phaseEndgame before phaseAuto", async () => {
    const reversed: ArtifactTeam["metrics"] = {
      [TOTAL_KEY]: { value: 10 },
      phaseEndgame: { value: 3 },
      phaseTeleop: { value: 2 },
      phaseAuto: { value: 1 },
    };
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: reversed }],
    });
    renderTeams(artifact, "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent);
    expect(headers).toEqual(["Rank", "Team #", "Team Name", "Record", "RP", "Total ± Sigma", "Auto", "Teleop", "Endgame"]);
  });
});

describe("TeamsTab — Total ± Sigma pill", () => {
  function sprArtifactWithSigma(sigma?: { value: number; percentile?: number }) {
    return EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [
        {
          teamKey: "frc254",
          teamNumber: 254,
          nickname: "The Cheesy Poofs",
          rank: 1,
          metrics: fullTeamsMetrics(sigma !== undefined ? { [SIGMA_METRIC_KEY]: sigma } : {}),
        },
      ],
    });
  }

  it("spr with sigma on the row: Total header reads 'Total ± Sigma' and the Total cell renders the pill", async () => {
    renderTeams(sprArtifactWithSigma({ value: 92, percentile: 80 }), "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent);
    expect(headers[5]).toBe("Total ± Sigma");

    const totalCell = await screen.findByTestId("teams-cell-total");
    const pill = totalCell.querySelector("[data-testid='total-sigma-pill']");
    expect(pill).not.toBeNull();
    expect(totalCell.textContent).toBe("10±92");
  });

  it("a live Sigma (a value with no percentile, as a tick writes it) renders the pill with that Sigma and no tier class on the Sigma half", async () => {
    renderTeams(sprArtifactWithSigma({ value: 18.35 }), "spr", 2024);

    const totalCell = await screen.findByTestId("teams-cell-total");
    expect(totalCell.querySelector("[data-testid='total-sigma-pill']")).not.toBeNull();
    expect(totalCell.textContent).toBe("10±18");
    const sigmaHalf = totalCell.querySelector(".metric-pill__sigma")!;
    expect(sigmaHalf.className).not.toMatch(/metric-tier--/);
    expect(sigmaHalf.className).not.toMatch(/metric-pill__sigma--neutral/);
  });

  it("the same fixture with sigma stripped renders exactly one metric-tier box per Total cell and no pill", async () => {
    renderTeams(sprArtifactWithSigma(undefined), "spr", 2024);

    const totalCell = await screen.findByTestId("teams-cell-total");
    expect(totalCell.querySelector("[data-testid='total-sigma-pill']")).toBeNull();
    expect(totalCell.querySelectorAll(".numeric-cell").length).toBe(1);
    expect(totalCell.textContent).toBe("10");
  });

  it("opr renders header 'Total' and no pill", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: { [TOTAL_KEY]: { value: 20 } } }],
    });
    renderTeams(artifact, "opr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent);
    expect(headers[5]).toBe("Total");

    const totalCell = await screen.findByTestId("teams-cell-total");
    expect(totalCell.querySelector("[data-testid='total-sigma-pill']")).toBeNull();
  });

  it("TeamsTabSkeleton reads 'Total ± Sigma' for spr and 'Total' for opr, before any data lands", () => {
    const sprRender = render(<TeamsTabSkeleton algorithmId="spr" season={2024} />);
    const sprHeaders = sprRender.getAllByRole("columnheader").map((el) => el.textContent);
    expect(sprHeaders[5]).toBe("Total ± Sigma");
    sprRender.unmount();

    const oprRender = render(<TeamsTabSkeleton algorithmId="opr" season={2024} />);
    const oprHeaders = oprRender.getAllByRole("columnheader").map((el) => el.textContent);
    expect(oprHeaders[5]).toBe("Total");
    oprRender.unmount();
  });
});

/** One played qualification row: the fact `teamsNoticeFor` reads to tell an event that has started from one that has not. */
const PLAYED_QM = {
  matchKey: "2024casf_qm1",
  compLevel: "qm" as const,
  setNumber: 1,
  matchNumber: 1,
  redTeams: ["frc1", "frc2", "frc3"],
  blueTeams: ["frc4", "frc5", "frc6"],
  predictedWinner: "red" as const,
  pRedWin: 0.6,
  predictedRedScore: 120,
  predictedBlueScore: 100,
  actualWinner: "red" as const,
  actualRedScore: 130,
  actualBlueScore: 90,
};

describe("TeamsTab — no-ranking fallback header and banner", () => {
  function artifactWithRanks(teams: { rank?: number }[], matches: unknown[] = [PLAYED_QM]) {
    return EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches,
      upcoming: [],
      teams: teams.map((overrides, index) => ({
        teamKey: `frc${index + 1}`,
        teamNumber: index + 1,
        nickname: `Team ${index + 1}`,
        metrics: fullTeamsMetrics(),
        ...overrides,
      })),
    });
  }

  it("no ranks: fallback header contains the algorithm's display label and the word Rank, and the banner renders", async () => {
    renderTeams(artifactWithRanks([{}, {}]), "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const rankHeader = screen.getAllByRole("columnheader")[0];
    expect(rankHeader?.textContent).toContain(algorithmDisplayLabel("spr"));
    expect(rankHeader?.textContent).toContain("Rank");

    const banner = screen.getByTestId("teams-fallback-banner");
    expect(banner.textContent?.startsWith("This event has no official TBA ranking.")).toBe(true);
    expect(banner.querySelector("button")).toBeNull();
    expect(banner.getAttribute("role")).toBeNull();
  });

  it("has ranks: the leading header is exactly the word Rank, and the banner does not exist at all", async () => {
    renderTeams(artifactWithRanks([{ rank: 1 }, { rank: 2 }]), "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const rankHeader = screen.getAllByRole("columnheader")[0];
    expect(rankHeader?.textContent).toBe("Rank");
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();
    expect(screen.queryByTestId("teams-pending-banner")).toBeNull();
    expect(screen.queryByTestId("teams-live-banner")).toBeNull();
  });

  it("a posted schedule with nothing played shows the pending banner with the pre event sentence and NOT the fallback banner", async () => {
    renderTeams(artifactWithRanks([{}, {}], []), "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();
    expect(screen.getByTestId("teams-pending-banner").textContent).toBe(teamsPreEventNotice(algorithmDisplayLabel("spr")));
  });

  it("played rows, counted records and no ranks show the pending banner with the awaiting sentence and not the fallback banner", async () => {
    const base = artifactWithRanks([{}, {}]);
    renderTeams({ ...base, standings: { source: "tick-counted" as const, ranked: false } }, "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();
    expect(screen.getByTestId("teams-pending-banner").textContent).toBe(teamsAwaitingOfficialNotice(algorithmDisplayLabel("spr")));
  });

  it("played rows, no ranks and no marker still show the fallback banner with its existing sentence", async () => {
    renderTeams(artifactWithRanks([{}, {}]), "spr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.queryByTestId("teams-pending-banner")).toBeNull();
    expect(screen.getByTestId("teams-fallback-banner").textContent).toBe(teamsFallbackNotice(algorithmDisplayLabel("spr")));
  });
});

describe("teamsNoticeFor — which sentence the event Teams tab shows", () => {
  const withMatches = (matches: unknown[], extra: Partial<EventArtifact> = {}) => ({ ...makeArtifact([team()]), matches: matches as EventArtifact["matches"], ...extra });

  it("official order gives none", () => {
    expect(teamsNoticeFor(withMatches([PLAYED_QM]), "official")).toBe("none");
  });

  it("live order gives counted", () => {
    expect(teamsNoticeFor(withMatches([PLAYED_QM], { standings: { source: "tick-counted", ranked: true } }), "live")).toBe("counted");
  });

  it("fallback with no played qualification row gives pre-event, even when only playoff rows are played", () => {
    expect(teamsNoticeFor(withMatches([]), "fallback")).toBe("pre-event");
    expect(teamsNoticeFor(withMatches([{ ...PLAYED_QM, matchKey: "2024casf_sf1m1", compLevel: "sf" }]), "fallback")).toBe("pre-event");
  });

  it("fallback with a played qualification row and a standings marker gives awaiting-official", () => {
    expect(teamsNoticeFor(withMatches([PLAYED_QM], { standings: { source: "tick-counted", ranked: false } }), "fallback")).toBe("awaiting-official");
  });

  it("fallback with a played qualification row and no marker gives no-official", () => {
    expect(teamsNoticeFor(withMatches([PLAYED_QM]), "fallback")).toBe("no-official");
  });

  it("neither new sentence, nor the counted sentence, nor the fallback sentence contains a hyphen or a dash of any kind", () => {
    // ASCII hyphen-minus plus the Unicode dash block (U+2010-U+2015).
    for (const sentence of [teamsPreEventNotice("SPR"), teamsAwaitingOfficialNotice("SPR"), teamsLiveNotice(), teamsFallbackNotice("SPR")]) {
      expect(sentence).not.toMatch(/[-‐-―]/);
    }
  });

  it("the pre event sentence is exactly the agreed copy", () => {
    expect(teamsPreEventNotice("SPR")).toBe("Official rankings appear once qualification results post. Until then teams are ordered by SPR's rank.");
    expect(teamsAwaitingOfficialNotice("SPR")).toBe("Official rankings have not arrived yet. Teams are ordered by SPR's rank for now.");
  });
});

describe("TeamsTab — order source 'live' (260921-q2s, re-sourced 260923-3w7)", () => {
  /** A team-ranked-by-`rank` artifact plus the `standings` marker the live tick publishes, spread on top of the real parsed shape. */
  function liveDerivedArtifact(teams: { teamKey: string; teamNumber: number; rank: number }[], ranked = true): EventArtifact {
    const base = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2026casf",
      season: 2026,
      matches: [],
      upcoming: [],
      teams: teams.map((t) => ({
        teamKey: t.teamKey,
        teamNumber: t.teamNumber,
        nickname: `Team ${t.teamNumber}`,
        rank: t.rank,
        record: { wins: 1, losses: 0, ties: 0 },
        rp: 2,
        metrics: fullTeamsMetrics(),
      })),
    });
    return { ...base, standings: { source: "tick-counted" as const, ranked } };
  }

  it("a ranked tick-counted marker returns orderSource 'live' and rows in derived rank order", () => {
    const artifact = liveDerivedArtifact([
      { teamKey: "frc3", teamNumber: 3, rank: 3 },
      { teamKey: "frc1", teamNumber: 1, rank: 1 },
      { teamKey: "frc2", teamNumber: 2, rank: 2 },
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.orderSource).toBe("live");
    expect(model.rows.map((row) => row.teamNumber)).toEqual([1, 2, 3]);
  });

  it("displayRank in live mode is the row's own derived rank, exactly as in official mode", () => {
    const artifact = liveDerivedArtifact([
      { teamKey: "frc1", teamNumber: 1, rank: 7 },
      { teamKey: "frc2", teamNumber: 2, rank: 2 },
    ]);
    const model = buildTeamsRows(artifact, "spr");
    expect(model.rows.find((row) => row.teamNumber === 1)?.displayRank).toBe(7);
    expect(model.rows.find((row) => row.teamNumber === 2)?.displayRank).toBe(2);
  });

  it("live mode: the rank header stays the plain 'Rank' label, the column keeps the official width, and the live banner renders the dash-free sentence", async () => {
    const artifact = liveDerivedArtifact([
      { teamKey: "frc1", teamNumber: 1, rank: 1 },
      { teamKey: "frc2", teamNumber: 2, rank: 2 },
    ]);
    renderTeams(artifact, "spr", 2026);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    const rankHeader = screen.getAllByRole("columnheader")[0];
    expect(rankHeader?.textContent).toBe("Rank");
    expect(screen.getByTestId("teams-header-rank").style.width).toBe("72px");
    expect(screen.queryByTestId("teams-fallback-banner")).toBeNull();

    const banner = screen.getByTestId("teams-live-banner");
    expect(banner.textContent).toBe(teamsLiveNotice());
    // Zero hyphen or dash characters of any kind (site methodology copy voice): ASCII hyphen-minus plus the Unicode dash block (U+2010-U+2015).
    expect(teamsLiveNotice()).not.toMatch(/[-‐-―]/);
  });

  it("no standings marker: orderSource resolves to 'official' or 'fallback' exactly as before, and no live banner renders", async () => {
    const rankedArtifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [
        team({ teamKey: "frc1", teamNumber: 1, rank: 1, metrics: fullTeamsMetrics() }),
        team({ teamKey: "frc2", teamNumber: 2, rank: 2, metrics: fullTeamsMetrics() }),
      ],
    });
    renderTeams(rankedArtifact, "spr", 2024);
    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.queryByTestId("teams-live-banner")).toBeNull();
    expect(buildTeamsRows(rankedArtifact, "spr").orderSource).toBe("official");

    const fallbackArtifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [team({ teamKey: "frc1", teamNumber: 1, metrics: { [TOTAL_KEY]: { value: 1 } } })],
    });
    expect(buildTeamsRows(fallbackArtifact, "spr").orderSource).toBe("fallback");
  });

  it("an unranked tick-counted marker does not produce 'live': the order stays official/fallback, and only the Record column was counted", () => {
    const unranked = liveDerivedArtifact(
      [
        { teamKey: "frc1", teamNumber: 1, rank: 1 },
        { teamKey: "frc2", teamNumber: 2, rank: 2 },
      ],
      false,
    );
    const model = buildTeamsRows(unranked, "spr");
    expect(model.orderSource).toBe("official");
  });
});

describe("TeamsTab — no sticky columns", () => {
  const artifact = EventArtifactSchema.parse({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: "gen-1",
    computedAt: "2026-08-27T00:00:00.000Z",
    algorithmId: "spr",
    algorithmVersion: "2.0.0+tuned-2026-08",
    eventKey: "2024casf",
    season: 2024,
    matches: [],
    upcoming: [],
    teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics() }],
  });

  it("wide layout: no sticky column, identity columns still lead", async () => {
    renderTeams(artifact);
    await waitFor(() => expect(screen.getByTestId("teams-header-rank")).toBeDefined());

    const region = screen.getByTestId("teams-table-scroll");
    const cells = within(region).getByRole("table").querySelectorAll("th, td");
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect((cell as HTMLElement).style.position).not.toBe("sticky");
      expect((cell as HTMLElement).style.left).toBe("");
      expect(cell.getAttribute("data-pinned")).toBeNull();
    }

    const headerIds = within(region)
      .getByRole("table")
      .querySelectorAll("thead [data-testid^='teams-header-']");
    const orderedIds = Array.from(headerIds).map((el) => el.getAttribute("data-testid"));
    expect(orderedIds.slice(0, 3)).toEqual(["teams-header-rank", "teams-header-teamNumber", "teams-header-nickname"]);
  });

  it("narrow layout: a list with each team's whole name, and no table to scroll sideways", async () => {
    const restoreMatchMedia = mockNarrowViewport();
    try {
      renderTeams(artifact);
      await waitFor(() => expect(screen.getByTestId("teams-phone-list")).toBeDefined());

      expect(screen.queryByTestId("teams-table-scroll")).toBeNull();
      const rows = within(screen.getByTestId("teams-phone-list")).getAllByRole("link");
      expect(rows).toHaveLength(artifact.teams.length);
      expect(rows[0]?.getAttribute("href")).toContain("/team/");
    } finally {
      restoreMatchMedia();
    }
  });
});

describe("TeamsTab — Record and RP cells (RP prohibition)", () => {
  function oneTeamArtifact(overrides: Partial<ArtifactTeam> = {}) {
    return EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics(), ...overrides }],
    });
  }

  it("a team publishing {wins:8, losses:3, ties:0} renders 8-3-0", async () => {
    renderTeams(oneTeamArtifact({ record: { wins: 8, losses: 3, ties: 0 } }));
    const cell = await screen.findByTestId("teams-cell-record");
    expect(cell.textContent).toBe("8-3-0");
  });

  it("a team with no record renders an em-dash", async () => {
    renderTeams(oneTeamArtifact());
    const cell = await screen.findByTestId("teams-cell-record");
    expect(cell.textContent).toBe("");
  });

  it("a team publishing rp:3.6 renders 3.60", async () => {
    renderTeams(oneTeamArtifact({ rp: 3.6 }));
    const cell = await screen.findByTestId("teams-cell-rp");
    expect(cell.textContent).toBe("3.60");
  });

  it("a team publishing rp:0 renders 0.00 (never an em-dash — a real zero is distinct from absence)", async () => {
    renderTeams(oneTeamArtifact({ rp: 0 }));
    const cell = await screen.findByTestId("teams-cell-rp");
    expect(cell.textContent).toBe("0.00");
  });

  it("a team with no rp renders an em-dash", async () => {
    renderTeams(oneTeamArtifact());
    const cell = await screen.findByTestId("teams-cell-rp");
    expect(cell.textContent).toBe("");
  });

  it("the RP cell carries numeric-cell and never a metric-tier class, even when every phase metric is at percentile 99", async () => {
    renderTeams(oneTeamArtifact({ rp: 12.34, metrics: fullTeamsMetrics({ [TOTAL_KEY]: { value: 10 }, phaseAuto: { value: 1, percentile: 99 }, phaseTeleop: { value: 1, percentile: 99 }, phaseEndgame: { value: 1, percentile: 99 } }) }));
    const cell = await screen.findByTestId("teams-cell-rp");
    expect(cell.className).toContain("numeric-cell");
    expect(cell.querySelector('[class*="metric-tier"]')).toBeNull();
  });

  it("an unranked team inside a ranked event renders an em-dash Rank cell and its row is the last row", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [
        { teamKey: "frc1", teamNumber: 1, nickname: "One", rank: 1, metrics: fullTeamsMetrics() },
        { teamKey: "frc2", teamNumber: 2, nickname: "Two", metrics: fullTeamsMetrics() },
      ],
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("teams-row");
    expect(rows[1]?.getAttribute("data-team-number")).toBe("2");
    const lastRankCell = within(rows[1] as HTMLElement).getByTestId("teams-cell-rank");
    expect(lastRankCell.textContent).toBe("");
  });
});

describe("TeamsTab — tier boundaries on the Auto column", () => {
  async function renderWithAutoPercentile(percentile: number) {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics({ phaseAuto: { value: 10, percentile } }) }],
    });
    renderTeams(artifact);
    const cell = await screen.findByTestId("teams-cell-phaseAuto");
    const inner = cell.querySelector(".numeric-cell");
    if (inner === null) throw new Error("MetricValue's numeric-cell span was not found inside the Teams Auto cell");
    return inner as HTMLElement;
  }

  it("percentile 95 yields legendary", async () => {
    expect((await renderWithAutoPercentile(95)).className).toContain("metric-tier--legendary");
  });
  it("percentile 94.9 yields epic", async () => {
    expect((await renderWithAutoPercentile(94.9)).className).toContain("metric-tier--epic");
  });
  it("percentile 75 yields epic", async () => {
    expect((await renderWithAutoPercentile(75)).className).toContain("metric-tier--epic");
  });
  it("percentile 74.9 yields rare", async () => {
    expect((await renderWithAutoPercentile(74.9)).className).toContain("metric-tier--rare");
  });
  it("percentile 50 yields rare", async () => {
    expect((await renderWithAutoPercentile(50)).className).toContain("metric-tier--rare");
  });
  it("percentile 49.9 yields the common tier ring (sketch 008 winner C)", async () => {
    expect((await renderWithAutoPercentile(49.9)).className).toContain("metric-tier--common");
  });

  it("three consecutive rows all at percentile 96 render three legendary boxes — no de-duplication", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [1, 2, 3].map((n) => ({
        teamKey: `frc${n}`,
        teamNumber: n,
        nickname: `Team ${n}`,
        rank: n,
        metrics: fullTeamsMetrics({ phaseAuto: { value: 10, percentile: 96 } }),
      })),
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));
    const legendaryBoxes = document.querySelectorAll("[data-testid='teams-cell-phaseAuto'] .metric-tier--legendary");
    expect(legendaryBoxes).toHaveLength(3);
  });

  it("a metric with no percentile renders no metric-tier class", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics() }],
    });
    renderTeams(artifact);
    const cell = await screen.findByTestId("teams-cell-phaseAuto");
    const inner = cell.querySelector(".numeric-cell");
    expect(inner?.className).not.toContain("metric-tier");
  });
});

describe("TeamsTab — partial phase-metric data", () => {
  it("a team missing phaseTeleop renders an em-dash while the Teleop header stays present", async () => {
    const metrics = fullTeamsMetrics();
    delete metrics.phaseTeleop;
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics }],
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getByTestId("teams-header-phaseTeleop")).toBeDefined());
    expect(screen.getByTestId("teams-cell-phaseTeleop").textContent).toBe("");
  });

  it("an opr fixture whose team publishes none of the three phase keys renders three em-dash cells and all nine headers", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: { [TOTAL_KEY]: { value: 20 } } }],
    });
    renderTeams(artifact, "opr", 2024);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    for (const group of METRIC_GROUPS) {
      expect(screen.getByTestId(`teams-cell-${group.metricKey}`).textContent).toBe("");
    }
  });
});

describe("TeamsTab — EPA derived group columns, with the stale-artifact fallback", () => {
  it("stale-artifact fallback: an EPA event fixture carrying components but no phaseAuto/phaseTeleop/phaseEndgame — the shape of a cached pre-republish artifact — renders real derived sums, where before every cell in those columns was blank", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "epa",
      algorithmVersion: "1.0.0+baseline",
      eventKey: "2026casf",
      season: 2026,
      matches: [],
      upcoming: [],
      teams: [
        {
          teamKey: "frc254",
          teamNumber: 254,
          nickname: "The Cheesy Poofs",
          rank: 1,
          metrics: {
            [TOTAL_KEY]: { value: 27 },
            autoTower: { value: 4 },
            hubAuto: { value: 6 },
            hubTransition: { value: 5 },
            hubShift1: { value: 2 },
            hubShift2: { value: 2 },
            hubShift3: { value: 2 },
            hubShift4: { value: 2 },
            endGameTower: { value: 3 },
            hubEndgame: { value: 1 },
          },
        },
      ],
    });
    renderTeams(artifact, "epa", 2026);

    await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.getByTestId("teams-cell-phaseAuto").textContent).toContain("10");
    expect(screen.getByTestId("teams-cell-phaseTeleop").textContent).toContain("13");
    expect(screen.getByTestId("teams-cell-phaseEndgame").textContent).toContain("4");
  });

  it("a VPR fixture's published group values/tiers are unchanged by this derivation, and no spread renders", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics({ phaseAuto: { value: 22.5, spread: 1.1, percentile: 96 } }) }],
    });
    renderTeams(artifact, "spr", 2024);

    const cell = await screen.findByTestId("teams-cell-phaseAuto");
    expect(cell.textContent).toContain("23");
    // The published phase spread is the algorithm's own confidence — never rendered.
    expect(cell.textContent).not.toContain("±");
    expect(cell.querySelector(".metric-tier--legendary")).not.toBeNull();
  });

  it("an EPA event fixture whose team standing carries a PUBLISHED phaseEndgame: { value, percentile } (not derived) renders a tiered Endgame cell, with no plus-minus glyph (EPA carries no spread, ever)", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "epa",
      algorithmVersion: "5.0.0+baseline",
      eventKey: "2026casf",
      season: 2026,
      matches: [],
      upcoming: [],
      teams: [
        {
          teamKey: "frc254",
          teamNumber: 254,
          nickname: "The Cheesy Poofs",
          rank: 1,
          metrics: fullTeamsMetrics({ phaseEndgame: { value: 4.5, percentile: 96 } }),
        },
      ],
    });
    renderTeams(artifact, "epa", 2026);

    const cell = await screen.findByTestId("teams-cell-phaseEndgame");
    expect(cell.textContent).toContain("5");
    expect(cell.textContent?.includes("±")).toBe(false);
    expect(cell.querySelector(".metric-tier--legendary")).not.toBeNull();
  });
});

describe("TeamsTab — empty and zero-one-many", () => {
  it("teams: [] renders EmptyState naming the event and no table element", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [],
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getByText("No teams for 2024casf")).toBeDefined());
    expect(document.querySelector("table")).toBeNull();
  });

  it("a one-team artifact and a 43-team artifact render identical header rows and body row counts of 1 and 43", async () => {
    const oneTeamArtifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc1", teamNumber: 1, nickname: "One", rank: 1, metrics: fullTeamsMetrics() }],
    });
    const { unmount } = renderTeams(oneTeamArtifact);
    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(1));
    const oneTeamHeaders = screen.getAllByRole("columnheader").map((el) => el.textContent);
    unmount();

    const manyTeams = Array.from({ length: 43 }, (_, index) => ({
      teamKey: `frc${index + 1}`,
      teamNumber: index + 1,
      nickname: `Team ${index + 1}`,
      rank: index + 1,
      metrics: fullTeamsMetrics(),
    }));
    const manyTeamsArtifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: manyTeams,
    });
    renderTeams(manyTeamsArtifact);
    await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(43));
    const manyTeamHeaders = screen.getAllByRole("columnheader").map((el) => el.textContent);
    expect(manyTeamHeaders).toEqual(oneTeamHeaders);
  });
});

describe("TeamsTab — long text", () => {
  it("a 60-character nickname renders in full inside the cell's title attribute and carries a truncation class", async () => {
    const longNickname = "A".repeat(60);
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: longNickname, rank: 1, metrics: fullTeamsMetrics() }],
    });
    renderTeams(artifact);

    const cell = await screen.findByTestId("teams-cell-nickname");
    expect(cell.className).toContain("truncate");
    const link = within(cell).getByTitle(longNickname);
    expect(link.textContent).toBe(longNickname);
  });
});

describe("TeamsTab — tier key row, accessibility and scroll region", () => {
  it("TierKeyRow renders exactly once", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics() }],
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getAllByTestId("tier-key-row")).toHaveLength(1));
    expect(screen.getByTestId("tier-key-row").textContent).toContain("Colour shows where a number ranks this season:");
  });

  it("exactly one element carries data-testid=teams-table-scroll", async () => {
    const artifact = EventArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: "gen-1",
      computedAt: "2026-08-27T00:00:00.000Z",
      algorithmId: "spr",
      algorithmVersion: "2.0.0+tuned-2026-08",
      eventKey: "2024casf",
      season: 2024,
      matches: [],
      upcoming: [],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", rank: 1, metrics: fullTeamsMetrics() }],
    });
    renderTeams(artifact);

    await waitFor(() => expect(screen.getAllByTestId("teams-table-scroll")).toHaveLength(1));
  });
});

describe("TeamsTabSkeleton", () => {
  it("renders the nine real headers with the bare Rank header, skeleton body rows, and zero progressbar elements", () => {
    render(<TeamsTabSkeleton algorithmId="spr" season={2024} />);

    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent);
    expect(headers).toEqual(["Rank", "Team #", "Team Name", "Record", "RP", "Total ± Sigma", "Auto", "Teleop", "Endgame"]);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it("a roster only season shows the identity headers and one rating column, like the loaded table", () => {
    render(<TeamsTabSkeleton algorithmId="spr" season={2027} />);

    expect(screen.getAllByRole("columnheader").map((el) => el.textContent)).toEqual(["Team #", "Team Name", "SPR"]);
    expect(screen.queryByTestId("tier-key-row")).toBeNull();
  });
});

describe("TeamsTab — column sorting (quick 261024-jvv)", () => {
  const AUTO_KEY = METRIC_GROUPS[0]!.metricKey;
  const TELEOP_KEY = METRIC_GROUPS[1]!.metricKey;
  const ENDGAME_KEY = METRIC_GROUPS[2]!.metricKey;

  interface SortFixture {
    teamNumber: number;
    displayRank?: number;
    rp?: number;
    total?: number;
    auto?: number;
  }

  function sortRow(fixture: SortFixture): TeamsRow {
    const metrics: TeamsRow["metrics"] = {};
    if (fixture.total !== undefined) metrics[TOTAL_KEY] = { value: fixture.total };
    if (fixture.auto !== undefined) metrics[AUTO_KEY] = { value: fixture.auto };
    return {
      teamKey: `frc${fixture.teamNumber}`,
      teamNumber: fixture.teamNumber,
      nickname: `Team ${fixture.teamNumber}`,
      displayRank: fixture.displayRank,
      record: undefined,
      rp: fixture.rp,
      metrics,
    };
  }

  const numbers = (rows: readonly TeamsRow[]) => rows.map((row) => row.teamNumber);

  describe("sortTeamsRows", () => {
    it("total descending: high to low, the row with no Total last, an exact tie in ascending team number", () => {
      const rows = [sortRow({ teamNumber: 9 }), sortRow({ teamNumber: 7, total: 20 }), sortRow({ teamNumber: 5, total: 30 }), sortRow({ teamNumber: 3, total: 20 })];
      expect(numbers(sortTeamsRows(rows, { key: "total", dir: "desc" }))).toEqual([5, 3, 7, 9]);
    });

    it("total ascending: low to high, and the row with no Total is STILL last", () => {
      const rows = [sortRow({ teamNumber: 9 }), sortRow({ teamNumber: 7, total: 20 }), sortRow({ teamNumber: 5, total: 30 }), sortRow({ teamNumber: 3, total: 20 })];
      expect(numbers(sortTeamsRows(rows, { key: "total", dir: "asc" }))).toEqual([3, 7, 5, 9]);
    });

    it("rank ascending and descending order by displayRank, with an unranked row last in both directions", () => {
      const rows = [sortRow({ teamNumber: 9 }), sortRow({ teamNumber: 7, displayRank: 2 }), sortRow({ teamNumber: 5, displayRank: 3 }), sortRow({ teamNumber: 3, displayRank: 1 })];
      expect(numbers(sortTeamsRows(rows, { key: "rank", dir: "asc" }))).toEqual([3, 7, 5, 9]);
      expect(numbers(sortTeamsRows(rows, { key: "rank", dir: "desc" }))).toEqual([5, 7, 3, 9]);
    });

    it("rp descending: a real 0 sorts before a row with rp undefined", () => {
      const rows = [sortRow({ teamNumber: 9 }), sortRow({ teamNumber: 7, rp: 0 }), sortRow({ teamNumber: 5, rp: 4.5 })];
      expect(numbers(sortTeamsRows(rows, { key: "rp", dir: "desc" }))).toEqual([5, 7, 9]);
    });

    it("a phase metric key orders by that metric's value with the same rules", () => {
      const rows = [sortRow({ teamNumber: 9 }), sortRow({ teamNumber: 7, auto: 1 }), sortRow({ teamNumber: 5, auto: 4 }), sortRow({ teamNumber: 3, auto: 4 })];
      expect(numbers(sortTeamsRows(rows, { key: AUTO_KEY, dir: "desc" }))).toEqual([3, 5, 7, 9]);
      expect(numbers(sortTeamsRows(rows, { key: AUTO_KEY, dir: "asc" }))).toEqual([7, 3, 5, 9]);
    });

    it("never mutates its input array", () => {
      const rows = [sortRow({ teamNumber: 1, total: 1 }), sortRow({ teamNumber: 2, total: 2 })];
      const snapshot = [...rows];
      sortTeamsRows(rows, { key: "total", dir: "desc" });
      expect(rows).toEqual(snapshot);
    });
  });

  describe("nextTeamsSort", () => {
    it("the first click applies the natural direction: rank ascending, everything else descending", () => {
      expect(nextTeamsSort(null, "rank")).toEqual({ key: "rank", dir: "asc" });
      expect(nextTeamsSort(null, "rp")).toEqual({ key: "rp", dir: "desc" });
      expect(nextTeamsSort(null, AUTO_KEY)).toEqual({ key: AUTO_KEY, dir: "desc" });
    });

    it("clicking the active column toggles its direction", () => {
      expect(nextTeamsSort({ key: "total", dir: "desc" }, "total")).toEqual({ key: "total", dir: "asc" });
      expect(nextTeamsSort({ key: "rank", dir: "asc" }, "rank")).toEqual({ key: "rank", dir: "desc" });
    });

    it("clicking a different column applies that column's natural direction", () => {
      expect(nextTeamsSort({ key: "total", dir: "desc" }, "rank")).toEqual({ key: "rank", dir: "asc" });
    });
  });

  describe("effectiveTeamsSort", () => {
    it("returns null for a null sort or a key that is not visible, and the sort unchanged otherwise", () => {
      const visible = new Set(TEAMS_SORTABLE_COLUMN_IDS);
      expect(effectiveTeamsSort(null, visible)).toBeNull();
      expect(effectiveTeamsSort({ key: "ghost", dir: "asc" }, visible)).toBeNull();
      const sort = { key: "total", dir: "desc" } as const;
      expect(effectiveTeamsSort(sort, visible)).toBe(sort);
    });

    it("TEAMS_SORTABLE_COLUMN_IDS is rank, rp, total, then every METRIC_GROUPS key in order", () => {
      expect(TEAMS_SORTABLE_COLUMN_IDS).toEqual(["rank", "rp", "total", AUTO_KEY, TELEOP_KEY, ENDGAME_KEY]);
    });
  });

  describe("rendered table", () => {
    const SORTABLE_HEADER_IDS = ["rank", "rp", "total", AUTO_KEY, TELEOP_KEY, ENDGAME_KEY];

    function sortableArtifact(ranked = true) {
      const specs = [
        { teamNumber: 254, rank: 1, total: 10, rp: 5 },
        { teamNumber: 118, rank: 2, total: 30, rp: 3 },
        { teamNumber: 1678, rank: 3, total: 20, rp: 4 },
      ];
      return makeArtifact(
        specs.map((spec) => ({
          teamKey: `frc${spec.teamNumber}`,
          teamNumber: spec.teamNumber,
          nickname: `Team ${spec.teamNumber}`,
          ...(ranked ? { rank: spec.rank } : {}),
          rp: spec.rp,
          metrics: fullTeamsMetrics({ [TOTAL_KEY]: { value: spec.total } }),
        })),
        ranked ? {} : { matches: [PLAYED_QM] as unknown as EventArtifact["matches"] },
      );
    }

    const rowOrder = () => screen.getAllByTestId("teams-row").map((row) => row.getAttribute("data-team-number"));
    const header = (id: string) => screen.getByTestId(`teams-header-${id}`);

    it("the default render keeps the buildTeamsRows order, with exactly six sortable headers at aria-sort none and no glyph", async () => {
      renderTeams(sortableArtifact());

      await waitFor(() => expect(screen.getAllByRole("columnheader")).toHaveLength(9));
      expect(rowOrder()).toEqual(["254", "118", "1678"]);
      for (const id of SORTABLE_HEADER_IDS) {
        expect(within(header(id)).getByRole("button")).toBeDefined();
        expect(header(id).getAttribute("aria-sort")).toBe("none");
      }
      for (const id of ["teamNumber", "nickname", "record"]) {
        expect(header(id).querySelector("button")).toBeNull();
        expect(header(id).getAttribute("aria-sort")).toBeNull();
      }
      expect(screen.getAllByRole("columnheader").filter((el) => el.querySelector("button") !== null)).toHaveLength(6);
      expect(document.body.textContent).not.toMatch(/[\u25B2\u25BC]/);
    });

    it("clicking Total sorts descending with a glyph and aria-sort, clicking again sorts ascending, and every other sortable header reads none", async () => {
      renderTeams(sortableArtifact());
      await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));

      fireEvent.click(within(header("total")).getByRole("button"));
      expect(rowOrder()).toEqual(["118", "1678", "254"]);
      expect(header("total").getAttribute("aria-sort")).toBe("descending");
      expect(header("total").textContent).toContain("\u25BC");
      for (const id of SORTABLE_HEADER_IDS.filter((candidate) => candidate !== "total")) {
        expect(header(id).getAttribute("aria-sort")).toBe("none");
      }

      fireEvent.click(within(header("total")).getByRole("button"));
      expect(rowOrder()).toEqual(["254", "1678", "118"]);
      expect(header("total").getAttribute("aria-sort")).toBe("ascending");
      expect(header("total").textContent).toContain("\u25B2");
    });

    it("the first click on Rank is ascending and a second click is descending", async () => {
      renderTeams(sortableArtifact());
      await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));

      fireEvent.click(within(header("rank")).getByRole("button"));
      expect(rowOrder()).toEqual(["254", "118", "1678"]);
      expect(header("rank").getAttribute("aria-sort")).toBe("ascending");

      fireEvent.click(within(header("rank")).getByRole("button"));
      expect(rowOrder()).toEqual(["1678", "118", "254"]);
      expect(header("rank").getAttribute("aria-sort")).toBe("descending");
    });

    it("after a sort that moves team 254 off the top, its rank cell still reads 1", async () => {
      renderTeams(sortableArtifact());
      await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));

      fireEvent.click(within(header("total")).getByRole("button"));
      const row254 = screen.getAllByTestId("teams-row").find((row) => row.getAttribute("data-team-number") === "254") as HTMLElement;
      expect(screen.getAllByTestId("teams-row")[0]?.getAttribute("data-team-number")).toBe("118");
      expect(within(row254).getByTestId("teams-cell-rank").textContent).toBe("1");
    });

    it("fallback mode: after a sort the fallback banner still renders and each row keeps its fallback position number", async () => {
      renderTeams(sortableArtifact(false));
      await waitFor(() => expect(screen.getAllByTestId("teams-row")).toHaveLength(3));
      // Fallback order is descending Total: 118 (30), 1678 (20), 254 (10).
      expect(rowOrder()).toEqual(["118", "1678", "254"]);
      expect(screen.getByTestId("teams-fallback-banner")).toBeDefined();

      fireEvent.click(within(header("rp")).getByRole("button"));
      // RP descending: 254 (5), 1678 (4), 118 (3).
      expect(rowOrder()).toEqual(["254", "1678", "118"]);
      expect(screen.getByTestId("teams-fallback-banner")).toBeDefined();
      const rankByTeam = Object.fromEntries(
        screen.getAllByTestId("teams-row").map((row) => [row.getAttribute("data-team-number"), within(row as HTMLElement).getByTestId("teams-cell-rank").textContent]),
      );
      expect(rankByTeam).toEqual({ "118": "1", "1678": "2", "254": "3" });
    });
  });
});

describe("TeamsTab on a phone, roster-only season", () => {
  it("lists teams by the earlier season's rating under a header naming that season, with unrated teams last and no rank or record", async () => {
    const restoreMatchMedia = mockNarrowViewport();
    try {
      const artifact = makeArtifact(
        [
          { teamKey: "frc11000", teamNumber: 11000, nickname: "New Team", metrics: {} },
          { teamKey: "frc118", teamNumber: 118, nickname: "Robonauts", metrics: { [TOTAL_KEY]: { value: 180.4, tier: "epic" }, [SIGMA_METRIC_KEY]: { value: 20.2 } } },
          { teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: { [TOTAL_KEY]: { value: 260.7 }, [SIGMA_METRIC_KEY]: { value: 33.3 } } },
        ],
        { eventKey: "2027abca", season: 2027, ratingsSeason: 2026 },
      );
      renderTeams(artifact, "spr", 2027);
      const list = await screen.findByTestId("teams-phone-list");

      expect(list.textContent).toContain("2026 rating");
      expect(screen.getByTestId("tier-key-row").textContent).toContain("Colour shows where a number ranked in 2026:");
      expect(list.textContent).not.toContain("record");
      const rows = within(list).getAllByRole("link");
      expect(rows.map((row) => row.textContent)).toEqual(["254 The Cheesy Poofs261 ± 33", "118 Robonauts180 ± 20", "11000 New Team"]);
      expect(rows[1]!.innerHTML).toContain("metric-tier--epic");
      expect(rows[0]!.getAttribute("href")).toContain("year=2027");
    } finally {
      restoreMatchMedia();
    }
  });
});
