/**
 * Rebuilds the Districts page artifacts from the corpus and publishes them. The live Worker
 * refreshes them during live district events. Lock verdicts come from
 * `districtRankingsMerge.ts`'s `recomputeDistrictVerdicts`, the same pass the Worker runs.
 *
 * Bake: unstarted events are priced from walk forward SPR state into
 * `v1/district-presim/{districtKey}/{eventKey}.json`. `--as-of` is the one instant deciding which
 * events are ahead, which are baked and which matches are replayed, so no event is priced from a
 * state that saw its own results. Rosters, schedule lengths and the district artifact itself
 * stay season final, because the corpus has no timestamps for them. A DCMP roster depends on the
 * district's results, so an as of run refuses DCMP events until the regular events have
 * finished.
 *
 * Before uploading, two guards run (twice each, before and after the bake, since the Worker
 * writes every minute). `districtPublishGuard.ts` refuses an upload that would take back a fact
 * the Worker recorded. `districtLiveGuard.ts` skips districts the Worker is watching. Every
 * season is composed and baked before any uploads, and details are written before the index.
 *
 * `--dry-run` uploads nothing and reads nothing from R2 unless `--check-live` is set.
 * Never read or print `.env`; the R2 client loads its own credentials.
 *
 * No rookie bonus is added to any ceiling: the corpus has no rookie year per district ranking,
 * and TBA's `point_total` already includes the bonus from a team's first ranked event.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  openCorpusReadOnly,
  selectDistrictsForYear,
  selectDistrictRankings,
  selectEventAwardsForEvents,
  selectEventTeamsForEvents,
  type Corpus,
  type CorpusDistrict,
  type CorpusDistrictRanking,
  type CorpusEventAward,
} from "../packages/corpus/db.js";
import { maxEventPoints, type DistrictTier } from "../packages/core/districts/pointModel.js";
import { type AwardTier } from "../packages/core/districts/qualification.js";
import { awardsPostedRule, isJudgedAwardType, qualifyingAwardRecord } from "../packages/core/districts/eventAwards.js";
import { bakeDistrictEvent, DISTRICT_BAKE_DRAWS_PER_SCHEDULE, DISTRICT_BAKE_SCHEDULE_COUNT } from "../packages/harness/districtBake.js";
import {
  applyDistrictEventState,
  // One line names this schema, a single source shared with the Worker.
  DistrictRankingsEventPointsEntrySchema as PromotedEventPointsEntry,
  recomputeDistrictVerdicts,
} from "../packages/harness/districtRankingsMerge.js";
import { defaultMatchesPerTeam, matchesPerTeamFor, MAX_SCHEDULE_TEAMS, MIN_SCHEDULE_TEAMS } from "../packages/harness/generatedSchedules.js";
import {
  districtDetailKey,
  districtPreSimKey,
  districtsIndexKey,
  DistrictArtifactSchema,
  DistrictPreSimArtifactSchema,
  DistrictsIndexArtifactSchema,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  type DistrictArtifact,
  type DistrictAwardBucket,
  type DistrictEventState,
  type DistrictPreSimArtifact,
  type DistrictsIndexArtifact,
} from "../packages/harness/pageArtifacts.js";
import {
  assertWithinDistrictBudget,
  DISTRICT_DETAIL_MAX_BYTES,
  DISTRICT_DETAIL_MAX_BYTES_PER_TEAM,
  DISTRICT_PRESIM_MAX_BYTES,
  DISTRICTS_INDEX_MAX_BYTES,
} from "../packages/harness/publishBudget.js";
import { getObjectIfExists, putObject } from "../packages/harness/r2Client.js";
import { parseSeasonSpec } from "../packages/harness/seasonSpec.js";
import { guardLivePublish, type PublishedReader } from "./districtPublishGuard.js";
import { carryPublishedIndex, checkLiveDistricts, checkLiveEvidence, seasonUploadPlan, type RunDistrict } from "./districtLiveGuard.js";
import {
  buildDistrictPricingState,
  finishedEventKeysAsOf,
  resolveDistrictPricingAlgorithm,
  underwayEventKeysAsOf,
} from "./districtPricingState.js";
import { decorationBucket, rookieStateFor, type DecorationBucket } from "../packages/core/districts/awardBaseRates.js";
import { ZERO_AWARD_PROFILE, type DistrictAwardProfile } from "../packages/core/districts/ledgerSimulation.js";
import { buildDcmpAwardSlate, UnknownDcmpAwardSlateSeasonError, type DcmpAwardSlateInput } from "../packages/core/districts/dcmpAwardSlate.js";
import {
  buildDistrictAwardSlate,
  DISTRICT_AWARD_MODEL_VERSION,
  districtAwardEligibility,
  hasAwardSlateTables,
  type AwardSlateInput,
} from "../packages/core/districts/awardSlate.js";
import { dcmpAwardEligibility } from "../packages/core/districts/dcmpAwardEligibility.js";
import { champCutoffTuning } from "../packages/core/districts/hypotheticalDcmp.js";
import { dcmpEligibilityTeamsFromArtifact, districtEventWeeksFromArtifact } from "../packages/harness/districtDcmpAwardInputs.js";
import {
  loadAwardInstances,
  loadRookieYears,
  MIN_PRIOR_DISTRICT_SEASONS,
  priorDecorationCount,
  priorImpactWinCount,
  type AwardInstance,
} from "./measureAwardSlate.js";
import { selectCorpusSeasons } from "../packages/corpus/db.js";

const DEFAULT_BUCKET = "sigmascout-artifacts";
const CORPUS_PATH = "data/corpus.sqlite";

/** First season replayed when a bake needs state; matches `publish:districts`. */
const DEFAULT_WARMUP_FROM_SEASON = 2016;

/** Byte ceilings, injectable so a test can lower them. Never widen them to make a run pass. */
export interface DistrictBudgetCeilings {
  readonly detailPerTeam: number;
  readonly detailAbsolute: number;
  readonly presim: number;
  /** `v1/districts/{year}.json`. */
  readonly indexAbsolute: number;
}

export const COMMITTED_DISTRICT_CEILINGS: DistrictBudgetCeilings = {
  detailPerTeam: DISTRICT_DETAIL_MAX_BYTES_PER_TEAM,
  detailAbsolute: DISTRICT_DETAIL_MAX_BYTES,
  presim: DISTRICT_PRESIM_MAX_BYTES,
  indexAbsolute: DISTRICTS_INDEX_MAX_BYTES,
};

// Each TBA `event_points` entry's tier comes from its own `district_cmp` flag, not from a join on
// `events.event_type`.

/** Types 2 and 5 (District Championship and its divisions) are `"dcmp"`; all else `"district"`. */
function districtTierForEventType(eventType: number): DistrictTier {
  return eventType === 2 || eventType === 5 ? "dcmp" : "district";
}

/**
 * The tier an event's awards qualify at, or `null`. Not the point tier: a DCMP division (type 5)
 * Winner is only a division champion. Only the parent DCMP (type 2) awards advance a team.
 */
function awardTierForEventType(eventType: number): AwardTier | null {
  if (eventType === 1) return "district";
  if (eventType === 2) return "dcmp";
  return null;
}

// Corpus reads

export interface DistrictEventMeta {
  readonly eventKey: string;
  readonly name: string;
  readonly week: number | null;
  readonly eventType: number;
  /** TBA start date (YYYY-MM-DD) or null. Keeps finished events out of `remainingEvents`. */
  readonly startDate?: string | null;
}

/**
 * True when `event` could still yield points at `computedAt`: unknown start date, or within a
 * 7 day buffer before it. Without this a no show registration inflates a ceiling forever.
 */
function eventStillAhead(event: DistrictEventMeta, computedAt: string): boolean {
  if (event.startDate == null) return true;
  const start = Date.parse(event.startDate);
  if (Number.isNaN(start)) return true;
  return start >= Date.parse(computedAt) - 7 * 24 * 60 * 60 * 1000;
}

/** Team key to its registered events, scoped to this district's events. */
function registeredEventKeysByTeam(
  registrations: ReadonlyMap<string, readonly string[]>,
  eventsByKey: ReadonlyMap<string, DistrictEventMeta>
): Map<string, Set<string>> {
  const registeredByTeam = new Map<string, Set<string>>();
  for (const [eventKey, teamKeys] of registrations) {
    if (!eventsByKey.has(eventKey)) continue;
    for (const teamKey of teamKeys) {
      if (!registeredByTeam.has(teamKey)) registeredByTeam.set(teamKey, new Set());
      registeredByTeam.get(teamKey)!.add(eventKey);
    }
  }
  return registeredByTeam;
}

/**
 * A registered event not yet played and still ahead. Shared by the artifact and the bake's
 * candidacy so the two cannot drift.
 */
function remainingRegisteredEventKeys(
  registered: ReadonlySet<string>,
  played: ReadonlySet<string>,
  eventsByKey: ReadonlyMap<string, DistrictEventMeta>,
  computedAt: string
): string[] {
  return [...registered].filter((eventKey) => !played.has(eventKey) && eventStillAhead(eventsByKey.get(eventKey)!, computedAt));
}

interface EventRow {
  event_key: string;
  name: string | null;
  week: number | null;
  event_type: number;
  start_date: string | null;
}

