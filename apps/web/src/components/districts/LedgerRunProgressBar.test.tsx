/**
 * The Locks run progress bar: every progress
 * value it can draw and the exact plain class strings (the project rule that no
 * class here passes through `cn()` or sits beside a Tailwind colour utility,
 * made executable).
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LedgerRunProgressBar } from "./LedgerParts.js";
import type { LedgerRunProgress } from "./ledgerRunProgress.js";

function renderCard(progress: LedgerRunProgress | undefined) {
  render(<>{progress !== undefined && <LedgerRunProgressBar progress={progress} />}</>);
}

describe("LedgerRunProgressBar", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders no progressbar when progress is undefined", () => {
    renderCard(undefined);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByTestId("district-ledger-run-progress")).toBeNull();
  });

  it("draws a determinate bar with its range, spoken value and fill width", () => {
    renderCard({ kind: "determinate", completed: 1, total: 4 });
    const bar = screen.getByRole("progressbar", { name: "Simulation progress" });
    expect(screen.getByTestId("district-ledger-run-progress")).toBe(bar);
    expect(bar.getAttribute("data-progress")).toBe("determinate");
    expect(bar.className).toBe("locks-progress");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("4");
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuetext")).toBe("1 of 4 events simulated");
    expect(bar.hasAttribute("aria-busy")).toBe(false);
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.className).toBe("locks-progress-fill");
    expect(fill.style.width).toBe("25%");
  });

  it("draws an empty determinate bar with the singular spoken value for one event", () => {
    renderCard({ kind: "determinate", completed: 0, total: 1 });
    const bar = screen.getByRole("progressbar", { name: "Simulation progress" });
    expect(bar.getAttribute("aria-valuetext")).toBe("0 of 1 event simulated");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("0%");
  });

  it("draws an indeterminate bar that is busy and carries no value", () => {
    renderCard({ kind: "indeterminate" });
    const bar = screen.getByRole("progressbar", { name: "Simulation progress" });
    expect(bar.getAttribute("data-progress")).toBe("indeterminate");
    expect(bar.getAttribute("aria-busy")).toBe("true");
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.hasAttribute("aria-valuemin")).toBe(false);
    expect(bar.hasAttribute("aria-valuemax")).toBe(false);
    expect(bar.hasAttribute("aria-valuetext")).toBe(false);
    expect(bar.className).toBe("locks-progress locks-progress--indeterminate");
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.className).toBe("locks-progress-fill");
    expect(fill.hasAttribute("style")).toBe(false);
  });
});
