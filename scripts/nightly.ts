/**
 * The nightly refresh, run by `.github/workflows/nightly.yml`. It brings the corpus up to date
 * for the current year and republishes what only the offline side can compute.
 *
 *   npx tsx scripts/nightly.ts            (the current year)
 *   npx tsx scripts/nightly.ts --year 2026
 *
 * A season with game rules gets its district pages: ingest, `publishDistricts.ts` for that
 * year, then a read back of the year's district index. The publisher's own guards skip a
 * district whose event is live and refuse to take back a live fact. A season listed for its
 * rosters only gets `pnpm publish:roster-seasons`, which ingests, publishes and verifies.
 *
 * It never runs the full season publish: that is `pnpm rebaseline`.
 * Never read the environment here. Every child loads `.env` itself.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { INGEST_PASSES } from "./rebaseline.js";
import { districtsIndexKey } from "../packages/wire/pageArtifacts.js";
import { isRosterOnlySeason } from "../packages/wire/rosterOnlySeason.js";
import { DISTRICT_PUBLISHED_SEASONS, PUBLISHED_SEASONS } from "../packages/wire/seasons.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const ARTIFACT_ORIGIN = "https://data.sigmascout.org";
/** On top of the rebaseline passes: the district pages read district rankings and every award. */
const DISTRICT_PASSES = ["--districts-only", "--awards-all-only"] as const;

export type NightlyPlan = { readonly kind: "districts"; readonly commands: string[] } | { readonly kind: "roster"; readonly commands: string[] } | { readonly kind: "nothing"; readonly reason: string };

/** What a night does for `year`. Pure. */
export function nightlyPlan(year: number): NightlyPlan {
  if (!PUBLISHED_SEASONS.includes(year)) return { kind: "nothing", reason: `${year} is not a listed season. Raise NEWEST_LISTED_SEASON in packages/wire/seasons.ts to start publishing it.` };
  if (isRosterOnlySeason(year)) return { kind: "roster", commands: ["pnpm publish:roster-seasons"] };
  if (!DISTRICT_PUBLISHED_SEASONS.includes(year)) return { kind: "nothing", reason: `${year} has no declared district point rules yet.` };
  const ingest = [...INGEST_PASSES, ...DISTRICT_PASSES].map((pass) => `npx tsx --env-file=.env packages/ingest/cli.ts ${pass === "" ? `--year ${year}` : `${pass} --years ${year}-${year}`}`);
  return { kind: "districts", commands: [...ingest, `npx tsx --env-file=.env packages/harness/publishDistricts.ts --years ${year}`] };
}

function run(command: string): void {
  console.log(`\n[nightly] ${command}`);
  const result = spawnSync(command, { cwd: REPO_ROOT, stdio: "inherit", shell: true });
  if (result.status !== 0) throw new Error(`"${command}" exited ${result.status ?? result.signal}`);
}

/** The year's district index must be served and stamped by this run or a later one. */
async function readBackDistricts(year: number, startedMs: number): Promise<void> {
  const response = await fetch(`${ARTIFACT_ORIGIN}/${districtsIndexKey(year)}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`the ${year} district index returned ${response.status}`);
  const index = (await response.json()) as { computedAt?: string };
  const computedMs = Date.parse(index.computedAt ?? "");
  // A night on which every district was skipped for a live event leaves the index as it was. That is not a failure.
  console.log(
    Number.isFinite(computedMs) && computedMs >= startedMs
      ? `[nightly] the ${year} district index is live, computed ${index.computedAt!}`
      : `[nightly] the ${year} district index was not rewritten tonight (computed ${index.computedAt ?? "unknown"}). Expected only when every district had a live event.`
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { year: { type: "string" } } });
  const year = values.year === undefined ? new Date().getUTCFullYear() : Number(values.year);
  if (!Number.isInteger(year)) throw new Error(`--year must be an integer, got "${values.year}"`);
  const startedMs = Date.now();
  const plan = nightlyPlan(year);
  if (plan.kind === "nothing") {
    console.log(`[nightly] nothing to do: ${plan.reason}`);
    return;
  }
  for (const command of plan.commands) run(command);
  if (plan.kind === "districts") await readBackDistricts(year, startedMs);
  console.log("\n[nightly] done");
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(`\n[nightly] FAILED ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