/** Every event of a district for a year; `abbreviation` is the bare `events.district_key`. */
function selectDistrictEvents(db: Corpus, abbreviation: string, year: number): DistrictEventMeta[] {
  const rows = db
    .prepare(`SELECT event_key, name, week, event_type, start_date FROM events WHERE district_key = ? AND year = ? ORDER BY event_key ASC`)
    .all(abbreviation, year) as EventRow[];
  return rows.map((row) => ({ eventKey: row.event_key, name: row.name ?? row.event_key, week: row.week, eventType: row.event_type, startDate: row.start_date }));
}

interface TeamMetaRow {
  team_key: string;
  team_number: number;
  nickname: string | null;
}

/** `teamKey` to number and nickname; `nickname` is null when TBA sent none. */
function selectTeamMeta(db: Corpus, teamKeys: readonly string[]): Map<string, { teamNumber: number; nickname: string | null }> {
  const result = new Map<string, { teamNumber: number; nickname: string | null }>();
  if (teamKeys.length === 0) return result;
  const placeholders = teamKeys.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT team_key, team_number, nickname FROM teams WHERE team_key IN (${placeholders})`).all(...teamKeys) as TeamMetaRow[];
  for (const row of rows) result.set(row.team_key, { teamNumber: row.team_number, nickname: row.nickname });
  return result;
}

// Pure composition

/** Stand in verdict. Never published: `recomputeDistrictVerdicts` replaces it on every team. */
const PLACEHOLDER_VERDICT: DistrictArtifact["teams"][number]["districtLock"] = {
  status: "unknown",
  pointsToLock: null,
  threatCount: 0,
  cutLinePoints: null,
  allocationNote: null,
};

export interface ComposeDistrictArtifactOptions {
  readonly season: number;
  readonly generation: string;
  readonly computedAt: string;
  readonly district: CorpusDistrict;
  /** Ascending by `rank` — `selectDistrictRankings`'s own order. */
  readonly rankings: readonly CorpusDistrictRanking[];
  readonly events: readonly DistrictEventMeta[];
  /** `eventKey -> registered team keys`, scoped to `events` above (`selectEventTeamsForEvents`'s own shape). */
  readonly registrations: ReadonlyMap<string, readonly string[]>;
  /** `eventKey -> award recipients`. A missing event means no awards. */
  readonly awards: ReadonlyMap<string, readonly CorpusEventAward[]>;
  readonly teamMeta: ReadonlyMap<string, { teamNumber: number; nickname: string | null }>;
  /** The same profiles the bake gets. A team absent here publishes no `awardProfile`. */
  readonly awardProfiles?: ReadonlyMap<string, DistrictAwardProfile>;
}

/**
 * Composes one district's detail artifact. Pure; throws on a schema violation.
 */
export function buildDistrictArtifact(options: ComposeDistrictArtifactOptions): DistrictArtifact {
  const { season, generation, computedAt, district, rankings, events, registrations, teamMeta } = options;

  const eventsByKey = new Map(events.map((e) => [e.eventKey, e]));

  const districtBase = maxEventPoints(season, "district");
  const dcmpBase = maxEventPoints(season, "dcmp");
  const districtEventMaxTotal = districtBase.qual + districtBase.alliance + districtBase.elim + districtBase.award;
  const dcmpEventMaxTotal = dcmpBase.qual + dcmpBase.alliance + dcmpBase.elim + dcmpBase.award;

  const registeredByTeam = registeredEventKeysByTeam(registrations, eventsByKey);

  // Each team's display list of qualifying awards. The verdict pass derives the award qualified
  // sets from these lists, and `qualifyingAwardRecord` is shared with the Worker, so offline and
  // live entries match.
  const teamQualifyingAwards = new Map<string, DistrictArtifact["teams"][number]["qualifyingAwards"]>();
  for (const event of events) {
    const tier = awardTierForEventType(event.eventType);
    if (tier === null) continue;
    const eventAwards = options.awards.get(event.eventKey) ?? [];
    for (const awardRow of eventAwards) {
      const record = qualifyingAwardRecord({ eventKey: event.eventKey, awardType: awardRow.awardType, tier, season });
      if (record === null) continue;
      if (!teamQualifyingAwards.has(awardRow.teamKey)) teamQualifyingAwards.set(awardRow.teamKey, []);
      teamQualifyingAwards.get(awardRow.teamKey)!.push(record);
    }
  }

  interface PerTeamComputed {
    ranking: CorpusDistrictRanking;
    eventPoints: DistrictArtifact["teams"][number]["eventPoints"];
    remainingEvents: DistrictArtifact["teams"][number]["remainingEvents"];
    maxRemainingDistrict: number;
    hasPlayedDcmp: boolean;
  }

  const perTeam: PerTeamComputed[] = rankings.map((ranking) => {
    const rawEventPoints = PromotedEventPointsEntry.array().parse(JSON.parse(ranking.eventPointsRaw));
    const eventPoints = rawEventPoints.map((ep) => {
      const meta = eventsByKey.get(ep.event_key);
      return {
        eventKey: ep.event_key,
        eventName: meta?.name ?? ep.event_key,
        week: meta?.week ?? null,
        tier: (ep.district_cmp ? "dcmp" : "district") as DistrictTier,
        qual: ep.qual_points,
        alliance: ep.alliance_points,
        elim: ep.elim_points,
        award: ep.award_points,
        total: ep.total,
      };
    });
    const playedEventKeys = new Set(eventPoints.map((ep) => ep.eventKey));
    const registeredEventKeys = registeredByTeam.get(ranking.teamKey) ?? new Set<string>();
    const remainingEvents = remainingRegisteredEventKeys(registeredEventKeys, playedEventKeys, eventsByKey, computedAt)
      .map((eventKey) => {
        const meta = eventsByKey.get(eventKey)!;
        const tier = districtTierForEventType(meta.eventType);
        return {
          eventKey,
          eventName: meta.name,
          week: meta.week,
          tier,
          maxPoints: tier === "dcmp" ? dcmpEventMaxTotal : districtEventMaxTotal,
        };
      });

    const maxRemainingDistrict = remainingEvents.filter((e) => e.tier === "district").reduce((sum, e) => sum + e.maxPoints, 0);
    const hasPlayedDcmp = eventPoints.some((ep) => ep.tier === "dcmp");

    return { ranking, eventPoints, remainingEvents, maxRemainingDistrict, hasPlayedDcmp };
  });

  // Whether any DCMP is still ahead. No DCMP event listed counts as ahead, because
  // understating a rival's ceiling is the one error the lock math must not make. The verdict
  // pass has no calendar, so it reads this back from each row's `maxRemainingChamp`.
  const dcmpEvents = events.filter((e) => districtTierForEventType(e.eventType) === "dcmp");
  const dcmpStillAhead = dcmpEvents.length === 0 || dcmpEvents.some((e) => eventStillAhead(e, computedAt));

  const teams = perTeam.map((t) => {
    const info = teamMeta.get(t.ranking.teamKey);
    const awardProfile = options.awardProfiles?.get(t.ranking.teamKey);
    return {
      teamKey: t.ranking.teamKey,
      teamNumber: info?.teamNumber,
      nickname: info?.nickname ?? undefined,
      rank: t.ranking.rank,
      pointTotal: t.ranking.pointTotal,
      rookieBonus: t.ranking.rookieBonus,
      adjustments: t.ranking.adjustments,
      eventPoints: t.eventPoints,
      remainingEvents: t.remainingEvents,
      maxRemainingDistrict: t.maxRemainingDistrict,
      // Seeds the calendar's answer; the verdict pass replaces it.
      maxRemainingChamp: t.maxRemainingDistrict + (dcmpStillAhead ? dcmpEventMaxTotal : 0),
      qualifyingAwards: teamQualifyingAwards.get(t.ranking.teamKey) ?? [],
      districtLock: PLACEHOLDER_VERDICT,
      champLock: PLACEHOLDER_VERDICT,
      // Same object the bake uses, so published cells and baked odds cannot disagree.
      ...(awardProfile === undefined ? {} : { awardProfile: toWireAwardProfile(awardProfile) }),
    };
  });

  // Written only when a team has a profile, so readers can tell the model apart from older files.
  const carriesAwardProfile = teams.some((team) => team.awardProfile !== undefined);

  const seeded = DistrictArtifactSchema.parse({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation,
    computedAt,
    districtKey: district.districtKey,
    year: district.year,
    abbreviation: district.abbreviation,
    displayName: district.displayName,
    dcmpSlots: district.dcmpSlots,
    cmpSlots: district.cmpSlots,
    teams,
    insights: {
      teamCount: rankings.length,
      // The verdict pass cannot derive this from the artifact.
      eventCount: events.length,
      dcmpCutLinePoints: null,
      cmpCutLinePoints: null,
      districtLockedCount: 0,
      districtEliminatedCount: 0,
      champLockedCount: 0,
      champEliminatedCount: 0,
    },
    ...(carriesAwardProfile ? { awardModelVersion: DISTRICT_AWARD_MODEL_VERSION } : {}),
  });

  // The verdict pass is shared with the Worker. It needs each event's tier from `event_type`,
  // including events no team has a row for.
  const tierByEvent = new Map<string, DistrictTier>(events.map((e) => [e.eventKey, districtTierForEventType(e.eventType)]));
  return recomputeDistrictVerdicts(seeded, { tierByEvent });
}

export interface DistrictsIndexInputRow {
  readonly district: CorpusDistrict;
  readonly teamCount: number;
  readonly eventCount: number;
}

/** Composes the `v1/districts/{year}.json` index. */
export function buildDistrictsIndexArtifact(
  season: number,
  generation: string,
  computedAt: string,
  rows: readonly DistrictsIndexInputRow[]
): DistrictsIndexArtifact {
  return DistrictsIndexArtifactSchema.parse({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation,
    computedAt,
    year: season,
    districts: rows.map((row) => ({
      districtKey: row.district.districtKey,
      abbreviation: row.district.abbreviation,
      displayName: row.district.displayName,
      dcmpSlots: row.district.dcmpSlots,
      cmpSlots: row.district.cmpSlots,
      teamCount: row.teamCount,
      eventCount: row.eventCount,
    })),
  });
}

// Corpus read and R2 write

/** One district's artifact with the corpus rows the bake needs. */
export interface ComposedDistrict {
  readonly key: string;
  readonly district: CorpusDistrict;
  readonly events: readonly DistrictEventMeta[];
  readonly registrations: ReadonlyMap<string, readonly string[]>;
  artifact: DistrictArtifact;
}

interface PublishedYear {
  readonly indexArtifact: DistrictsIndexArtifact;
  readonly indexKey: string;
  readonly detailArtifacts: ReadonlyArray<ComposedDistrict>;
  /** Shared with the bake, so profile and baked odds match. */
  readonly awardContext: SeasonAwardContext;
}

/** Builds both artifact kinds for one season from the corpus. No upload. */
export function composeYear(db: Corpus, season: number, generation: string, computedAt: string): PublishedYear {
  const districts = selectDistrictsForYear(db, season);
  const detailArtifacts: ComposedDistrict[] = [];
  const indexRows: DistrictsIndexInputRow[] = [];
  // One award context per season, shared by every district and the bake.
  const awardContext = buildSeasonAwardContext(db, season);
  let profiled = 0;
  let unprofiled = 0;

  for (const district of districts) {
    const rankings = selectDistrictRankings(db, district.districtKey);
    const events = selectDistrictEvents(db, district.abbreviation, district.year);
    const registrations = selectEventTeamsForEvents(
      db,
      events.map((e) => e.eventKey)
    );
    // Empty until the awards ingest has run, which is valid.
    const awards = selectEventAwardsForEvents(
      db,
      events.map((e) => e.eventKey)
    );
    const teamKeys = rankings.map((r) => r.teamKey);
    const teamMeta = selectTeamMeta(db, teamKeys);

    const awardProfiles = awardContext.profilesFor(teamKeys);
    profiled += awardProfiles.profiles.size;
    unprofiled += awardProfiles.unknownRookieYear.length;
    const composed = buildDistrictArtifact({
      season,
      generation,
      computedAt,
      district,
      rankings,
      events,
      registrations,
      awards,
      teamMeta,
      awardProfiles: awardProfiles.profiles,
    });

    // `applyDistrictEventState` refuses an event no team has a row for, so narrow to carried keys.
    const carriedEventKeys = new Set<string>();
    for (const team of composed.teams) {
      for (const row of team.eventPoints) carriedEventKeys.add(row.eventKey);
      for (const row of team.remainingEvents) carriedEventKeys.add(row.eventKey);
    }
    const eventState = new Map<string, DistrictEventState>();
    for (const [eventKey, observed] of deriveDistrictEventState(db, events, computedAt)) {
      if (carriedEventKeys.has(eventKey)) eventState.set(eventKey, observed);
    }
    const artifact =
      eventState.size === 0
        ? composed
        : applyDistrictEventState({
            artifact: composed,
            eventState,
            generation,
            computedAt,
            // Verdicts are recomputed with state, so a finished event never shows a pending award.
            tierByEvent: new Map<string, DistrictTier>(events.map((e) => [e.eventKey, districtTierForEventType(e.eventType)])),
          });

    detailArtifacts.push({ key: districtDetailKey(district.districtKey), district, events, registrations, artifact });
    indexRows.push({ district, teamCount: rankings.length, eventCount: events.length });
  }

  if (awardContext.publishesProfiles) {
    // The methodology page quotes these numbers.
    console.log(
      `publishDistricts: season ${season} award profiles — ${profiled} team(s) profiled, ${unprofiled} without one (no TBA rookie_year); decoration count priorDecorationCount (quick task 261014-qje, Q-09)`
    );
  }

  const indexArtifact = buildDistrictsIndexArtifact(season, generation, computedAt, indexRows);
  return { indexArtifact, indexKey: districtsIndexKey(season), detailArtifacts, awardContext };
}

// The bake

export interface QualMatchCounts {
  /** Qualification matches with a winner, before the as of instant. */
  readonly played: number;
  /** All qualification rows, played or scheduled. Season final. */
  readonly total: number;
}

/**
 * Qualification match counts per event. `played` is cut at `asOf` by `sort_time`, the replay's
 * own clock, so a started event with no matches yet at the instant is not read as in progress.
 */
export function selectQualMatchCounts(db: Corpus, eventKeys: readonly string[], asOf: string): Map<string, QualMatchCounts> {
  const counts = new Map<string, QualMatchCounts>();
  if (eventKeys.length === 0) return counts;
  const instant = Date.parse(asOf);
  if (Number.isNaN(instant)) throw new Error(`publishDistricts: as-of instant "${asOf}" is not a parseable date`);
  const placeholders = eventKeys.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT event_key,
              COUNT(DISTINCT match_key) AS total,
              COUNT(DISTINCT CASE WHEN winner IS NOT NULL AND sort_time < ? THEN match_key END) AS played
       FROM matches WHERE comp_level = 'qm' AND event_key IN (${placeholders})
       GROUP BY event_key`
    )
    .all(instant, ...eventKeys) as { event_key: string; total: number; played: number }[];
  for (const row of rows) counts.set(row.event_key, { played: row.played, total: row.total });
  return counts;
}

