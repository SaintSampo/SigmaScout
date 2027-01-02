import "@fontsource-variable/inter";
import "./styles/theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen.js";
import { queryClient } from "./lib/query-client.js";
import { algorithmsManifestQueryOptions } from "./lib/api/manifests.js";

// Pages load their code on demand. `intent` starts that load when a link is hovered or touched.
const router = createRouter({ routeTree, defaultPreload: "intent" });

// After a deploy the old page chunks are gone, so a tab opened before it cannot load the next
// page. Reload once to pick up the new build. The stamp stops a loop if the reload does not help.
window.addEventListener("vite:preloadError", (event) => {
  const RELOADED_AT = "sigmascout:chunk-reload";
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

// Start the manifest fetch before the first render. Same query key as
// `useAlgorithmVersion`, so they share one request.
void queryClient.prefetchQuery(algorithmsManifestQueryOptions());

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("main.tsx: no #root element found in index.html");
}

// `createRoot` replaces the static shell in `index.html`. Do not switch to
// `hydrateRoot`: the shell only approximates the real markup.
createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
);
