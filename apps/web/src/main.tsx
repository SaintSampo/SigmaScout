import "@fontsource-variable/inter";
import "./styles/theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen.js";
import { queryClient } from "./lib/query-client.js";
import { algorithmsManifestQueryOptions } from "./lib/api/manifests.js";

const router = createRouter({ routeTree });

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
