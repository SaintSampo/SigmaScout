/**
 * Writes the golden oracle for `predictThresholds`
 * (`packages/core/rankingPoints/predictThresholdsGolden.json`) from a value grid
 * over every season's threshold variables.
 *
 * Regenerate only when the grid itself changes, never to turn a red test green.
 * That would write the regression into the oracle meant to catch it.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mulberry32 } from "../packages/core/algorithms/simulation/rankSimulation.js";
import { RP_REGISTERED_SEASONS, rpRuleModuleForSeason } from "../packages/core/rankingPoints/rules.js";

/** Bump only when the grid's shape changes. */
export const GRID_VERSION = 1;

const GOLDEN_JSON_PATH = join("packages", "core", "rankingPoints", "predictThresholdsGolden.json");

/** TBA `event_type` values for the base, district championship and championship tiers. */
export const GRID_EVENT_TYPES = [0, 2, 3] as const;

export const RANDOM_ROWS_PER_SEASON_TIER = 3000;

/** The value of every other variable in the "others-high" rows. */
const HIGH_CONTEXT_VALUE = 1000;

/** Every threshold any season's `predictThresholds` uses. */
const THRESHOLD_VALUES: readonly number[] = [
  // 2016: breach (4), capture tower (0), capture robot (3), the damaged-defense indicator (2)
  4, 0, 3, 2,
  // 2017: kPa (40), rotor (4)
  40, 4,
  // 2018: auto-run (15), face-the-boss (90), the autoQuest fallback floor (1)
  15, 90, 1,
  // 2019: hab docking (15)
  15,
  // 2020: shield operational (65)
  65,
  // 2022: quintet auto-cargo (5), cargo quintet (18), cargo non-quintet (20), hangar (16)
  5, 18, 20, 16,
  // 2023: activation (26), sustainability non-coop (5, 5, 6 across tiers)
  26, 5, 6,
  // 2024: melody non-coop (18, 21, 25 across tiers), ensemble stage points (10), ensemble on-stage robots (2)
  18, 21, 25, 10, 2,
  // 2025: coral strict (5, 5, 7 across tiers), barge (14, 14, 16 across tiers), auto-line-required (3), auto-coral-required (1)
  5, 7, 14, 16, 3, 1,
  // 2026: energized (100, 240, 360 across tiers), supercharged (360, 360, 500 across tiers), traversal (50)
  100, 240, 360, 500, 50,
];

function multiplesUpTo(step: number, max: number): number[] {
  const out: number[] = [];
  for (let v = step; v <= max; v += step) out.push(v);
  return out;
}

/** Raw points for the divisor based values: 2016 towers, 2017 rotors, 2023 links. */
const DIVISOR_RAW_POINTS: readonly number[] = [
  ...multiplesUpTo(5, 45),
  ...multiplesUpTo(15, 45),
  ...multiplesUpTo(60, 240),
  ...multiplesUpTo(40, 160),
  ...multiplesUpTo(5, 30),
];

/** The sorted values the grid draws from: each threshold, one below it, and the raw points. */
export const VALUE_LADDER: readonly number[] = Object.freeze(
  Array.from(new Set([...THRESHOLD_VALUES.flatMap((v) => [v, v - 1]), ...DIVISOR_RAW_POINTS])).sort((a, b) => a - b)
);

/** So a careless edit cannot silently narrow grid coverage. */
function assertLadderValid(): void {
  if (VALUE_LADDER.length === 0) {
    throw new Error("rpPredictThresholdsGolden: VALUE_LADDER is empty");
  }
  for (let i = 1; i < VALUE_LADDER.length; i++) {
    if (VALUE_LADDER[i]! <= VALUE_LADDER[i - 1]!) {
      throw new Error(
        `rpPredictThresholdsGolden: VALUE_LADDER is not strictly ascending/deduplicated at index ${i} (${VALUE_LADDER[i - 1]} -> ${VALUE_LADDER[i]})`
      );
    }
  }
}

