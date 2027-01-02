/** Route coverage for the three short pages: Reading the site, What is OPR? and What is EPA?. The real exported routes are under test. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider, type AnyRoute } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import { EPA_CONTENT, EPA_PAGE_TITLE, OPR_CONTENT, OPR_PAGE_TITLE } from "../components/methodology/ratingFactsContent.js";
import { READING_CARDS, READING_PAGE_TITLE } from "../components/methodology/readingContent.js";
import { Route as EpaRoute } from "./methodology.epa.js";
import { Route as OprRoute } from "./methodology.opr.js";
import { Route as ReadingRoute } from "./methodology.reading.js";

async function renderRoute(route: AnyRoute, path: string) {
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const child = route.update({ id: path, path, getParentRoute: () => rootRoute } as never);
  const router = createRouter({ routeTree: rootRoute.addChildren([child]), history: createMemoryHistory({ initialEntries: [path] }) });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.status).toBe("idle"));
}

afterEach(cleanup);

describe("/methodology/reading", () => {
  it("renders every card under its id, with its title and sentences", async () => {
    await renderRoute(ReadingRoute, "/methodology/reading");
    expect(screen.getByRole("heading", { level: 1, name: READING_PAGE_TITLE })).toBeDefined();
    for (const card of READING_CARDS) {
      const section = document.getElementById(card.id);
      expect(section, `no element with id "${card.id}"`).not.toBeNull();
      expect(screen.getByRole("heading", { level: 2, name: card.title })).toBeDefined();
      for (const sentence of card.sentences) expect(section?.textContent ?? "").toContain(sentence);
    }
  });

  it("draws the tier pills and the Locks chips with the site's own classes", async () => {
    await renderRoute(ReadingRoute, "/methodology/reading");
    for (const tier of ["legendary", "epic", "rare", "common"]) expect(document.querySelector(`#tiers .metric-tier--${tier}`)).not.toBeNull();
    for (const chip of ["locked", "inRange", "outOfRange", "lockedOut"]) expect(document.querySelector(`#locks-status .chip[data-lock-status="${chip}"]`)).not.toBeNull();
  });
});

describe.each([
  ["/methodology/opr", OprRoute, OPR_PAGE_TITLE, OPR_CONTENT],
  ["/methodology/epa", EpaRoute, EPA_PAGE_TITLE, EPA_CONTENT],
] as const)("%s", (path, route, title, content) => {
  it("renders the title, the lead, every fact and a link to the accuracy page", async () => {
    await renderRoute(route as unknown as AnyRoute, path);
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeDefined();
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).toContain(content.lead);
    for (const row of content.facts) expect(bodyText).toContain(row.label + row.fact);
    for (const link of content.links) expect((screen.getByRole("link", { name: link.label }).getAttribute("href") ?? "").split("?")[0]).toBe(link.to);
  });
});
