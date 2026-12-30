/**
 * The shipped-token guard this plan's own outline named as an obligation
 * that must not be hand-waved (08-10-PLAN.md Task 1). Two independent
 * measurements, run live during planning against these exact shipped
 * `theme.css` values with the dataviz skill's `validate_palette.js
 * --pairs all` (light mode, both `--surface #F8FAFC` and `#F1F5F9`):
 *
 *  - The trio ALONE (`--compare-algo-opr` #EA580C, `-epa` #7C3AED, `-spr`
 *    #0D9488) passes every check on both surfaces: worst all-pairs ΔE 13.8
 *    protan / 13.6 tritan / 28.8 normal vision.
 *  - The trio PLUS the three `--tier-*-fg` tokens (`--tier-rare-fg` #0369A1,
 *    `--tier-epic-fg` #7E22CE, `--tier-legendary-fg` #B45309) FAILS: the pair
 *    `--compare-algo-epa` #7C3AED / `--tier-epic-fg` #7E22CE measures ΔE 5.4
 *    deutan / 6.9 tritan / 6.0 normal vision — indistinguishable for every
 *    reader, not only colour-blind ones.
 *
 * Neither value may move to resolve that collision (sketch 006 locks the
 * trio; `colour-and-tiers.md` locks the tier palette with its own "do not
 * fix this" warning; 08-CONTEXT.md forbids any `--tier-*` VALUE change this
 * phase outright). The disposition is SEPARATION: the Compare page renders
 * no tier box and no metric-tier concept at all, so the six are never asked
 * to be told apart in practice — but that must be an ENFORCED fact, not a
 * remembered one, which is this file's whole job.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PUBLISHED_ALGORITHM_IDS } from "../../../../../packages/harness/publishedAlgorithms.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const THEME_CSS_PATH = resolve(HERE, "..", "..", "styles", "theme.css");

/** The three declared hex values (08-UI-SPEC.md Color section, sketch 006). Compared case-insensitively against theme.css's own declarations below. */
const EXPECTED_TOKENS: Readonly<Record<string, string>> = {
  "--compare-algo-opr": "#EA580C",
  "--compare-algo-epa": "#7C3AED",
  "--compare-algo-spr": "#0D9488",
};

function readThemeCss(): string {
  return readFileSync(THEME_CSS_PATH, "utf8");
}

/** Extracts a custom property's own declared value from a `--name: value;` line, case-insensitively on the property name. */
function declaredValue(css: string, propertyName: string): string | undefined {
  const re = new RegExp(`${propertyName}\\s*:\\s*([^;]+);`, "i");
  return re.exec(css)?.[1]?.trim();
}

describe("comparePalette — theme.css token pinning", () => {
  it("declares all three --compare-algo-* tokens at their sketch-006-validated hex values", () => {
    const css = readThemeCss();
    for (const [propertyName, expectedHex] of Object.entries(EXPECTED_TOKENS)) {
      const actual = declaredValue(css, propertyName);
      expect(actual, `expected ${propertyName} to be declared in theme.css`).toBeDefined();
      expect(actual!.toLowerCase()).toBe(expectedHex.toLowerCase());
    }
  });

  /**
   * Audit bug F2 (260913-nvn): the compare surface reads
   * `var(--compare-algo-${algorithmId})` for every id in
   * `PUBLISHED_ALGORITHM_IDS`, dynamically — a hardcoded token map like
   * `EXPECTED_TOKENS` above cannot catch a published algorithm id with no
   * matching token declared. This loop guards that class of bug directly: it
   * fails loudly the day a new published algorithm id ships with no
   * `--compare-algo-*` colour behind it.
   */
  it("declares a --compare-algo-* token for every PUBLISHED_ALGORITHM_IDS entry", () => {
    const css = readThemeCss();
    for (const algorithmId of PUBLISHED_ALGORITHM_IDS) {
      const actual = declaredValue(css, `--compare-algo-${algorithmId}`);
      expect(actual, `expected --compare-algo-${algorithmId} to be declared in theme.css`).toBeDefined();
    }
  });
});
