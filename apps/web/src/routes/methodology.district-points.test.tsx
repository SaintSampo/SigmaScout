/**
 * `/methodology/district-points` through its real exported `Route`.
 *
 * The rendered dash check is a second voice gate: the content test checks the
 * exported strings, and this one still holds for a label written in JSX.
 */
import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import {
  BRACKET_CHART,
  CUTOFF_COVERAGE_CHART,
  CUTOFF_MISS_CHARTS,
  DISTRICT_LEDGER_HEADINGS,
  DISTRICT_LEDGER_LEAD,
  DISTRICT_LEDGER_LIMITS,
  DISTRICT_LEDGER_PAGE_TITLE,
  DISTRICT_LEDGER_SECTION_IDS,
  PAYOUT_CARDS,
  PREDICTION_STEPS,
  SELECTION_CHART,
  STATUS_ROWS,
} from "../components/methodology/districtLedgerContent.js";
import { Route as MethodologyDistrictPointsRouteImport } from "./methodology.district-points.js";

const HYPHEN_MINUS = "-";
const EN_DASH = "–";
const EM_DASH = "—";
const PLUS_MINUS = "±";

async function renderMethodologyDistrictPoints() {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const methodologyDistrictPointsRoute = MethodologyDistrictPointsRouteImport.update({
    id: "/methodology/district-points",
    path: "/methodology/district-points",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([methodologyDistrictPointsRoute]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/methodology/district-points"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.status).toBe("idle"));
}

describe("/methodology/district-points", () => {
  it("renders the title and the lead", async () => {
    await renderMethodologyDistrictPoints();
    expect(screen.getByRole("heading", { level: 1, name: DISTRICT_LEDGER_PAGE_TITLE })).toBeDefined();
    expect(document.body.textContent ?? "").toContain(DISTRICT_LEDGER_LEAD);
  });

  it("renders every section in order, each with a heading and an anchor", async () => {
    await renderMethodologyDistrictPoints();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(DISTRICT_LEDGER_SECTION_IDS.map((id) => DISTRICT_LEDGER_HEADINGS[id]));
    for (const id of DISTRICT_LEDGER_SECTION_IDS) expect(document.getElementById(id), `no element with id ${id}`).not.toBeNull();
  });

  it("prints every chart's labels and numbers as text, so no figure lives in a bar alone", async () => {
    await renderMethodologyDistrictPoints();
    const bodyText = document.body.textContent ?? "";
    for (const chart of [...CUTOFF_MISS_CHARTS, CUTOFF_COVERAGE_CHART, SELECTION_CHART, BRACKET_CHART]) {
      if (chart.caption !== undefined) expect(bodyText).toContain(chart.caption);
      for (const group of chart.groups) {
        if (group.heading !== undefined) expect(bodyText).toContain(group.heading);
        for (const bar of group.bars) {
          expect(bodyText, `bar label "${bar.label}" missing`).toContain(bar.label);
          expect(bodyText, `bar value "${bar.display}" missing`).toContain(bar.display);
        }
      }
    }
  });

  it("renders the four payout cards, the four steps, the four statuses and every limit", async () => {
    await renderMethodologyDistrictPoints();
    const bodyText = document.body.textContent ?? "";
    for (const card of PAYOUT_CARDS) {
      expect(bodyText).toContain(card.title);
      expect(bodyText).toContain(card.checked);
    }
    expect(screen.getByTestId("district-points-flow").querySelectorAll("li").length).toBe(PREDICTION_STEPS.length);
    const statuses = screen.getByTestId("district-points-statuses").textContent ?? "";
    for (const row of STATUS_ROWS) expect(statuses).toContain(row.label);
    expect(screen.getByTestId("district-points-limits").querySelectorAll("li").length).toBe(DISTRICT_LEDGER_LIMITS.length);
  });

  it("links to the alliance picks and awards pages for the detail it leaves out", async () => {
    await renderMethodologyDistrictPoints();
    expect(screen.getByRole("link", { name: "Predicting alliance picks" }).getAttribute("href")).toContain("/methodology/alliance-picks");
    expect(screen.getByRole("link", { name: "Predicting awards" }).getAttribute("href")).toContain("/methodology/awards");
  });

  it("renders no hyphen minus, en dash, em dash or plus minus anywhere in the page text", async () => {
    await renderMethodologyDistrictPoints();
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toContain(HYPHEN_MINUS);
    expect(bodyText).not.toContain(EN_DASH);
    expect(bodyText).not.toContain(EM_DASH);
    expect(bodyText).not.toContain(PLUS_MINUS);
  });
});
