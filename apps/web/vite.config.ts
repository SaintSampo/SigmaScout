import { fileURLToPath } from "node:url";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Must match the fallback in `src/lib/artifactOrigin.ts`. That module reads `import.meta.env`,
 * which does not exist in this Node context, so it cannot be imported.
 */
const DEFAULT_ARTIFACT_ORIGIN = "https://data.sigmascout.org";

/** Must match `ALGORITHMS_MANIFEST_KEY` in `manifests.ts`. */
const ALGORITHMS_MANIFEST_KEY = "v1/manifest/algorithms.json";

/**
 * Adds `preconnect` and `preload` hints for the algorithms manifest, so it loads before the JS
 * parses. The empty `crossorigin` matches a default `fetch()`, so the response is reused.
 */
function manifestPreloadPlugin(artifactOrigin: string): Plugin {
  return {
    name: "sigmascout-manifest-preload",
    transformIndexHtml() {
      return [
        {
          tag: "link",
          attrs: { rel: "preconnect", href: artifactOrigin, crossorigin: "" },
          injectTo: "head-prepend",
        },
        {
          tag: "link",
          attrs: { rel: "preload", as: "fetch", href: `${artifactOrigin}/${ALGORITHMS_MANIFEST_KEY}`, crossorigin: "" },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

export default defineConfig(({ mode }) => {
  const artifactOrigin = loadEnv(mode, process.cwd(), "VITE_").VITE_ARTIFACT_ORIGIN ?? DEFAULT_ARTIFACT_ORIGIN;

  /**
   * Proxies `/v1` for local pages: the R2 CORS policy does not allow `localhost`, and a direct
   * request fails and renders an empty page. The target must be the real origin, never
   * `artifactOrigin`: the e2e build sets that to the preview server itself, which would loop.
   * Cloudflare Pages never reads this.
   */
  const localArtifactProxy = {
    "/v1": {
      target: DEFAULT_ARTIFACT_ORIGIN,
      changeOrigin: true,
    },
  };

  return {
    plugins: [
      tanstackRouter({
        target: "react",
        routesDirectory: "src/routes",
        generatedRouteTree: "src/routeTree.gen.ts",
        routeFileIgnorePattern: "\\.test\\.tsx?$",
        // Each page's component loads when the page is opened, not with the first script.
        autoCodeSplitting: true,
      }),
      react(),
      tailwindcss(),
      manifestPreloadPlugin(artifactOrigin),
    ],
    resolve: {
      // Keep the root workspace's copies of these out of the bundle as second instances.
      dedupe: ["zod", "react", "react-dom"],
      alias: {
        // "@/*" is what shadcn requires. Mirrors tsconfig.json.
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      proxy: localArtifactProxy,
    },
    preview: {
      // Set here, not with `--port`: pnpm can forward a literal `--`. Must equal
      // `webServer.url` in `playwright.config.ts`.
      port: 4173,
      strictPort: true,
      proxy: localArtifactProxy,
    },
  };
});
