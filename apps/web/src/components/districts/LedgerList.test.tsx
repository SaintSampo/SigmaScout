import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cutoffZoneOf, LedgerList, likelyTotalWords, listGroupOf, type CutoffZone, type ListGroup, type ListTeam } from "./LedgerList.js";
import type { LedgerCutoffView } from "./predictedCutoff.js";

function team(teamNumber: number, group: ListGroup, median: number, position: number): ListTeam {
  return {
    teamKey: `frc${teamNumber}`,
    teamNumber,
    nickname: `Team ${teamNumber}`,
    position,
    group,
    earned: median,
    median,
    status: <span>{group}</span>,
    grand: { kind: "final", text: String(median) },
    sections: [],
    openCellId: undefined,
  };
}

/** 20 locked, 12 open with medians 80 down to 58 in steps of 2, 3 out. */
function field(): ListTeam[] {
  const locked = Array.from({ length: 20 }, (_, index) => team(100 + index, "locked", 150 - index, index + 1));
  const open = Array.from({ length: 12 }, (_, index) => team(200 + index, "open", 80 - index * 2, 21 + index));
  const out = Array.from({ length: 3 }, (_, index) => team(300 + index, "out", 20 - index, 33 + index));
  // Handed over out of order: the list does its own grouping and sorting.
  return [...out, ...open.reverse(), ...locked];
}

async function renderList(teams: readonly ListTeam[], zone: CutoffZone) {
  const onToggleCell = vi.fn();
  const rootRoute = createRootRoute();
  const index = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <LedgerList teams={teams} season={2026} algorithm="spr" onToggleCell={onToggleCell} zone={zone} /> });
  const router = createRouter({ routeTree: rootRoute.addChildren([index]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  render(<RouterProvider router={router} />);
  await screen.findByTestId("ledger-list");
}

const rowKeys = () => screen.getAllByTestId("ledger-list-row").map((row) => row.getAttribute("data-team"));

describe("LedgerList", () => {
  afterEach(() => cleanup());

  it("shows locked teams first, then the open teams by likely total, and keeps the out teams folded away", async () => {
    await renderList(field(), { low: 66, high: 70 });
    const keys = rowKeys();
    // Ten locked teams before "Show more", in their own order.
    expect(keys.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, index) => `frc${100 + index}`));
    // Then open teams from the highest likely total down.
    expect(keys[10]).toBe("frc200");
    expect(keys.filter((key) => key?.startsWith("frc3"))).toEqual([]);
    expect(screen.getByRole("button", { name: "Show the 3 teams that cannot get in" })).toBeDefined();
  });

  it("marks the cutoff as a zone among the open teams, never as one safe total, and shows a few teams past it", async () => {
    await renderList(field(), { low: 66, high: 70 });
    const zone = screen.getByTestId("ledger-list-zone");
    expect(zone.textContent).toContain("Our guess is 66 to 70 points.");
    expect(zone.textContent).toContain("no point total is safe until a team shows Locked");

    // The banner sits above the first open team at or under the top of the zone (median 70).
    const open = screen.getAllByTestId("ledger-list-row").filter((row) => row.getAttribute("data-group") === "open");
    const firstInZone = open.find((row) => row.getAttribute("data-team") === "frc205")!;
    expect(zone.compareDocumentPosition(firstInZone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(zone.compareDocumentPosition(open.find((row) => row.getAttribute("data-team") === "frc204")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    // Medians 70, 68 and 66 are in the zone, and five more teams show below it.
    expect(open.map((row) => row.getAttribute("data-team"))).toEqual(["frc200", "frc201", "frc202", "frc203", "frc204", "frc205", "frc206", "frc207", "frc208", "frc209", "frc210", "frc211"]);
  });

  it("draws no zone for a cutoff that is final or not known", async () => {
    await renderList(field(), undefined);
    expect(screen.queryByTestId("ledger-list-zone")).toBeNull();
  });

  it("filters to one group, and counts every group on its chip", async () => {
    await renderList(field(), { low: 66, high: 70 });
    // jsdom joins a chip's label and count with no space; a browser reads "All 35".
    const chips = within(screen.getByRole("radiogroup", { name: "Show" }));
    expect(chips.getByRole("radio", { name: /^All ?35$/ })).toBeDefined();
    fireEvent.click(chips.getByRole("radio", { name: /^Out ?3$/ }));
    expect(rowKeys()).toEqual(["frc300", "frc301", "frc302"]);
    fireEvent.click(chips.getByRole("radio", { name: /^Locked ?20$/ }));
    expect(rowKeys()).toHaveLength(20);
  });

  it("opens a team's points on a tap and closes them on a second", async () => {
    await renderList(field(), undefined);
    const row = within(screen.getAllByTestId("ledger-list-row")[0]!).getAllByRole("button")[0]!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Grand total")).toBeDefined();
    fireEvent.click(row);
    expect(screen.queryByText("Grand total")).toBeNull();
  });
});

describe("the list's small rules", () => {
  it("sorts every shown status into one of three groups, and only Locked and Prequalified are locked", () => {
    expect(listGroupOf("locked")).toBe("locked");
    expect(listGroupOf("prequalified")).toBe("locked");
    expect(listGroupOf("lockedOut")).toBe("out");
    expect(listGroupOf("declined")).toBe("out");
    for (const status of ["inRange", "outOfRange", "capacityUnknown", undefined] as const) expect(listGroupOf(status)).toBe("open");
  });

  it("prints a likely total as a range in words, or the one figure where the range has no width", () => {
    expect(likelyTotalWords({ kind: "open", id: "grand", bold: "~64", small: "likely 55 to 74" })).toBe("55 to 74");
    expect(likelyTotalWords({ kind: "open", id: "grand", bold: "~64", small: undefined })).toBe("~64");
    expect(likelyTotalWords({ kind: "final", text: "64" })).toBeUndefined();
  });

  it("draws a zone only for a predicted cutoff", () => {
    const boundary = {} as never;
    const predicted: LedgerCutoffView = { cutoff: { kind: "predicted", points: 64.4, boundary, source: "boundary" }, likely: { p10: 61.2, p90: 67.8 }, districtOnly: false } as LedgerCutoffView;
    expect(cutoffZoneOf(predicted)).toEqual({ low: 61, high: 68 });
    expect(cutoffZoneOf({ ...predicted, likely: undefined } as LedgerCutoffView)).toEqual({ low: 64, high: 64 });
    expect(cutoffZoneOf({ cutoff: { kind: "final", points: 64, boundary }, likely: undefined, districtOnly: false } as LedgerCutoffView)).toBeUndefined();
    expect(cutoffZoneOf({ cutoff: { kind: "pending" }, likely: undefined, districtOnly: false } as LedgerCutoffView)).toBeUndefined();
  });
});