/**
 * The events at least one ranked team still had ahead at `computedAt`. A team's points are
 * season final, so a points row only counts as played if that event was underway by then. At
 * the run's own clock this equals the artifact's `remainingEvents`.
 */
export function remainingEventKeysAsOf(args: {
  readonly events: readonly DistrictEventMeta[];
  readonly registrations: ReadonlyMap<string, readonly string[]>;
  /** Ranked teams with their season final points rows. */
  readonly teams: ReadonlyArray<{ readonly teamKey: string; readonly eventPoints: ReadonlyArray<{ readonly eventKey: string }> }>;
  readonly underwayEventKeys: ReadonlySet<string>;
  readonly computedAt: string;
}): ReadonlySet<string> {
  const eventsByKey = new Map(args.events.map((e) => [e.eventKey, e] as const));
  const registeredByTeam = registeredEventKeysByTeam(args.registrations, eventsByKey);
  const remaining = new Set<string>();
  for (const team of args.teams) {
    const registered = registeredByTeam.get(team.teamKey);
    if (registered === undefined) continue;
    const playedAsOf = new Set(team.eventPoints.map((row) => row.eventKey).filter((eventKey) => args.underwayEventKeys.has(eventKey)));
    for (const eventKey of remainingRegisteredEventKeys(registered, playedAsOf, eventsByKey, args.computedAt)) remaining.add(eventKey);
  }
  return remaining;
}

// Event state facts, derived from the corpus. The offline half of what
// `apps/worker/src/districtRefresh.ts` writes live.

interface EventMatchFactsRow {
  event_key: string;
  qual_total: number;
  qual_played: number;
  finals_decided: number;
  open_elim: number;
}

/**
 * The state facts per event. An event that had not started at `asOf` reports zero played, a
 * null total and false flags. Counts are distinct on `match_key` so none can double.
 */
