import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { DistrictRosterArtifactSchema, type DistrictRosterArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { mockNarrowViewport } from "@/test/helpers";
import { DistrictRosterView, ROSTER_NO_EVENTS, ROSTER_NO_RATING, ROSTER_NO_TEAMS_HEADING, ROSTER_SLOTS_NOT_PUBLISHED, rosterNote, sortRosterTeams } from "./DistrictRosterView.js";

function artifact(overrides: Record<string, unknown> = {}): DistrictRosterArtifact {
  return DistrictRosterArtifactSchema.parse({
    schemaVersion: 1,
    generation: "gen-1",
    computedAt: "2026-12-29T00:00:00.000Z",
    districtKey: "2027fnc",
    year: 2027,
    abbreviation: "fnc",
    displayName: "FIRST North Carolina",
    dcmpSlots: 54,
    cmpSlots: 19,
    ratingsSeason: 2026,
    events: [
      { eventKey: "2027nccmp", name: "FIRST North Carolina State Championship", startDate: "2027-04-01", week: 5, tier: "dcmp" },
      { eventKey: "2027ncwak", name: "FNC District Wake County Event", startDate: "2027-03-12", week: 1, tier: "district" },
      { eventKey: "2027ncash", name: "FNC District Asheville Event", startDate: "2027-03-05", week: 0, tier: "district" },
    ],
    teams: [
      { teamKey: "frc9999", teamNumber: 9999, nickname: "New Team", eventKeys: ["2027ncash"], ratings: {} },
      { teamKey: "frc900", teamNumber: 900, nickname: "Zebracorns", eventKeys: ["2027ncwak", "2027ncash"], ratings: { spr: { value: 301.4, spread: 22.6 }, epa: { value: 61.2 } } },
      { teamKey: "frc4561", teamNumber: 4561, nickname: "TerrorBytes", eventKeys: ["2027ncwak"], ratings: { spr: { value: 412.6, spread: 18.2, tier: "legendary" }, epa: { value: 55 } } },
    ],
    ...overrides,
  });
}

function renderView(data: DistrictRosterArtifact, algorithm: PublishedAlgorithmId = "spr") {
  const rootRoute = createRootRoute({ component: () => <DistrictRosterView artifact={data} algorithm={algorithm} /> });
  const stub = (path: string) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null });
  const router = createRouter({
    routeTree: rootRoute.addChildren([stub("/team/$teamNumber"), stub("/event/$eventKey")]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

const rowTeams = () => screen.getAllByTestId("district-roster-row").map((row) => row.getAttribute("data-team"));

describe("DistrictRosterView", () => {
  let restoreViewport: (() => void) | undefined;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = undefined;
    cleanup();
  });

  it("orders teams by rating, unrated last, ties by team number", () => {
    const tied = artifact().teams.map((team) => (team.teamNumber === 900 ? { ...team, ratings: { spr: { value: 412.6 } } } : team));
    expect(sortRosterTeams(tied, "spr").map((team) => team.teamNumber)).toEqual([900, 4561, 9999]);
    expect(sortRosterTeams(artifact().teams, "epa").map((team) => team.teamNumber)).toEqual([900, 4561, 9999]);
  });

  it("shows the district, the slot counts, the note and the rated table on a desktop", async () => {
    renderView(artifact());
    const view = await screen.findByTestId("district-roster-view");

    expect(within(view).getByRole("heading", { level: 2, name: "FIRST North Carolina" })).toBeDefined();
    expect(screen.getByTestId("district-roster-team-count").textContent).toContain("3");
    expect(screen.getByTestId("district-roster-dcmp-slots").textContent).toBe("District Championship54 places");
    expect(screen.getByTestId("district-roster-cmp-slots").textContent).toBe("FIRST Championship19 places");
    expect(screen.getByTestId("district-roster-note").textContent).toBe(rosterNote(2027, 2026));

    expect(screen.getByTestId("district-roster-table")).toBeDefined();
    expect(screen.getByRole("columnheader", { name: "2026 SPR" })).toBeDefined();
    expect(rowTeams()).toEqual(["frc4561", "frc900", "frc9999"]);

    const [top, , rookie] = screen.getAllByTestId("district-roster-row");
    // A whole number in its tier box, and never the published spread.
    expect(within(top!).getByText("413").parentElement!.className).toContain("metric-tier--legendary");
    expect(top!.textContent).not.toContain("±");
    expect(top!.textContent).not.toContain("18");
    expect(within(rookie!).getByText(ROSTER_NO_RATING)).toBeDefined();

    const teamLink = within(top!).getByRole("link", { name: /4561/ });
    expect(teamLink.getAttribute("href")).toContain("/team/4561");
    expect(teamLink.getAttribute("href")).toContain("year=2027");
    expect(teamLink.getAttribute("href")).toContain("algorithm=spr");
  });

  it("lists a team's events in date order as links to the event pages", async () => {
    renderView(artifact());
    await screen.findByTestId("district-roster-view");
    const zebracorns = screen.getAllByTestId("district-roster-row")[1]!;
    const chips = within(zebracorns).getAllByRole("link").slice(1);
    expect(chips.map((chip) => chip.textContent)).toEqual(["Asheville", "Wake County"]);
    expect(chips[0]!.getAttribute("href")).toContain("/event/2027ncash");
  });

  it("lists the district's events in date order with week, tier and sign ups", async () => {
    renderView(artifact());
    await screen.findByTestId("district-roster-view");
    const events = screen.getAllByTestId("district-roster-event").map((row) => row.textContent);
    expect(events).toHaveLength(3);
    expect(events[0]).toBe("FNC District Asheville EventDistrict eventWeek 1Mar 52 teams");
    expect(events[2]).toBe("FIRST North Carolina State ChampionshipDistrict ChampionshipWeek 6Apr 10 teams");
  });

  it("follows the selected algorithm", async () => {
    renderView(artifact(), "epa");
    await screen.findByTestId("district-roster-view");
    expect(screen.getByRole("columnheader", { name: "2026 EPA" })).toBeDefined();
    expect(rowTeams()).toEqual(["frc900", "frc4561", "frc9999"]);
  });

  it("says a slot count is not published, and drops the rating column when the file has no ratings", async () => {
    const { ratingsSeason: _dropped, ...rest } = artifact({ dcmpSlots: null, cmpSlots: null });
    renderView(rest);
    await screen.findByTestId("district-roster-view");
    expect(screen.getByTestId("district-roster-dcmp-slots").textContent).toContain(ROSTER_SLOTS_NOT_PUBLISHED);
    expect(screen.getByTestId("district-roster-cmp-slots").textContent).toContain(ROSTER_SLOTS_NOT_PUBLISHED);
    expect(screen.getByTestId("district-roster-note").textContent).toBe(rosterNote(2027, undefined));
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Team", "Events"]);
    expect(screen.queryByText(ROSTER_NO_RATING)).toBeNull();
  });

  it("shows an empty state when the district has no teams or events yet", async () => {
    renderView(artifact({ teams: [], events: [] }));
    await screen.findByTestId("district-roster-view");
    expect(screen.getByText(ROSTER_NO_TEAMS_HEADING)).toBeDefined();
    expect(screen.getByText(ROSTER_NO_EVENTS)).toBeDefined();
    expect(screen.queryByTestId("district-roster-table")).toBeNull();
  });

  it("stacks teams in a list on a phone, with the same order, ratings and events", async () => {
    restoreViewport = mockNarrowViewport();
    renderView(artifact());
    await screen.findByTestId("district-roster-list");
    expect(screen.queryByTestId("district-roster-table")).toBeNull();
    expect(rowTeams()).toEqual(["frc4561", "frc900", "frc9999"]);
    const [top, , rookie] = screen.getAllByTestId("district-roster-row");
    expect(within(top!).getByText("413")).toBeDefined();
    expect(within(top!).getByRole("link", { name: "Wake County" })).toBeDefined();
    expect(within(rookie!).getByText(ROSTER_NO_RATING)).toBeDefined();
  });

  it("uses no hyphens or dashes and no lock or point words in its copy", async () => {
    renderView(artifact());
    const view = await screen.findByTestId("district-roster-view");
    const copy = `${rosterNote(2027, 2026)} ${ROSTER_SLOTS_NOT_PUBLISHED} ${ROSTER_NO_RATING} ${ROSTER_NO_TEAMS_HEADING} ${ROSTER_NO_EVENTS}`;
    expect(copy).not.toMatch(/[-–—]/);
    expect(view.textContent).not.toMatch(/Locked|In range|Out of range|safe/i);
  });
});
