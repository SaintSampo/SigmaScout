import { describe, expect, it } from "vitest";
import { nightlyPlan } from "./nightly.js";
import { GAME_SEASONS, NEWEST_LISTED_SEASON, ROSTER_ONLY_SEASONS } from "../packages/wire/seasons.js";

describe("nightlyPlan", () => {
  it("a game season ingests every pass the district pages read, then publishes that year's districts last", () => {
    const year = GAME_SEASONS.at(-1)!;
    const plan = nightlyPlan(year);
    expect(plan.kind).toBe("districts");
    if (plan.kind !== "districts") return;
    expect(plan.commands.at(-1)).toBe(`npx tsx --env-file=.env packages/harness/publishDistricts.ts --years ${year}`);
    const ingest = plan.commands.slice(0, -1);
    expect(ingest[0]).toContain(`--year ${year}`);
    for (const flag of ["--rankings-only", "--alliances-only", "--event-teams-only", "--awards-only", "--districts-only", "--awards-all-only"]) {
      expect(ingest.some((command) => command.includes(`${flag} --years ${year}-${year}`)), flag).toBe(true);
    }
    for (const command of plan.commands) expect(command).toContain("--env-file=.env");
  });

  it("a roster-only season refreshes its rosters and never runs the district publish", () => {
    for (const year of ROSTER_ONLY_SEASONS) expect(nightlyPlan(year)).toEqual({ kind: "roster", commands: ["pnpm publish:roster-seasons"] });
  });

  it("does nothing for a year that is not listed, and never plans the full season publish", () => {
    expect(nightlyPlan(NEWEST_LISTED_SEASON + 1).kind).toBe("nothing");
    expect(nightlyPlan(2021).kind).toBe("nothing");
    for (const year of [...GAME_SEASONS, ...ROSTER_ONLY_SEASONS]) {
      const plan = nightlyPlan(year);
      if (plan.kind !== "nothing") for (const command of plan.commands) expect(command).not.toMatch(/publish:seasons|rebaseline|harness\/publish\.ts/);
    }
  });
});