export function deriveDistrictEventState(
  db: Corpus,
  events: readonly DistrictEventMeta[],
  asOf: string
): ReadonlyMap<string, DistrictEventState> {
  const state = new Map<string, DistrictEventState>();
  if (events.length === 0) return state;
  const eventKeys = events.map((e) => e.eventKey);
  const placeholders = eventKeys.map(() => "?").join(", ");

  const matchRows = db
    .prepare(
      `SELECT event_key,
              COUNT(DISTINCT CASE WHEN comp_level = 'qm' THEN match_key END) AS qual_total,
              COUNT(DISTINCT CASE WHEN comp_level = 'qm' AND winner IS NOT NULL THEN match_key END) AS qual_played,
              COUNT(DISTINCT CASE WHEN comp_level = 'f' AND winner IS NOT NULL THEN match_key END) AS finals_decided,
              COUNT(DISTINCT CASE WHEN comp_level <> 'qm' AND winner IS NULL THEN match_key END) AS open_elim
       FROM matches WHERE event_key IN (${placeholders}) GROUP BY event_key`
    )
    .all(...eventKeys) as EventMatchFactsRow[];
  const matchFacts = new Map(matchRows.map((row) => [row.event_key, row] as const));

  const withAlliances = new Set(
    (db.prepare(`SELECT DISTINCT event_key FROM event_alliances WHERE event_key IN (${placeholders})`).all(...eventKeys) as { event_key: string }[]).map(
      (row) => row.event_key
    )
  );
  // A Winner or Finalist is decided on the field, so only judged awards mean awards are posted.
  // `isJudgedAwardType` decides in TypeScript so the SQL holds no second list.
  const withJudgedAward = new Set<string>();
  for (const table of ["event_awards_all", "event_awards"] as const) {
    const pairs = db.prepare(`SELECT DISTINCT event_key, award_type FROM ${table} WHERE event_key IN (${placeholders})`).all(...eventKeys) as { event_key: string; award_type: number }[];
    for (const pair of pairs) if (isJudgedAwardType(pair.award_type)) withJudgedAward.add(pair.event_key);
  }
  // Award points above zero also prove awards posted, for when the gitignored award rows are
  // missing. It only turns false into true: zero points cannot mean "not posted".
  const withNonZeroAwardPoints = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT json_extract(entry.value, '$.event_key') AS event_key
           FROM district_rankings dr, json_each(dr.event_points_raw) entry
           WHERE json_extract(entry.value, '$.award_points') > 0
             AND json_extract(entry.value, '$.event_key') IN (${placeholders})`
        )
        .all(...eventKeys) as { event_key: string }[]
    ).map((row) => row.event_key)
  );

  const instant = Date.parse(asOf);
  for (const event of events) {
    // A null start date reads as started, like `startedEventKeysAsOf`.
    const start = event.startDate == null ? Number.NEGATIVE_INFINITY : Date.parse(event.startDate);
    const startedByNow = Number.isNaN(start) || Number.isNaN(instant) || start < instant;
    if (!startedByNow) {
      state.set(event.eventKey, { qualMatchesPlayed: 0, qualMatchesTotal: null, alliancesPicked: false, playoffsDone: false, awardsPosted: false });
      continue;
    }
    const facts = matchFacts.get(event.eventKey);
    const qualTotal = facts?.qual_total ?? 0;
    state.set(event.eventKey, {
      qualMatchesPlayed: facts?.qual_played ?? 0,
      // No qualification rows means TBA published no schedule, so null, not zero.
      qualMatchesTotal: qualTotal === 0 ? null : qualTotal,
      alliancesPicked: withAlliances.has(event.eventKey),
      // Both halves: an open elimination row means the playoffs still run, and a decided final
      // tells a finished bracket from one never created.
      playoffsDone: (facts?.finals_decided ?? 0) > 0 && (facts?.open_elim ?? 0) === 0,
      // The corpus is read after the fact, so either fact proves the ceremony happened. The
      // Worker asks the same function at the live vantage, which needs both.
      awardsPosted: awardsPostedRule({ judgedAwardListed: withJudgedAward.has(event.eventKey), awardPointsPresent: withNonZeroAwardPoints.has(event.eventKey) }, "hindsight"),
    });
  }
  return state;
}

// Award profiles, derived once for both the wire and the bake.

export interface SeasonAwardProfiles {
  /** Absent for a team whose rookie year is unknown. */
  readonly profiles: ReadonlyMap<string, DistrictAwardProfile>;
  /** Teams left out for want of a `rookie_year`; never counted as veteran. */
  readonly unknownRookieYear: readonly string[];
  /** Zero means the award corpus is not ingested. */
  readonly priorInstanceCount: number;
}

/**
 * Every team's decoration bucket and rookie state for `season`, walk forward: only earlier
 * seasons' awards count. A team with no `rookie_year` gets no profile.
 */
export function buildSeasonAwardProfiles(db: Corpus, season: number, teamKeys: readonly string[]): SeasonAwardProfiles {
  return buildSeasonAwardContext(db, season).profilesFor(teamKeys);
}

/** Maps measurement bucket names to published ones. A `Record` so a new bucket is a type error. */
const WIRE_BUCKET: Readonly<Record<DecorationBucket, DistrictAwardBucket>> = {
  none: "none",
  "one-or-two": "oneOrTwo",
  "three-or-more": "threeOrMore",
};

/** One season's award data, derived once. */
export interface SeasonAwardContext {
  readonly season: number;
  /** Zero means `event_awards_all` has no prior season. */
  readonly priorInstanceCount: number;
  /** Earlier seasons with at least one award row. */
  readonly priorAwardSeasons: number;
  /** True with at least `MIN_PRIOR_DISTRICT_SEASONS` earlier award seasons (2019 on). */
  readonly publishesProfiles: boolean;
  /** Derives and memoizes profiles. */
  profilesFor(teamKeys: readonly string[]): SeasonAwardProfiles;
}

/**
 * Builds one season's award context. The counts use the same helpers the award slate's lifts
 * were measured with. Too few earlier award seasons means no profile at all: in 2016 every team
 * would read "none", a wrong answer that looks right. A fresh checkout (no `event_awards_all`)
 * is caught the same way.
 */
export function buildSeasonAwardContext(db: Corpus, season: number): SeasonAwardContext {
  const priorSeasons = selectCorpusSeasons(db).filter((s) => s < season);
  const instancesByTeam = new Map<string, AwardInstance[]>();
  let priorInstanceCount = 0;
  let priorAwardSeasons = 0;
  for (const priorSeason of priorSeasons) {
    const instances = loadAwardInstances(db, priorSeason);
    if (instances.length > 0) priorAwardSeasons++;
    for (const instance of instances) {
      priorInstanceCount++;
      if (instance.teamKey === null) continue;
      const list = instancesByTeam.get(instance.teamKey);
      if (list === undefined) instancesByTeam.set(instance.teamKey, [instance]);
      else list.push(instance);
    }
  }

  const rookieYears = loadRookieYears(db);
  const memo = new Map<string, DistrictAwardProfile>();

  const publishesProfiles = priorAwardSeasons >= MIN_PRIOR_DISTRICT_SEASONS;
  if (priorInstanceCount === 0) {
    console.log(
      `publishDistricts: season ${season} — the prior-season award corpus is EMPTY, so every team would land in the "none" bucket. Publishing no team award profile; run \`pnpm ingest:awards-all\` first (RESEARCH Assumption A5).`
    );
  } else if (!publishesProfiles) {
    console.log(
      `publishDistricts: season ${season} has ${priorAwardSeasons} award season(s) before it in the corpus, fewer than ${MIN_PRIOR_DISTRICT_SEASONS} — publishing no team award profile (quick task 261014-qje, Q-12)`
    );
  }

  return {
    season,
    priorInstanceCount,
    priorAwardSeasons,
    publishesProfiles,
    profilesFor(teamKeys) {
      const profiles = new Map<string, DistrictAwardProfile>();
      const unknownRookieYear: string[] = [];
      if (!publishesProfiles) return { profiles, unknownRookieYear: [], priorInstanceCount };
      for (const teamKey of new Set(teamKeys)) {
        const memoized = memo.get(teamKey);
        if (memoized !== undefined) {
          profiles.set(teamKey, memoized);
          continue;
        }
        const rookieState = rookieStateFor(rookieYears.get(teamKey), season);
        if (rookieState === "unknown") {
          unknownRookieYear.push(teamKey);
          continue;
        }
        // Same helpers as the measurement.
        const priorJudgedAwards = priorDecorationCount(instancesByTeam.get(teamKey) ?? [], teamKey, season);
        const priorImpactWins = priorImpactWinCount(instancesByTeam.get(teamKey) ?? [], teamKey, season);
        const bucket = decorationBucket(priorJudgedAwards);
        const profile: DistrictAwardProfile = { bucket, rookieState, priorJudgedAwards, priorImpactWins };
        memo.set(teamKey, profile);
        profiles.set(teamKey, profile);
      }
      return { profiles, unknownRookieYear: unknownRookieYear.sort(), priorInstanceCount };
    },
  };
}

/** A profile in the published shape. */
export function toWireAwardProfile(profile: DistrictAwardProfile): {
  bucket: DistrictAwardBucket;
  rookie: boolean;
  priorJudgedAwards?: number;
  priorImpactWins?: number;
} {
  return {
    bucket: WIRE_BUCKET[profile.bucket],
    rookie: profile.rookieState === "rookie",
    // Absent stays absent: 0 would claim the team never won.
    ...(profile.priorJudgedAwards === undefined ? {} : { priorJudgedAwards: profile.priorJudgedAwards }),
    ...(profile.priorImpactWins === undefined ? {} : { priorImpactWins: profile.priorImpactWins }),
  };
}

/** Why an event was not baked. */
export type BakeIneligibilityReason =
  | "not-a-remaining-event"
  | "divisioned-dcmp-parent"
  | "dcmp-field-not-final-as-of"
  | "already-in-progress"
  | "roster-out-of-generator-range"
  | "empty-roster";

export interface BakeCandidate {
  readonly districtKey: string;
  readonly eventKey: string;
  readonly eventType: number;
  readonly week: number | null;
  readonly tier: DistrictTier;
  readonly roster: readonly string[];
  readonly matchesPerTeam: number;
}

/**
 * DCMPs (type 2) with at least one division (type 5 key extending the parent's key, such as
 * `2026micmp1`).
 */
export function dividedDcmpParentKeys(events: ReadonlyArray<{ readonly eventKey: string; readonly eventType: number }>): Set<string> {
  const divisions = events.filter((e) => e.eventType === 5).map((e) => e.eventKey);
  const divided = new Set<string>();
  for (const parent of events) {
    if (parent.eventType !== 2) continue;
    if (divisions.some((key) => key.length > parent.eventKey.length && key.startsWith(parent.eventKey))) divided.add(parent.eventKey);
  }
  return divided;
}

/**
 * True while any regular event of the district had not finished, so the DCMP field was
 * unknowable. Asked only in an `--as-of` run.
 */
