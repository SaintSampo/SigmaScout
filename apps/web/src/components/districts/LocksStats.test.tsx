import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LocksKey, LocksStats, openGroupNote } from "./LocksChrome.js";
import { champTeamListed } from "./ChampLocksLedger.js";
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

describe("openGroupNote", () => {
  const team = (group: "locked" | "open" | "out", projection: number, hasOpenCategory = false) => ({ group, projection, hasOpenCategory });

  it("names a tie on the cutoff once every total is final", () => {
    // Pacific Northwest 2026: 20 locked, one place left, two teams level on 182.
    expect(openGroupNote([team("locked", 230), team("open", 182), team("open", 182), team("out", 90)])).toBe("tied on 182 points, FIRST's tiebreakers decide");
  });

  it("says nothing while any team can still earn points, or when the open teams are not level", () => {
    expect(openGroupNote([team("open", 182), team("open", 182), team("out", 90, true)])).toBeUndefined();
    expect(openGroupNote([team("open", 182), team("open", 181)])).toBeUndefined();
    expect(openGroupNote([team("locked", 230), team("open", 182)])).toBeUndefined();
    expect(openGroupNote([team("locked", 230)])).toBeUndefined();
  });
});

describe("champTeamListed", () => {
  const noDcmpRow = { dcmpRow: { sources: [] } } as unknown as Parameters<typeof champTeamListed>[0];
  const atDcmp = { dcmpRow: { sources: [{}] } } as unknown as Parameters<typeof champTeamListed>[0];

  it("keeps a team that holds a place even with no championship row, so the pill and the card agree", () => {
    // FIRST Michigan 2026: frc2834 is prequalified and did not play the district championship.
    expect(champTeamListed(noDcmpRow, true, "prequalified")).toBe(true);
    expect(champTeamListed(noDcmpRow, true, "locked")).toBe(true);
  });

  it("still drops a team outside the field that holds no place, and hides nobody before the championship", () => {
    expect(champTeamListed(noDcmpRow, true, "lockedOut")).toBe(false);
    expect(champTeamListed(noDcmpRow, true, "outOfRange")).toBe(false);
    expect(champTeamListed(noDcmpRow, false, "lockedOut")).toBe(true);
    expect(champTeamListed(atDcmp, true, "lockedOut")).toBe(true);
  });
});
