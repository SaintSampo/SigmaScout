/**
 * One command re-baseline: ingest, Worker deploy, publish, D1 seed, verify, prune.
 *
 * The Worker loads the seed itself within a minute or two of the publish (`seedLoader.ts`), so
 * the seed step only waits for it. `--manual-seed` applies the SQL files with wrangler instead,
 * for a Worker that did not load it.
 *
 *   pnpm rebaseline                  (the whole chain, current season)
 *   pnpm rebaseline --year 2026
 *   pnpm rebaseline --skip-ingest --skip-deploy
 *   pnpm rebaseline --from seed      (resume: ingest | deploy | publish | seed | verify | prune)
 *
 * It refuses to start a publish while an event is live or about to be, or from a tree that is
 * not clean at a pushed commit (`packages/harness/publishGuard.ts`). `--allow-live-event`
 * and `--allow-unpushed` override, for an emergency only.
 *
 * The Worker deploys before the publish: a new manifest can carry things an older
 * Worker does not understand, while a newer Worker on an older seed only refuses
 * to fold until the seed lands. See docs/worker-operations.md "Rebaseline / republish".
 *
 * A failed step stops the chain and prints the `--from` flag that resumes it. A
 * failed prune does not: `pruneR2Generations.ts` refuses generations written in
 * the last hour, so rerun `pnpm rebaseline --from prune` later.
 *
 * Never read the environment here. Every child loads `.env` itself.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { assertSafeToPublish } from "../packages/harness/publishGuard.js";
import { SEED_STATUS_KEY, type SeedStatus } from "../packages/wire/seedBundle.js";

const STEPS = ["ingest", "deploy", "publish", "seed", "verify", "prune"] as const;
type Step = (typeof STEPS)[number];

const REPO_ROOT = resolve(import.meta.dirname, "..");
const ARTIFACT_ORIGIN = "https://data.sigmascout.org";
const D1_DATABASE = "sigmascout-state";
const SEED_DIR = "reports/publish";
/** Applied in this order; the cursors file must be last (it carries the state-baseline markers). */
const SEED_FILES = ["seed-opr.sql", "seed-epa.sql", "seed-spr.sql", "seed-cursors.sql"] as const;
/** The pre-publish manifest is parked here so a later `--from prune` knows what was superseded. */
const SUPERSEDED_PATH = resolve(REPO_ROOT, SEED_DIR, "rebaseline-superseded.json");
export const INGEST_PASSES = ["", "--rankings-only", "--alliances-only", "--event-teams-only", "--awards-only"] as const;

interface ManifestAlgorithm {
  readonly id: string;
  readonly version: string;
}
interface AlgorithmsManifest {
  readonly generation: string;
  readonly algorithms: readonly ManifestAlgorithm[];
}

class StepFailure extends Error {
  constructor(
    readonly step: Step,
    detail: string
  ) {
    super(`${step}: ${detail}`);
  }
}

function run(step: Step, command: string, cwd: string = REPO_ROOT): void {
  console.log(`\n[rebaseline:${step}] ${command}`);
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true });
  if (result.status !== 0) throw new StepFailure(step, `"${command}" exited ${result.status ?? result.signal}`);
}

