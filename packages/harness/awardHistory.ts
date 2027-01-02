/**
 * A team's award history, read from the corpus. The district publisher and the award slate
 * measurement both count through these, so a published count and a measured one agree.
 */
import { selectEventAwardsAllForYear, type Corpus } from "../ingest/db.js";
import { DISTRICT_POINT_AWARD_VALUES } from "../core/districts/awardBaseRates.js";

/** Award seasons required before a season's lifts are measured and its profiles published. */
export const MIN_PRIOR_DISTRICT_SEASONS = 3;

/** `teamKey` is null for a person only award. */
export interface AwardInstance {
  readonly year: number;
  readonly eventKey: string;
  readonly awardType: number;
  readonly teamKey: string | null;
}

export function loadAwardInstances(db: Corpus, season: number): AwardInstance[] {
  return selectEventAwardsAllForYear(db, season).map((row) => ({
    year: row.year,
    eventKey: row.eventKey,
    awardType: row.awardType,
    teamKey: row.teamKey,
  }));
}

interface TeamRookieYearRow {
  team_key: string;
  rookie_year: number | null;
}

/** teamKey to `rookie_year`, non null rows only. A missing key means the rookie state is unknown. */
export function loadRookieYears(db: Corpus): Map<string, number> {
  const rows = db.prepare(`SELECT team_key, rookie_year FROM teams`).all() as TeamRookieYearRow[];
  const out = new Map<string, number>();
  for (const row of rows) {
    if (row.rookie_year === null || !Number.isFinite(row.rookie_year)) continue;
    out.set(row.team_key, row.rookie_year);
  }
  return out;
}

/**
 * Distinct `(year, eventKey)` wins of one award type strictly before
 * `beforeYear`. Distinct because one award can be several rows.
 */
export function priorAwardTypeCount(
  instances: readonly AwardInstance[],
  teamKey: string,
  awardType: number,
  beforeYear: number
): number {
  const seen = new Set<string>();
  for (const instance of instances) {
    if (instance.teamKey !== teamKey) continue;
    if (instance.year >= beforeYear) continue;
    if (instance.awardType !== awardType) continue;
    seen.add(`${instance.year}|${instance.eventKey}`);
  }
  return seen.size;
}

/** Prior Impact wins. */
export function priorImpactWinCount(instances: readonly AwardInstance[], teamKey: string, beforeYear: number): number {
  return priorAwardTypeCount(instances, teamKey, 0, beforeYear);
}

/**
 * Distinct wins of the point paying team awards at any event in all seasons
 * strictly before `season`. Published as `priorJudgedAwards`. The measurement,
 * scorer and publisher all use this one helper.
 */
export function priorDecorationCount(instances: readonly AwardInstance[], teamKey: string, season: number): number {
  const seen = new Set<string>();
  for (const instance of instances) {
    if (instance.teamKey !== teamKey || instance.year >= season) continue;
    if (!DISTRICT_POINT_AWARD_VALUES.has(instance.awardType)) continue;
    seen.add(`${String(instance.year)}|${instance.eventKey}|${String(instance.awardType)}`);
  }
  return seen.size;
}