export function dcmpFieldPendingAsOf(
  events: ReadonlyArray<{ readonly eventKey: string; readonly eventType: number }>,
  finishedEventKeys: ReadonlySet<string>
): boolean {
  return events.some((e) => e.eventType === 1 && !finishedEventKeys.has(e.eventKey));
}

/** Every DCMP tier event of a season, for `dividedDcmpParentKeys`. */
function selectDcmpTierEvents(db: Corpus, season: number): Array<{ eventKey: string; eventType: number }> {
  const rows = db
    .prepare(`SELECT event_key, event_type FROM events WHERE year = ? AND event_type IN (2, 5) ORDER BY event_key ASC`)
    .all(season) as { event_key: string; event_type: number }[];
  return rows.map((row) => ({ eventKey: row.event_key, eventType: row.event_type }));
}

/**
 * Why an event cannot be baked, or null. A divided DCMP parent is out: it has no qualification
 * schedule and its alliance count is unknown before its divisions run. In an `--as-of` run a
 * DCMP event also waits for its district's regular events, since its roster comes from their
 * results. The inputs arrive already cut to the instant, so this holds no clock.
 */
export function classifyBakeCandidate(args: {
  readonly event: DistrictEventMeta;
  readonly remainingEventKeys: ReadonlySet<string>;
  readonly roster: readonly string[];
  /** `undefined` when the event has no qualification rows. */
  readonly quals: QualMatchCounts | undefined;
  readonly dividedDcmpParentKeys: ReadonlySet<string>;
  /** `dcmpFieldPendingAsOf`; always `false` without `--as-of`. */
  readonly dcmpFieldPendingAsOf: boolean;
}): BakeIneligibilityReason | null {
  if (!args.remainingEventKeys.has(args.event.eventKey)) return "not-a-remaining-event";
  if (args.event.eventType === 2 && args.dividedDcmpParentKeys.has(args.event.eventKey)) return "divisioned-dcmp-parent";
  if (districtTierForEventType(args.event.eventType) === "dcmp" && args.dcmpFieldPendingAsOf) return "dcmp-field-not-final-as-of";
  if ((args.quals?.played ?? 0) > 0) return "already-in-progress";
  if (args.roster.length === 0) return "empty-roster";
  if (args.roster.length < MIN_SCHEDULE_TEAMS || args.roster.length > MAX_SCHEDULE_TEAMS) return "roster-out-of-generator-range";
  return null;
}

/** One season's bake counts. */
export interface BakeCensus {
  considered: number;
  baked: number;
  readonly ineligible: Map<BakeIneligibilityReason, number>;
  readonly skipped: Map<string, number>;
}

function emptyCensus(): BakeCensus {
  return { considered: 0, baked: 0, ineligible: new Map(), skipped: new Map() };
}

function bump<K>(counter: Map<K, number>, key: K): void {
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

interface BakeSeasonResult {
  readonly sidecars: ReadonlyArray<{ key: string; artifact: DistrictPreSimArtifact }>;
  readonly bakedEventsByDistrict: ReadonlyMap<string, string[]>;
  readonly census: BakeCensus;
  readonly replayMs: number;
  readonly bakeMs: number;
  readonly matchesReplayed: number;
}

/**
 * Bakes one season's eligible events. The replay runs once, and only if something is eligible.
 */
function bakeSeason(
  db: Corpus,
  season: number,
  year: PublishedYear,
  computedAt: string,
  generation: string,
  options: CliOptions,
  bakeLimit: number
): BakeSeasonResult {
  const census = emptyCensus();
  const sidecars: Array<{ key: string; artifact: DistrictPreSimArtifact }> = [];
  const bakedEventsByDistrict = new Map<string, string[]>();

  // As of cut for candidacy, on the replay's match clock.
  const underwayEventKeys = underwayEventKeysAsOf(db, season, computedAt);
  const dividedParents = dividedDcmpParentKeys(selectDcmpTierEvents(db, season));
  // Only an `--as-of` run has the DCMP field rule.
  const finishedEventKeys = options.asOfRun === true ? finishedEventKeysAsOf(db, season, computedAt) : undefined;

  // Candidates from every district first, so the replay is decided once per season.
  const candidates: BakeCandidate[] = [];
  for (const composed of year.detailArtifacts) {
    const eventKeys = composed.events.map((e) => e.eventKey);
    const quals = selectQualMatchCounts(db, eventKeys, computedAt);
    // Not the artifact's `remainingEvents`: those use season final points.
    const remainingEventKeys = remainingEventKeysAsOf({
      events: composed.events,
      registrations: composed.registrations,
      teams: composed.artifact.teams,
      underwayEventKeys,
      computedAt,
    });
    const fieldPending = finishedEventKeys !== undefined && dcmpFieldPendingAsOf(composed.events, finishedEventKeys);

    for (const event of composed.events) {
      census.considered++;
      const roster = composed.registrations.get(event.eventKey) ?? [];
      const reason = classifyBakeCandidate({
        event,
        remainingEventKeys,
        roster,
        quals: quals.get(event.eventKey),
        dividedDcmpParentKeys: dividedParents,
        dcmpFieldPendingAsOf: fieldPending,
      });
      if (reason !== null) {
        bump(census.ineligible, reason);
        continue;
      }
      const eventQuals = quals.get(event.eventKey);
      candidates.push({
        districtKey: composed.district.districtKey,
        eventKey: event.eventKey,
        eventType: event.eventType,
        week: event.week,
        tier: districtTierForEventType(event.eventType),
        roster,
        // The published schedule's matches per team, else the default.
        matchesPerTeam:
          eventQuals !== undefined && eventQuals.total > 0
            ? matchesPerTeamFor(roster.length, eventQuals.total)
            : defaultMatchesPerTeam(event.eventType),
      });
    }
  }

  if (candidates.length === 0) {
    console.log(`publishDistricts: season ${season} — 0 bake-eligible event(s), so NO walk-forward replay was run`);
    return { sidecars, bakedEventsByDistrict, census, replayMs: 0, bakeMs: 0, matchesReplayed: 0 };
  }

  const algorithm = resolveDistrictPricingAlgorithm();
  if (algorithm === null) {
    console.log(`publishDistricts: season ${season} — no Sigma-Score algorithm resolved, so no event can be priced; skipping the bake`);
    return { sidecars, bakedEventsByDistrict, census, replayMs: 0, bakeMs: 0, matchesReplayed: 0 };
  }

  // Without the gitignored award corpus every team would read "none", so refuse below.
  const rosterTeamKeys = [...new Set(candidates.flatMap((candidate) => [...candidate.roster]))];
  const awardProfiles = options.awardProfilesFor?.(season, rosterTeamKeys) ?? year.awardContext.profilesFor(rosterTeamKeys);
  if (!year.awardContext.publishesProfiles) {
    // No profiles means no bake: a total without the award draw would be silently wrong.
    console.log(
      `publishDistricts: season ${season} — no published award profiles, so no event can be priced; refusing to bake rather than publish an event total missing its award draw`
    );
    bump(census.skipped, "no-award-profiles");
    return { sidecars, bakedEventsByDistrict, census, replayMs: 0, bakeMs: 0, matchesReplayed: 0 };
  }
  const profilesByTeam = awardProfiles.profiles;
  if (awardProfiles.unknownRookieYear.length > 0) {
    console.log(
      `publishDistricts: season ${season} — ${awardProfiles.unknownRookieYear.length} roster team(s) carry no TBA rookie_year and therefore no award profile: ${awardProfiles.unknownRookieYear.join(", ")}`
    );
  }

  const warmupFrom = options.warmupFrom ?? DEFAULT_WARMUP_FROM_SEASON;
  const warmupSeasons: number[] = [];
  for (let s = warmupFrom; s < season; s++) warmupSeasons.push(s);

  const replayStart = performance.now();
  if (options.sigmaCarry === false) {
    console.log(
      `publishDistricts: season ${season} — Sigma carry OFF (--no-sigma-carry, verification only): the pre-9.0.0 model, every season's Sigma starts empty and a team with no Sigma refuses its roster`
    );
  }
  if (options.rpColdPrior === false) {
    console.log(
      `publishDistricts: season ${season} — RP cold-team prior OFF (--no-rp-cold-prior, verification only): the pre-9.0.0 model, a team with no RP history this season is priced from a zero belief`
    );
  }
  const pricing = buildDistrictPricingState(db, {
    season,
    warmupSeasons,
    asOf: computedAt,
    algorithm,
    // Production is both on; only a dry run opt out turns one off.
    sigmaCarry: options.sigmaCarry !== false,
    rpColdPrior: options.rpColdPrior !== false,
  });
  const replayMs = performance.now() - replayStart;
  if (pricing === null) {
    console.log(`publishDistricts: season ${season} — the walk-forward replay produced no state, so no event can be priced; skipping the bake`);
    return { sidecars, bakedEventsByDistrict, census, replayMs, bakeMs: 0, matchesReplayed: 0 };
  }
  console.log(
    `publishDistricts: season ${season} — replayed ${pricing.matchesReplayed} match(es) across ${pricing.replayedSeasons.join("+")} (truncated ${pricing.matchesTruncated} at as-of ${computedAt}) in ${replayMs.toFixed(0)} ms`
  );

  // An event shared by two districts is baked once, so they cannot disagree.
  const bakedByEvent = new Map<string, DistrictPreSimArtifact>();
  const bakeStart = performance.now();
  for (const candidate of candidates) {
    if (census.baked >= bakeLimit) break;
    const already = bakedByEvent.get(candidate.eventKey);
    if (already !== undefined) {
      pushBakedEvent(bakedEventsByDistrict, candidate.districtKey, candidate.eventKey);
      sidecars.push({ key: districtPreSimKey({ districtKey: candidate.districtKey, eventKey: candidate.eventKey }), artifact: { ...already, districtKey: candidate.districtKey } });
      continue;
    }

    const label = `publishDistricts: bake skip ${candidate.eventKey} [${pricing.algorithmId}]`;
    const predict = pricing.predictFor(candidate.roster);
    if (predict === undefined) {
      const missing = pricing.teamsWithoutSigmaFor(candidate.roster);
      console.log(
        `${label}: the all-or-nothing ranking-point filler rejected this roster; ${missing.length} of ${candidate.roster.length} team(s) have no pre-event Sigma Score: ${missing.join(", ") || "(none; no ranking-point model for this season)"}`
      );
      bump(census.skipped, "no-ranking-point-filler");
      continue;
    }

    // Awards are priced from the district slate or the DCMP slate by tier. A season with no
    // table for the tier is a named skip (re measure with `pnpm measure:award-slate`).
    const composed = year.detailArtifacts.find((entry) => entry.district.districtKey === candidate.districtKey)!;
    const districtTeamKeys = composed.artifact.teams.map((team) => team.teamKey);
    const districtProfiles = (options.awardProfilesFor?.(season, districtTeamKeys) ?? year.awardContext.profilesFor(districtTeamKeys)).profiles;
    const profileOf = (teamKey: string): DistrictAwardProfile => districtProfiles.get(teamKey) ?? profilesByTeam.get(teamKey) ?? ZERO_AWARD_PROFILE;
    let awardSlate: AwardSlateInput;
    if (candidate.tier === "dcmp") {
      try {
        awardSlate = dcmpBakeAwardSlate({
          artifact: composed.artifact,
          events: composed.events,
          cmpSlots: composed.district.cmpSlots,
          eventKey: candidate.eventKey,
          profileOf,
        });
      } catch (error) {
        if (!(error instanceof UnknownDcmpAwardSlateSeasonError)) throw error;
        console.log(`${label}: ${error.message}`);
        bump(census.skipped, "no-dcmp-award-slate");
        continue;
      }
    } else {
      if (!hasAwardSlateTables(season, "district")) {
        console.log(`${label}: season ${String(season)} has no district tier award slate table; re measure first (pnpm measure:award-slate)`);
        bump(census.skipped, "no-district-award-slate");
        continue;
      }
      awardSlate = districtBakeAwardSlate({
        artifact: composed.artifact,
        eventKey: candidate.eventKey,
        roster: candidate.roster,
        profileOf,
      });
    }

    const outcome = bakeDistrictEvent({
      districtKey: candidate.districtKey,
      eventKey: candidate.eventKey,
      season,
      tier: candidate.tier,
      eventType: candidate.eventType,
      week: candidate.week,
      roster: candidate.roster,
      // Eight: only divided DCMP parents have another count, and those are excluded.
      allianceCount: 8,
      // Registered roster size: an unstarted event has no rankings row.
      fieldSize: candidate.roster.length,
      ratings: pricing.ratingsFor(candidate.roster),
      awardProfiles: profilesByTeam,
      algorithmId: pricing.algorithmId,
      algorithmVersion: pricing.algorithmVersion,
      matchesPerTeam: candidate.matchesPerTeam,
      predict,
      awardSlate,
    });

    if (outcome.status === "skipped") {
      console.log(`${label}: ${outcome.detail}`);
      bump(census.skipped, outcome.reason);
      continue;
    }
    if (outcome.zeroProfileTeams.length > 0) {
      console.log(
        `publishDistricts: bake ${candidate.eventKey} [${pricing.algorithmId}]: ${outcome.zeroProfileTeams.length} roster team(s) carry no award profile and are priced with no decorations: ${outcome.zeroProfileTeams.join(", ")}`
      );
    }

    const artifact = DistrictPreSimArtifactSchema.parse({
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation,
      computedAt,
      districtKey: candidate.districtKey,
      eventKey: candidate.eventKey,
      year: season,
      roster: outcome.roster,
      rows: outcome.rows.map((row) => ({ t: row.t, qual: row.qual, alliance: row.alliance, elim: row.elim, award: row.award, total: row.total })),
      algorithmId: pricing.algorithmId,
      algorithmVersion: pricing.algorithmVersion,
      pricedFrom: pricing.pricedFrom,
      draws: outcome.draws,
    });
    bakedByEvent.set(candidate.eventKey, artifact);
    sidecars.push({ key: districtPreSimKey({ districtKey: candidate.districtKey, eventKey: candidate.eventKey }), artifact });
    pushBakedEvent(bakedEventsByDistrict, candidate.districtKey, candidate.eventKey);
    census.baked++;
  }
  const bakeMs = performance.now() - bakeStart;

  return { sidecars, bakedEventsByDistrict, census, replayMs, bakeMs, matchesReplayed: pricing.matchesReplayed };
}

/** Each event's awards posted fact, read from the artifact's state blocks. */
export function awardsPostedByEvent(artifact: DistrictArtifact): (eventKey: string) => boolean {
  const posted = new Map<string, boolean>();
  for (const team of artifact.teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (row.state !== undefined && !posted.has(row.eventKey)) posted.set(row.eventKey, row.state.awardsPosted);
    }
  }
  return (eventKey: string): boolean => posted.get(eventKey) ?? false;
}

