/**
 * Route level coverage for `/methodology/awards`. Builds a small, self
 * contained route tree so the real exported `Route` object is under test.
 *
 * The dash gate runs on the rendered DOM so it also covers any label a chart
 * or table adds in JSX.
 */
import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import {
  AWARDS_DISTRICT_NOTES,
  AWARDS_DISTRICT_STEPS,
  AWARDS_LEAD,
  AWARDS_PAGE_TITLE,
  AWARDS_SECTIONS,
  AWARDS_SLOTS_TABLE,
  AWARDS_WEIGHTS_TABLE,
} from "../components/methodology/awardsContent.js";
import { Route as MethodologyAwardsRouteImport } from "./methodology.awards.js";

const HYPHEN_MINUS = "-";
const EN_DASH = "–";
const EM_DASH = "—";

async function renderMethodologyAwards() {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const methodologyAwardsRoute = MethodologyAwardsRouteImport.update({
    id: "/methodology/awards",
    path: "/methodology/awards",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([methodologyAwardsRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/methodology/awards"] }) });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.status).toBe("idle"));
}

describe("/methodology/awards", () => {
  it("renders an h1 carrying the page title", async () => {
    await renderMethodologyAwards();
    expect(screen.getByRole("heading", { level: 1, name: AWARDS_PAGE_TITLE })).toBeDefined();
  });

  it("renders the lead paragraph", async () => {
    await renderMethodologyAwards();
    expect(document.body.textContent ?? "").toContain(AWARDS_LEAD);
  });

  // Iterates the exported constant; the id set itself is pinned by equality in
  // `awardsContent.test.ts`, which is what stops a silently added section here.
  it("renders a level 2 heading and every paragraph for every section", async () => {
    await renderMethodologyAwards();
    const bodyText = document.body.textContent ?? "";
    for (const section of AWARDS_SECTIONS) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeDefined();
      for (const paragraph of section.paragraphs) {
        expect(bodyText, `${section.id} paragraph missing from the page`).toContain(paragraph);
      }
    }
  });

  it("gives each section an anchor id so a reader can link straight to it", async () => {
    await renderMethodologyAwards();
    for (const section of AWARDS_SECTIONS) {
      expect(document.getElementById(section.id), `no element with id ${section.id}`).not.toBeNull();
    }
  });

  it("renders a level 3 heading, an anchor id and every paragraph for every result subsection", async () => {
    await renderMethodologyAwards();
    const bodyText = document.body.textContent ?? "";
    const subsections = AWARDS_SECTIONS.flatMap((section) => section.subsections ?? []);
    expect(subsections.length).toBeGreaterThan(0);
    for (const subsection of subsections) {
      expect(screen.getByRole("heading", { level: 3, name: subsection.heading })).toBeDefined();
      expect(document.getElementById(subsection.id), `no element with id ${subsection.id}`).not.toBeNull();
      for (const paragraph of subsection.paragraphs) {
        expect(bodyText, `${subsection.id} paragraph missing from the page`).toContain(paragraph);
      }
    }
  });

  it("draws a chart for every result subsection, with its caption and every bar's label and figure as text", async () => {
    await renderMethodologyAwards();
    for (const subsection of AWARDS_SECTIONS.flatMap((section) => section.subsections ?? [])) {
      const chartText = screen.getByTestId(`awards-chart-${subsection.id}`).textContent ?? "";
      expect(chartText).toContain(subsection.chart.caption);
      for (const group of subsection.chart.groups) {
        if (group.heading !== undefined) expect(chartText).toContain(group.heading);
        for (const bar of group.bars) expect(chartText, `bar "${bar.label}" missing`).toContain(`${bar.label}${bar.display}`);
      }
    }
  });

  it("renders the district model: every step of the flow, both tables whole, and the closing notes", async () => {
    await renderMethodologyAwards();
    const flowText = screen.getByTestId("awards-district-flow").textContent ?? "";
    for (const step of AWARDS_DISTRICT_STEPS) {
      expect(flowText).toContain(step.title);
      expect(flowText).toContain(step.body);
    }
    const tables = [AWARDS_SLOTS_TABLE, AWARDS_WEIGHTS_TABLE];
    const rendered = screen.getAllByRole("table");
    expect(rendered.length).toBe(tables.length);
    tables.forEach((table, index) => {
      const tableText = rendered[index]?.textContent ?? "";
      for (const cell of [table.caption ?? "", ...table.head, ...table.rows.flat()]) expect(tableText, `cell "${cell}" missing`).toContain(cell);
    });
    const bodyText = document.body.textContent ?? "";
    for (const note of AWARDS_DISTRICT_NOTES) expect(bodyText).toContain(note);
  });

  it("renders no hyphen minus, en dash or em dash anywhere in the page text", async () => {
    await renderMethodologyAwards();
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toContain(HYPHEN_MINUS);
    expect(bodyText).not.toContain(EN_DASH);
    expect(bodyText).not.toContain(EM_DASH);
  });
});
