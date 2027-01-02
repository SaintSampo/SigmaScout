import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { MetricHistoryRow } from "../../../../../packages/wire/metricHistorySchema.js";
import { endOfEventMetrics, EventSection, type EventSectionProps } from "./EventSection.js";
import type { TeamSeasonEvent } from "./matchAxis.js";

const PLAYED = {
  matchKey: "2026casnv_qm1",
  compLevel: "qm",
  setNumber: 1,
  matchNumber: 1,
  redTeams: ["frc254", "frc1", "frc2"],
  blueTeams: ["frc3", "frc4", "frc5"],
  predictedWinner: "red",
  pRedWin: 0.94,
  predictedRedScore: 235.4,
  predictedBlueScore: 145.2,
  redMatchBandVariance: 61 * 61,
  blueMatchBandVariance: 50 * 50,
  actualWinner: "red",
  actualRedScore: 360,
  actualBlueScore: 215,
};
const UPCOMING = { ...PLAYED, matchKey: "2026casnv_qm2", matchNumber: 2, actualWinner: undefined, actualRedScore: undefined, actualBlueScore: undefined };

function event(overrides: Record<string, unknown> = {}): TeamSeasonEvent {
  return { eventKey: "2026casnv", eventName: "Silicon Valley", startDate: "2026-03-13", rank: 1, totalTeams: 37, matches: [PLAYED, UPCOMING], ...overrides } as unknown as TeamSeasonEvent;
}

function row(eventKey: string, total: number, sigma?: number): MetricHistoryRow {
  return { matchKey: `${eventKey}_qm1`, season: 2026, eventKey, algorithmId: "spr", teamKey: "frc254", matchIndex: 0, metrics: { total: { value: total }, ...(sigma === undefined ? {} : { sigma: { value: sigma } }) } } as MetricHistoryRow;
}

async function renderSection(props: Partial<EventSectionProps> = {}) {
  const rootRoute = createRootRoute();
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <EventSection event={event()} domain={{ min: 0, max: 600 }} teamKey="frc254" algorithmId="spr" season={2026} metricHistory={[]} defaultOpen {...props} />,
  });
  const others = ["/event/$eventKey", "/match/$matchKey", "/team/$teamNumber"].map((path) => createRoute({ getParentRoute: () => rootRoute, path }));
  const router = createRouter({ routeTree: rootRoute.addChildren([index, ...others]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  render(<RouterProvider router={router as never} />);
  await screen.findByTestId("event-section-2026casnv");
}

afterEach(cleanup);

describe("endOfEventMetrics", () => {
  it("returns the last row for the event, and undefined when there is none", () => {
    const rows = [row("2026casnv", 10), row("2026casnv", 20), row("2026cafr", 30)];
    expect(endOfEventMetrics(rows, "2026casnv")?.metrics.total?.value).toBe(20);
    expect(endOfEventMetrics(rows, "2026nope")).toBeUndefined();
  });
});

describe("EventSection", () => {
  it("shows the rating the team left this event with, in whole numbers, never another event's", async () => {
    await renderSection({ metricHistory: [row("2026casnv", 252.7, 49.6), row("2026cafr", 400, 63)] });
    expect(screen.getByTestId("event-snapshot-2026casnv").textContent).toBe("Rating 253 ± 50");
  });

  it("shows the three parts beside the rating, each tiered from its own row", async () => {
    const history = row("2026casnv", 252.7);
    Object.assign(history.metrics, { total: { value: 252.7, percentile: 99 }, phaseAuto: { value: 60.6, percentile: 80 }, phaseTeleop: { value: 140.2 }, phaseEndgame: { value: 52 } });
    await renderSection({ metricHistory: [history], tierCuts: { phaseTeleop: { cuts: [10, 20, 30] } } as never });
    const [rating, auto, teleop, endgame] = Array.from(screen.getByTestId("event-snapshot-2026casnv").children);
    expect(rating?.className).toContain("metric-tier--legendary");
    expect(auto?.textContent).toBe("Auto 61");
    expect(auto?.className).toContain("metric-tier--epic");
    // A live row has no percentile: the cut points tier it, and a part with neither stays plain.
    expect(teleop?.className).toContain("metric-tier--legendary");
    expect(endgame?.className).not.toContain("metric-tier");
  });

  it("shows no parts for an algorithm that publishes only a total", async () => {
    const history = row("2026casnv", 252.7);
    Object.assign(history.metrics, { phaseAuto: { value: 60.6 } });
    await renderSection({ algorithmId: "opr", metricHistory: [history] });
    expect(screen.getByTestId("event-snapshot-2026casnv").children.length).toBe(1);
  });

  it("shows no rating before the team has a history row here", async () => {
    await renderSection();
    expect(screen.queryByTestId("event-snapshot-2026casnv")).toBeNull();
  });

  it("shows the standing only when both the rank and the field size are published", async () => {
    await renderSection();
    expect(screen.getByTestId("event-standing-2026casnv").textContent).toBe(" · ranked 1 of 37");
    cleanup();
    await renderSection({ event: event({ totalTeams: undefined }) });
    expect(screen.queryByTestId("event-standing-2026casnv")).toBeNull();
  });

  it("says an event with no result has not been played", async () => {
    await renderSection({ event: event({ matches: [UPCOMING] }) });
    expect(screen.getByText(/not played yet/)).toBeDefined();
  });

  it("renders no match rows while closed, and all of them once opened", async () => {
    await renderSection({ defaultOpen: false });
    expect(screen.queryByTestId("match-card-2026casnv_qm1")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show matches at Silicon Valley" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByTestId("match-card-2026casnv_qm1")).toBeDefined();
    expect(screen.getByTestId("match-row-2026casnv_qm1")).toBeDefined();
    expect(screen.getByRole("button", { name: "Hide matches at Silicon Valley" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("a phone card states the result, the call and both scores for a played match", async () => {
    await renderSection();
    const card = screen.getByTestId("match-card-2026casnv_qm1");
    expect(card.textContent).toContain("Qual 1");
    expect(card.textContent).toContain("Won");
    expect(card.textContent).toContain("We said Red 94%");
    // `Rating` spaces the ± with a margin, so the text has no space before it.
    expect(card.textContent).toContain("said 235 ± 61");
    expect(card.textContent).toContain("360");
    expect(card.querySelector('[aria-label="Prediction correct"]')).not.toBeNull();
  });

  it("a phone card for an unplayed match gives the forecast and no result", async () => {
    await renderSection();
    const card = screen.getByTestId("match-card-2026casnv_qm2");
    expect(card.textContent).toContain("We say Red 94%");
    expect(card.textContent).toContain("about 235 ± 61");
    expect(card.textContent).not.toContain("Won");
    expect(card.querySelector(".call-badge")).toBeNull();
  });

  it("a team on neither roster gets no result on the card", async () => {
    await renderSection({ teamKey: "frc9999" });
    expect(screen.getByTestId("match-card-2026casnv_qm1").textContent).not.toMatch(/Won|Lost/);
  });
});
