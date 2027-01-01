/**
 * The gate for test groups that read gitignored local data: the corpus and the
 * locally published district artifacts.
 *
 * Those groups run only under `pnpm test:corpus`, which sets
 * `REQUIRE_LOCAL_DATA=1`. Outside it every group skips, so `pnpm test` reads
 * the same on a machine that has the data as on CI, which never does. Under it
 * a group whose data is missing fails instead of skipping.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import { DistrictArtifactSchema, type DistrictArtifact } from "../packages/harness/pageArtifacts.js";
import { CORPUS_PATH, LOCAL_DISTRICT_DIR } from "./measureChampJointLocks.js";

export const LOCAL_DATA_RUN = process.env.REQUIRE_LOCAL_DATA === "1";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CORPUS_ABSOLUTE = join(REPO_ROOT, CORPUS_PATH);
export const LOCAL_DISTRICT_ABSOLUTE = join(REPO_ROOT, LOCAL_DISTRICT_DIR);

/** False outside the corpus run, so every gate that checks it skips. */
export const CORPUS_PRESENT = LOCAL_DATA_RUN && existsSync(CORPUS_ABSOLUTE);

/** District detail files only; the yearly index has no teams. Empty outside the corpus run. */
export const DISTRICT_DETAIL_FILE = /^v1__district__(\d{4})[a-z0-9]+\.json$/;
export const LOCAL_DISTRICT_FILES: readonly string[] =
  LOCAL_DATA_RUN && existsSync(LOCAL_DISTRICT_ABSOLUTE) ? readdirSync(LOCAL_DISTRICT_ABSOLUTE).filter((name) => DISTRICT_DETAIL_FILE.test(name)).sort() : [];

/** Registers the placeholder for a gated group: a skip outside the corpus run, a failure naming the missing data inside it. */
export function localDataAbsent(what: string): void {
  if (LOCAL_DATA_RUN) {
    it(`the local data is absent: ${what}`, () => {
      throw new Error(`pnpm test:corpus cannot run this group: ${what}`);
    });
    return;
  }
  it.skip("reads local data: run with pnpm test:corpus", () => {});
}

const artifactCache = new Map<string, DistrictArtifact>();
/** One locally published district artifact, parsed once. */
export function localArtifact(fileName: string): DistrictArtifact {
  let artifact = artifactCache.get(fileName);
  if (artifact === undefined) {
    artifact = DistrictArtifactSchema.parse(JSON.parse(readFileSync(join(LOCAL_DISTRICT_ABSOLUTE, fileName), "utf8")));
    artifactCache.set(fileName, artifact);
  }
  return artifact;
}
