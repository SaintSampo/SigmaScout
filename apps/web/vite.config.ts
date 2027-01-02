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

/**
 * Preloads the Latin cut of Inter. The stylesheet names six cuts and the browser only learns
 * which one it needs after it has parsed the CSS and laid out text, so the first paint would
 * otherwise show the fallback font and then shift.
 */
function interPreloadPlugin(): Plugin {
  return {
    name: "sigmascout-inter-preload",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const font = Object.keys(ctx.bundle ?? {}).find((name) => /inter-latin-wght-normal-[^/]+\.woff2$/.test(name));
        // No bundle in dev. A build with no such file should fail loudly, not ship without the hint.
        if (font === undefined) {
          if (ctx.bundle !== undefined) throw new Error("interPreloadPlugin: the build has no inter-latin-wght-normal woff2 file");
          return [];
        }
        return [{ tag: "link", attrs: { rel: "preload", as: "font", type: "font/woff2", href: `/${font}`, crossorigin: "" }, injectTo: "head" }];
      },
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
      interPreloadPlugin(),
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
