import { defineConfig } from "vitest/config";

// `pnpm test:corpus`: the test groups that read the local corpus and the locally published
// district artifacts. `pnpm test` skips those groups (see `scripts/localData.ts`). Slow: the
// joint lock walks alone take about 20 minutes.
export default defineConfig({
  test: {
    include: [
      "scripts/champFieldStagedWalk.test.ts",
      "scripts/champJointMonotone.test.ts",
      "scripts/districtLocksStagedReplay.test.ts",
      "scripts/securedPlayoffCorpus.test.ts",
      "packages/harness/districtPricingState.test.ts",
    ],
    environment: "node",
    env: { REQUIRE_LOCAL_DATA: "1" },
    testTimeout: 30_000,
  },
});
