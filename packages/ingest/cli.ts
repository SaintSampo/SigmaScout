/**
 * TBA backfill into the local corpus.
 *
 *   pnpm ingest --years 2022-2026        (also --year 2024, --event 2024casj)
 *   pnpm ingest:media | ingest:rankings | ingest:alliances | ingest:districts
 *   pnpm ingest:event-teams | ingest:awards | ingest:awards-all | ingest:teams
 *
 * `--force` bypasses the ETag cache. A 304 carries no body, so backfilling a new
 * column onto an ingested season needs it. `--events-only` and `ingest:teams`
 * never use the cache. `--years` takes one contiguous range, so the 2021 gap
 * needs two runs.
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  findIncompleteIngestRuns,
  openCorpus,
  readEtag,
  recordIngestRun,
  replaceEventAwardsAll,
  selectDistrictsForYear,
  selectTeamKeysForYear,
  selectTeamMediaForYear,
  upsertDistrict,
  deleteDistrictsNotListed,
  upsertDistrictRanking,
  upsertEvent,
  upsertEventAlliance,
  upsertEventAward,
  upsertEventRanking,
  upsertEventTeam,
  upsertMatch,
  upsertTeam,
  upsertTeamMedia,
  writeEtag,
  type Corpus,
} from "./db.js";
import { normalizeEventAlliances } from "./alliances.js";
import { eventAwardsAllEtagKey, normalizeEventAwardsAll, selectAllEventKeysForYear } from "./awardsAll.js";
import { eventTeamsUrlFor, selectOfficialEventKeysForYear } from "./eventTeams.js";
import { normalizeDistricts, normalizeDistrictRankings, normalizeEventAwards } from "./districts.js";
import { pickRobotPhotoUrl } from "./media.js";
import { normalizeEvent, normalizeMatch } from "./normalize.js";
import { ingestEventsSkippingNotFound } from "./perEvent.js";
import { normalizeEventRankings } from "./rankings.js";
import {
  tbaAllianceResponseSchema,
  tbaDistrictListSchema,
  tbaDistrictRankingsResponseSchema,
  tbaEventAwardsResponseSchema,
  tbaEventListSchema,
  tbaEventRankingsResponseSchema,
  tbaEventSchema,
  tbaKeysResponseSchema,
  tbaMatchListSchema,
  tbaMediaListSchema,
  tbaStatusSchema,
  tbaTeamListSchema,
} from "./schemas.js";
import {
  fetchAllTeams,
  fetchDistrictEventKeys,
  fetchDistrictRankings,
  fetchDistrictsList,
  fetchEventAlliances,
  fetchEventAwards,
  fetchEventDetail,
  fetchEventMatches,
  fetchEventRankings,
  fetchEventsList,
  fetchEventTeamKeys,
  fetchStatus,
  fetchTeamMedia,
  TbaRequestCounter,
  type TbaClientContext,
} from "./tbaClient.js";
import { ROSTER_ONLY_SEASONS } from "../wire/seasons.js";

const CORPUS_PATH = "data/corpus.sqlite";

function tbaApiKey(): string {
  const key = process.env["TBA_API_KEY"];
  if (!key) {
    throw new Error("TBA_API_KEY is not set in the environment. Populate .env from .env.example.");
  }
  return key;
}

interface CliOptions {
  seasonStart: number;
  seasonEnd: number;
  eventKey: string | undefined;
  force: boolean;
  /** Refresh only /events/{year}. */
  eventsOnly: boolean;
  /** Only team_media. */
  mediaOnly: boolean;
  /** Only event_rankings. */
  rankingsOnly: boolean;
  /** Only event_alliances. */
  alliancesOnly: boolean;
  /** Districts, district rankings, event_teams and awards for district events. */
  districtsOnly: boolean;
  /** Only event_awards, for district events already in the corpus. */
  awardsOnly: boolean;
  /** Only event_teams, for every official event. */
  eventTeamsOnly: boolean;
  /** Only the `teams` table, which fills `rookie_year`. */
  teamsOnly: boolean;
  /** Only event_awards_all: every award type at every event. `awardsOnly` must stay narrow because `qualification.ts` throws on other types. */
  awardsAllOnly: boolean;
}

