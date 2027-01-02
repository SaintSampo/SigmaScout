/**
 * The payload budget: page ceilings, size statistics, and the `json budget` block in
 * `docs/publish-budget.md`. No filesystem access. To change a ceiling edit the constant; a test fails
 * until the doc agrees.
 */
import { join } from "node:path";
import type { PageKind } from "../wire/pageArtifacts.js";

export const PUBLISH_BUDGET_DOC_PATH = join("docs", "publish-budget.md");

/** Page kinds in the block's committed order. */
export const BUDGET_PAGE_KINDS = ["teams", "team", "events", "event", "compare"] as const satisfies readonly PageKind[];

/**
 * Per object byte ceiling per page kind, checked before upload, in dry runs too. Never widen a
 * ceiling to make a run pass.
 */
export const PAGE_BUDGET_MAX_BYTES: Readonly<Record<PageKind, number>> = Object.freeze({
  teams: 3_500_000,
  team: 500_000,
  events: 108_000,
  event: 350_000,
  compare: 20_000,
});

/** The as-of object families. Not `PageKind`s, so the budget block carries them in their own section. */
export const AS_OF_FAMILIES = ["asof", "asof-log", "asof-season", "asof-start"] as const;
export type AsOfFamily = (typeof AS_OF_FAMILIES)[number];

/**
 * Per object ceiling per as-of family: the largest object measured over all seasons times 1.4,
 * rounded up to the next 100,000. See `docs/publish-budget.md`.
 */
export const AS_OF_BUDGET_MAX_BYTES: Readonly<Record<AsOfFamily, number>> = Object.freeze({
  asof: 300_000,
  "asof-log": 1_900_000,
  "asof-season": 300_000,
  // `asof-start` grows each season: the carried state keeps every team it has seen.
  "asof-start": 1_100_000,
});

/** Throws `AsOfBudgetExceededError` when `bytes` is above the family's ceiling; exactly at the ceiling passes. */
export function assertWithinAsOfBudget(family: AsOfFamily, key: string, bytes: number, ceilings: Readonly<Record<AsOfFamily, number>> = AS_OF_BUDGET_MAX_BYTES): void {
  const ceiling = ceilings[family];
  if (bytes > ceiling) throw new AsOfBudgetExceededError(family, key, bytes, ceiling);
}

export class AsOfBudgetExceededError extends Error {
  constructor(
    readonly family: AsOfFamily,
    readonly key: string,
    readonly bytes: number,
    readonly ceiling: number
  ) {
    super(`publish budget exceeded: ${family} object ${key} is ${bytes} bytes, above its ${ceiling}-byte ceiling (AS_OF_BUDGET_MAX_BYTES) — shrink the object; never widen the ceiling to make a run pass`);
    this.name = "AsOfBudgetExceededError";
  }
}

export interface PublishedObjectRecord {
  readonly pageKind: PageKind;
  readonly key: string;
  readonly bytes: number;
}

export interface PageKindSizeStats {
  readonly count: number;
  readonly medianBytes: number;
  readonly p95Bytes: number;
  readonly maxBytes: number;
  readonly largestKey: string;
}

export function percentileOf(sortedAscending: readonly number[], p: number): number {
  if (sortedAscending.length === 0) return 0;
  const idx = Math.min(sortedAscending.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAscending.length) - 1));
  return sortedAscending[idx]!;
}

/** Size stats per page kind, as recorded in the budget block. */
export function computeSizeStats<K extends string = PageKind>(
  records: readonly { readonly pageKind: K; readonly key: string; readonly bytes: number }[]
): Partial<Record<K, PageKindSizeStats>> {
  const byKind = new Map<K, { readonly pageKind: K; readonly key: string; readonly bytes: number }[]>();
  for (const record of records) {
    const list = byKind.get(record.pageKind) ?? [];
    list.push(record);
    byKind.set(record.pageKind, list);
  }
  const result: Partial<Record<K, PageKindSizeStats>> = {};
  for (const [kind, list] of byKind) {
    const sorted = [...list].sort((a, b) => a.bytes - b.bytes);
    const bytesSorted = sorted.map((r) => r.bytes);
    const largest = sorted[sorted.length - 1]!;
    result[kind] = {
      count: sorted.length,
      medianBytes: percentileOf(bytesSorted, 50),
      p95Bytes: percentileOf(bytesSorted, 95),
      maxBytes: largest.bytes,
      largestKey: largest.key,
    };
  }
  return result;
}

export class PublishBudgetExceededError extends Error {
  constructor(
    readonly pageKind: PageKind,
    readonly key: string,
    readonly bytes: number,
    readonly ceiling: number
  ) {
    super(
      `publish budget exceeded: ${pageKind} object ${key} is ${bytes} bytes, above its ${ceiling}-byte ceiling ` +
        `(PAGE_BUDGET_MAX_BYTES.${pageKind}) — shrink the artifact; never widen the ceiling to make a run pass`
    );
    this.name = "PublishBudgetExceededError";
  }
}

/** Throws `PublishBudgetExceededError` when `bytes` is above `ceilings[pageKind]`; exactly at the ceiling passes. */
export function assertWithinPageBudget(pageKind: PageKind, key: string, bytes: number, ceilings: Readonly<Record<PageKind, number>>): void {
  const ceiling = ceilings[pageKind];
  if (bytes > ceiling) throw new PublishBudgetExceededError(pageKind, key, bytes, ceiling);
}

