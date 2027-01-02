import { describe, expect, it } from "vitest";
import * as content from "./howItWorksContent.js";
import { HOW_EXAMPLE, HOW_RED_ROWS, HOW_RED_SEASON_SHIFT, HOW_RED_TOTAL, HOW_RED_WEIGHTED_SUM, HOW_RINGS_NOTE, HOW_STEPS } from "./howItWorksContent.js";

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

describe("the How it works example", () => {
  it("lists the red robots strongest first, the order the weights are handed out in", () => {
    const ratings = HOW_EXAMPLE.redRobots.map((robot) => robot.rating);
    expect([...ratings].sort((a, b) => b - a)).toEqual(ratings);
  });

  it("prints a step 2 table whose rows add up to the prediction the site showed", () => {
    const rows = HOW_RED_ROWS.map((robot) => robot.shown);
    expect(rows.reduce((sum, value) => sum + value, 0) + HOW_RED_SEASON_SHIFT).toBe(HOW_RED_TOTAL);
    expect(HOW_RED_TOTAL).toBe(Math.round(HOW_EXAMPLE.red.predicted));
    // The season shift is a small correction. A large one means the ratings and the prediction are from different model versions: run the refresh script.
    expect(Math.abs(HOW_RED_SEASON_SHIFT)).toBeLessThanOrEqual(4);
    expect(Math.abs(HOW_RED_WEIGHTED_SUM - HOW_EXAMPLE.red.predicted)).toBeLessThan(4);
  });

  it("quotes the win chance the example carries, and says truthfully which rings landed inside their bars", () => {
    expect(HOW_STEPS.call.body).toContain(`${Math.round(HOW_EXAMPLE.redWinChance * 100)}%`);
    const inside = (side: { predicted: number; bandSd: number; actual: number }) => Math.abs(side.actual - side.predicted) <= side.bandSd;
    expect(inside(HOW_EXAMPLE.red)).toBe(true);
    expect(inside(HOW_EXAMPLE.blue)).toBe(false);
    expect(HOW_RINGS_NOTE).toBe("Red's ring sits inside its bar. Blue's landed just outside. About 3 in 10 do.");
    expect(HOW_STEPS.call.note).toBe(HOW_RINGS_NOTE);
  });

  it("carries no hyphen or dash in any copy", () => {
    for (const text of strings(content).filter((value) => value !== HOW_EXAMPLE.matchKey)) {
      expect(text).not.toMatch(/[-–—]/);
    }
  });
});
