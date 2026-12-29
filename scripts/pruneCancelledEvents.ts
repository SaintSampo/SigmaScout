/**
 * Removes already published cancelled events from R2 without a full republish. Keys are not
 * scoped by generation, so `cleanup:r2-generations` can never remove these.
 *
 * Every events list is rewritten before any event file or presim sidecar is deleted, so no list
 * links to a missing object. Team files and Teams list rows are left until the next rebaseline.
 *
 * Safety: dry run unless `--execute`; a list from another generation is skipped (a concurrent
 * publish); an event file with played matches is never deleted.
 *
 *   pnpm prune:cancelled-events              (dry run)
 *   pnpm prune:cancelled-events --execute
 */
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { isCancelledEvent } from "../packages/core/algorithms/cancelledEvent.js";
import { artifactKey, EventsArtifactSchema, preScheduleKey, type EventsArtifact } from "../packages/harness/pageArtifacts.js";
import { deleteObject, putObject } from "../packages/harness/r2Client.js";
import { parseSeasonSpec } from "../packages/harness/seasonSpec.js";
import { ALGORITHMS_MANIFEST_KEY, DEFAULT_ARTIFACT_ORIGIN, fetchArtifactFresh } from "./verifySubsetPublish.js";

const BUCKET = "sigmascout-artifacts";
const UPLOAD_HEADERS = { contentType: "application/json", cacheControl: "public, max-age=60" } as const;

/** The seasons `publish:seasons` publishes; a test pins the two together. */
export const SEASONS: readonly number[] = parseSeasonSpec("2016-2020,2022-2027", "--seasons");

/** Drops rows cancelled as of the list's own `computedAt`, keeping generation and stamps. */
export function projectEventsList(artifact: EventsArtifact): { artifact: EventsArtifact; droppedEventKeys: string[] } {
  const publishedAtMs = Date.parse(artifact.computedAt);
  const kept: EventsArtifact["events"] = [];
  const droppedEventKeys: string[] = [];
  for (const row of artifact.events) {
    if (isCancelledEvent(row, publishedAtMs)) droppedEventKeys.push(row.eventKey);
    else kept.push(row);
  }
  return { artifact: EventsArtifactSchema.parse({ ...artifact, events: kept }), droppedEventKeys };
}

export function cancelledArtifactKeys(eventKeys: readonly string[], algorithm: { readonly id: string; readonly version: string }): string[] {
  return eventKeys.flatMap((eventKey) => [
    artifactKey({ page: "event", eventKey, algorithmId: algorithm.id, version: algorithm.version }),
    preScheduleKey({ eventKey, algorithmId: algorithm.id, version: algorithm.version }),
  ]);
}

/** Why an event file must not be deleted, or `undefined` when it is safe. */
export function refusalReason(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "body is not valid JSON";
  }
  const matches = typeof parsed === "object" && parsed !== null ? (parsed as { matches?: unknown }).matches : undefined;
  if (!Array.isArray(matches)) return "body has no matches array";
  if (matches.length > 0) return `carries ${matches.length} played match(es)`;
  return undefined;
}

interface AlgorithmEntry {
  readonly id: string;
  readonly version: string;
}

interface Tally {
  season: number;
  algorithmId: string;
  dropped: number;
  list: "yes" | "no" | "skipped";
  deleted: number;
  absent: number;
  refused: number;
  droppedEventKeys: string[];
}

