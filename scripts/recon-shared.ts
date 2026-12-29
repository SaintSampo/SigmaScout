/**
 * Shared code for the three TBA `score_breakdown` probes (`recon-*.ts`). No season
 * is hard coded. The API key arrives through `tsx --env-file=.env`.
 */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseSeasonsRange } from "../packages/harness/publish.js";

export const TBA_BASE = "https://www.thebluealliance.com/api/v3";

/** Give the key to callers only, never to a log, a message or a document. */
export function tbaApiKey(): string {
  const key = process.env["TBA_API_KEY"];
  if (!key) {
    throw new Error("TBA_API_KEY is not set in the environment. Populate .env from .env.example and re-run.");
  }
  return key;
}

/** Throws on a bad response, so a bad event list fails the whole run. */
export async function tbaGet<T>(path: string, apiKey: string): Promise<T> {
  const res = await fetch(`${TBA_BASE}${path}`, { headers: { "X-TBA-Auth-Key": apiKey } });
  if (!res.ok) throw new Error(`TBA ${path} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Null on a bad response, so a season walk can skip one bad event. */
export async function tbaGetOrNull<T>(path: string, apiKey: string): Promise<T | null> {
  const res = await fetch(`${TBA_BASE}${path}`, { headers: { "X-TBA-Auth-Key": apiKey } });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

/**
 * In-season event types (no offseason 99 or preseason 100), for the fields and
 * rates probes. It differs from `EVENT_TYPE_TIERS` on purpose. Do not unify them:
 * it would move every number in both committed documents in docs/data.
 */
export const IN_SEASON_EVENT_TYPES: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 6]);

/**
 * event_type to tier, for the thresholds probe only. Unlike
 * `IN_SEASON_EVENT_TYPES` it admits preseason (100). Do not unify them.
 */
export const EVENT_TYPE_TIERS: Readonly<Record<number, string>> = {
  0: "base",
  1: "base",
  100: "base",
  2: "districtChampionship",
  5: "districtChampionship",
  3: "championship",
  4: "championship",
};

export function classify(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** "14.7%", or "n/a" when the denominator is zero. */
export function pctOf(n: number, d: number): string {
  return d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`;
}

/** A 0 to 1 ratio as "98.05%". */
export function pctRatio(x: number): string {
  return `${(100 * x).toFixed(2)}%`;
}

/** Every season is spelled out, so a gapped run and a full range never share a filename. */
export function seasonsSlug(seasons: readonly number[]): string {
  return [...seasons].sort((a, b) => a - b).join("-");
}

/** These stems differ from the committed evidence stems, so a derived path can never overwrite one. */
export function deriveOutputPath(stem: string, seasons: readonly number[], override?: string): string {
  if (override) return override;
  return `docs/data/${stem}-${seasonsSlug(seasons)}.md`;
}

/** Refuses text holding the API key, and refuses to overwrite a file without `force`. */
export async function writeReconDoc(path: string, doc: string, apiKey: string, force: boolean): Promise<void> {
  if (doc.includes(apiKey)) {
    throw new Error("REFUSING TO WRITE: generated document contains the API key.");
  }
  if (existsSync(path) && !force) {
    throw new Error(`REFUSING TO WRITE: ${path} already exists. Pass --force to overwrite.`);
  }
  await writeFile(path, doc, "utf8");
}

export interface ReconArgs {
  seasons: number[];
  out: string | undefined;
  force: boolean;
  events: string[] | undefined;
  top: number | undefined;
}

const SEASONS_GRAMMAR =
  '--seasons is required. Accepts a single year like "2020", a range like "2019-2020", or a comma-separated list of these, e.g. "2019,2020,2022-2026".';

/** The CLI arguments every probe accepts. Seasons use the publisher's own parser, so copies cannot drift. */
export function parseReconArgs(argv: readonly string[]): ReconArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      seasons: { type: "string" },
      out: { type: "string" },
      force: { type: "boolean", default: false },
      events: { type: "string" },
      top: { type: "string" },
    },
  });

  if (!values.seasons) {
    throw new Error(SEASONS_GRAMMAR);
  }

  const seasons = parseSeasonsRange(values.seasons);
  const events = values.events
    ? values.events
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : undefined;
  const top = values.top !== undefined ? Number.parseInt(values.top, 10) : undefined;

  return { seasons, out: values.out, force: values.force ?? false, events, top };
}