/**
 * `v1/district/{districtKey}.json` per team ceiling: the measured 2026pnw bytes per team times 1.4.
 * The per team limit catches bloat that the absolute one would hide in a small district.
 */
export const DISTRICT_DETAIL_MAX_BYTES_PER_TEAM = 1_700;

/** Absolute ceiling for the same object: the per team figure times 750 teams, a design margin. */
export const DISTRICT_DETAIL_MAX_BYTES = 1_300_000;

/** `v1/district-presim/{districtKey}/{eventKey}.json`: the largest measured sidecar times FiM's roster scale and 1.4. */
export const DISTRICT_PRESIM_MAX_BYTES = 1_300_000;

/** `v1/districts/{year}.json`, the district picker index: the measured size times 1.4 and a 10x district count margin. */
export const DISTRICTS_INDEX_MAX_BYTES = 30_000;

export class DistrictBudgetExceededError extends Error {
  constructor(
    readonly key: string,
    readonly bytes: number,
    readonly ceiling: number
  ) {
    super(`district publish budget exceeded: object ${key} is ${bytes} bytes, above its ${ceiling}-byte ceiling — shrink the artifact; never widen the ceiling to make a run pass`);
    this.name = "DistrictBudgetExceededError";
  }
}

/**
 * Throws above `ceiling`; exactly at it passes. `packages/harness/publishDistricts.ts` calls it before upload.
 */
export function assertWithinDistrictBudget(key: string, bytes: number, ceiling: number): void {
  if (bytes > ceiling) throw new DistrictBudgetExceededError(key, bytes, ceiling);
}

const BUDGET_BLOCK_PATTERN = /```json budget\r?\n([\s\S]*?)\r?\n```/;

export class PublishBudgetParseError extends Error {
  constructor(reason: string) {
    super(`payloadBudget: could not read the machine-readable "json budget" block from ${PUBLISH_BUDGET_DOC_PATH} — ${reason}`);
    this.name = "PublishBudgetParseError";
  }
}

export interface PublishBudgetPageEntry {
  count: number;
  medianBytes: number;
  p95Bytes: number;
  maxBytes: number;
  budgetMaxBytes: number;
  largestKey: string;
}

export interface PublishBudget {
  measuredAt: string;
  run: string;
  pages: Record<string, PublishBudgetPageEntry>;
  /** Present once a run has published as-of objects. */
  asOf?: Record<string, PublishBudgetPageEntry>;
}

/** Parses the fenced `json budget` block; a missing or bad block throws, never skips. */
export function parsePublishBudget(markdown: string): PublishBudget {
  const match = BUDGET_BLOCK_PATTERN.exec(markdown);
  if (!match) {
    throw new PublishBudgetParseError(`no fenced \`\`\`json budget block found`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]!);
  } catch (err) {
    throw new PublishBudgetParseError(`the block did not parse as JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parsed as PublishBudget;
}

export interface RenderPublishBudgetParams {
  readonly measuredAt: string;
  readonly run: string;
  readonly pages: Partial<Record<PageKind, PageKindSizeStats>>;
  /** The as-of families' stats. Absent (or empty) when the run published none, which writes no `asOf` section. */
  readonly asOf?: Partial<Record<AsOfFamily, PageKindSizeStats>>;
}

function budgetEntry(stats: PageKindSizeStats, budgetMaxBytes: number): PublishBudgetPageEntry {
  return {
    count: stats.count,
    medianBytes: stats.medianBytes,
    p95Bytes: stats.p95Bytes,
    maxBytes: stats.maxBytes,
    budgetMaxBytes,
    largestKey: stats.largestKey,
  };
}

/**
 * Renders the block with keys in committed order. Throws when a page kind is missing, so a partial run
 * cannot overwrite the full record. An as-of family may be absent: a pre kickoff run writes no index
 * or log.
 */
export function renderPublishBudgetBlock(params: RenderPublishBudgetParams): string {
  const pages: Record<string, PublishBudgetPageEntry> = {};
  for (const kind of BUDGET_PAGE_KINDS) {
    const stats = params.pages[kind];
    if (stats === undefined) {
      throw new Error(`renderPublishBudgetBlock: the run measured no "${kind}" objects — a budget block needs all of ${BUDGET_PAGE_KINDS.join(", ")}`);
    }
    pages[kind] = budgetEntry(stats, PAGE_BUDGET_MAX_BYTES[kind]);
  }
  const block: PublishBudget = { measuredAt: params.measuredAt, run: params.run, pages };
  const asOfStats = params.asOf ?? {};
  if (Object.keys(asOfStats).length > 0) {
    const asOf: Record<string, PublishBudgetPageEntry> = {};
    for (const family of AS_OF_FAMILIES) {
      const stats = asOfStats[family];
      if (stats !== undefined) asOf[family] = budgetEntry(stats, AS_OF_BUDGET_MAX_BYTES[family]);
    }
    block.asOf = asOf;
  }
  return "```json budget\n" + JSON.stringify(block, null, 2) + "\n```";
}

/** Replaces the existing fenced block in `markdown` with `block`, leaving every byte outside the fence unchanged. */
export function replacePublishBudgetBlock(markdown: string, block: string): string {
  const match = /```json budget\r?\n[\s\S]*?\r?\n```/.exec(markdown);
  if (!match) {
    throw new PublishBudgetParseError(`no fenced \`\`\`json budget block found to replace`);
  }
  return markdown.slice(0, match.index) + block + markdown.slice(match.index + match[0].length);
}
