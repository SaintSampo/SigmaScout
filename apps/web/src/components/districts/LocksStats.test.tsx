import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LocksKey, LocksStats } from "./LocksChrome.js";
import type { LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";

const FINAL: LedgerCutoffView = { cutoff: { kind: "final", points: 64, boundary: { above: 64, below: 64 } }, likely: undefined, districtOnly: false };
const COUNTS = { locked: 161, open: 0, out: 370 };

afterEach(cleanup);

describe("LocksStats", () => {
  it("prints Locked over the places while the count fits them", () => {
    render(<LocksStats counts={{ locked: 20, open: 447, out: 64 }} lockedOnPoints={20} prequalified={0} capacity={160} cutoff={FINAL} />);
    expect(screen.getByTestId("locks-stats").textContent).toContain("20 of 160 places");
  });

  it("never prints more teams than places as one fraction: a field bigger than the published places names both numbers apart", () => {
    render(<LocksStats counts={COUNTS} lockedOnPoints={161} prequalified={0} capacity={160} cutoff={FINAL} />);
    const text = screen.getByTestId("locks-stats").textContent ?? "";
    expect(screen.getByTestId("locks-count-locked").textContent).toBe("161");
    expect(text).not.toContain("of 160 places");
    expect(text).toContain("161 teams");
    expect(text).toContain("160 places were published");
  });

  it("puts the three counts on one line on a phone, with the same rule for a field bigger than its places", () => {
    render(<LocksStats counts={{ locked: 20, open: 447, out: 64 }} lockedOnPoints={20} prequalified={2} capacity={160} cutoff={FINAL} isMobile />);
    expect(screen.getByTestId("locks-stats").querySelector("p")?.textContent).toBe("20 locked of 160 places447 still open64 outplus 2 prequalified by FIRST");
    cleanup();

    render(<LocksStats counts={COUNTS} lockedOnPoints={161} prequalified={0} capacity={160} cutoff={FINAL} isMobile />);
    expect(screen.getByTestId("locks-stats").querySelector("p")?.textContent).toBe("161 locked0 still open370 out160 places were published");
  });
});

describe("LocksKey", () => {
  it("explains the blue number on a phone too, in the words for a tap", () => {
    render(<LocksKey isMobile />);
    const text = screen.getByTestId("locks-key").textContent ?? "";
    expect(text).toContain("A blue number is our guess: the range 8 of 10 runs land in.");
    expect(text).toContain("Tap a team to see how it could turn out.");
    expect(text).not.toContain("Click");
  });
});
