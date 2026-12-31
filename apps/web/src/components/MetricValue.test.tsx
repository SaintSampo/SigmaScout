import { afterEach, describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MetricValue } from "./MetricValue.js";

// The metric display primitive. It has no per-cell plus-minus prop, so every
// case below renders the value alone.

describe("MetricValue", () => {
  it("renders the value inside its own type-role element, within the outer numeric cell", () => {
    const { container } = render(<MetricValue metric={{ value: 88.2 }} />);

    expect(container.textContent).toBe("88.20");
    const valueEl = container.querySelector(".text-role-body");
    expect(valueEl?.textContent).toBe("88.20");
  });

  it("renders exactly '88.20' with no suffix and no separator", () => {
    const { container } = render(<MetricValue metric={{ value: 88.2 }} />);

    expect(container.textContent).toBe("88.20");
    expect(container.textContent?.includes("±")).toBe(false);
  });

  it("renders an empty span with the numeric-cell classes and no text when metric is undefined", () => {
    const { container } = render(<MetricValue metric={undefined} />);

    const outer = container.firstElementChild;
    expect(outer).not.toBeNull();
    expect(outer?.className).toMatch(/numeric-cell/);
    expect(outer?.className).toMatch(/whitespace-nowrap/);
    expect(container.textContent).toBe("");
    expect(container.textContent?.includes("—")).toBe(false);
  });

  it("renders '0.00' (not a blank cell) for a real zero value", () => {
    const { container } = render(<MetricValue metric={{ value: 0 }} />);

    expect(container.textContent).toBe("0.00");
  });

  it("restores the dropped trailing digit via toFixed(2) formatting, not re-rounding", () => {
    const { container } = render(<MetricValue metric={{ value: 88.239 }} />);

    expect(container.textContent).toBe("88.24");
  });

  it("renders a negative value with its sign and two decimals: '-3.50'", () => {
    const { container } = render(<MetricValue metric={{ value: -3.5 }} />);

    expect(container.textContent).toBe("-3.50");
  });

  it("wraps the value in one non-wrapping element", () => {
    const { container } = render(<MetricValue metric={{ value: 88.2 }} />);

    const outer = container.firstElementChild;
    expect(outer).not.toBeNull();
    expect(outer?.className).toMatch(/whitespace-nowrap/);
  });

  it("renders no plus-minus superscript element at all", () => {
    const { container } = render(<MetricValue metric={{ value: 88.2, spread: 3.1 }} tier="epic" />);

    expect(container.textContent).not.toContain("±");
  });

  // The tier prop is presentation-only — it may
  // never change a digit, only wrap the SAME output in `.metric-tier`.
  describe("tier prop", () => {
    it("wraps the value in the epic modifier class when tier='epic'", () => {
      const { container } = render(<MetricValue metric={{ value: 76.23 }} tier="epic" />);

      const outer = container.firstElementChild;
      expect(outer?.className).toMatch(/metric-tier\b/);
      expect(outer?.className).toMatch(/metric-tier--epic/);
    });

    // Sketch 008 winner C: Common now draws the hairline
    // outline ring, so it carries BOTH the base `.metric-tier` class and
    // the `.metric-tier--common` modifier — it no longer matches the
    // undefined-tier case (see the untiered test below for that contract).
    it("wraps the value in the common modifier class when tier='common' (sketch 008 winner C)", () => {
      const { container } = render(<MetricValue metric={{ value: 76.23 }} tier="common" />);

      const outer = container.firstElementChild;
      expect(outer?.className).toMatch(/metric-tier\b/);
      expect(outer?.className).toMatch(/metric-tier--common/);
    });

    it("renders byte-identical numeric text at tier='common' to the same metric rendered untiered (the ring is presentation-only)", () => {
      const untiered = render(<MetricValue metric={{ value: 88.2 }} />);
      const common = render(<MetricValue metric={{ value: 88.2 }} tier="common" />);

      expect(common.container.textContent).toBe(untiered.container.textContent);
      expect(common.container.textContent).toBe("88.20");
    });

    it("renders byte-identical numeric text whether tiered or untiered", () => {
      const untiered = render(<MetricValue metric={{ value: 88.2 }} />);
      const tiered = render(<MetricValue metric={{ value: 88.2 }} tier="legendary" />);

      expect(tiered.container.textContent).toBe(untiered.container.textContent);
      expect(tiered.container.textContent).toBe("88.20");
    });

    it("renders no metric-tier class when tier is undefined (the default, unchanged behaviour)", () => {
      const { container } = render(<MetricValue metric={{ value: 88.2 }} />);

      const outer = container.firstElementChild;
      expect(outer?.className).not.toMatch(/metric-tier/);
      expect(container.textContent).toBe("88.20");
      expect(container.textContent?.includes("±")).toBe(false);
    });
  });

  describe("tier wrapper with no plus-minus", () => {
    it("renders the tier box around the bare value", () => {
      const { container } = render(<MetricValue metric={{ value: 76.23 }} tier="epic" />);

      const outer = container.firstElementChild;
      expect(outer?.className).toMatch(/metric-tier\b/);
      expect(outer?.className).toMatch(/metric-tier--epic/);
      expect(container.textContent).toBe("76.23");
    });

    it("renders the bare value, keeping the numeric-cell box, when untiered", () => {
      const { container } = render(<MetricValue metric={{ value: 88.2 }} />);

      expect(container.textContent).toBe("88.20");
      expect(container.textContent?.includes("±")).toBe(false);
      const outer = container.firstElementChild;
      expect(outer?.className).toMatch(/numeric-cell/);
    });
  });
});

describe("MetricValue — spread must never reach the screen (developer rule)", () => {
  it("renders NO ± for a metric carrying the algorithm's spread", () => {
    const { container } = render(<MetricValue metric={{ value: 183.9, spread: 36.32 }} />);
    expect(container.textContent).toBe("183.90");
    expect(container.textContent).not.toContain("±");
    expect(container.textContent).not.toContain("36.32");
  });
});
