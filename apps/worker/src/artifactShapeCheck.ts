/**
 * Structural read guards for the live tick, used instead of a second `zod` parse to save CPU. Every
 * object was already parsed by whichever writer put it, and `writeArtifactObject` still parses on
 * every put. So a corrupt artifact shows up at write time, which is why
 * `writeArtifactWithBootstrapRetry` exists: without it one bad team artifact would block that team
 * for good.
 *
 * Each check matches a dereference the merge in `artifactMerge.ts` makes without its own guard.
 * Rows are not walked, except a team artifact's `events`: the merge reads every entry, and a non
 * object there would throw on every tick. Never import `zod`, the tick or a writer here.
 */
import { PAGE_ARTIFACT_SCHEMA_VERSION, type EventArtifact, type TeamSeasonArtifact } from "../../../packages/harness/pageArtifacts.js";

/** A non null, non array object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Mirrors `PagePreambleSchema`, so the guard and the writer agree on what is readable. */
function hasCurrentSchemaVersion(value: Record<string, unknown>): boolean {
  return value.schemaVersion === PAGE_ARTIFACT_SCHEMA_VERSION;
}

/**
 * The event artifact as `mergeEventArtifact` needs it, or `undefined`, and then the caller
 * bootstraps. Old `state` or `live` blocks need no check: the merge drops them unread.
 */
export function checkLiveEventArtifactShape(value: unknown): EventArtifact | undefined {
  if (!isObject(value)) return undefined;
  if (!hasCurrentSchemaVersion(value)) return undefined;
  // `mergeEventArtifact` iterates all three unguarded.
  if (!Array.isArray(value.matches) || !Array.isArray(value.upcoming) || !Array.isArray(value.teams)) return undefined;
  return value as EventArtifact;
}

/**
 * The team season artifact as `mergeTeamSeasonArtifact` needs it, or `undefined`. It dereferences
 * `seasonStats` and each event's `matches` directly, and spreads `events` and `metricHistory`.
 */
export function checkTeamSeasonArtifactShape(value: unknown): TeamSeasonArtifact | undefined {
  if (!isObject(value)) return undefined;
  if (!hasCurrentSchemaVersion(value)) return undefined;

  const { seasonStats } = value;
  if (!isObject(seasonStats) || !isObject(seasonStats.record)) return undefined;

  const { events } = value;
  if (!Array.isArray(events)) return undefined;
  for (const entry of events) {
    if (!isObject(entry) || !Array.isArray(entry.matches)) return undefined;
  }

  if (!Array.isArray(value.metricHistory)) return undefined;
  return value as TeamSeasonArtifact;
}