/**
 * The award slate for one DCMP tier event, using the same rules as the web. `profileOf` covers
 * every district team so an entrant outside the roster weighs by its own profile.
 */
export function dcmpBakeAwardSlate(args: {
  readonly artifact: DistrictArtifact;
  readonly events: ReadonlyArray<{ readonly eventKey: string; readonly eventType: number }>;
  readonly cmpSlots: number | null;
  readonly eventKey: string;
  readonly profileOf: (teamKey: string) => DistrictAwardProfile;
}): DcmpAwardSlateInput {
  const { artifact } = args;
  const season = artifact.year;
  const setting = champCutoffTuning(season).setting;
  const eligibility = dcmpAwardEligibility({
    season,
    teams: dcmpEligibilityTeamsFromArtifact(artifact, (team) => args.profileOf(team.teamKey)),
    awardFinal: awardsPostedByEvent(artifact),
    profileOf: args.profileOf,
  });
  const dcmpEventKeys = args.events
    .filter((event) => districtTierForEventType(event.eventType) === "dcmp")
    .map((event) => event.eventKey)
    .sort();
  return buildDcmpAwardSlate({
    season,
    districtKey: artifact.districtKey,
    cmpSlots: args.cmpSlots ?? 0,
    dcmpEventKeys,
    target: { eventKey: args.eventKey },
    eligibility,
    setting,
  });
}

/**
 * The award slate for one district tier event. The award field is the bake roster; a roster
 * team the district list lacks reads chance 1.
 */
export function districtBakeAwardSlate(args: {
  readonly artifact: DistrictArtifact;
  readonly eventKey: string;
  readonly roster: readonly string[];
  readonly profileOf: (teamKey: string) => DistrictAwardProfile;
}): AwardSlateInput {
  const { artifact } = args;
  const weeks = districtEventWeeksFromArtifact(artifact);
  const eligibility = districtAwardEligibility({
    season: artifact.year,
    eventKey: args.eventKey,
    teams: dcmpEligibilityTeamsFromArtifact(artifact, (team) => args.profileOf(team.teamKey)),
    weekOf: (key) => weeks.get(key) ?? null,
    awardFinal: awardsPostedByEvent(artifact),
    profileOf: args.profileOf,
  });
  return buildDistrictAwardSlate({
    season: artifact.year,
    awardField: args.roster.map((teamKey) => ({ teamKey })),
    eligibility,
  });
}

function pushBakedEvent(into: Map<string, string[]>, districtKey: string, eventKey: string): void {
  const list = into.get(districtKey);
  if (list === undefined) into.set(districtKey, [eventKey]);
  else if (!list.includes(eventKey)) list.push(eventKey);
}

function reportCensus(season: number, census: BakeCensus): void {
  const ineligible = [...census.ineligible.entries()].map(([reason, n]) => `${reason}=${n}`).join(", ") || "none";
  const skipped = [...census.skipped.entries()].map(([reason, n]) => `${reason}=${n}`).join(", ") || "none";
  console.log(`publishDistricts: season ${season} bake census — considered ${census.considered}, baked ${census.baked}; ineligible: ${ineligible}; skipped: ${skipped}`);
}

// CLI

