/**
 * The live half of the R2 artifact writer. Its output must match the offline half
 * (`packages/harness/r2Client.ts`) byte for byte: same keys, schema check before any write, same
 * cache and content type metadata, same secret refusal. Every `put` and `get` is counted before the
 * call, so `used` shows whether the call was reached (`writeArtifactWithBootstrapRetry` reads it).
 */
import {
  artifactKey,
  CompareArtifactSchema,
  districtDetailKey,
  DistrictArtifactSchema,
  EventsArtifactSchema,
  EventArtifactSchema,
  TeamsArtifactWireSchema,
  TeamSeasonArtifactSchema,
  type ArtifactKeyParams,
  type PageKind,
} from "../../../packages/harness/pageArtifacts.js";
import { AsOfIndexSchema, AsOfLogSchema, AsOfSeasonSchema } from "../../../packages/harness/asOfState.js";
import type { SubrequestCounter } from "./subrequestCounter.js";
import type { Env } from "./env.js";

/** Matches `r2Client.ts`. There is no purge call on the cron path, so a short max age does the job. */
export const ARTIFACT_CACHE_CONTROL = "public, max-age=60";
export const ARTIFACT_CONTENT_TYPE = "application/json";

/**
 * `teams` must use the wire schema: `writeArtifactObject` stringifies what `.parse()` returns, and
 * the decoding schema would write the large object form back.
 */
const SCHEMA_BY_PAGE: Record<PageKind, { parse(input: unknown): unknown }> = {
  teams: TeamsArtifactWireSchema,
  team: TeamSeasonArtifactSchema,
  events: EventsArtifactSchema,
  event: EventArtifactSchema,
  compare: CompareArtifactSchema,
};

/** Thrown when a serialized artifact contains the TBA secret. The write is refused. */
export class ArtifactSecretLeakError extends Error {
  constructor(page: PageKind) {
    super(`writeArtifactObject: refusing to write "${page}" artifact — serialized output contains a secret value`);
    this.name = "ArtifactSecretLeakError";
  }
}

/**
 * Validates, refuses a body containing `env.TBA_API_KEY`, then does one counted `put`. A failure
 * throws with zero puts.
 */
export async function writeArtifactObject(env: Env, counter: SubrequestCounter, page: PageKind, params: ArtifactKeyParams, artifact: unknown): Promise<void> {
  const schema = SCHEMA_BY_PAGE[page];
  const validated = schema.parse(artifact);
  const serialized = JSON.stringify(validated);

  if (env.TBA_API_KEY && serialized.includes(env.TBA_API_KEY)) {
    throw new ArtifactSecretLeakError(page);
  }

  counter.spend(1);
  const key = artifactKey(params);
  await env.ARTIFACTS.put(key, serialized, {
    httpMetadata: { contentType: ARTIFACT_CONTENT_TYPE, cacheControl: ARTIFACT_CACHE_CONTROL },
  });
}

/** The district writer's secret refusal. Separate so `ArtifactSecretLeakError`'s `page` stays a `PageKind`. */
export class DistrictArtifactSecretLeakError extends Error {
  constructor(districtKey: string) {
    super(`writeDistrictArtifactObject: refusing to write district "${districtKey}" artifact — serialized output contains a secret value`);
    this.name = "DistrictArtifactSecretLeakError";
  }
}

/**
 * `writeArtifactObject` for `v1/district/{districtKey}.json`. District keys stay outside
 * `PageKind` on purpose. It returns the byte count, for logging growth, and asserts no ceiling:
 * `publishBudget.ts` imports `node:path`, which must not enter the Worker bundle. The publisher
 * checks the ceiling.
 */
export async function writeDistrictArtifactObject(env: Env, counter: SubrequestCounter, districtKey: string, artifact: unknown): Promise<number> {
  const validated = DistrictArtifactSchema.parse(artifact);
  const serialized = JSON.stringify(validated);

  if (env.TBA_API_KEY && serialized.includes(env.TBA_API_KEY)) {
    throw new DistrictArtifactSecretLeakError(districtKey);
  }

  counter.spend(1);
  await env.ARTIFACTS.put(districtDetailKey(districtKey), serialized, {
    httpMetadata: { contentType: ARTIFACT_CONTENT_TYPE, cacheControl: ARTIFACT_CACHE_CONTROL },
  });
  // UTF-8 bytes, not `length`: some team nicknames are not ASCII, so `length` reads low.
  return new TextEncoder().encode(serialized).length;
}

/** The as-of families the live tick writes. `asof-start` belongs to the offline publisher. */
export type LiveAsOfFamily = "asof" | "asof-log" | "asof-season";

const AS_OF_SCHEMA_BY_FAMILY: Record<LiveAsOfFamily, { parse(input: unknown): unknown }> = {
  asof: AsOfIndexSchema,
  "asof-log": AsOfLogSchema,
  "asof-season": AsOfSeasonSchema,
};

/** The as-of writer's secret refusal. */
export class AsOfSecretLeakError extends Error {
  constructor(key: string) {
    super(`writeAsOfObject: refusing to write as-of object "${key}" — serialized output contains a secret value`);
    this.name = "AsOfSecretLeakError";
  }
}

/**
 * `writeArtifactObject` for one as-of object. The byte ceiling is asserted at publish. Returns
 * false when a conditional put lost.
 */
export async function writeAsOfObject(env: Env, counter: SubrequestCounter, family: LiveAsOfFamily, key: string, object: unknown, onlyIf?: R2Conditional): Promise<boolean> {
  const validated = AS_OF_SCHEMA_BY_FAMILY[family].parse(object);
  const serialized = JSON.stringify(validated);

  if (env.TBA_API_KEY && serialized.includes(env.TBA_API_KEY)) {
    throw new AsOfSecretLeakError(key);
  }

  counter.spend(1);
  const httpMetadata = { contentType: ARTIFACT_CONTENT_TYPE, cacheControl: ARTIFACT_CACHE_CONTROL };
  if (onlyIf === undefined) {
    await env.ARTIFACTS.put(key, serialized, { httpMetadata });
    return true;
  }
  // A conditional put resolves to `null` when its precondition fails, writing nothing.
  return (await env.ARTIFACTS.put(key, serialized, { httpMetadata, onlyIf })) !== null;
}

/**
 * Reads an object and its etag, for a read, modify, write with `onlyIf`. `etag` is `undefined` only
 * from a test fake, and the caller then writes unconditionally.
 */
export async function readArtifactObjectWithEtag(env: Env, counter: SubrequestCounter, key: string): Promise<{ readonly text: string; readonly etag: string | undefined } | undefined> {
  counter.spend(1);
  const object = await env.ARTIFACTS.get(key);
  if (object === null) return undefined;
  const etag = (object as { etag?: unknown }).etag;
  return { text: await object.text(), etag: typeof etag === "string" ? etag : undefined };
}

/** `undefined` means the key is not in R2, which is normal on a first write. */
export async function readArtifactObject(env: Env, counter: SubrequestCounter, key: string): Promise<string | undefined> {
  counter.spend(1);
  const object = await env.ARTIFACTS.get(key);
  if (object === null) return undefined;
  return object.text();
}