function parseYearsRange(spec: string): [number, number] {
  const match = /^(\d{4})-(\d{4})$/.exec(spec.trim());
  if (!match) {
    throw new Error(`--years must look like "2022-2026", got "${spec}"`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (start > end) {
    throw new Error(`--years range start (${start}) must not be after end (${end})`);
  }
  return [start, end];
}

function parseCliOptions(): CliOptions {
  const { values } = parseArgs({
    options: {
      years: { type: "string" },
      year: { type: "string" },
      event: { type: "string" },
      force: { type: "boolean", default: false },
      "events-only": { type: "boolean", default: false },
      "media-only": { type: "boolean", default: false },
      "rankings-only": { type: "boolean", default: false },
      "alliances-only": { type: "boolean", default: false },
      "districts-only": { type: "boolean", default: false },
      "awards-only": { type: "boolean", default: false },
      "event-teams-only": { type: "boolean", default: false },
      "awards-all-only": { type: "boolean", default: false },
      "teams-only": { type: "boolean", default: false },
      "roster-seasons": { type: "boolean", default: false },
    },
  });
  // The seasons listed before their game is known, so no command has to name the year.
  if (values["roster-seasons"]) {
    if (ROSTER_ONLY_SEASONS.length === 0) throw new Error("--roster-seasons: every listed season has game rules; there is no roster-only season");
    values.years = `${ROSTER_ONLY_SEASONS[0]!}-${ROSTER_ONLY_SEASONS.at(-1)!}`;
  }
  const eventsOnly = values["events-only"] ?? false;
  const mediaOnly = values["media-only"] ?? false;
  const rankingsOnly = values["rankings-only"] ?? false;
  const alliancesOnly = values["alliances-only"] ?? false;
  const districtsOnly = values["districts-only"] ?? false;
  const awardsOnly = values["awards-only"] ?? false;
  const eventTeamsOnly = values["event-teams-only"] ?? false;
  const awardsAllOnly = values["awards-all-only"] ?? false;
  const teamsOnly = values["teams-only"] ?? false;

  if (values.event) {
    return {
      seasonStart: 0,
      seasonEnd: 0,
      eventKey: values.event,
      force: values.force ?? false,
      eventsOnly,
      mediaOnly,
      rankingsOnly,
      alliancesOnly,
      districtsOnly,
      awardsOnly,
      eventTeamsOnly,
      awardsAllOnly,
      teamsOnly,
    };
  }
  if (values.years) {
    const [seasonStart, seasonEnd] = parseYearsRange(values.years);
    return {
      seasonStart,
      seasonEnd,
      eventKey: undefined,
      force: values.force ?? false,
      eventsOnly,
      mediaOnly,
      rankingsOnly,
      alliancesOnly,
      districtsOnly,
      awardsOnly,
      eventTeamsOnly,
      awardsAllOnly,
      teamsOnly,
    };
  }
  if (values.year) {
    const year = Number(values.year);
    if (!Number.isInteger(year)) throw new Error(`--year must be an integer, got "${values.year}"`);
    return {
      seasonStart: year,
      seasonEnd: year,
      eventKey: undefined,
      force: values.force ?? false,
      eventsOnly,
      mediaOnly,
      rankingsOnly,
      alliancesOnly,
      districtsOnly,
      awardsOnly,
      eventTeamsOnly,
      awardsAllOnly,
      teamsOnly,
    };
  }
  throw new Error("One of --years, --year, or --event is required");
}

/** Cached ETag, unless --force. */
function cachedEtagFor(db: Corpus, url: string, force: boolean): string | undefined {
  return force ? undefined : readEtag(db, url);
}

async function ingestEvent(
  db: Corpus,
  ctx: TbaClientContext,
  eventKey: string,
  force: boolean
): Promise<void> {
  const matchesUrl = `/event/${eventKey}/matches`;
  const result = await fetchEventMatches(ctx, eventKey, cachedEtagFor(db, matchesUrl, force));
  if (result.status === 304) {
    console.log(`  ${matchesUrl}: 304 Not Modified`);
    return;
  }

  console.log(`  ${matchesUrl}: 200 OK`);
  const rawMatches = tbaMatchListSchema.parse(result.body);
  const eventRow = db
    .prepare("SELECT start_date FROM events WHERE event_key = ?")
    .get(eventKey) as { start_date: string } | undefined;
  const startDate = eventRow?.start_date ?? new Date().toISOString();

  for (const rawMatch of rawMatches) {
    upsertMatch(db, normalizeMatch(rawMatch, startDate));
  }
  if (result.etag) writeEtag(db, matchesUrl, result.etag);
}

/**
 * Upserts every team page of one season. The null `rookie_year` count shows
 * whether the field really arrived.
 */
async function upsertSeasonTeams(
  db: Corpus,
  ctx: TbaClientContext,
  year: number
): Promise<{ upserted: number; nullRookieYear: number }> {
  const teamPages = await fetchAllTeams(ctx, year);
  let upserted = 0;
  let nullRookieYear = 0;
  for (const page of teamPages) {
    const rawTeams = tbaTeamListSchema.parse(page.body);
    for (const rawTeam of rawTeams) {
      const rookieYear = rawTeam.rookie_year ?? null;
      upsertTeam(db, {
        teamKey: rawTeam.key,
        teamNumber: rawTeam.team_number,
        nickname: rawTeam.nickname,
        rookieYear,
      });
      upserted++;
      if (rookieYear === null) nullRookieYear++;
    }
  }
  return { upserted, nullRookieYear };
}

async function ingestSeason(
  db: Corpus,
  ctx: TbaClientContext,
  year: number,
  force: boolean
): Promise<void> {
  console.log(`Season ${year}: fetching teams...`);
  const teamCounts = await upsertSeasonTeams(db, ctx, year);
  console.log(
    `Season ${year}: ${teamCounts.upserted} teams upserted ` +
      `(${teamCounts.nullRookieYear} with a null rookie_year)`
  );

  const eventsUrl = `/events/${year}`;
  const eventsResult = await fetchEventsList(ctx, year, cachedEtagFor(db, eventsUrl, force));
  let eventKeys: string[];
  if (eventsResult.status === 304) {
    console.log(`  ${eventsUrl}: 304 Not Modified`);
    eventKeys = (
      db.prepare("SELECT event_key FROM events WHERE year = ?").all(year) as { event_key: string }[]
    ).map((r) => r.event_key);
  } else {
    console.log(`  ${eventsUrl}: 200 OK`);
    const rawEvents = tbaEventListSchema.parse(eventsResult.body);
    for (const rawEvent of rawEvents) {
      upsertEvent(db, normalizeEvent(rawEvent));
    }
    if (eventsResult.etag) writeEtag(db, eventsUrl, eventsResult.etag);
    eventKeys = rawEvents.map((e) => e.key);
  }

  console.log(`Season ${year}: ${eventKeys.length} events`);
  const skipped = await ingestEventsSkippingNotFound(eventKeys, (eventKey) => ingestEvent(db, ctx, eventKey, force));
  if (skipped.length > 0) console.log(`Season ${year}: skipped ${skipped.length} event(s) TBA answered 404 for: ${skipped.join(", ")}`);
}

/**
 * Refreshes only the `teams` table. No `force`: `fetchAllTeams` sends no ETag,
 * because a 304 would hide the empty page that ends pagination.
 */
async function ingestSeasonTeamsOnly(db: Corpus, ctx: TbaClientContext, year: number): Promise<void> {
  const { upserted, nullRookieYear } = await upsertSeasonTeams(db, ctx, year);
  console.log(
    `Season ${year}: ${upserted} teams upserted ` +
      `(${nullRookieYear} with a null rookie_year) (teams-only refresh)`
  );
}

async function ingestSeasonEventsOnly(db: Corpus, ctx: TbaClientContext, year: number): Promise<void> {
  const eventsUrl = `/events/${year}`;
  const eventsResult = await fetchEventsList(ctx, year, undefined);
  if (eventsResult.status !== 200) {
    // Unreachable: with no cached ETag the fetch returns 200 or throws.
    throw new Error(`Unexpected non-200 status while refreshing events metadata for ${year}`);
  }
  console.log(`  ${eventsUrl}: 200 OK`);
  const rawEvents = tbaEventListSchema.parse(eventsResult.body);
  for (const rawEvent of rawEvents) {
    upsertEvent(db, normalizeEvent(rawEvent));
  }
  if (eventsResult.etag) writeEtag(db, eventsUrl, eventsResult.etag);
  console.log(`Season ${year}: ${rawEvents.length} events (events-only refresh)`);
}

/**
 * Stores each team's robot photo URL (or null) in `team_media`. Offseason is
 * excluded, matching what the publisher counts.
 */
async function ingestSeasonMediaOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const teamKeys = selectTeamKeysForYear(db, year, { excludeOffseason: true });
  let freshCount = 0;
  let cacheHitCount = 0;
  let notFoundCount = 0;

  for (const teamKey of teamKeys) {
    const mediaUrl = `/team/${teamKey}/media/${year}`;
    let result: Awaited<ReturnType<typeof fetchTeamMedia>>;
    try {
      result = await fetchTeamMedia(ctx, teamKey, year, cachedEtagFor(db, mediaUrl, force));
    } catch (err) {
      // A placeholder alliance slot such as `frc0` 404s. That means no media,
      // not schema drift, so skip it.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        notFoundCount++;
        console.log(`  ${mediaUrl}: 404 Not Found, skipping (no corpus teams row for this key)`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    freshCount++;
    const rawMedia = tbaMediaListSchema.parse(result.body);
    const picked = pickRobotPhotoUrl(rawMedia);
    upsertTeamMedia(db, {
      teamKey,
      year,
      imageUrl: picked?.imageUrl ?? null,
      mediaType: picked?.mediaType ?? null,
      fetchedAt: new Date().toISOString(),
    });
    if (result.etag) writeEtag(db, mediaUrl, result.etag);
  }

  // Count from the corpus, not this run's tally: a resumed run would under
  // report because earlier photos show up as cache hits.
  const storedMedia = selectTeamMediaForYear(db, year);
  const totalStored = storedMedia.size;
  const totalWithPhoto = [...storedMedia.values()].filter((m) => m.imageUrl !== null).length;

  console.log(
    `Season ${year}: ${teamKeys.length} teams (${notFoundCount} 404s skipped), ` +
      `${freshCount} fresh / ${cacheHitCount} cache hits this run, ` +
      `${totalWithPhoto}/${totalStored} resolved photos in corpus ` +
      `(${totalStored > 0 ? ((totalWithPhoto / totalStored) * 100).toFixed(1) : "0.0"}%)`
  );
}

/**
 * Stores every event's standings (offseason included) with TBA's own record and
 * ranking score. TBA's record accounts for DQs and surrogates, so never derive
 * it from matches.
 *
 * Some remote events rank second robot keys (`frc1165B`) with no `teams` row.
 * The foreign key would fail, so those rows are skipped and counted.
 *
 * `RankingScoreSortOrderError` is deliberately not caught, so sort order drift
 * stops the run. Backfilling columns needs `--force`.
 */
async function ingestSeasonRankingsOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const eventKeys = (
    db.prepare(`SELECT event_key FROM events WHERE year = ?`).all(year) as { event_key: string }[]
  ).map((r) => r.event_key);
  const knownTeamKeys = new Set(
    (db.prepare(`SELECT team_key FROM teams`).all() as { team_key: string }[]).map((r) => r.team_key)
  );

  let populatedCount = 0;
  let nullBodyCount = 0;
  let emptyRankingsCount = 0;
  let cacheHitCount = 0;
  let unknownTeamCount = 0;
  // An absent or empty sort_orders. Drift throws and is never counted.
  let nullRankingScoreCount = 0;

  for (const eventKey of eventKeys) {
    const rankingsUrl = `/event/${eventKey}/rankings`;
    let result: Awaited<ReturnType<typeof fetchEventRankings>>;
    try {
      result = await fetchEventRankings(ctx, eventKey, cachedEtagFor(db, rankingsUrl, force));
    } catch (err) {
      // A 404 means nothing to fetch for this event.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        console.log(`  ${rankingsUrl}: 404 Not Found, skipping`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    const parsed = tbaEventRankingsResponseSchema.parse(result.body);
    if (parsed === null) {
      nullBodyCount++;
    } else if (parsed.rankings.length === 0) {
      emptyRankingsCount++;
    } else {
      populatedCount++;
    }

    const normalized = normalizeEventRankings(parsed, eventKey);
    const fetchedAt = new Date().toISOString();
    for (const ranking of normalized) {
      if (!knownTeamKeys.has(ranking.teamKey)) {
        // No `teams` row for this key. Skip the row; do not invent a team.
        unknownTeamCount++;
        continue;
      }
      if (ranking.rankingScore === null) nullRankingScoreCount++;
      upsertEventRanking(db, {
        eventKey,
        teamKey: ranking.teamKey,
        rank: ranking.rank,
        totalTeams: ranking.totalTeams,
        fetchedAt,
        recordWins: ranking.recordWins,
        recordLosses: ranking.recordLosses,
        recordTies: ranking.recordTies,
        rankingScore: ranking.rankingScore,
      });
    }
    if (result.etag) writeEtag(db, rankingsUrl, result.etag);
  }

  console.log(
    `Season ${year}: ${eventKeys.length} events (${populatedCount} populated, ${nullBodyCount} null-body, ` +
      `${emptyRankingsCount} empty-rankings, ${cacheHitCount} cache hits this run, ` +
      `${unknownTeamCount} rows skipped for an unregistered team key, ` +
      `${nullRankingScoreCount} rows stored with a null ranking score)`
  );
}

/**
 * Stores every event's playoff alliances, offseason included. No unknown team
 * guard: `picks` has no foreign key, and filtering it would drop real picks.
 * The five counters sum to the event count.
 */
async function ingestSeasonAlliancesOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const eventKeys = (
    db.prepare(`SELECT event_key FROM events WHERE year = ?`).all(year) as { event_key: string }[]
  ).map((r) => r.event_key);

  let populatedCount = 0;
  let nullBodyCount = 0;
  let emptyAlliancesCount = 0;
  let cacheHitCount = 0;
  let notFoundCount = 0;

  for (const eventKey of eventKeys) {
    const alliancesUrl = `/event/${eventKey}/alliances`;
    let result: Awaited<ReturnType<typeof fetchEventAlliances>>;
    try {
      result = await fetchEventAlliances(ctx, eventKey, cachedEtagFor(db, alliancesUrl, force));
    } catch (err) {
      // A 404 means nothing to fetch for this event.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        notFoundCount++;
        console.log(`  ${alliancesUrl}: 404 Not Found, skipping`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    const parsed = tbaAllianceResponseSchema.parse(result.body);
    if (parsed === null) {
      nullBodyCount++;
    } else if (parsed.length === 0) {
      emptyAlliancesCount++;
    } else {
      populatedCount++;
    }

    const normalized = normalizeEventAlliances(parsed);
    const fetchedAt = new Date().toISOString();
    for (const alliance of normalized) {
      upsertEventAlliance(db, { eventKey, ...alliance, fetchedAt });
    }
    // Write the ETag after the rows, so an interrupted event is fetched again.
    if (result.etag) writeEtag(db, alliancesUrl, result.etag);
  }

  console.log(
    `Season ${year}: ${eventKeys.length} events (${populatedCount} populated, ${nullBodyCount} null-body, ` +
      `${emptyAlliancesCount} empty-alliances, ${cacheHitCount} cache hits this run, ` +
      `${notFoundCount} not-found)`
  );
}

/**
 * Stores a season's districts, district rankings, event registration and
 * qualification award recipients. A 304 on the district list falls back to the
 * stored list. Event keys missing from the corpus cannot be inserted (foreign
 * key), so they are reported by name. Backfills need `--force`.
 */
async function ingestSeasonDistrictsOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const districtsUrl = `/districts/${year}`;
  const districtsResult = await fetchDistrictsList(ctx, year, cachedEtagFor(db, districtsUrl, force));
  let districtKeys: string[];
  if (districtsResult.status === 304) {
    console.log(`  ${districtsUrl}: 304 Not Modified`);
    districtKeys = selectDistrictsForYear(db, year).map((d) => d.districtKey);
  } else {
    console.log(`  ${districtsUrl}: 200 OK`);
    const rawDistricts = tbaDistrictListSchema.parse(districtsResult.body);
    const fetchedAt = new Date().toISOString();
    for (const normalized of normalizeDistricts(rawDistricts)) {
      upsertDistrict(db, { ...normalized, fetchedAt });
    }
    if (districtsResult.etag) writeEtag(db, districtsUrl, districtsResult.etag);
    districtKeys = (rawDistricts ?? []).map((d) => d.key);
    // An empty list is "TBA has nothing to report", never a reason to drop what is stored.
    if (districtKeys.length > 0) {
      const removed = deleteDistrictsNotListed(db, year, districtKeys);
      if (removed.length > 0) console.log(`  removed ${removed.length} district(s) TBA no longer lists: ${removed.join(", ")}`);
    }
  }

  const knownEventKeys = new Set(
    (db.prepare(`SELECT event_key FROM events WHERE year = ?`).all(year) as { event_key: string }[]).map(
      (r) => r.event_key
    )
  );

  let rankingRowCount = 0;
  let districtEventCount = 0;
  let registrationRowCount = 0;
  let awardRowCount = 0;
  const missingEventKeys: string[] = [];

  for (const districtKey of districtKeys) {
    // District rankings.
    const rankingsUrl = `/district/${districtKey}/rankings`;
    const rankingsResult = await fetchDistrictRankings(ctx, districtKey, cachedEtagFor(db, rankingsUrl, force));
    if (rankingsResult.status === 304) {
      console.log(`  ${rankingsUrl}: 304 Not Modified`);
    } else {
      console.log(`  ${rankingsUrl}: 200 OK`);
      const parsedRankings = tbaDistrictRankingsResponseSchema.parse(rankingsResult.body);
      const fetchedAt = new Date().toISOString();
      for (const ranking of normalizeDistrictRankings(parsedRankings)) {
        upsertDistrictRanking(db, { districtKey, ...ranking, fetchedAt });
        rankingRowCount++;
      }
      if (rankingsResult.etag) writeEtag(db, rankingsUrl, rankingsResult.etag);
    }

    // Event membership for this district, then each event.
    const eventKeysUrl = `/district/${districtKey}/events/keys`;
    const eventKeysResult = await fetchDistrictEventKeys(ctx, districtKey, cachedEtagFor(db, eventKeysUrl, force));
    if (eventKeysResult.status === 304) {
      console.log(`  ${eventKeysUrl}: 304 Not Modified`);
      continue;
    }
    console.log(`  ${eventKeysUrl}: 200 OK`);
    const districtEventKeys = tbaKeysResponseSchema.parse(eventKeysResult.body) ?? [];
    districtEventCount += districtEventKeys.length;
    if (eventKeysResult.etag) writeEtag(db, eventKeysUrl, eventKeysResult.etag);

    for (const eventKey of districtEventKeys) {
      if (!knownEventKeys.has(eventKey)) {
        // No corpus `events` row to point at. Report it by name.
        missingEventKeys.push(eventKey);
        continue;
      }

      // Registration and awards are fetched independently, so a 404 or 304 on
      // one does not skip the other.
      const teamsUrl = `/event/${eventKey}/teams/keys`;
      let teamsResult: Awaited<ReturnType<typeof fetchEventTeamKeys>> | undefined;
      try {
        teamsResult = await fetchEventTeamKeys(ctx, eventKey, cachedEtagFor(db, teamsUrl, force));
      } catch (err) {
        // A 404 means nothing to fetch for this event.
        if (err instanceof Error && /HTTP 404/.test(err.message)) {
          console.log(`  ${teamsUrl}: 404 Not Found, skipping`);
        } else {
          throw err;
        }
      }
      if (teamsResult !== undefined && teamsResult.status === 200) {
        const teamKeys = tbaKeysResponseSchema.parse(teamsResult.body) ?? [];
        const fetchedAt = new Date().toISOString();
        for (const teamKey of teamKeys) {
          upsertEventTeam(db, { eventKey, teamKey, fetchedAt });
          registrationRowCount++;
        }
        if (teamsResult.etag) writeEtag(db, teamsUrl, teamsResult.etag);
      } else if (teamsResult !== undefined) {
        console.log(`  ${teamsUrl}: 304 Not Modified`);
      }

      // Award recipients.
      const awardsUrl = `/event/${eventKey}/awards`;
      let awardsResult: Awaited<ReturnType<typeof fetchEventAwards>> | undefined;
      try {
        awardsResult = await fetchEventAwards(ctx, eventKey, cachedEtagFor(db, awardsUrl, force));
      } catch (err) {
        if (err instanceof Error && /HTTP 404/.test(err.message)) {
          console.log(`  ${awardsUrl}: 404 Not Found, skipping`);
        } else {
          throw err;
        }
      }
      if (awardsResult !== undefined && awardsResult.status === 200) {
        const parsedAwards = tbaEventAwardsResponseSchema.parse(awardsResult.body);
        const fetchedAt = new Date().toISOString();
        for (const award of normalizeEventAwards(parsedAwards)) {
          upsertEventAward(db, { eventKey, awardType: award.awardType, teamKey: award.teamKey, year, fetchedAt });
          awardRowCount++;
        }
        if (awardsResult.etag) writeEtag(db, awardsUrl, awardsResult.etag);
      } else if (awardsResult !== undefined) {
        console.log(`  ${awardsUrl}: 304 Not Modified`);
      }
    }
  }

  console.log(
    `Season ${year}: ${districtKeys.length} districts, ${rankingRowCount} ranking rows, ` +
      `${districtEventCount} district events, ${registrationRowCount} registration rows, ` +
      `${awardRowCount} award recipient rows` +
      (missingEventKeys.length > 0
        ? `, ${missingEventKeys.length} district event key(s) absent from corpus events: ${missingEventKeys.join(", ")}`
        : "")
  );
}

/**
 * Stores only award recipients, for the district events already in the corpus,
 * without refetching rankings. A backfill needs `--force`.
 */
async function ingestSeasonAwardsOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const districtEventKeys = (
    db
      .prepare(`SELECT event_key FROM events WHERE year = ? AND district_key IS NOT NULL ORDER BY event_key ASC`)
      .all(year) as { event_key: string }[]
  ).map((r) => r.event_key);

  let populatedCount = 0;
  let nullBodyCount = 0;
  let emptyAwardsCount = 0;
  let cacheHitCount = 0;
  let notFoundCount = 0;
  let recipientRowCount = 0;

  for (const eventKey of districtEventKeys) {
    const awardsUrl = `/event/${eventKey}/awards`;
    let result: Awaited<ReturnType<typeof fetchEventAwards>>;
    try {
      result = await fetchEventAwards(ctx, eventKey, cachedEtagFor(db, awardsUrl, force));
    } catch (err) {
      // A 404 means nothing to fetch for this event.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        notFoundCount++;
        console.log(`  ${awardsUrl}: 404 Not Found, skipping`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    const parsed = tbaEventAwardsResponseSchema.parse(result.body);
    if (parsed === null) {
      nullBodyCount++;
    } else if (parsed.length === 0) {
      emptyAwardsCount++;
    } else {
      populatedCount++;
    }

    const normalized = normalizeEventAwards(parsed);
    const fetchedAt = new Date().toISOString();
    for (const award of normalized) {
      upsertEventAward(db, { eventKey, awardType: award.awardType, teamKey: award.teamKey, year, fetchedAt });
      recipientRowCount++;
    }
    if (result.etag) writeEtag(db, awardsUrl, result.etag);
  }

  console.log(
    `Season ${year}: ${districtEventKeys.length} district events (${populatedCount} populated, ${nullBodyCount} null-body, ` +
      `${emptyAwardsCount} empty-awards, ${cacheHitCount} cache hits this run, ${notFoundCount} not-found), ` +
      `${recipientRowCount} award recipient rows stored`
  );
}

/**
 * Stores registered teams for every official event. The districts mode covers
 * district events only, and publishing events with no schedule needs rosters
 * for the rest. A backfill needs `--force`.
 */
async function ingestSeasonEventTeamsOnly(db: Corpus, ctx: TbaClientContext, year: number, force: boolean): Promise<void> {
  const eventKeys = selectOfficialEventKeysForYear(db, year);

  let populatedCount = 0;
  let nullBodyCount = 0;
  let emptyRosterCount = 0;
  let cacheHitCount = 0;
  let notFoundCount = 0;
  let registrationRowCount = 0;

  for (const eventKey of eventKeys) {
    const teamsUrl = eventTeamsUrlFor(eventKey);
    let result: Awaited<ReturnType<typeof fetchEventTeamKeys>>;
    try {
      result = await fetchEventTeamKeys(ctx, eventKey, cachedEtagFor(db, teamsUrl, force));
    } catch (err) {
      // A 404 means nothing to fetch for this event.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        notFoundCount++;
        console.log(`  ${teamsUrl}: 404 Not Found, skipping`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    const teamKeys = tbaKeysResponseSchema.parse(result.body);
    if (teamKeys === null) {
      nullBodyCount++;
    } else if (teamKeys.length === 0) {
      emptyRosterCount++;
    } else {
      populatedCount++;
    }

    const fetchedAt = new Date().toISOString();
    for (const teamKey of teamKeys ?? []) {
      upsertEventTeam(db, { eventKey, teamKey, fetchedAt });
      registrationRowCount++;
    }
    if (result.etag) writeEtag(db, teamsUrl, result.etag);
  }

  console.log(
    `Season ${year}: ${eventKeys.length} official events (${populatedCount} populated, ${nullBodyCount} null-body, ` +
      `${emptyRosterCount} empty-roster, ${cacheHitCount} cache hits this run, ${notFoundCount} not-found), ` +
      `${registrationRowCount} registration rows stored`
  );
}

/**
 * Stores every award of every type at every event (offseason included) in
 * `event_awards_all`.
 *
 * It uses its own ETag key (`...#all`). The bare key is already cached by
 * `--awards-only`, so reusing it would 304 and silently store nothing. The
 * summary prints the 304 count first for the same reason.
 */
async function ingestSeasonAwardsAllOnly(
  db: Corpus,
  ctx: TbaClientContext,
  year: number,
  force: boolean
): Promise<void> {
  const eventKeys = selectAllEventKeysForYear(db, year);

  let populatedCount = 0;
  let nullBodyCount = 0;
  let emptyAwardsCount = 0;
  let cacheHitCount = 0;
  let notFoundCount = 0;
  let recipientRowCount = 0;
  const awardTypesSeen = new Set<number>();

  for (const eventKey of eventKeys) {
    const etagKey = eventAwardsAllEtagKey(eventKey);
    let result: Awaited<ReturnType<typeof fetchEventAwards>>;
    try {
      result = await fetchEventAwards(ctx, eventKey, cachedEtagFor(db, etagKey, force));
    } catch (err) {
      // A 404 means nothing to fetch for this event.
      if (err instanceof Error && /HTTP 404/.test(err.message)) {
        notFoundCount++;
        console.log(`  ${etagKey}: 404 Not Found, skipping`);
        continue;
      }
      throw err;
    }
    if (result.status === 304) {
      cacheHitCount++;
      continue;
    }

    const parsed = tbaEventAwardsResponseSchema.parse(result.body);
    if (parsed === null) {
      nullBodyCount++;
    } else if (parsed.length === 0) {
      emptyAwardsCount++;
    } else {
      populatedCount++;
    }

    const normalized = normalizeEventAwardsAll(parsed);
    const fetchedAt = new Date().toISOString();
    // Replace even when empty, so awards removed upstream do not linger.
    replaceEventAwardsAll(
      db,
      eventKey,
      normalized.map((award) => ({
        awardType: award.awardType,
        awardIndex: award.awardIndex,
        recipientIndex: award.recipientIndex,
        teamKey: award.teamKey,
        awardee: award.awardee,
        name: award.name,
        year,
        fetchedAt,
      }))
    );
    recipientRowCount += normalized.length;
    for (const award of normalized) awardTypesSeen.add(award.awardType);

    // ETag after the replace, or an interrupted run would 304 past it forever.
    if (result.etag) writeEtag(db, etagKey, result.etag);
  }

  console.log(
    `Season ${year}: ${cacheHitCount} CACHE HITS / 304s (no body, nothing stored) of ${eventKeys.length} events — ` +
      `${populatedCount} populated, ${nullBodyCount} null-body, ${emptyAwardsCount} empty-awards, ` +
      `${notFoundCount} not-found; ${recipientRowCount} recipient rows stored across ` +
      `${awardTypesSeen.size} distinct award types`
  );
}

async function main(): Promise<void> {
  const options = parseCliOptions();
  const apiKey = tbaApiKey();
  const db = openCorpus(CORPUS_PATH);

  try {
    const incomplete = findIncompleteIngestRuns(db);
    for (const run of incomplete) {
      console.log(
        `Note: a prior run (${run.runId}, started ${run.startedAt}) never completed — ` +
          `continuing from cached ETags, which by construction skip everything already current.`
      );
    }

    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const counter = new TbaRequestCounter();
    const ctx: TbaClientContext = { apiKey, counter };

    recordIngestRun(db, {
      runId,
      startedAt,
      finishedAt: null,
      seasonStart: options.seasonStart,
      seasonEnd: options.seasonEnd,
      requestCount: 0,
      cacheHitCount: 0,
      completed: false,
    });

    // Check TBA's own health before writing any data.
    const statusResult = await fetchStatus(ctx);
    if (statusResult.status === 200) {
      const status = tbaStatusSchema.parse(statusResult.body);
      if (status.is_datafeed_down) {
        throw new Error("TBA datafeed is reported down (status.is_datafeed_down = true); aborting run.");
      }
    }

    if (options.eventKey) {
      const eventUrl = `/event/${options.eventKey}`;
      const eventResult = await fetchEventDetail(
        ctx,
        options.eventKey,
        cachedEtagFor(db, eventUrl, options.force)
      );
      if (eventResult.status === 200) {
        console.log(`${eventUrl}: 200 OK`);
        upsertEvent(db, normalizeEvent(tbaEventSchema.parse(eventResult.body)));
        if (eventResult.etag) writeEtag(db, eventUrl, eventResult.etag);
      } else {
        console.log(`${eventUrl}: 304 Not Modified`);
      }
      await ingestEvent(db, ctx, options.eventKey, options.force);
    } else if (options.eventsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonEventsOnly(db, ctx, year);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.mediaOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonMediaOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.rankingsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonRankingsOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.alliancesOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonAlliancesOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.districtsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonDistrictsOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.awardsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonAwardsOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.awardsAllOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonAwardsAllOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.teamsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonTeamsOnly(db, ctx, year);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else if (options.eventTeamsOnly) {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeasonEventTeamsOnly(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    } else {
      for (let year = options.seasonStart; year <= options.seasonEnd; year++) {
        await ingestSeason(db, ctx, year, options.force);
        recordIngestRun(db, {
          runId,
          startedAt,
          finishedAt: null,
          seasonStart: options.seasonStart,
          seasonEnd: options.seasonEnd,
          requestCount: counter.total,
          cacheHitCount: counter.cacheHits,
          completed: false,
        });
      }
    }

    recordIngestRun(db, {
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      seasonStart: options.seasonStart,
      seasonEnd: options.seasonEnd,
      requestCount: counter.total,
      cacheHitCount: counter.cacheHits,
      completed: true,
    });

    console.log(
      `Ingestion run ${runId} complete: ${counter.total} requests (${counter.cacheHits} cache hits / 304s, ${counter.fresh} fresh / 200s)`
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error("ingest failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