export interface CliOptions {
  readonly years: number[];
  readonly bucket: string;
  readonly dryRun: boolean;
  /** The instant this run is computed at. Becomes `computedAt` and cuts candidacy and replay. */
  readonly asOf: string;
  /** True only with `--as-of`, which turns on the DCMP field rule. */
  readonly asOfRun?: boolean;
  /** Also write every composed object here. */
  readonly localOut?: string;
  /** `false` under `--no-bake`. */
  readonly bake: boolean;
  /** First season replayed before the target season. */
  readonly warmupFrom?: number;
  /** Test seam: overrides the award profiles. */
  readonly awardProfilesFor?: (season: number, roster: readonly string[]) => SeasonAwardProfiles;
  /** Caps events baked per season. */
  readonly bakeLimit?: number;
  readonly ceilings?: DistrictBudgetCeilings;
  /** `false` under `--no-sigma-carry` (the older model). Refused without `--dry-run`. */
  readonly sigmaCarry?: boolean;
  /** `false` under `--no-rp-cold-prior` (the older model, `docs/models/rp-cold-prior-prereg.md`). Refused without `--dry-run`. */
  readonly rpColdPrior?: boolean;
  /** Test seam: reads published objects for the live facts guard. */
  readonly readPublished?: PublishedReader;
  /** Test seam: uploads one object. Every upload goes through it. */
  readonly writeObject?: typeof putObject;
  /** `--allow-regress`: publish even if live facts would be lost. Never covers a read failure. */
  readonly allowRegress?: boolean;
  /** `--check-live`: a dry run reads R2, prints the list and never fails. */
  readonly checkLive?: boolean;
  /** Test seam: the live districts guard's clock. Always wall clock, never `asOf`. */
  readonly now?: () => number;
  /**
   * `--allow-live`: publish live districts too. The live facts guard still applies. Never covers
   * a clock check that could not run.
   */
  readonly allowLive?: boolean;
}

export function parseOptions(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      years: { type: "string" },
      bucket: { type: "string" },
      "dry-run": { type: "boolean" },
      "as-of": { type: "string" },
      "local-out": { type: "string" },
      "no-bake": { type: "boolean" },
      "warmup-from": { type: "string" },
      "no-sigma-carry": { type: "boolean" },
      "no-rp-cold-prior": { type: "boolean" },
      "allow-regress": { type: "boolean" },
      "check-live": { type: "boolean" },
      "allow-live": { type: "boolean" },
    },
  });

  const yearsSpec = values.years;
  if (yearsSpec === undefined) {
    throw new Error('publishDistricts: --years is required, e.g. --years "2019,2020,2022-2026"');
  }

  const now = Date.now();
  let asOf = new Date(now).toISOString();
  if (values["as-of"] !== undefined) {
    const parsed = Date.parse(values["as-of"]);
    if (Number.isNaN(parsed)) {
      throw new Error(`publishDistricts: --as-of "${values["as-of"]}" is not a parseable ISO date or date-time`);
    }
    if (parsed > now) {
      // A future instant would stamp a false provenance on current state.
      throw new Error(
        `publishDistricts: --as-of "${values["as-of"]}" is later than the run's own clock (${new Date(now).toISOString()}) — refusing to stamp a future instant on a state that is merely current`
      );
    }
    asOf = new Date(parsed).toISOString();
  }

  const noSigmaCarry = values["no-sigma-carry"] === true;
  if (noSigmaCarry && values["dry-run"] !== true) {
    throw new Error(
      "publishDistricts: --no-sigma-carry prices the bake with the pre-9.0.0 model and is a verification opt-out only — it must never reach R2, so it refuses to run without --dry-run"
    );
  }
  const noRpColdPrior = values["no-rp-cold-prior"] === true;
  if (noRpColdPrior && values["dry-run"] !== true) {
    throw new Error(
      "publishDistricts: --no-rp-cold-prior prices the bake with the pre-9.0.0 model and is a verification opt-out only — it must never reach R2, so it refuses to run without --dry-run"
    );
  }

  let warmupFrom: number | undefined;
  if (values["warmup-from"] !== undefined) {
    warmupFrom = Number(values["warmup-from"]);
    if (!Number.isInteger(warmupFrom)) throw new Error(`publishDistricts: --warmup-from "${values["warmup-from"]}" is not an integer season`);
  }

  return {
    years: parseYearsSpec(yearsSpec),
    bucket: values.bucket ?? DEFAULT_BUCKET,
    dryRun: values["dry-run"] === true,
    asOf,
    ...(values["as-of"] !== undefined ? { asOfRun: true } : {}),
    ...(values["local-out"] !== undefined ? { localOut: values["local-out"] } : {}),
    bake: values["no-bake"] !== true,
    ...(warmupFrom !== undefined ? { warmupFrom } : {}),
    ...(noSigmaCarry ? { sigmaCarry: false as const } : {}),
    ...(noRpColdPrior ? { rpColdPrior: false as const } : {}),
    // Flags with nothing to do are accepted.
    ...(values["allow-regress"] === true ? { allowRegress: true as const } : {}),
    ...(values["check-live"] === true ? { checkLive: true as const } : {}),
    ...(values["allow-live"] === true ? { allowLive: true as const } : {}),
  };
}

/** A year, a range, or a comma separated list of these. */
export function parseYearsSpec(spec: string): number[] {
  return parseSeasonSpec(spec, "--years");
}

