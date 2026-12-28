/** Route coverage for `/methodology`, the How it works page. The real exported `Route` is under test. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { RootSearchSchema } from "../lib/searchParams.js";
import { METHODOLOGY_CARDS } from "../components/methodology/methodologyCardData.js";
import { HOW_EXAMPLE, HOW_PAGE_TITLE, HOW_STEPS } from "../components/methodology/howItWorksContent.js";
import { Route as MethodologyIndexRouteImport } from "./methodology.index.js";

async function renderMethodologyIndex() {
  // The accuracy bars are the page's only fetch. It never resolves here: the rest of the page must not wait on it.
  global.fetch = vi.fn(() => new Promise<Response>(() => {}));
  const rootRoute = createRootRoute({ validateSearch: RootSearchSchema });
  const methodologyIndexRoute = MethodologyIndexRouteImport.update({
    id: "/methodology/",
    path: "/methodology/",
    getParentRoute: () => rootRoute,
  } as never);
  const routeTree = rootRoute.addChildren([methodologyIndexRoute]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/methodology/"] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(router.state.status).toBe("idle"));
}

/** Card titles may carry punctuation ("What is SPR?"), so they are escaped before becoming a pattern. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("/methodology hub index", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the page title, the four steps and a link to the example match, without waiting on any fetch", async () => {
    await renderMethodologyIndex();
    expect(screen.getByRole("heading", { level: 1, name: HOW_PAGE_TITLE })).toBeDefined();
    for (const step of Object.values(HOW_STEPS)) expect(screen.getByRole("heading", { level: 2, name: step.heading })).toBeDefined();
    expect(screen.getByRole("link", { name: HOW_EXAMPLE.matchName }).getAttribute("href")).toContain(`/match/${HOW_EXAMPLE.matchKey}`);
  });

  // Iterates the exported constant — never a hand-typed second copy of the
  // titles, per this task's own instruction.
  for (const card of METHODOLOGY_CARDS) {
    it(`renders a "${card.title}" card linking to ${card.to}`, async () => {
      await renderMethodologyIndex();
      const link = screen.getByRole("link", { name: new RegExp(escapeRegExp(card.title)) });
      const href = link.getAttribute("href") ?? "";
      // Compare the pathname only — `preserveSearch` carries the router's
      // default-filled search params (year/algorithm) through, so the
      // rendered href legitimately has a query string appended.
      expect(href.split("?")[0]).toBe(card.to);
    });
  }

  it("renders exactly as many cards as METHODOLOGY_CARDS describes", async () => {
    await renderMethodologyIndex();
    expect(within(screen.getByTestId("methodology-cards")).getAllByRole("link")).toHaveLength(METHODOLOGY_CARDS.length);
  });
});
