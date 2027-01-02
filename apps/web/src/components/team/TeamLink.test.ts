import { describe, expect, it } from "vitest";
import { teamLabel, teamNickname } from "./TeamLink.js";

describe("teamLabel", () => {
  it("names a team by its number and a second robot by its number and letter, never the raw key", () => {
    expect(teamLabel("frc254")).toBe("254");
    expect(teamLabel("frc971B")).toBe("971B");
    expect(teamLabel("frc5940B")).toBe("5940B");
  });
});

describe("teamNickname", () => {
  it("keeps a published name and calls a nameless second robot what it is", () => {
    expect(teamNickname("frc254", "The Cheesy Poofs")).toBe("The Cheesy Poofs");
    expect(teamNickname("frc971B", "")).toBe("Second robot");
    expect(teamNickname("frc971B", undefined)).toBe("Second robot");
    expect(teamNickname("frc254", undefined)).toBe("");
  });
});
