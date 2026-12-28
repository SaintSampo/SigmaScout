import { defineConfig, devices } from "@playwright/test";

/**
 * The local page origin. `webServer.url` below, `vite.config.ts`'s
 * `preview.port`, each local project's `baseURL` and the
 * `VITE_ARTIFACT_ORIGIN` baked into the build must all be this one value.
 */
const LOCAL_URL = "http://localhost:4173";

/**
 * Two origins.
 *
 * DEPLOYED (`https://sigmascout.org`): `desktop`, `iphone-17`, `pixel-10`
 * and `phone-390`. These prove what shipped, so run them after a deploy.
 * `deep-link.spec.ts` needs the production router and SPA fallback, and
 * `event-live-artifact.spec.ts` reads real published bytes.
 *
 * LOCAL (`http://localhost:4173`): `local-desktop` and `local-phone-390`,
 * for a page the developer just built. The data bucket's CORS policy does not
 * allow `localhost`, so the local build asks the preview server itself for
 * `/v1` and `vite.config.ts`'s preview proxy forwards it to the bucket.
 *
 * `webServer` has no per-project form, so any run builds and starts the local
 * preview. `reuseExistingServer` reuses a running one AS IS: after changing
 * app source, stop that server first or the run tests a stale build.
 *
 * Which spec runs where:
 *  - `no-page-pan`: every page, at phone and desktop widths.
 *  - `phone-layout`: the lists and cards a phone gets in place of tables,
 *    the bottom bar and the event tab strip. Phone projects only; its last
 *    block sets a tablet width itself.
 *  - `districts-ledger`: on `desktop`, and on `phone-390` for its own
 *    390px test.
 *  - `simulation-tab`, `simulation-run` and `compare-narrow-legibility` are
 *    local only: they read real artifact bytes through the local proxy.
 *
 * The phone projects run Chromium: `e2e/support/touchDrag.ts` drives touch
 * through a CDP session, which only Chromium has.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  timeout: 30_000,
  use: {
    baseURL: "https://sigmascout.org",
  },
  webServer: {
    command: "pnpm build && pnpm preview",
    url: LOCAL_URL,
    reuseExistingServer: true,
    timeout: 180_000,
    env: {
      VITE_ARTIFACT_ORIGIN: LOCAL_URL,
    },
  },
  projects: [
    {
      name: "desktop",
      testMatch:
        /deep-link\.spec\.ts|team-page\.spec\.ts|static-shell\.spec\.ts|event-page\.spec\.ts|event-live-artifact\.spec\.ts|zebra-stripe-full-row\.spec\.ts|search-results-overflow\.spec\.ts|metric-history-axis-legibility\.spec\.ts|districts-ledger\.spec\.ts/,
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "iphone-17",
      testMatch: /no-page-pan\.spec\.ts|phone-layout\.spec\.ts/,
      use: { ...devices["iPhone 17"], browserName: "chromium" },
    },
    {
      // 412px wide, against the iPhone's 402px.
      name: "pixel-10",
      testMatch: /no-page-pan\.spec\.ts|phone-layout\.spec\.ts|tab-strip-trigger-sizing\.spec\.ts/,
      use: { ...devices["Pixel 10"] },
    },
    {
      // The iPhone descriptor pinned to 390px, the width the specs name.
      name: "phone-390",
      testMatch: /phone-layout\.spec\.ts|tab-strip-trigger-sizing\.spec\.ts|districts-ledger\.spec\.ts/,
      use: { ...devices["iPhone 17"], browserName: "chromium", viewport: { width: 390, height: 844 } },
    },
    {
      name: "local-desktop",
      testMatch: /no-page-pan\.spec\.ts|zebra-stripe-full-row\.spec\.ts|search-results-overflow\.spec\.ts|metric-history-axis-legibility\.spec\.ts|simulation-run\.spec\.ts/,
      use: { viewport: { width: 1440, height: 900 }, baseURL: LOCAL_URL },
    },
    {
      name: "local-phone-390",
      testMatch: /no-page-pan\.spec\.ts|phone-layout\.spec\.ts|tab-strip-trigger-sizing\.spec\.ts|simulation-tab\.spec\.ts|compare-narrow-legibility\.spec\.ts/,
      use: { ...devices["iPhone 17"], browserName: "chromium", viewport: { width: 390, height: 844 }, baseURL: LOCAL_URL },
    },
  ],
});
