import { describe, expect, it } from "vitest";
import { formatRating, formatRatingNumber } from "./formatRating.js";

describe("formatRating", () => {
  it("rounds both numbers to whole points", () => {
    expect(formatRating(400.26, 62.86)).toBe("400 ± 63");
  });

  it("prints the rating alone when there is no Sigma", () => {
    expect(formatRating(33.14)).toBe("33");
  });

  it("never prints a negative zero", () => {
    expect(formatRatingNumber(-0.2)).toBe("0");
  });
});
