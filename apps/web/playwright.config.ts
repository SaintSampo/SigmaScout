import { defineConfig, devices } from "@playwright/test";

/** `webServer.url`, `preview.port` in `vite.config.ts`, the local `baseURL`s and `VITE_ARTIFACT_ORIGIN` must all match. */
const LOCAL_URL = "http://localhost:4173";

/**
 * Two origins.
 *
 * Deployed (`https://sigmascout.org`): `desktop`, `iphone-17`, `pixel-10` and
 * `phone-390`. Run these after a deploy.
 *
 * Local (`localhost:4173`): the `local-*` projects, for a fresh build. The data
 * bucket's CORS policy blocks `localhost`, so the preview server proxies `/v1`.
 *
 * Any run builds and starts the local preview. `reuseExistingServer` reuses a
 * running one as is: stop it after changing app source, or you test a stale build.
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
