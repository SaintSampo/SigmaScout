import { describe, expect, it } from "vitest";
import { LAYOUT_PAGE_SIZE, countTeams, cutoffZoneOf, layoutTeams, moreWords, teamGroupOf, type LayoutItem, type PlacedTeam, type TeamGroup } from "./LocksChrome.js";
import type { LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";

const NONE = { locked: 0, open: 0, out: 0 };

function team(teamKey: string, group: TeamGroup, median: number, position = 0): PlacedTeam {
  return { teamKey, group, median, position };
}

/** `count` teams of one group, medians falling by one from `top`. */
function teams(prefix: string, group: TeamGroup, count: number, top: number): PlacedTeam[] {
  return Array.from({ length: count }, (_unused, index) => team(`${prefix}${String(index)}`, group, top - index, index));
}

/** The layout as short words: a team's key, `zone`, or `more:<group>:<left>`. A team inside the zone carries a star. */
function shape(items: readonly LayoutItem<PlacedTeam>[]): string[] {
  return items.map((item) => (item.kind === "team" ? `${item.team.teamKey}${item.inZone ? "*" : ""}` : item.kind === "zone" ? "zone" : `more:${item.group}:${String(item.left)}`));
}

describe("teamGroupOf", () => {
  it("sorts every status into locked, open or out, and a team with no call yet is still open", () => {
    expect(teamGroupOf("locked")).toBe("locked");
    expect(teamGroupOf("prequalified")).toBe("locked");
    expect(teamGroupOf("lockedOut")).toBe("out");
    expect(teamGroupOf("declined")).toBe("out");
    expect(teamGroupOf("inRange")).toBe("open");
    expect(teamGroupOf("outOfRange")).toBe("open");
    expect(teamGroupOf(undefined)).toBe("open");
  });
});

describe("cutoffZoneOf", () => {
  const view = (cutoff: LedgerCutoffView["cutoff"], likely?: { p10: number; p90: number }): LedgerCutoffView => ({ cutoff, likely, districtOnly: false }) as LedgerCutoffView;

  it("is the likely range of a predicted line, or the one figure where there is no range", () => {
    expect(cutoffZoneOf(view({ kind: "predicted", points: 56.4 } as LedgerCutoffView["cutoff"], { p10: 53.6, p90: 59.2 }))).toEqual({ low: 54, high: 59 });
    expect(cutoffZoneOf(view({ kind: "predicted", points: 56.4 } as LedgerCutoffView["cutoff"]))).toEqual({ low: 56, high: 56 });
  });

  it("draws no zone for a line that is not a prediction", () => {
    expect(cutoffZoneOf(view({ kind: "pending" } as LedgerCutoffView["cutoff"]))).toBeUndefined();
  });
});

describe("layoutTeams", () => {
  it("lists locked teams first, then open teams from the highest likely total down, then the teams that are out", () => {
    const items = layoutTeams([team("out", "out", 5), team("low", "open", 40), team("lock", "locked", 90), team("high", "open", 70)], undefined, "all", NONE);
    expect(shape(items)).toEqual(["lock", "high", "low", "out"]);
  });

  it("marks the zone before the first open team at or under its top, and stars the teams inside it", () => {
    const open = [team("a", "open", 70), team("b", "open", 58), team("c", "open", 55), team("d", "open", 40)];
    expect(shape(layoutTeams(open, { low: 54, high: 59 }, "all", NONE))).toEqual(["a", "zone", "b*", "c*", "d"]);
  });

  it("still draws the zone where no team sits inside it: between the teams above and below, or after the last team above", () => {
    const open = [team("a", "open", 70), team("d", "open", 40)];
    expect(shape(layoutTeams(open, { low: 54, high: 59 }, "all", NONE))).toEqual(["a", "zone", "d"]);
    expect(shape(layoutTeams([team("a", "open", 70)], { low: 54, high: 59 }, "all", NONE))).toEqual(["a", "zone"]);
  });

  it("shows a small group whole", () => {
    const items = layoutTeams([...teams("l", "locked", 12, 200), ...teams("x", "out", 12, 20)], undefined, "all", NONE);
    expect(items.filter((item) => item.kind === "more")).toEqual([]);
    expect(items).toHaveLength(24);
  });

  it("folds a long group: ten locked teams, the open teams down to five past the zone, and no team that is out", () => {
    const all = [...teams("l", "locked", 20, 200), ...teams("o", "open", 40, 100), ...teams("x", "out", 30, 20)];
    // Open medians run 100 down to 61, so a zone of 88 to 90 holds o10, o11 and o12.
    const items = layoutTeams(all, { low: 88, high: 90 }, "all", NONE);
    const words = shape(items);
    expect(words.filter((word) => word.startsWith("l"))).toHaveLength(10);
    expect(words).toContain("more:locked:10");
    expect(words.filter((word) => word.endsWith("*"))).toEqual(["o10*", "o11*", "o12*"]);
    expect(words.indexOf("zone")).toBe(words.indexOf("o10*") - 1);
    // Five more open teams after the zone, then the rest fold.
    expect(words).toContain("o17");
    expect(words).not.toContain("o18");
    expect(words).toContain("more:open:22");
    expect(words.filter((word) => word.startsWith("x"))).toEqual([]);
    expect(words).toContain("more:out:30");
  });

  it("adds a page of rows to one group each time it is asked for more", () => {
    const all = teams("x", "out", 120, 200);
    const more = (extra: number) => layoutTeams(all, undefined, "all", { ...NONE, out: extra }).find((item) => item.kind === "more");
    expect(more(0)).toEqual({ kind: "more", group: "out", left: 120, next: LAYOUT_PAGE_SIZE });
    expect(more(LAYOUT_PAGE_SIZE)).toEqual({ kind: "more", group: "out", left: 70, next: LAYOUT_PAGE_SIZE });
    expect(more(2 * LAYOUT_PAGE_SIZE)).toEqual({ kind: "more", group: "out", left: 20, next: 20 });
    expect(more(3 * LAYOUT_PAGE_SIZE)).toBeUndefined();
  });

  it("shows only the chosen group under a filter, a page at a time", () => {
    const all = [...teams("l", "locked", 20, 200), ...teams("o", "open", 5, 100), ...teams("x", "out", 60, 20)];
    expect(shape(layoutTeams(all, undefined, "locked", NONE))).toHaveLength(20);
    const out = shape(layoutTeams(all, undefined, "out", NONE));
    expect(out.filter((word) => word.startsWith("x"))).toHaveLength(LAYOUT_PAGE_SIZE);
    expect(out.at(-1)).toBe("more:out:10");
    expect(out.some((word) => word.startsWith("l") || word.startsWith("o"))).toBe(false);
  });
});

describe("the counts and the show more words", () => {
  it("counts each group", () => {
    expect(countTeams([{ group: "locked" }, { group: "open" }, { group: "open" }])).toEqual({ locked: 1, open: 2, out: 0 });
  });

  it("says how many rows the next click shows and how many are left", () => {
    expect(moreWords("out", 120, 50)).toBe("Show the next 50 teams that are out · 120 not shown");
    expect(moreWords("locked", 4, 4)).toBe("Show the other 4 locked teams");
    expect(moreWords("open", 22, 22)).toBe("Show the other 22 teams still open");
  });
});
