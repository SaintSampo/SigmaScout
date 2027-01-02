/**
 * Lets a publish skip building the simulation sidecars of a season whose inputs did not change.
 * They are most of a full publish's time, and for a finished season they come out byte for byte
 * the same apart from the run stamp.
 *
 * A season's sidecars depend on every match folded before each event, so the inputs digest is
 * chained: each season's digest takes in the one before it, the algorithm versions and the
 * run's flags. Same digest, same sidecars, and the objects already in R2 are left alone.
 *
 * The digest cannot see an input nobody thought to feed it. So every reusing run still builds a
 * sample of the skipped sidecars and fails if one differs from what was recorded.
 */
import { createHash } from "node:crypto";
import { getObjectIfExists, putObject } from "./r2Client.js";

export interface ReusableSidecar {
  readonly key: string;
  readonly bytes: number;
  /** `sidecarContentHash` of the body. */
  readonly hash: string;
}

export interface PresimSeasonRecord {
  readonly inputs: string;
  readonly sidecars: readonly ReusableSidecar[];
}

/** Season to its record. */
export type PresimReuseRecord = Record<string, PresimSeasonRecord>;

export interface PresimReuseStore {
  /** `undefined` when there is no record yet. */
  load(): Promise<PresimReuseRecord | undefined>;
  save(record: PresimReuseRecord): Promise<void>;
  /** How often a reused sidecar is rebuilt as a check. Tests pass 1. Default `PRESIM_REUSE_CHECK_ONE_IN`. */
  readonly checkOneIn?: number;
}

/** One in this many reused sidecars is rebuilt and compared on every run. */
export const PRESIM_REUSE_CHECK_ONE_IN = 40;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A sidecar's content without the run stamp, which differs on every publish. */
export function sidecarContentHash(body: string): string {
  const { generation: _generation, computedAt: _computedAt, ...content } = JSON.parse(body) as Record<string, unknown>;
  return sha256(JSON.stringify(content));
}

/** Folds one season's inputs into the chain. Rows are hashed one at a time: a season is tens of megabytes. */
export function chainSeasonInputs(prior: string, season: number, groups: Readonly<Record<string, Iterable<unknown>>>): string {
  const hash = createHash("sha256").update(prior).update(`|season:${season}`);
  for (const name of Object.keys(groups).sort()) {
    hash.update(`|${name}:`);
    for (const row of groups[name]!) hash.update(JSON.stringify(row)).update("\n");
  }
  return hash.digest("hex");
}

/** The chain's first link: everything that is not a corpus row. */
export function chainStart(settings: Readonly<Record<string, unknown>>): string {
  return sha256(JSON.stringify(settings, Object.keys(settings).sort()));
}

/** Picked by the key and the run, so a different sample is checked each publish. */
export function sampledForCheck(sidecarKey: string, generation: string, oneIn: number = PRESIM_REUSE_CHECK_ONE_IN): boolean {
  return Number.parseInt(sha256(`${generation}|${sidecarKey}`).slice(0, 8), 16) % oneIn === 0;
}

export class PresimReuseMismatchError extends Error {
  constructor(sidecarKey: string, detail: string) {
    super(
      `presim reuse: ${sidecarKey} ${detail}. The inputs digest missed something this sidecar depends on, so reused sidecars cannot be trusted. ` +
        `Rerun with --no-presim-reuse, then add the missing input to the digest in publish.ts.`
    );
    this.name = "PresimReuseMismatchError";
  }
}

const RECORD_KEY = "v1/manifest/presim-reuse.json";

/** The record lives beside the sidecars it describes, so any machine that publishes can reuse them. */
export function r2PresimReuseStore(bucket: string): PresimReuseStore {
  return {
    async load() {
      const body = await getObjectIfExists(bucket, RECORD_KEY);
      return body === null ? undefined : (JSON.parse(body) as PresimReuseRecord);
    },
    async save(record) {
      await putObject(bucket, RECORD_KEY, JSON.stringify(record), { contentType: "application/json", cacheControl: "no-store" });
    },
  };
}