export async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: { execute: { type: "boolean", default: false }, origin: { type: "string" } } });
  const execute = values.execute === true;
  const origin = values.origin ?? DEFAULT_ARTIFACT_ORIGIN;
  const runId = randomUUID();

  const manifestRes = await fetchArtifactFresh(origin, ALGORITHMS_MANIFEST_KEY, runId);
  if (manifestRes.status !== 200 || manifestRes.body === undefined) {
    console.error(`refusing: the live algorithms manifest answered ${manifestRes.status}`);
    process.exitCode = 1;
    return;
  }
  const manifest = JSON.parse(manifestRes.body) as { generation?: unknown; algorithms?: unknown };
  const algorithms = manifest.algorithms;
  if (typeof manifest.generation !== "string" || !Array.isArray(algorithms) || algorithms.length === 0) {
    console.error("refusing: the live algorithms manifest has no generation or no algorithms");
    process.exitCode = 1;
    return;
  }

  const tallies: Tally[] = [];

  // Every events list is rewritten before anything is deleted.
  for (const season of SEASONS) {
    for (const algorithm of algorithms as AlgorithmEntry[]) {
      const tally: Tally = { season, algorithmId: algorithm.id, dropped: 0, list: "no", deleted: 0, absent: 0, refused: 0, droppedEventKeys: [] };
      tallies.push(tally);
      const key = artifactKey({ page: "events", year: season, algorithmId: algorithm.id, version: algorithm.version });
      const res = await fetchArtifactFresh(origin, key, runId);
      if (res.status === 404 || res.body === undefined) {
        console.log(`skip ${key}: origin answered ${res.status}`);
        tally.list = "skipped";
        continue;
      }
      const parsed = EventsArtifactSchema.safeParse(JSON.parse(res.body));
      if (!parsed.success) {
        console.log(`skip ${key}: the list does not parse`);
        tally.list = "skipped";
        continue;
      }
      if (parsed.data.generation !== manifest.generation) {
        console.log(`skip ${key}: generation ${parsed.data.generation} differs from the manifest's ${manifest.generation} (a concurrent publish?)`);
        tally.list = "skipped";
        continue;
      }
      const projected = projectEventsList(parsed.data);
      tally.dropped = projected.droppedEventKeys.length;
      if (tally.dropped === 0) continue;
      tally.droppedEventKeys = projected.droppedEventKeys;
      tally.list = "yes";
      if (execute) await putObject(BUCKET, key, JSON.stringify(projected.artifact), UPLOAD_HEADERS);
    }
  }

  // Now the event files and presim sidecars of the dropped events.
  for (const tally of tallies) {
    if (tally.list !== "yes") continue;
    const algorithm = (algorithms as AlgorithmEntry[]).find((a) => a.id === tally.algorithmId)!;
    for (const eventKey of tally.droppedEventKeys) {
      const [eventObjectKey, presimKey] = cancelledArtifactKeys([eventKey], algorithm) as [string, string];
      const eventRes = await fetchArtifactFresh(origin, eventObjectKey, runId);
      if (eventRes.status === 404) {
        tally.absent += 1;
      } else if (eventRes.status !== 200 || eventRes.body === undefined) {
        tally.refused += 1;
        console.error(`refuse ${eventObjectKey}: origin answered ${eventRes.status}, not provably absent`);
        continue;
      } else {
        const reason = refusalReason(eventRes.body);
        if (reason !== undefined) {
          tally.refused += 1;
          console.error(`refuse ${eventObjectKey}: ${reason}`);
          continue;
        }
        if (execute) await deleteObject(BUCKET, eventObjectKey);
        tally.deleted += 1;
      }
      // Only spr publishes presim sidecars, so a 404 is normal.
      const presimRes = await fetchArtifactFresh(origin, presimKey, runId);
      if (presimRes.status === 404) {
        tally.absent += 1;
      } else if (presimRes.status === 200) {
        if (execute) await deleteObject(BUCKET, presimKey);
        tally.deleted += 1;
      } else {
        tally.refused += 1;
        console.error(`refuse ${presimKey}: origin answered ${presimRes.status}, not provably absent`);
      }
    }
  }

  console.log("season algorithm dropped list deleted absent refused");
  let totalDropped = 0;
  let totalLists = 0;
  let totalDeleted = 0;
  let totalRefused = 0;
  for (const t of tallies) {
    console.log(`${t.season} ${t.algorithmId} ${t.dropped} ${t.list} ${t.deleted} ${t.absent} ${t.refused}`);
    totalDropped += t.dropped;
    totalLists += t.list === "yes" ? 1 : 0;
    totalDeleted += t.deleted;
    totalRefused += t.refused;
  }
  console.log(`${execute ? "" : "DRY RUN, would "}rewrite ${totalLists} list(s) (${totalDropped} row(s) dropped) and delete ${totalDeleted} object(s); ${totalRefused} refused`);
  if (totalRefused > 0) process.exitCode = 1;
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
