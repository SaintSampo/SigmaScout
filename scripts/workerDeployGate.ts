/**
 * Decides whether CI may deploy the Worker on its own.
 *
 * A Worker whose algorithm versions differ from the published manifest stops folding until a
 * rebaseline republishes and reseeds. That deploy belongs to `pnpm rebaseline`, which does the
 * steps in order. Everything else (a bug fix, a new alert, a schema the old pages still fit)
 * is safe to deploy from CI.
 *
 *   npx tsx scripts/workerDeployGate.ts     prints the verdict; writes deploy=true|false to $GITHUB_OUTPUT
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { opr } from "../packages/core/algorithms/opr.js";
import { epa } from "../packages/core/algorithms/epa.js";
import { spr } from "../packages/core/algorithms/spr.js";
import { AlgorithmsManifestSchema } from "../packages/wire/manifestSchemas.js";

const MANIFEST_URL = "https://data.sigmascout.org/v1/manifest/algorithms.json";

export interface VersionedId {
  readonly id: string;
  readonly version: string;
}

export const CODE_ALGORITHMS: readonly VersionedId[] = [opr, epa, spr].map(({ id, version }) => ({ id, version }));

/** The ids whose version in the code differs from the live manifest, or that one side lacks. Empty means deploy. */
export function versionMismatches(code: readonly VersionedId[], live: readonly VersionedId[]): string[] {
  const liveById = new Map(live.map((entry) => [entry.id, entry.version]));
  const codeIds = new Set(code.map((entry) => entry.id));
  return [
    ...code.filter((entry) => liveById.get(entry.id) !== entry.version).map((entry) => `${entry.id}: code ${entry.version}, live ${liveById.get(entry.id) ?? "absent"}`),
    ...live.filter((entry) => !codeIds.has(entry.id)).map((entry) => `${entry.id}: live ${entry.version}, absent from the code`),
  ];
}

async function main(): Promise<void> {
  const response = await fetch(MANIFEST_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`the algorithms manifest returned ${response.status}`);
  const manifest = AlgorithmsManifestSchema.parse(await response.json());
  const mismatches = versionMismatches(CODE_ALGORITHMS, manifest.algorithms);
  const deploy = mismatches.length === 0;
  console.log(deploy ? "Versions match the live manifest. CI may deploy the Worker." : `Not deploying: this commit needs pnpm rebaseline.\n${mismatches.map((line) => `  - ${line}`).join("\n")}`);
  if (process.env.GITHUB_OUTPUT !== undefined) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${String(deploy)}\n`);
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(`workerDeployGate failed: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