/** An R2 key as a flat filename. */
export function localOutFileName(key: string): string {
  return key.replace(/\//g, "__");
}

/**
 * Measures, gates, then records one object. The gate runs before any write or upload. Count bytes,
 * not `String.length`: nicknames can be non ASCII.
 */
function gateAndRecord(args: {
  readonly key: string;
  readonly body: string;
  readonly ceiling: number;
  readonly perTeamCeiling?: number;
  readonly teamCount?: number;
  readonly localOut?: string;
}): number {
  const bytes = Buffer.byteLength(args.body);
  assertWithinDistrictBudget(args.key, bytes, args.ceiling);
  if (args.perTeamCeiling !== undefined && args.teamCount !== undefined && args.teamCount > 0) {
    assertWithinDistrictBudget(`${args.key} (per team, ${args.teamCount} teams)`, Math.ceil(bytes / args.teamCount), args.perTeamCeiling);
  }
  if (args.localOut !== undefined) {
    mkdirSync(args.localOut, { recursive: true });
    writeFileSync(join(args.localOut, localOutFileName(args.key)), args.body, "utf8");
  }
  return bytes;
}

export async function run(options: CliOptions): Promise<void> {
  const db = openCorpusReadOnly(CORPUS_PATH);
  const generation = new Date().toISOString();
  // `--as-of` is `computedAt`: one instant for every cut.
  const computedAt = options.asOf;
  const ceilings = options.ceilings ?? COMMITTED_DISTRICT_CEILINGS;
  // One binding for every upload, so a test can fake it.
  const writeObject = options.writeObject ?? putObject;

  try {
    if (!options.bake) {
      console.log(
        "publishDistricts: --no-bake — NO walk-forward replay and NO baked pmfs. Every artifact this run composes will carry no baked-event list, so the ledger paints an unstarted event as unavailable until the next full publish."
      );
    }
    // Compose, check and bake every season before any upload, so a refusal leaves R2 untouched.
    const composedSeasons = options.years.map((season) => ({ season, year: composeYear(db, season, generation, computedAt) }));

    // The Worker owns a district's file while its event is live and for 24 hours after, so this
    // run skips that district.
    const runDistricts: RunDistrict[] = composedSeasons.flatMap(({ season, year }) =>
      year.detailArtifacts.map((composed) => ({
        districtKey: composed.district.districtKey,
        season,
        events: composed.events.map((event) => ({ eventKey: event.eventKey, startDate: event.startDate ?? null })),
      }))
    );
    // Skipped districts stay skipped for the whole run.
    const skippedDistricts = new Set<string>();
    // Printed by a clock pass, so the second prints only newly live ones.
    const clockListed = new Set<string>();
    // Wall clock, once per clock pass. Never `asOf`.
    const readClock = (): number => (options.now ?? Date.now)();
    // A run that uploads enforces; a dry run only prints a notice. Returns its clock reading for
    // the evidence check that follows.
    const clockPass = (stage: string, mode: "enforce" | "notice"): number => {
      const nowMs = readClock();
      const outcome = checkLiveDistricts({
        stage,
        db,
        districts: runDistricts,
        nowMs,
        log: (line) => console.log(line),
        alreadyListed: clockListed,
        mode,
        allowLive: options.allowLive === true,
      });
      for (const districtKey of outcome.liveDistrictKeys) {
        // Listed even if overridden, so it is not printed twice.
        clockListed.add(districtKey);
        if (mode === "enforce" && !outcome.overridden) skippedDistricts.add(districtKey);
      }
      return nowMs;
    };

    // First clock pass, before any R2 read.
    const firstClockMs = clockPass("before the bake", options.dryRun ? "notice" : "enforce");

    // The guard reads composed artifacts, before the baked event list is attached. The reader is
    // resolved here and not at module level, so a test can mock the R2 client without it.
    // A run that uploads enforces; a dry run reports only with --check-live.
    const guardMode: "enforce" | "report" | undefined = !options.dryRun ? "enforce" : options.checkLive === true ? "report" : undefined;
    /** What one guard pass read, for the evidence check. */
    interface LiveFactsRead {
      readonly details: ReadonlyArray<{ readonly key: string; readonly districtKey: string; readonly artifact: DistrictArtifact }>;
      readonly publishedBodies: ReadonlyMap<string, string | null>;
    }
    const checkLiveFacts = async (stage: string, mode: "enforce" | "report"): Promise<LiveFactsRead | undefined> => {
      // The Worker owns skipped districts' files.
      const details = composedSeasons.flatMap(({ year }) =>
        year.detailArtifacts
          .filter((composed) => !skippedDistricts.has(composed.district.districtKey))
          .map((composed) => ({ key: composed.key, districtKey: composed.district.districtKey, artifact: composed.artifact }))
      );
      // Nothing left to read.
      if (details.length === 0 && skippedDistricts.size > 0) return undefined;
      // The evidence check must read nothing new, so record what the guard reads.
      const readPublished = options.readPublished ?? getObjectIfExists;
      const publishedBodies = new Map<string, string | null>();
      const recordingRead: PublishedReader = async (bucket, key) => {
        const body = await readPublished(bucket, key);
        publishedBodies.set(key, body);
        return body;
      };
      await guardLivePublish({
        stage,
        bucket: options.bucket,
        details,
        read: recordingRead,
        log: (line) => console.log(line),
        mode,
        allowRegress: options.allowRegress === true,
      });
      return { details, publishedBodies };
    };
    // Uses the bodies the live facts guard just read, after that guard has passed.
    const evidencePass = (stage: string, nowMs: number, read: LiveFactsRead, mode: "enforce" | "notice"): void => {
      const outcome = checkLiveEvidence({
        stage,
        districts: runDistricts,
        nowMs,
        alreadyListed: clockListed,
        details: read.details,
        publishedBodies: read.publishedBodies,
        mode,
        allowLive: options.allowLive === true,
        log: (line) => console.log(line),
      });
      // Skipped only when uploading without the override.
      if (mode === "enforce" && !outcome.overridden) {
        for (const districtKey of outcome.evidenceDistrictKeys) skippedDistricts.add(districtKey);
      }
    };

    // First pass, before any bake, so a stale corpus is refused in seconds.
    if (guardMode !== undefined) {
      const firstRead = await checkLiveFacts("before the bake", guardMode);
      // A run that uploads checks evidence on its second read instead.
      if (guardMode === "report" && firstRead !== undefined) evidencePass("before the bake", firstClockMs, firstRead, "notice");
    }

    const prepared: Array<{ readonly season: number; readonly year: PublishedYear; readonly bakeResult: BakeSeasonResult | undefined }> = [];
    for (const { season, year } of composedSeasons) {
      const bakeResult = options.bake
        ? bakeSeason(db, season, year, computedAt, generation, options, options.bakeLimit ?? Number.POSITIVE_INFINITY)
        : undefined;
      if (bakeResult !== undefined) reportCensus(season, bakeResult.census);
      prepared.push({ season, year, bakeResult });
    }

    // Second clock pass: a window can open during the bake.
    const secondClockMs = options.dryRun ? undefined : clockPass("before the first upload", "enforce");

    // Second live facts pass, right before the first upload: the Worker may have written during
    // the bake.
    if (guardMode === "enforce" && secondClockMs !== undefined) {
      const secondRead = await checkLiveFacts("before the first upload", guardMode);
      // Before the index carry, so a district skipped here keeps its published row.
      if (secondRead !== undefined) evidencePass("before the first upload", secondClockMs, secondRead, "enforce");
    }

    // A season with skipped districts keeps their published index rows. Every carry finishes
    // before the first upload, so a failure leaves R2 untouched.
    const planned: Array<{
      readonly season: number;
      readonly year: PublishedYear;
      readonly bakeResult: BakeSeasonResult | undefined;
      readonly plan: ReturnType<typeof seasonUploadPlan>;
      readonly carriedIndex: DistrictsIndexArtifact | undefined;
    }> = [];
    for (const { season, year, bakeResult } of prepared) {
      const plan = seasonUploadPlan({ districtKeys: year.detailArtifacts.map((composed) => composed.district.districtKey), skipped: skippedDistricts });
      const carriedIndex =
        plan.index === "carried"
          ? await carryPublishedIndex({
              bucket: options.bucket,
              indexKey: year.indexKey,
              season,
              composed: year.indexArtifact,
              skipped: skippedDistricts,
              read: options.readPublished ?? getObjectIfExists,
              log: (line) => console.log(line),
            })
          : undefined;
      planned.push({ season, year, bakeResult, plan, carriedIndex });
    }

    for (const { season, year, bakeResult, plan, carriedIndex } of planned) {
      // Every district skipped: upload nothing for this season.
      if (plan.index === "none") {
        console.log(
          `publishDistricts: every district of season ${season} is a live district this run skips, so nothing of that season is uploaded, "${year.indexKey}" included.`
        );
        continue;
      }
      let totalBytes = 0;
      for (const composed of year.detailArtifacts) {
        // Skipped: no gate, file or upload.
        if (skippedDistricts.has(composed.district.districtKey)) continue;
        const bakedEvents = bakeResult?.bakedEventsByDistrict.get(composed.district.districtKey);
        const artifact =
          bakedEvents === undefined || bakedEvents.length === 0
            ? composed.artifact
            : DistrictArtifactSchema.parse({ ...composed.artifact, bakedEvents: [...bakedEvents].sort() });
        const body = JSON.stringify(artifact);
        const bytes = gateAndRecord({
          key: composed.key,
          body,
          ceiling: ceilings.detailAbsolute,
          perTeamCeiling: ceilings.detailPerTeam,
          teamCount: artifact.teams.length,
          ...(options.localOut !== undefined ? { localOut: options.localOut } : {}),
        });
        totalBytes += bytes;
        const perTeam = artifact.teams.length > 0 ? Math.ceil(bytes / artifact.teams.length) : 0;
        console.log(`publishDistricts: composed "${composed.key}" (${bytes} bytes, ${perTeam} per team across ${artifact.teams.length} teams)`);
        if (!options.dryRun) {
          await writeObject(options.bucket, composed.key, body, { contentType: "application/json", cacheControl: "public, max-age=60" });
          console.log(`publishDistricts: published "${composed.key}" to bucket "${options.bucket}"`);
        }
      }

      // Sidecars before the index, so `bakedEvents` never names a missing sidecar.
      let largestSidecar = { key: "", bytes: 0 };
      let sidecarCount = 0;
      for (const sidecar of bakeResult?.sidecars ?? []) {
        // Baked but not uploaded; the bake is not narrowed.
        if (skippedDistricts.has(sidecar.artifact.districtKey)) continue;
        sidecarCount += 1;
        const body = JSON.stringify(sidecar.artifact);
        const bytes = gateAndRecord({
          key: sidecar.key,
          body,
          ceiling: ceilings.presim,
          ...(options.localOut !== undefined ? { localOut: options.localOut } : {}),
        });
        totalBytes += bytes;
        if (bytes > largestSidecar.bytes) largestSidecar = { key: sidecar.key, bytes };
        console.log(`publishDistricts: composed "${sidecar.key}" (${bytes} bytes)`);
        if (!options.dryRun) {
          await writeObject(options.bucket, sidecar.key, body, { contentType: "application/json", cacheControl: "public, max-age=60" });
          console.log(`publishDistricts: published "${sidecar.key}" to bucket "${options.bucket}"`);
        }
      }

      // Details before the index. With a skipped district this is the carried index.
      const indexBody = JSON.stringify(carriedIndex ?? year.indexArtifact);
      // Gated like the other kinds; it is on the picker's page load path.
      const indexBytes = gateAndRecord({
        key: year.indexKey,
        body: indexBody,
        ceiling: ceilings.indexAbsolute,
        ...(options.localOut !== undefined ? { localOut: options.localOut } : {}),
      });
      totalBytes += indexBytes;
      console.log(`publishDistricts: composed "${year.indexKey}" (${indexBytes} bytes)`);
      if (!options.dryRun) {
        await writeObject(options.bucket, year.indexKey, indexBody, { contentType: "application/json", cacheControl: "public, max-age=60" });
        console.log(`publishDistricts: published "${year.indexKey}" to bucket "${options.bucket}"`);
      }

      const districtCount =
        plan.skip.length === 0
          ? `${year.detailArtifacts.length} district(s)`
          : `${plan.publish.length} district(s) published, ${plan.skip.length} live district(s) skipped`;
      console.log(
        `publishDistricts: season ${season} — ${districtCount}, ${sidecarCount} sidecar(s)` +
          (sidecarCount > 0 ? ` (largest ${largestSidecar.key} at ${largestSidecar.bytes} bytes)` : "") +
          `, ${totalBytes} total bytes` +
          (bakeResult !== undefined
            ? `, replay ${bakeResult.replayMs.toFixed(0)} ms, bake ${bakeResult.bakeMs.toFixed(0)} ms`
            : "")
      );
    }

    if (options.dryRun) {
      console.log("publishDistricts: --dry-run — nothing published.");
    }
    if (options.localOut !== undefined) {
      console.log(
        skippedDistricts.size === 0
          ? `publishDistricts: --local-out — every composed object written to "${options.localOut}".`
          : `publishDistricts: --local-out — every object this run uploaded written to "${options.localOut}". Nothing was written for a skipped live district.`
      );
    }
    // Printed last so the operator sees it.
    if (skippedDistricts.size > 0) {
      console.log(
        `publishDistricts: ${skippedDistricts.size} live district(s) skipped, ${runDistricts.length - skippedDistricts.size} district(s) published. ` +
          `Run this again later, or pass --allow-live to publish them now. ` +
          `See "The offline district publish skips a district while one of its events is live" in docs/worker-operations.md.`
      );
    }
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  await run(options);
}

// Run `main()` only as the entry point.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("publishDistricts failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
