/**
 * The D1 seed as objects in R2, so the Worker can load it itself when a publish lands.
 *
 * The publisher writes the state rows in chunks and an index that names them, all before the
 * manifest that announces the generation. The Worker reads the index, loads the chunks, and
 * writes the status object when it is done.
 *
 * Worker safe: no zod, no Node built in.
 */
import type { StateRow } from "./stateSnapshot.js";

export const SEED_BUNDLE_SCHEMA_VERSION = 1;

/** Small enough to parse comfortably inside a Worker, large enough that a season is a few dozen objects. */
export const SEED_CHUNK_MAX_BYTES = 1_000_000;

export const SEED_STATUS_KEY = "v1/manifest/seed-status.json";

export function seedIndexKey(generation: string): string {
  return `v1/seed/${generation}/index.json`;
}

export function seedChunkKey(generation: string, algorithmId: string, chunk: number): string {
  return `v1/seed/${generation}/${algorithmId}-${chunk}.json`;
}

export interface SeedCursor {
  readonly eventKey: string;
  /** `null` for a probe only window with no matches. */
  readonly lastFoldedMatchKey: string | null;
}

export interface SeedIndex {
  readonly schemaVersion: number;
  readonly generation: string;
  readonly computedAt: string;
  /** Each algorithm's chunk count and row total. Its rows are replaced whole. */
  readonly algorithms: readonly { readonly id: string; readonly chunks: number; readonly rows: number }[];
  readonly cursors: readonly SeedCursor[];
}

/** Written by the Worker once a generation is loaded. */
export interface SeedStatus {
  readonly generation: string;
  readonly loadedAt: string;
  readonly rows: number;
}

/** Splits rows into chunks of at most `maxBytes` of `stateJson`, keeping their order. Never an empty chunk. */
export function chunkStateRows(rows: readonly StateRow[], maxBytes: number = SEED_CHUNK_MAX_BYTES): StateRow[][] {
  const chunks: StateRow[][] = [];
  let current: StateRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = row.stateJson.length + 200;
    if (current.length > 0 && bytes + size > maxBytes) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** The index as parsed JSON, or `undefined` if it is not one this code can load. */
export function parseSeedIndex(text: string): SeedIndex | undefined {
  try {
    const value = JSON.parse(text) as Partial<SeedIndex>;
    if (value.schemaVersion !== SEED_BUNDLE_SCHEMA_VERSION) return undefined;
    if (typeof value.generation !== "string" || typeof value.computedAt !== "string") return undefined;
    if (!Array.isArray(value.algorithms) || !Array.isArray(value.cursors)) return undefined;
    return value as SeedIndex;
  } catch {
    return undefined;
  }
}
