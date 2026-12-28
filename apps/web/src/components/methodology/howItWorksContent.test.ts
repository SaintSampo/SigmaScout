import { describe, expect, it } from "vitest";
import * as content from "./howItWorksContent.js";
import { HOW_EXAMPLE, HOW_RED_WEIGHTED, HOW_RED_WEIGHTED_SUM, HOW_STEPS } from "./howItWorksContent.js";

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

  it("shows weighted ratings that stay within two points of the prediction the page quotes", () => {
    // The page says the three add to about 178 and the site said 177. A
    // change to the rank weights moves the first number: read the example again.
    expect(Math.round(HOW_RED_WEIGHTED_SUM)).toBe(178);
    expect(HOW_RED_WEIGHTED.map((robot) => Math.round(robot.counted))).toEqual([123, 33, 23]);
    expect(Math.round(HOW_EXAMPLE.red.predicted)).toBe(177);
    expect(HOW_STEPS.score.note).toContain("177");
  });

  it("quotes the win chance the example carries, and both real scores sit inside their bars as the page says", () => {
    expect(HOW_STEPS.call.body).toContain(`${Math.round(HOW_EXAMPLE.redWinChance * 100)}%`);
    for (const side of [HOW_EXAMPLE.red, HOW_EXAMPLE.blue]) {
      expect(Math.abs(side.actual - side.predicted)).toBeLessThan(side.bandSd);
    }
  });

  it("carries no hyphen or dash in any copy", () => {
    for (const text of strings(content).filter((value) => value !== HOW_EXAMPLE.matchKey)) {
      expect(text).not.toMatch(/[-–—]/);
    }
  });
});
