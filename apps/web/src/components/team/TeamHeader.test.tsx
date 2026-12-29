import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { NEWEST_GAME_SEASON } from "../../../../../packages/harness/rosterOnlySeason.js";
import { TeamHeader, type TeamHeaderProps } from "./TeamHeader.js";

const ARTIFACT = {
  teamKey: "frc254",
  teamNumber: 254,
  nickname: "The Cheesy Poofs",
  season: 2026,
  seasonStats: {
    record: { wins: 65, losses: 6, ties: 1 },
    metrics: {
      total: { value: 410.2, spread: 5, percentile: 99 },
      sigma: { value: 62.6, percentile: 40 },
      phaseAuto: { value: 90.6, percentile: 99 },
      phaseTeleop: { value: 206.4, percentile: 80 },
      phaseEndgame: { value: 105.1, percentile: 10 },
    },
  },
  ranks: [
    { scope: "world", rank: 1, total: 3708 },
    { scope: "state", value: "CA", rank: 2, total: 290 },
  ],
  events: [],
  metricHistory: [],
} as unknown as TeamSeasonArtifact;

async function renderHeader(props: Partial<TeamHeaderProps> = {}) {
  const rootRoute = createRootRoute();
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <TeamHeader artifact={ARTIFACT} algorithmId="spr" season={2026} teamNumber={254} tabs={<div>tabs</div>} {...props} />,
  });
  const teams = createRoute({ getParentRoute: () => rootRoute, path: "/teams" });
  const router = createRouter({ routeTree: rootRoute.addChildren([index, teams]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  render(<RouterProvider router={router as never} />);
  await screen.findByRole("heading", { level: 1 });
}

afterEach(cleanup);

describe("TeamHeader", () => {
  it("titles the page with the number and name, and falls back to the number alone", async () => {
    await renderHeader();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("254 The Cheesy Poofs");
    cleanup();
    await renderHeader({ artifact: { ...ARTIFACT, nickname: "" } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Team 254");
  });

  it("writes the record in words, with ties only when there are some", async () => {
    await renderHeader();
    expect(screen.getByTestId("team-record").textContent).toBe("65 wins, 6 losses, 1 tie · 90%");
  });

  it("gives no win rate for a team with no matches", async () => {
    await renderHeader({ artifact: { ...ARTIFACT, seasonStats: { ...ARTIFACT.seasonStats, record: { wins: 0, losses: 0, ties: 0 } } } });
    expect(screen.getByTestId("team-record").textContent).toBe("0 wins, 0 losses");
  });

  it("shows the season-final rating in whole numbers with the season's Sigma, and says which it is", async () => {
    await renderHeader();
    expect(screen.getByTestId("team-rating-basis").textContent).toBe("Rating at end of season");
    expect(screen.getByText("410")).toBeDefined();
    expect(screen.getByText("± 63")).toBeDefined();
    expect(screen.getByText("Top 5%").className).toContain("metric-tier--legendary");
  });

  it("shows the last official match's numbers when given them, still with the season's Sigma", async () => {
    await renderHeader({ officialMetrics: { total: { value: 400.4, percentile: 99 }, sigma: { value: 12 }, phaseAuto: { value: 88 } } });
    expect(screen.getByTestId("team-rating-basis").textContent).toBe("Rating after last official match");
    expect(screen.getByText("400")).toBeDefined();
    expect(screen.getByText("± 63")).toBeDefined();
    expect(screen.queryByText("± 12")).toBeNull();
  });

  it("labels a roster-only season's rating with the season it comes from, and shows no record or parts", async () => {
    const season = NEWEST_GAME_SEASON + 1;
    await renderHeader({ season, artifact: { ...ARTIFACT, season, ratingsSeason: NEWEST_GAME_SEASON } });
    expect(screen.getByTestId("team-rating-basis").textContent).toBe(`Rating at end of ${NEWEST_GAME_SEASON}`);
    expect(screen.getByText("410")).toBeDefined();
    expect(screen.queryByTestId("team-record")).toBeNull();
    expect(screen.queryByTestId("team-rating-parts")).toBeNull();
  });

  it("colours each part by its own tier", async () => {
    await renderHeader();
    const [auto, teleop, endgame] = Array.from(screen.getByTestId("team-rating-parts").children);
    expect(auto?.className).toContain("metric-tier--legendary");
    expect(teleop?.className).toContain("metric-tier--epic");
    expect(endgame?.className).toContain("metric-tier--common");
    expect(teleop?.textContent).toBe("Teleop206");
  });

  it("shows no parts for an algorithm that publishes only a total", async () => {
    await renderHeader({ algorithmId: "opr" });
    expect(screen.queryByTestId("team-rating-parts")).toBeNull();
  });

  it("links each rank to the Teams list filtered to the same pool", async () => {
    await renderHeader();
    const links = Array.from(screen.getByTestId("team-ranks").querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual(["#1 of 3,708 · World", "#2 of 290 · CA"]);
    expect(links[1]?.getAttribute("href")).toContain("country=USA");
    expect(links[1]?.getAttribute("href")).toContain("state=CA");
  });

  it("shows the robot photo only when one is published", async () => {
    await renderHeader();
    expect(document.querySelector('[data-slot="avatar"]')).toBeNull();
    cleanup();
    await renderHeader({ artifact: { ...ARTIFACT, robotImageUrl: "https://example.org/robot.jpg" } });
    expect(document.querySelector('[data-slot="avatar"]')).not.toBeNull();
  });

  it("renders no rank line when the file carries none", async () => {
    await renderHeader({ artifact: { ...ARTIFACT, ranks: undefined } });
    expect(screen.queryByTestId("team-ranks")).toBeNull();
  });
});
