/**
 * Route level coverage for `/methodology/spr`, the "What is SPR?" page. Builds
 * a small, self contained route tree so the real exported `Route` object is
 * under test.
 */
import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import {
  SPR_LEAD,
  SPR_MATCH_BANDS,
  SPR_PAGE_TITLE,
  SPR_RANGE_LABEL,
  SPR_SECTIONS,
  SPR_WEIGHT_CHART,
} from "../components/methodology/sprContent.js";
import { Route as MethodologySprRouteImport } from "./methodology.spr.js";

async function renderMethodologySpr() {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const methodologySprRoute = MethodologySprRouteImport.update({
    id: "/methodology/spr",
    path: "/methodology/spr",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([methodologySprRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/methodology/spr"] }) });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.status).toBe("idle"));
}

describe("/methodology/spr", () => {
  it("renders an h1 carrying the page title", async () => {
    await renderMethodologySpr();
    expect(screen.getByRole("heading", { level: 1, name: SPR_PAGE_TITLE })).toBeDefined();
  });

  it("renders the lead paragraph", async () => {
    await renderMethodologySpr();
    expect(document.body.textContent ?? "").toContain(SPR_LEAD);
  });

  // Iterates the exported constant — never a hand-typed second copy. The id
  // set itself is pinned by equality in `sprContent.test.ts`.
  it("renders a level 2 heading and every paragraph for every section", async () => {
    await renderMethodologySpr();
    const bodyText = document.body.textContent ?? "";
    for (const section of SPR_SECTIONS) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeDefined();
      for (const [index, paragraph] of section.paragraphs.entries()) {
        expect(bodyText, `section "${section.id}" paragraph ${index} is not rendered`).toContain(paragraph);
      }
    }
  });

  it("draws the three weights as bars, each with its label and number as text", async () => {
    await renderMethodologySpr();
    const chartText = screen.getByTestId("spr-weights").textContent ?? "";
    expect(chartText).toContain(SPR_WEIGHT_CHART.caption);
    expect(SPR_WEIGHT_CHART.bars.length).toBe(3);
    for (const bar of SPR_WEIGHT_CHART.bars) expect(chartText).toContain(`${bar.label}${bar.display}`);
  });

  it("draws the ± example as a band from 52 to 68 with 60 marked", async () => {
    await renderMethodologySpr();
    expect(screen.getByRole("img", { name: SPR_RANGE_LABEL })).toBeDefined();
    expect(screen.getByTestId("spr-range").textContent).toBe("526068");
  });

  it("draws the two alliance bands with no number on them", async () => {
    await renderMethodologySpr();
    expect(screen.getByRole("img", { name: SPR_MATCH_BANDS.label })).toBeDefined();
    expect(screen.getByTestId("spr-match-bands").textContent ?? "").not.toMatch(/\d/);
  });

  it("never states the retired 78.05% figure or the retired display label in rendered text", async () => {
    await renderMethodologySpr();
    const bodyText = document.body.textContent ?? "";
    expect(bodyText, "rendered text states the retired 78.05% figure").not.toContain("78.05");
    expect(bodyText, "rendered text renders the retired display label").not.toContain("BPR");
  });

  it("renders no hyphen minus, en dash or em dash anywhere in the page text", async () => {
    await renderMethodologySpr();
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).not.toContain("-");
    expect(bodyText).not.toContain("–");
    expect(bodyText).not.toContain("—");
  });

  it("carries no link but the way back: the old Sigma page and its link are gone", async () => {
    await renderMethodologySpr();
    expect(screen.queryAllByRole("link").map((link) => link.textContent)).toEqual(["Back to How it works"]);
  });
});
