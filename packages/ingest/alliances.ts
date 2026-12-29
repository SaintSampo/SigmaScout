/**
 * TBA `/event/{key}/alliances` to per alliance records. A `null` body (no
 * alliance structure) and an empty array (no selection held) both give `[]`.
 */
import { z } from "zod";
import type { TbaAllianceResponse } from "./schemas.js";

/** The caller supplies `eventKey` and `fetchedAt`. */
export interface NormalizedEventAlliance {
  allianceNumber: number;
  name: string | null;
  picks: string[];
  declines: string[];
  statusRaw: string | null;
}

/**
 * - `allianceNumber` is the array position (TBA's seed order). Never parse it
 *   from `name`, which is sometimes absent.
 * - A missing, `null` or empty `name` becomes `null`. Do not invent a label.
 * - `picks[0]` is the captain; a 4th team is `picks[3]`.
 * - Entries with no picks (unfilled slots) are dropped, because
 *   `event_alliances` forbids them. Numbers are assigned first.
 * - `statusRaw` keeps TBA's `status` verbatim.
 */
export function normalizeEventAlliances(response: TbaAllianceResponse | null): NormalizedEventAlliance[] {
  if (response === null || response.length === 0) return [];
  return response
    .map((entry, i) => ({
      allianceNumber: i + 1,
      name: entry.name === undefined || entry.name === null || entry.name === "" ? null : entry.name,
      picks: entry.picks,
      declines: entry.declines,
      statusRaw: entry.status === undefined ? null : JSON.stringify(entry.status),
    }))
    .filter((alliance) => alliance.picks.length > 0);
}

// Kept here, not in `corpus/db.ts`, so the Worker can use it without
// `better-sqlite3`.

/**
 * The part of TBA's `status` we read. Unknown keys are ignored, so every
 * `playoff_type` shape passes if `record` is well formed.
 */
const AllianceStatusSchema = z.object({
  record: z.object({
    wins: z.number().int().nonnegative(),
    losses: z.number().int().nonnegative(),
    ties: z.number().int().nonnegative(),
  }),
});

/**
 * The playoff record from `event_alliances.status_raw`, or `null` if absent,
 * unparseable or another shape. Never default to 0-0-0: that looks like a real
 * result.
 */
export function parseAllianceRecord(statusRaw: string | null): { wins: number; losses: number; ties: number } | null {
  if (statusRaw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(statusRaw);
  } catch {
    return null;
  }
  const result = AllianceStatusSchema.safeParse(parsed);
  return result.success ? result.data.record : null;
}