async function fetchManifest(): Promise<AlgorithmsManifest> {
  const response = await fetch(`${ARTIFACT_ORIGIN}/v1/manifest/algorithms.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`algorithms manifest returned ${response.status}`);
  return (await response.json()) as AlgorithmsManifest;
}

function generationKeys(manifest: AlgorithmsManifest): string[] {
  return manifest.algorithms.map((a) => `${a.id}@${a.version}`);
}

function ingest(year: number): void {
  for (const pass of INGEST_PASSES) {
    const scope = pass === "" ? `--year ${year}` : `${pass} --years ${year}-${year}`;
    run("ingest", `npx tsx --env-file=.env packages/ingest/cli.ts ${scope}`);
  }
}

/**
 * Runs from `apps/worker`, which installs wrangler: from the repo root `npx wrangler`
 * waits forever on an install prompt. Paths are absolute for that reason, and
 * quoted in case the checkout path holds a space.
 */
export function seedCommand(file: string, repoRoot: string = REPO_ROOT): { readonly command: string; readonly cwd: string } {
  const envFile = resolve(repoRoot, ".env");
  const seedFile = resolve(repoRoot, SEED_DIR, file);
  return {
    command: `npx wrangler d1 execute ${D1_DATABASE} --remote --env-file "${envFile}" --file "${seedFile}"`,
    cwd: resolve(repoRoot, "apps/worker"),
  };
}

/** How long the seed step waits for the Worker to report the new generation loaded. */
const SEED_WAIT_MS = 15 * 60 * 1000;
const SEED_POLL_MS = 15_000;

/** Waits for the Worker's own load of the live generation. */
async function awaitWorkerSeed(): Promise<void> {
  const { generation } = await fetchManifest();
  const deadline = Date.now() + SEED_WAIT_MS;
  console.log(`\n[rebaseline:seed] waiting for the Worker to load generation ${generation}`);
  for (;;) {
    const response = await fetch(`${ARTIFACT_ORIGIN}/${SEED_STATUS_KEY}`, { cache: "no-store" });
    if (response.ok) {
      const status = (await response.json()) as SeedStatus;
      if (status.generation === generation) {
        console.log(`[rebaseline:seed] the Worker loaded ${status.rows} rows at ${status.loadedAt}`);
        return;
      }
    }
    if (Date.now() >= deadline) {
      throw new StepFailure("seed", `the Worker has not loaded generation ${generation} after ${SEED_WAIT_MS / 60_000} minutes. Look for seed-load-failed in wrangler tail, or seed by hand: pnpm rebaseline --from seed --manual-seed`);
    }
    await new Promise((resolve) => setTimeout(resolve, SEED_POLL_MS));
  }
}

function seed(): void {
  for (const file of SEED_FILES) {
    const path = `${SEED_DIR}/${file}`;
    if (!existsSync(resolve(REPO_ROOT, path))) throw new StepFailure("seed", `${path} is missing — run the publish step first`);
    const { command, cwd } = seedCommand(file);
    try {
      run("seed", command, cwd);
    } catch {
      // `--file` uploads then imports. The first call can fail after the upload and a
      // retry then succeeds (docs/worker-operations.md).
      console.log(`[rebaseline:seed] ${file} failed once, retrying`);
      run("seed", command, cwd);
    }
  }
}

async function verify(before: AlgorithmsManifest | undefined): Promise<void> {
  const after = await fetchManifest();
  console.log(`\n[rebaseline:verify] live generation ${after.generation}: ${generationKeys(after).join(", ")}`);
  if (before !== undefined && before.generation === after.generation) {
    throw new StepFailure("verify", `the live manifest generation is still ${before.generation} — the publish did not land`);
  }
  const windows = (await (await fetch(`${ARTIFACT_ORIGIN}/v1/manifest/live-windows.json`, { cache: "no-store" })).json()) as {
    generation: string;
    windows: { eventKey: string; startMs: number; endMs: number; inferred: boolean }[];
  };
  if (windows.generation !== after.generation) {
    throw new StepFailure("verify", `live-windows generation ${windows.generation} differs from algorithms ${after.generation}`);
  }
  const now = Date.now();
  const open = windows.windows.filter((w) => w.startMs <= now && now < w.endMs);
  console.log(`[rebaseline:verify] ${windows.windows.length} windows, ${open.length} open now (${open.filter((w) => w.inferred).length} probe-only)`);
  console.log("[rebaseline:verify] if `wrangler tail` shows state-generation-mismatch after this point, the seed did not land: rerun --from seed");
}

async function prune(): Promise<void> {
  if (!existsSync(SUPERSEDED_PATH)) {
    console.log("[rebaseline:prune] no superseded-generation record; nothing to prune");
    return;
  }
  const recorded = JSON.parse(readFileSync(SUPERSEDED_PATH, "utf8")) as string[];
  const live = new Set(generationKeys(await fetchManifest()));
  const orphans = recorded.filter((key) => !live.has(key));
  if (orphans.length === 0) {
    console.log("[rebaseline:prune] every recorded generation is still live (same-version republish overwrites in place); nothing to prune");
    return;
  }
  const flags = orphans.map((key) => `--generation "${key}"`).join(" ");
  try {
    run("prune", `npx tsx --env-file=.env scripts/pruneR2Generations.ts ${flags} --execute`);
    writeFileSync(SUPERSEDED_PATH, "[]\n", "utf8");
  } catch (error) {
    console.log(`[rebaseline:prune] NOT pruned: ${(error as Error).message}`);
    console.log("[rebaseline:prune] expected only when the superseded versions were written in the last hour (the recent-write guard). Rerun `pnpm rebaseline --from prune` once it has passed.");
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      year: { type: "string" },
      from: { type: "string" },
      "skip-ingest": { type: "boolean", default: false },
      "skip-deploy": { type: "boolean", default: false },
      "skip-prune": { type: "boolean", default: false },
      "manual-seed": { type: "boolean", default: false },
      "allow-live-event": { type: "boolean", default: false },
      "allow-unpushed": { type: "boolean", default: false },
    },
  });
  const year = values.year === undefined ? new Date().getUTCFullYear() : Number(values.year);
  if (!Number.isInteger(year)) throw new Error(`--year must be an integer, got "${values.year}"`);
  const from = (values.from ?? "ingest") as Step;
  if (!STEPS.includes(from)) throw new Error(`--from must be one of ${STEPS.join(", ")}`);

  const skipped = new Set<Step>(STEPS.slice(0, STEPS.indexOf(from)));
  if (values["skip-ingest"]) skipped.add("ingest");
  if (values["skip-deploy"]) skipped.add("deploy");
  if (values["skip-prune"]) skipped.add("prune");
  const wants = (step: Step): boolean => !skipped.has(step);

  const overrides = [values["allow-live-event"] ? "--allow-live-event" : "", values["allow-unpushed"] ? "--allow-unpushed" : ""].filter((flag) => flag !== "");
  let before: AlgorithmsManifest | undefined;
  if (wants("publish")) {
    // Checked here as well as in the publisher, so a refusal comes before the ingest and the deploy.
    await assertSafeToPublish({ allowLiveEvent: values["allow-live-event"], allowUnpushed: values["allow-unpushed"] });
    // Prune first: what the last run could not prune (one hour guard) is old enough
    // by now, so no cleanup is ever left to a person.
    if (wants("prune")) await prune();
    before = await fetchManifest();
    // Merge, never overwrite: a second run must not forget the first run's orphans.
    const prior = existsSync(SUPERSEDED_PATH) ? (JSON.parse(readFileSync(SUPERSEDED_PATH, "utf8")) as string[]) : [];
    writeFileSync(SUPERSEDED_PATH, `${JSON.stringify([...new Set([...prior, ...generationKeys(before)])], null, 2)}\n`, "utf8");
  }

  if (wants("ingest")) ingest(year);
  if (wants("deploy")) run("deploy", "npx wrangler deploy", resolve(REPO_ROOT, "apps/worker"));
  if (wants("publish")) run("publish", ["pnpm publish:seasons", ...overrides].join(" "));
  if (wants("seed")) {
    if (values["manual-seed"]) seed();
    else await awaitWorkerSeed();
  }
  if (wants("verify")) await verify(before);
  if (wants("prune")) await prune();

  console.log("\n[rebaseline] done. Commit docs/publish-budget.md if the publish rewrote it.");
}

// Run only as the entry point, so a test can import `seedCommand`.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(`\n[rebaseline] FAILED ${(error as Error).message}`);
    if (error instanceof StepFailure) console.error(`[rebaseline] resume with: pnpm rebaseline --from ${error.step}`);
    process.exitCode = 1;
  });
}
