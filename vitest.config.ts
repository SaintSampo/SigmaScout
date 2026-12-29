import { defineConfig } from "vitest/config";

// A `projects` array, so each half has its own environment: `apps/web` needs a
// DOM and has its own config.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["packages/**/*.test.ts", "scripts/**/*.test.ts", "apps/worker/**/*.test.ts"],
          environment: "node",
          globals: false,
          // Node tests load real seasons and can take 5 to 8 s, so the 5 s default makes
          // the full parallel run fail at random.
          testTimeout: 30_000,
        },
      },
      "./apps/web",
    ],
    passWithNoTests: true,
  },
});
