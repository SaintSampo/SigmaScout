/**
 * Shared district award words: decoration buckets, rookie state, district point
 * values and the award point support. No I/O. No award prediction goes anywhere
 * near `locks.ts`: a Locked verdict stays a guarantee.
 */

/** How decorated a team already was, by its count of prior judged awards. */
export type DecorationBucket = "none" | "one-or-two" | "three-or-more";

/** The three buckets in print order. */
export const DECORATION_BUCKETS: readonly DecorationBucket[] = ["none", "one-or-two", "three-or-more"];

/** `"unknown"` is its own state: TBA has a null `rookie_year` for real teams. */
export type RookieState = "rookie" | "veteran" | "unknown";

/** The three rookie states in print order. */
export const ROOKIE_STATES: readonly RookieState[] = ["rookie", "veteran", "unknown"];

/**
 * Every TEAM award that pays district points at a district event, with the
 * points before the tier weight. A decoration is one of these and nothing else.
 * A positive list, so a new award type is excluded until shown to pay points.
 * `scripts/measureAwardSlate.ts` checks the values against TBA's `award_points`.
 */
export const DISTRICT_POINT_AWARD_VALUES: ReadonlyMap<number, number> = new Map([
  [0, 10],
  [9, 8],
  [10, 8],
  [11, 5],
  [13, 5],
  [15, 5],
  [16, 5],
  [17, 5],
  [18, 5],
  [20, 5],
  [21, 5],
  [22, 5],
  [27, 5],
  [29, 5],
  [30, 5],
  [71, 5],
  [82, 5],
  [83, 5],
]);

/**
 * The award point values a district team event can take. The last one means
 * "15 or more", so a larger stack cannot fall outside.
 */
export const AWARD_POINT_SUPPORT: readonly number[] = [0, 5, 8, 10, 13, 15];

/** Fewest observations before a class gets its own measured number; below it the lookup falls back. */
export const MIN_CELL_OBSERVATIONS = 100;

/** Which fallback a lookup landed on: the exact class, the bucket pooled, or the whole season. */
export type AwardBaseRateSource = "cell" | "bucket-pooled" | "season-pooled";

/** Shared so the script and the module agree on the key. */
export function cellKey(bucket: DecorationBucket, rookieState: RookieState): string {
  return `${bucket}|${rookieState}`;
}

export function decorationBucket(priorJudgedAwardCount: number): DecorationBucket {
  if (priorJudgedAwardCount <= 0) return "none";
  if (priorJudgedAwardCount <= 2) return "one-or-two";
  return "three-or-more";
}

export function rookieStateFor(rookieYear: number | null | undefined, season: number): RookieState {
  if (rookieYear === null || rookieYear === undefined || !Number.isFinite(rookieYear)) return "unknown";
  return rookieYear >= season ? "rookie" : "veteran";
}

/** Index into `AWARD_POINT_SUPPORT`, or `undefined` for a value it does not cover. Never round to a neighbour. */
export function awardPointsBucketIndex(points: number): number | undefined {
  if (!Number.isFinite(points)) return undefined;
  if (points >= 15) return AWARD_POINT_SUPPORT.length - 1;
  const index = AWARD_POINT_SUPPORT.indexOf(points);
  return index === -1 ? undefined : index;
}