export interface GridRow {
  readonly season: number;
  readonly eventType: number;
  readonly values: Readonly<Record<string, number>>;
  readonly bonusFlags: Readonly<Record<string, boolean>>;
  readonly totalRp: number;
}

/**
 * The grid for one season and event type: every variable stepped through the
 * ladder with the others all low or all high, then random rows seeded from the
 * season and event type so they reproduce.
 */
export function buildGridRows(season: number, eventType: number): GridRow[] {
  assertLadderValid();
  const module = rpRuleModuleForSeason(season);
  const variables = module.thresholdVariables;
  const rows: GridRow[] = [];

  const evaluate = (values: Record<string, number>): GridRow => {
    const result = module.predictThresholds(values, eventType);
    return { season, eventType, values, bonusFlags: result.bonusFlags, totalRp: result.totalRp };
  };

  for (const variable of variables) {
    for (const context of ["others-zero", "others-high"] as const) {
      const otherValue = context === "others-zero" ? 0 : HIGH_CONTEXT_VALUE;
      for (const ladderValue of VALUE_LADDER) {
        const values: Record<string, number> = {};
        for (const other of variables) {
          values[other.name] = other.name === variable.name ? ladderValue : otherValue;
        }
        rows.push(evaluate(values));
      }
    }
  }

  const rng = mulberry32(season * 1000 + eventType);
  for (let i = 0; i < RANDOM_ROWS_PER_SEASON_TIER; i++) {
    const values: Record<string, number> = {};
    for (const variable of variables) {
      const idx = Math.floor(rng() * VALUE_LADDER.length);
      values[variable.name] = VALUE_LADDER[idx]!;
    }
    rows.push(evaluate(values));
  }

  return rows;
}

/** sha256 over the rows. Bonus flags go in `bonusNames` order, so reordering that array changes it. */
export function digestRows(rows: readonly GridRow[]): string {
  const lines = rows.map((row) => {
    const module = rpRuleModuleForSeason(row.season);
    const parts: string[] = [String(row.season), String(row.eventType)];
    for (const variable of module.thresholdVariables) {
      parts.push(String(row.values[variable.name] ?? 0));
    }
    for (const bonusName of module.bonusNames) {
      parts.push(row.bonusFlags[bonusName] ? "1" : "0");
    }
    parts.push(String(row.totalRp));
    return parts.join("|");
  });
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

interface GoldenFile {
  readonly gridVersion: number;
  readonly generatedFromCommit: string;
  readonly rowsPerSeasonTier: number;
  readonly digests: Record<string, string>;
  readonly fireCounts: Record<string, number>;
}

async function main(): Promise<void> {
  const generatedFromCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  const digests: Record<string, string> = {};
  const fireCounts: Record<string, number> = {};

  for (const season of RP_REGISTERED_SEASONS) {
    const module = rpRuleModuleForSeason(season);
    for (const eventType of GRID_EVENT_TYPES) {
      const rows = buildGridRows(season, eventType);
      digests[`${season}:${eventType}`] = digestRows(rows);

      for (const bonusName of module.bonusNames) {
        const key = `${season}:${eventType}:${bonusName}`;
        fireCounts[key] = rows.filter((row) => row.bonusFlags[bonusName] === true).length;
      }
    }
  }

  const golden: GoldenFile = {
    gridVersion: GRID_VERSION,
    generatedFromCommit,
    rowsPerSeasonTier: RANDOM_ROWS_PER_SEASON_TIER,
    digests,
    fireCounts,
  };

  mkdirSync(dirname(GOLDEN_JSON_PATH), { recursive: true });
  writeFileSync(GOLDEN_JSON_PATH, `${JSON.stringify(golden, null, 2)}\n`, "utf8");
  console.log(
    `Wrote ${GOLDEN_JSON_PATH}: ${Object.keys(digests).length} digests, ${Object.keys(fireCounts).length} fire counts, from commit ${generatedFromCommit}`
  );
}

// Entry point guard: importing this must never write the golden file.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("rp:golden failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
