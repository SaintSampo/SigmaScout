import { describe, expect, it } from "vitest";
import { buildSearchIndex, searchIndexKey, SearchIndexSchema } from "./searchIndex.js";

describe("the team search index", () => {
  it("lists real teams by number, and leaves out demo robots and second robots", () => {
    const index = buildSearchIndex({
      season: 2026,
      generation: "g",
      computedAt: "2026-04-01T00:00:00.000Z",
      teams: [
        { teamKey: "frc2056", teamNumber: 2056, nickname: "OP Robotics" },
        { teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs" },
        { teamKey: "frc5199B", teamNumber: 5199, nickname: "" },
        { teamKey: "frc0", teamNumber: 0, nickname: "" },
      ],
    });
    expect(index.teams).toEqual([
      [254, "The Cheesy Poofs"],
      [2056, "OP Robotics"],
    ]);
    expect(SearchIndexSchema.parse(JSON.parse(JSON.stringify(index)))).toEqual(index);
    expect(searchIndexKey(2026)).toBe("v1/search/2026.json");
  });
});
