/**
 * The cron tick: find what is live, ask TBA what changed, advance the
 * prediction state, and rewrite only the artifacts that moved.
 *
 * ORDER: fold, then state write, then artifact write, never the reverse. Phase A
 * writes every live algorithm's state; only when all writes succeed does Phase B
 * write artifacts. A failed Phase A aborts the event without advancing the
 * cursor: `event_cursor` is not per algorithm, so a partial advance would desync
 * the others forever.
 *
 * Summary numbers (`teams/{year}` and `seasonStats.record`) count official play
 * only, as `publish.ts` does. Offseason events still fold into event and team
 * pages. Demo teams get no D1 `team` row and no team page. Live rows use the
 * publisher's own builders so they match a republish; `coldStart` is the one
 * field never published live.
 */
import { opr } from "../../../packages/core/algorithms/opr.js";
import { spr } from "../../../packages/core/algorithms/spr.js";
import { epa } from "../../../packages/core/algorithms/epa.js";
import { toLeakProofUpcoming } from "../../../packages/core/algorithms/leakProof.js";
import { foldsIntoRatings, isOfficialEventType } from "../../../packages/core/algorithms/eventTypes.js";
import type { AlgorithmModule, MatchResult, Prediction, TeamMetric } from "../../../packages/core/algorithms/types.js";
import { tbaMatchListSchema, type TbaMatch } from "../../../packages/ingest/schemas.js";
import { tbaAllianceResponseSchema, tbaEventSchema, tbaEventTeamsSimpleResponseSchema } from "../../../packages/ingest/schemas.js";
import { type CorpusMatch } from "../../../packages/ingest/normalize.js";
import { fetchEventDetail } from "../../../packages/ingest/tbaClient.js";
import { isDemoTeamKey } from "../../../packages/core/algorithms/demoTeams.js";
import { isBonusRpCompLevel, isRpEligibleEventType, type RpRuleModule } from "../../../packages/core/rankingPoints/constants.js";
import { RP_RULE_MODULES } from "../../../packages/core/rankingPoints/rules.js";
import { RpMomentsAccumulator } from "../../../packages/core/rankingPoints/empiricalMoments.js";
import { RpMeanShiftAccumulator, rosterIsFullyWarm } from "../../../packages/core/rankingPoints/meanShift.js";
import { analyticRpPmf } from "../../../packages/core/rankingPoints/analyticPmf.js";
import {
  deserializeState,
  readSigmaBeliefs,
  readSigmaPopulation,
  readRpBeliefs,
  readRpMeanShift,
  readRpPopulation,
  serializeState,
  stateScopeKeys,
  withRpBeliefs,
  withRpMeanShift,
  withRpPopulation,
  withSigmaBeliefs,
  withSigmaPopulation,
  type StateRow,
} from "../../../packages/wire/stateSnapshot.js";
import { type ParsedBonusSides } from "../../../packages/wire/publishedRows.js";
import {
  layerPricesRankingPoints,
  SIGMA_METRIC_KEY,
  SigmaScoreAccumulator,
  sigmaMatchBandVariance,
  usesSigmaScore,
} from "../../../packages/wire/sigmaScore.js";
import { TOTAL_METRIC_KEY } from "../../../packages/core/algorithms/types.js";
import {
  artifactKey,
  deriveMetricKeyOrder,
  encodeTeamsRowMetrics,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  TeamsArtifactSchema,
  type EventArtifact,
  type TeamsArtifact,
  type TeamSeasonArtifact,
} from "../../../packages/wire/pageArtifacts.js";
import { priceUpcomingRows, type PriceUpcomingResult, type ScheduledMatchInput, type UpcomingPricingModel } from "../../../packages/wire/upcomingPricing.js";
import { roundMetric, roundPmf, roundProbability, roundTo, ROUNDING_RULE } from "../../../packages/wire/rounding.js";
import { DISTRICT_AWARDS_WATCH_MS, PUBLISHED_ALGORITHM_IDS, stateSeasonOf, type AlgorithmsManifest, type LiveWindowEntry } from "../../../packages/wire/manifestSchemas.js";
import { loadAlgorithmsManifest, loadTickWindowsAt } from "./liveWindows.js";
import {
  existingUpcomingSortTimes,
  fallbackTeamNumber,
  incrementRecord,
  mergeEventArtifact,
  mergeTeamSeasonArtifact,
  playedRowFactsFor,
  roundTeamMetricRecord,
  touchedEventTeamMetrics,
  type MatchBand,
  type PlayedRowFacts,
  type RosterTeamRow,
  type ScheduledMatchFacts,
  type Stamp,
} from "./artifactMerge.js";
import { checkLiveEventArtifactShape, checkTeamSeasonArtifactShape } from "./artifactShapeCheck.js";
import { AsOfTickCapture, asOfVarsOf, capturesAsOf, writeAsOfFolds, type AsOfModelView } from "./asOfCapture.js";
import { ArtifactSecretLeakError, readArtifactObject, writeArtifactObject } from "./artifactWriter.js";
import { eventsListCountsOf, recordEventsListCounts, runEventsListRebuild, type EventsListFeed } from "./eventsListRebuild.js";
import { foldedCutoffIndex, readEventCursor, readEventCursors, readScopedStateChunked, scopedStateReadStatements, selectChangedRows, writeEventCursor, writeEventRosterEtag, writeScopedState, type EventCursor, type ScopeSelection } from "./stateStore.js";
import { splitEventMatches } from "./matchSplit.js";
import { lateBreakdownFactsFor, patchRowsWithLateBreakdowns, rowHasBreakdownGap, type LateBreakdownFacts } from "./lateBreakdownBackfill.js";
import { runDistrictRefresh, type DistrictRefreshResult } from "./districtRefresh.js";
import { deriveMatchDerivedEventState, type MatchDerivedEventState } from "./districtEventState.js";
import { TICK_META_EVENT_KEY, stateBaselineEventKey } from "../../../packages/wire/stateBaseline.js";
import { rotate, sortEventKeys, SubrequestCounter } from "./subrequestCounter.js";
import { createKeyedLock, createSerialLock, EVENT_CONCURRENCY, mapWithConcurrency, type KeyedLock, type SerialLock } from "./boundedConcurrency.js";
import { createTbaContext, pollEventAlliances, pollEventMatches, pollEventTeams, TbaRequestCounter, type TbaClientContext } from "./tbaPoll.js";
import { normalizeEventAlliances } from "../../../packages/ingest/alliances.js";
import { flushIngestLog, IngestLogBuffer, matchArrivalFacts, type LiveTickContext } from "./ingestLog.js";
import { acquireEventLeases, acquireFoldLease, FOLD_LEASE_TTL_MS, FoldLeaseTimeoutError, releaseEventLeases, releaseFoldLease } from "./eventLease.js";
import { reportTick } from "./tickLog.js";
import { handleTbaWebhook } from "./tbaWebhook.js";
import { deriveLivePhaseFacts } from "./eventPhase.js";
import { NO_OFFICIAL_DATA, readOpenWindowCursors, runLiveEventPass, type LiveEventPassResult } from "./liveEventPass.js";
import { refreshCalendar } from "./calendar.js";
import type { Env } from "./env.js";
import { raiseAlerts } from "./alerts.js";
import { ensureSeeded } from "./seedLoader.js";
import { logFailure } from "./failureLog.js";

/** Stored as JSON in the `TICK_META_EVENT_KEY` cursor row, so a field can be added without a migration. */
interface TickMeta {
  readonly rotationOffset: number;
}

const DEFAULT_TICK_META: TickMeta = { rotationOffset: 0 };

export interface TickState {
  readonly meta: TickMeta;
  /** Each live algorithm's baseline marker, `undefined` for a missing row. */
  readonly baselineGenerationByAlgorithm: ReadonlyMap<string, string | undefined>;
}

/** Reads the tick meta row and every live algorithm's state baseline marker in one subrequest. */
async function readTickState(db: D1Database, algorithmIds: readonly string[]): Promise<TickState> {
  const keys = [TICK_META_EVENT_KEY, ...algorithmIds.map((id) => stateBaselineEventKey(id))];
  const cursors = await readEventCursors(db, keys);

  let meta = DEFAULT_TICK_META;
  const metaCursor = cursors.get(TICK_META_EVENT_KEY);
  if (metaCursor && metaCursor.lastFoldedMatchKey !== null) {
    try {
      const parsed = JSON.parse(metaCursor.lastFoldedMatchKey) as Partial<TickMeta>;
      // Unknown fields are ignored, never rejected.
      meta = { rotationOffset: typeof parsed.rotationOffset === "number" ? parsed.rotationOffset : 0 };
    } catch {
      meta = DEFAULT_TICK_META;
    }
  }

  const baselineGenerationByAlgorithm = new Map<string, string | undefined>();
  for (const id of algorithmIds) {
    // A baseline row holds a bare generation string, not JSON.
    baselineGenerationByAlgorithm.set(id, cursors.get(stateBaselineEventKey(id))?.lastFoldedMatchKey ?? undefined);
  }

  return { meta, baselineGenerationByAlgorithm };
}

async function writeTickMeta(db: D1Database, meta: TickMeta, nowIso: string): Promise<void> {
  await writeEventCursor(db, { eventKey: TICK_META_EVENT_KEY, tbaEtag: null, lastFoldedMatchKey: JSON.stringify(meta), lastPolledAt: null, lastAdvancedAt: nowIso, rosterEtag: null });
}

/** The mismatch warn line's content. Never a TBA value or an artifact body. */
export interface StateGenerationMismatch {
  readonly manifestGeneration: string;
  /** `null`, never `undefined`, for a missing row: this is serialized into JSON. */
  readonly markers: Readonly<Record<string, string | null>>;
}

/**
 * `undefined` when every marker equals `manifestGeneration`, else what
 * disagreed. Only live algorithms are compared. One mismatch suspends the whole
 * tick, because `event_cursor` is not per algorithm.
 */
export function detectStateGenerationMismatch(
  manifestGeneration: string,
  algorithmIds: readonly string[],
  baselineGenerationByAlgorithm: ReadonlyMap<string, string | undefined>
): StateGenerationMismatch | undefined {
  const markers: Record<string, string | null> = {};
  let mismatched = false;
  for (const id of algorithmIds) {
    const marker = baselineGenerationByAlgorithm.get(id);
    markers[id] = marker ?? null;
    if (marker !== manifestGeneration) mismatched = true;
  }
  return mismatched ? { manifestGeneration, markers } : undefined;
}

/**
 * Must equal `LIVE_ALGORITHM_IDS` in `wrangler.toml`. A narrower default would
 * let a deploy that lost the var silently stop updating some algorithms.
 */
export const DEFAULT_LIVE_ALGORITHM_IDS: readonly string[] = [...PUBLISHED_ALGORITHM_IDS];

/** A typo in tracked config, never auto corrected. */
export class UnknownLiveAlgorithmIdError extends Error {
  constructor(id: string) {
    super(`parseLiveAlgorithmIds: "${id}" is not a known algorithm id (accepted: ${PUBLISHED_ALGORITHM_IDS.join(", ")}) — check LIVE_ALGORITHM_IDS in apps/worker/wrangler.toml for a typo.`);
    this.name = "UnknownLiveAlgorithmIdError";
  }
}

/**
 * Thrown because a tick that folds nothing would still advance the event
 * cursor, marking matches folded that no state ever saw.
 */
export class EmptyLiveAlgorithmTierError extends Error {
  constructor() {
    super(
      "buildAlgorithmModules: the live algorithm tier is empty after filtering the algorithms manifest — " +
        "a tick that folds zero algorithms would still claim and advance the event cursor, marking matches " +
        "folded that were never applied to any state. Check LIVE_ALGORITHM_IDS in apps/worker/wrangler.toml " +
        "against the deployed algorithms manifest (v1/manifest/algorithms.json)."
    );
    this.name = "EmptyLiveAlgorithmTierError";
  }
}

/**
 * Parses `Env.LIVE_ALGORITHM_IDS` (comma separated). Unset or empty falls back
 * to the default with a warn line. An unknown id throws. Runs on every tick so a
 * bad deploy fails at once, not when an event goes live months later.
 */
export function parseLiveAlgorithmIds(raw: string | undefined): string[] {
  const segments = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (segments.length === 0) {
    console.warn(JSON.stringify({ msg: "live-tier-defaulted", ids: DEFAULT_LIVE_ALGORITHM_IDS }));
    return [...DEFAULT_LIVE_ALGORITHM_IDS];
  }

  for (const id of segments) {
    if (!(PUBLISHED_ALGORITHM_IDS as readonly string[]).includes(id)) {
      throw new UnknownLiveAlgorithmIdError(id);
    }
  }
  return segments;
}

/** Builds the modules the manifest names, narrowed to `liveAlgorithmIds`. Throws `EmptyLiveAlgorithmTierError` if none are left. */
export function buildAlgorithmModules(algorithmsManifest: AlgorithmsManifest, liveAlgorithmIds: readonly string[]): Map<string, AlgorithmModule<any>> {
  const liveSet = new Set(liveAlgorithmIds);
  const modules = new Map<string, AlgorithmModule<any>>();
  for (const entry of algorithmsManifest.algorithms) {
    if (!liveSet.has(entry.id)) continue;
    if (entry.id === "opr") {
      modules.set(entry.id, opr);
      continue;
    }
    if (entry.id === "epa") {
      modules.set(entry.id, epa);
      continue;
    }
    if (entry.id === "spr") {
      modules.set(entry.id, spr);
      continue;
    }
    throw new UnknownLiveAlgorithmIdError(entry.id);
  }
  if (modules.size === 0) {
    throw new EmptyLiveAlgorithmTierError();
  }
  return modules;
}

/** Algorithms whose event row must be loaded before a fold (OPR's per event ratings). */
export const EVENT_SCOPED_ALGORITHM_IDS = new Set(["opr"]);

/**
 * Never drop the event selection for an event scoped algorithm: without that
 * row `update()` rebuilds from this tick's matches alone and silently overwrites
 * the event's history.
 */
export function selectionsFor(algorithmId: string, eventKey: string, touchedTeams: readonly string[]): ScopeSelection[] {
  const selections: ScopeSelection[] = [];
  if (EVENT_SCOPED_ALGORITHM_IDS.has(algorithmId)) {
    selections.push({ scopeKind: "event", scopeKeys: [eventKey] });
  }
  selections.push({ scopeKind: "team", scopeKeys: touchedTeams });
  return selections;
}

async function loadOrInitState(
  db: D1Database,
  algorithmId: string,
  selections: readonly ScopeSelection[],
  algorithm: AlgorithmModule<any>,
  coldStartTeamKeys: readonly string[]
) {
  const rows = await readScopedStateChunked(db, algorithmId, selections);
  const hasLeagueRow = rows.some((row) => row.scopeKind === "league");
  // With no league row yet, cold start (deserializeState would throw). The
  // cold start keys never include a demo key.
  const state: any = hasLeagueRow ? deserializeState(algorithmId, rows) : algorithm.initState([...coldStartTeamKeys]);
  return { rows, state };
}

/**
 * A failed fetch degrades (no RP, no week) rather than failing the event.
 * `eventType` is then `-1`, which counts as official. `fetchedEventType` is what
 * an artifact may publish, so the `-1` never reaches R2. `week` is `null`, never
 * 0, because week 0 is a real week.
 */
async function fetchEventTypeAndWeek(
  tbaCtx: TbaClientContext,
  counter: SubrequestCounter,
  eventKey: string
): Promise<{ eventType: number; fetchedEventType: number | undefined; week: number | null }> {
  counter.spend(1);
  let eventType = -1;
  let fetchedEventType: number | undefined;
  let week: number | null = null;
  try {
    const detail = await fetchEventDetail(tbaCtx, eventKey);
    if (detail.status === 200) {
      const parsed = tbaEventSchema.parse(detail.body);
      eventType = parsed.event_type;
      fetchedEventType = parsed.event_type;
      week = parsed.week ?? null;
    }
  } catch {
    // degrade, see above
  }
  return { eventType, fetchedEventType, week };
}

interface ResumeAlgorithmStateParams {
  readonly db: D1Database;
  readonly counter: SubrequestCounter;
  readonly algorithmId: string;
  readonly algorithm: AlgorithmModule<any>;
  readonly eventKey: string;
  readonly season: number;
  /** Already through `stateScopeKeys`, so it includes the demo pseudo team key. */
  readonly stateReadTeamKeys: readonly string[];
  /** Real keys only: no demo key may seed a level-1 `team` row. */
  readonly coldStartTeamKeys: readonly string[];
}

interface ResumedAlgorithmState {
  readonly rows: readonly StateRow[];
  readonly state: any;
  readonly sigma: SigmaScoreAccumulator | undefined;
  readonly rpRuleModule: RpRuleModule | undefined;
  readonly rp: RpMomentsAccumulator | undefined;
  readonly rpMeanShift: RpMeanShiftAccumulator | undefined;
}

/**
 * The state read and every accumulator resumed from its rows. Nothing folds
 * here. The accumulators must be resumed, never built fresh: a fresh one sees
 * only this event, and without the population Sigma's talent prior silently
 * falls back to its flat form.
 */
async function resumeAlgorithmState(params: ResumeAlgorithmStateParams): Promise<ResumedAlgorithmState> {
  const { db, counter, algorithmId, algorithm, eventKey, season, stateReadTeamKeys, coldStartTeamKeys } = params;

  const selections = selectionsFor(algorithmId, eventKey, stateReadTeamKeys);
  // One statement per `MAX_SCOPE_KEYS_PER_READ` keys, SQLite's bound parameter limit.
  counter.spend(scopedStateReadStatements(selections));
  const { rows, state } = await loadOrInitState(db, algorithmId, selections, algorithm, coldStartTeamKeys);

  const sigma = usesSigmaScore(algorithmId) ? SigmaScoreAccumulator.fromBeliefs(readSigmaBeliefs(rows), readSigmaPopulation(rows)) : undefined;
  // These RP accumulators are SPR's alone. EPA prices RP inside its own
  // `predict` from its own state. Index `RP_RULE_MODULES` rather than calling
  // `rpRuleModuleForSeason`, which throws for a season with no rules.
  const rpRuleModule = layerPricesRankingPoints(algorithmId) ? RP_RULE_MODULES[season] : undefined;
  const rpBeliefs = readRpBeliefs(rows);
  const rp =
    rpRuleModule !== undefined ? RpMomentsAccumulator.fromBeliefs(rpRuleModule, rpBeliefs, { population: readRpPopulation(rows) }) : undefined;
  const rpMeanShift = rpRuleModule !== undefined ? RpMeanShiftAccumulator.fromState(rpRuleModule, readRpMeanShift(rows)) : undefined;

  return { rows, state, sigma, rpRuleModule, rp, rpMeanShift };
}

/**
 * Use `sigma?.scoreByTeam()`, never `bandVarianceFor`: upcoming rows give a
 * never seen team no Sigma Score, as the offline publisher does.
 * `bandVarianceFor` would price it from the prior.
 */
function upcomingModelOf(
  algorithm: AlgorithmModule<any>,
  state: unknown,
  sigma: SigmaScoreAccumulator | undefined,
  rpRuleModule: RpRuleModule | undefined,
  rp: RpMomentsAccumulator | undefined,
  rpMeanShift: RpMeanShiftAccumulator | undefined
): UpcomingPricingModel {
  return { algorithm, state, sigmaScores: sigma?.scoreByTeam(), ruleModule: rpRuleModule, rp, shift: rpMeanShift };
}

/**
 * The event's alliance picks, or `undefined` if there is no playoff match, no
 * selection yet, or TBA failed. Fetched fresh each time so the fold does not
 * depend on when the live pass last stored them.
 */
async function fetchAlliancePicks(
  tbaCtx: TbaClientContext,
  counter: SubrequestCounter,
  eventKey: string,
  matches: readonly { readonly compLevel: string }[]
): Promise<readonly (readonly string[])[] | undefined> {
  if (!matches.some((m) => m.compLevel !== "qm")) return undefined;
  try {
    counter.spend(1);
    const poll = await pollEventAlliances(tbaCtx, eventKey, undefined);
    if (poll.status !== "ok") return undefined;
    const alliances = normalizeEventAlliances(tbaAllianceResponseSchema.parse(poll.body));
    return alliances.length === 0 ? undefined : alliances.map((alliance) => alliance.picks);
  } catch (error) {
    console.warn(JSON.stringify({ msg: "alliance-picks-unavailable", eventKey, error: String(error).slice(0, 200) }));
    return undefined;
  }
}

function toMatchResult(match: CorpusMatch, eventType: number, week: number | null, alliancePicks?: readonly (readonly string[])[]): MatchResult {
  return {
    ...(alliancePicks !== undefined && match.compLevel !== "qm" ? { alliancePicks } : {}),
    matchKey: match.matchKey,
    eventKey: match.eventKey,
    compLevel: match.compLevel,
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    redTeams: match.redTeams,
    blueTeams: match.blueTeams,
    redSurrogates: match.redSurrogates,
    blueSurrogates: match.blueSurrogates,
    // Never default the DQ keys: `isFullyDqZeroScoreAlliance` fails open
    // without them, skipping the exclusion the offline publish applies.
    redDqs: match.redDqs,
    blueDqs: match.blueDqs,
    eventType,
    // Never default to 0: week 0 is a real week, and a made up 0 would put a
    // championship match in that week's calibration.
    week,
    winner: match.winner as "red" | "blue" | "tie",
    redScore: match.redScore!,
    blueScore: match.blueScore!,
    redRpEarned: match.redRpEarned,
    blueRpEarned: match.blueRpEarned,
    hasScoreBreakdown: match.hasScoreBreakdown,
    scoreBreakdownRaw: match.scoreBreakdownRaw,
  };
}

// Re-exported for the tests that import them from here.
export { mergeEventArtifact, mergeTeamSeasonArtifact, playedRowFactsFor, touchedEventTeamMetrics };
export { EVENT_CONCURRENCY };
export type { PlayedRowFacts };

/** What Phase A hands Phase B for one algorithm. */
interface PerAlgorithmFold {
  readonly algorithm: AlgorithmModule<any>;
  readonly newPredictions: Map<string, Prediction>;
  readonly touchedMetrics: Record<string, Record<string, TeamMetric>>;
  /** Match Band per newly-folded match key. */
  readonly newBands: ReadonlyMap<string, MatchBand>;
  /** State after every fold, for pricing the remaining schedule. */
  readonly upcomingModel: UpcomingPricingModel;
  /** Sigma Score per real touched team, read with `touchedMetrics` so Total and Sigma pair. */
  readonly touchedSigma: ReadonlyMap<string, number>;
  /** Sigma for touched and scheduled teams that have a Sigma belief. Fills event rows with no published Sigma. */
  readonly eventSigma: ReadonlyMap<string, number>;
  /** Bonus flags the RP fold already parsed, so Phase B need not parse again. Empty for OPR and EPA; Phase B then parses. */
  readonly observedBonusSides: ReadonlyMap<string, ParsedBonusSides>;
  /** As-of rows in fold order. SPR only. */
  readonly asOf?: AsOfTickCapture;
}

/**
 * Reads check shape only, not the full schema (see `artifactShapeCheck.ts`);
 * the write still validates. An unusable object reads as `undefined` and is
 * rebuilt from scratch. A bad row the shape check misses is caught at write
 * time by `writeArtifactWithBootstrapRetry`.
 */
async function readExistingEvent(
  env: Env,
  counter: SubrequestCounter,
  params: { page: "event"; eventKey: string; algorithmId: string; version: string }
): Promise<EventArtifact | undefined> {
  const text = await readArtifactObject(env, counter, artifactKey(params));
  if (text === undefined) return undefined;
  try {
    return checkLiveEventArtifactShape(JSON.parse(text));
  } catch {
    return undefined; // unparseable JSON: rebuild rather than fail the event
  }
}

async function readExistingTeam(
  env: Env,
  counter: SubrequestCounter,
  params: { page: "team"; teamKey: string; year: number; algorithmId: string; version: string }
): Promise<TeamSeasonArtifact | undefined> {
  const text = await readArtifactObject(env, counter, artifactKey(params));
  if (text === undefined) return undefined;
  try {
    return checkTeamSeasonArtifactShape(JSON.parse(text));
  } catch {
    return undefined; // unparseable JSON: rebuild rather than fail the event
  }
}

/** Caps logged error messages: a zod issue list over a large artifact is long. */
const WRITE_RETRY_ERROR_MESSAGE_MAX = 300;

/**
 * Writes the merged artifact, rebuilding from scratch if it fails validation.
 * Never remove the retry: a corrupt row in a published artifact would otherwise
 * throw on every tick and that page would never update again.
 *
 * Not retried: a failed `put` (the count already moved, so a retry would double
 * spend) and `ArtifactSecretLeakError`. Returns the object actually written.
 *
 * Log lines in this file carry ids, counts and truncated messages only, never an
 * artifact body, a TBA value or an env value.
 */
async function writeArtifactWithBootstrapRetry<T>(
  env: Env,
  counter: SubrequestCounter,
  page: "event" | "team",
  params: { page: "event"; eventKey: string; algorithmId: string; version: string } | { page: "team"; teamKey: string; year: number; algorithmId: string; version: string },
  merged: T,
  algorithmId: string,
  rebuildAsBootstrap: () => T
): Promise<T> {
  const usedBefore = counter.used;
  try {
    await writeArtifactObject(env, counter, page, params, merged);
    return merged;
  } catch (error) {
    if (counter.used !== usedBefore) throw error; // the put itself failed -- a retry would double-spend
    if (error instanceof ArtifactSecretLeakError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      JSON.stringify({
        msg: "artifact-write-schema-retry",
        page,
        key: artifactKey(params),
        algorithmId,
        error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX),
      })
    );
  }
  // Outside the catch: a failing bootstrap belongs to the caller, not a third attempt.
  const bootstrapped = rebuildAsBootstrap();
  await writeArtifactObject(env, counter, page, params, bootstrapped);
  return bootstrapped;
}

/**
 * Fills ranking point facts that arrived after a match was published (see
 * `lateBreakdownBackfill.ts`). Runs before the fold and schedule pricing, so
 * their merges keep the filled rows.
 */
async function runLateBreakdownBackfill(
  env: Env,
  counter: SubrequestCounter,
  algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>,
  window: LiveWindowEntry,
  rawMatches: readonly TbaMatch[],
  orderedMatchKeys: readonly string[],
  cursor: Pick<EventCursor, "lastFoldedMatchKey">,
  eventStartDateIso: string,
  stamp: Stamp,
  live: LiveTickContext,
  teamLock: KeyedLock
): Promise<void> {
  const eventKey = window.eventKey;
  const cutoff = foldedCutoffIndex(cursor, orderedMatchKeys);
  if (cutoff < 0) return;
  const foldedKeys = new Set(orderedMatchKeys.slice(0, cutoff + 1));

  // With no folded breakdown there is nothing to fill, so read nothing.
  let anyFoldedBreakdown = false;
  for (const raw of rawMatches) {
    if (foldedKeys.has(raw.key) && raw.score_breakdown != null) {
      anyFoldedBreakdown = true;
      break;
    }
  }
  if (!anyFoldedBreakdown) return;

  // The facts do not depend on the algorithm.
  const factsCache = new Map<string, LateBreakdownFacts>();

  for (const [algorithmId, algorithm] of algorithmModules) {
    const eventParams = { page: "event" as const, eventKey, algorithmId, version: algorithm.version };
    const existing = await readExistingEvent(env, counter, eventParams);
    if (existing === undefined) continue;

    const gapKeys = existing.matches.filter((row) => foldedKeys.has(row.matchKey) && rowHasBreakdownGap(row)).map((row) => row.matchKey);
    if (gapKeys.length === 0) continue;

    // `-1` withholds the bonus flags only, as the fold's row builder does.
    const eventType = existing.eventType ?? -1;
    const uncomputed = gapKeys.filter((matchKey) => !factsCache.has(matchKey));
    for (const [matchKey, facts] of lateBreakdownFactsFor(rawMatches, uncomputed, window.season, eventType, eventStartDateIso)) {
      factsCache.set(matchKey, facts);
    }

    const patched = patchRowsWithLateBreakdowns(existing.matches, factsCache);
    if (patched.patchedKeys.length === 0) continue;

    await writeArtifactObject(env, counter, "event", eventParams, {
      ...existing,
      generation: stamp.generation,
      computedAt: stamp.computedAt,
      matches: patched.rows,
    });
    live.ingest.endpointChanged(eventKey, "breakdown-backfill", { detail: { algorithmId, matches: patched.patchedKeys.length } });
    live.ingest.endpointPublished(eventKey, "breakdown-backfill");

    const patchedSet = new Set(patched.patchedKeys);
    const teamKeys = new Set<string>();
    for (const row of patched.rows) {
      if (!patchedSet.has(row.matchKey)) continue;
      for (const teamKey of [...row.redTeams, ...row.blueTeams]) if (!isDemoTeamKey(teamKey)) teamKeys.add(teamKey);
    }
    for (const teamKey of [...teamKeys].sort()) {
      const teamParams = { page: "team" as const, teamKey, year: window.season, algorithmId, version: algorithm.version };
      // Another event in this tick may rewrite the same team page.
      await teamLock.run(artifactKey(teamParams), async () => {
        const existingTeam = await readExistingTeam(env, counter, teamParams);
        if (existingTeam === undefined) return;
        let changed = false;
        const events = existingTeam.events.map((event) => {
          if (event.eventKey !== eventKey) return event;
          const teamPatched = patchRowsWithLateBreakdowns(event.matches, factsCache);
          if (teamPatched.patchedKeys.length === 0) return event;
          changed = true;
          return { ...event, matches: teamPatched.rows };
        });
        if (!changed) return;
        await writeArtifactObject(env, counter, "team", teamParams, {
          ...existingTeam,
          generation: stamp.generation,
          computedAt: stamp.computedAt,
          events,
        });
      });
    }
  }
}

/**
 * Events run concurrently, but every fold rewrites each algorithm's shared
 * league row (`state`), every as-of write rewrites the shared season object
 * (`asOf`), and several events may rewrite one team page (`team`, keyed by
 * artifact). No section takes a second lock, so nothing can deadlock. The fold
 * lease in D1 does `state`'s job across invocations.
 */
interface TickLocks {
  readonly state: SerialLock;
  readonly asOf: SerialLock;
  readonly team: KeyedLock;
  readonly tickId: string;
  readonly clock: () => number;
  readonly deadlineMs: number;
  /** No new fold claim at or after this. Set for webhook ticks only. */
  readonly claimDeadlineMs: number | undefined;
  /** Set when a fold lease statement threw: the rest of the tick folds unguarded. */
  foldLeaseUnavailable: boolean;
}

interface TouchedTeamInfo {
  metrics: Record<string, TeamMetric>;
  matchDelta: number;
  /** Official wins, losses and ties among this tick's newly folded matches. */
  recordDelta: TeamRecord;
  /** Events at which this tick folded the team's first match. */
  eventDelta: number;
}

type TeamRecord = { wins: number; losses: number; ties: number };
const NO_RECORD: TeamRecord = { wins: 0, losses: 0, ties: 0 };
const addRecords = (a: TeamRecord, b: TeamRecord): TeamRecord => ({ wins: a.wins + b.wins, losses: a.losses + b.losses, ties: a.ties + b.ties });

type EventOutcome =
  | { readonly status: "advanced" }
  | { readonly status: "failed" }
  | { readonly status: "unchanged" }
  /** Nothing folded, but the remaining schedule was priced and published. */
  | { readonly status: "priced" };

function touchedTeamsCompositeKey(algorithmId: string, season: number): string {
  return `${algorithmId}::${season}`;
}

/**
 * A compare and swap on the fold cursor, taken before any state is read, so two
 * overlapping ticks never fold the same matches. `IS`, not `=`, so `NULL`
 * compares. A zero row UPDATE may mean no row yet, so the INSERT adds only an
 * absent one. The caller must restore the cursor if later work fails. Neither
 * statement touches `roster_etag`, which the roster pass owns.
 */
async function claimEventAdvance(db: D1Database, eventKey: string, expectedPriorLastFolded: string | null, newLastFoldedMatchKey: string, tbaEtag: string | null, nowIso: string): Promise<boolean> {
  const updateResult = await db
    .prepare(`UPDATE event_cursor SET tba_etag = ?, last_folded_match_key = ?, last_polled_at = ?, last_advanced_at = ? WHERE event_key = ? AND last_folded_match_key IS ?`)
    .bind(tbaEtag, newLastFoldedMatchKey, nowIso, nowIso, eventKey, expectedPriorLastFolded)
    .run();
  if (changesOf(updateResult) > 0) return true;

  const insertResult = await db
    .prepare(
      `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at)
       SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM event_cursor WHERE event_key = ?)`
    )
    .bind(eventKey, tbaEtag, newLastFoldedMatchKey, nowIso, nowIso, eventKey)
    .run();
  return changesOf(insertResult) > 0;
}

function changesOf(result: unknown): number {
  return (result as { meta?: { changes?: number } })?.meta?.changes ?? 0;
}

/** The cursor read plus the conditional TBA poll. `matches` is not yet schema checked, so an idle probe never pays to parse it. */
export type EventPreflightResult =
  | { readonly status: "not-modified"; readonly cursor: EventCursor }
  | { readonly status: "ok"; readonly cursor: EventCursor; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string };

/** A probe hands this to `processEvent`, so a promoted event is never polled twice. */
async function eventPreflight(env: Env, counter: SubrequestCounter, tbaCtx: TbaClientContext, eventKey: string): Promise<EventPreflightResult> {
  counter.spend(1);
  const cursor: EventCursor = (await readEventCursor(env.DB, eventKey)) ?? { eventKey, tbaEtag: null, lastFoldedMatchKey: null, lastPolledAt: null, lastAdvancedAt: null, rosterEtag: null };

  counter.spend(1);
  const poll = await pollEventMatches(tbaCtx, eventKey, cursor.tbaEtag ?? undefined);
  if (poll.status === "not-modified") return { status: "not-modified", cursor };
  return { status: "ok", cursor, etag: poll.etag, matches: poll.matches, ...(poll.lastModified !== undefined ? { lastModified: poll.lastModified } : {}) };
}

/** A probe that throws counts in `eventsFailed`, not `eventsProbed`. */
interface ProbePassResult {
  readonly promoted: ReadonlyMap<string, { readonly cursor: EventCursor; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string }>;
  readonly eventsProbed: number;
  readonly eventsFailed: number;
}

/**
 * Checks every `inferred: true` window (no known matches yet) each tick. One
 * with a non empty match list is promoted to the live path.
 *
 * Keep this before the algorithms manifest read and module build, so a window
 * that is not really live costs almost nothing. See
 * `docs/records/worker-tick-exceeds-cpu-budget.md`.
 */
async function runProbes(env: Env, counter: SubrequestCounter, tbaCtx: TbaClientContext, probeWindows: readonly LiveWindowEntry[], nowIso: string): Promise<ProbePassResult> {
  const ordered = sortEventKeys(probeWindows.map((w) => w.eventKey));

  const promoted = new Map<string, { cursor: EventCursor; etag: string | undefined; matches: readonly unknown[]; lastModified?: string }>();
  let eventsProbed = 0;
  let eventsFailed = 0;

  // The try/catch is inside, so a throw stays with its own probe.
  await mapWithConcurrency(ordered, EVENT_CONCURRENCY, async (eventKey) => {
    try {
      const preflight = await eventPreflight(env, counter, tbaCtx, eventKey);

      eventsProbed++;
      if (preflight.status === "not-modified") return;

      if (preflight.matches.length === 0) {
        if (preflight.etag !== undefined && preflight.etag !== preflight.cursor.tbaEtag) {
          counter.spend(1);
          await writeEventCursor(env.DB, { ...preflight.cursor, tbaEtag: preflight.etag, lastPolledAt: nowIso });
        }
        return;
      }

      promoted.set(eventKey, { cursor: preflight.cursor, etag: preflight.etag, matches: preflight.matches, ...(preflight.lastModified !== undefined ? { lastModified: preflight.lastModified } : {}) });
    } catch (err) {
      eventsFailed++;
      logFailure("probe-failed", { eventKey, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return { promoted, eventsProbed, eventsFailed };
}

/**
 * Prices a posted schedule with nothing new to fold, so an event shows upcoming
 * rows before its first score. It uses the fold path's own functions so the rows
 * agree. It takes no claim and writes no state, because nothing advances, and it
 * does not feed `teams/{year}`.
 *
 * The team page write drops percentiles (accepted, see
 * `docs/records/live-merges-drop-percentiles.md`).
 *
 * Throws on any failure, so the caller leaves `tba_etag` unwritten and retries.
 */
async function runScheduleOnlyPricing(
  env: Env,
  counter: SubrequestCounter,
  tbaCtx: TbaClientContext,
  algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>,
  window: LiveWindowEntry,
  stillUpcoming: readonly ScheduledMatchFacts[],
  stamp: Stamp,
  teamLock: KeyedLock,
  eventsListFeed: EventsListFeed
): Promise<void> {
  const eventKey = window.eventKey;
  const scheduledTeams = [...new Set(stillUpcoming.flatMap((m) => [...m.redTeams, ...m.blueTeams]))].sort();
  const realScheduledTeams = scheduledTeams.filter((teamKey) => !isDemoTeamKey(teamKey));

  const { eventType, fetchedEventType } = await fetchEventTypeAndWeek(tbaCtx, counter, eventKey);
  const alliancePicks = await fetchAlliancePicks(tbaCtx, counter, eventKey, stillUpcoming);
  // A pick moves a team by where the other picked teams stand, so all of them are read.
  const pickedTeams = alliancePicks?.flat() ?? [];

  for (const [algorithmId, algorithm] of algorithmModules) {
    const { state, sigma, rpRuleModule, rp, rpMeanShift } = await resumeAlgorithmState({
      db: env.DB,
      counter,
      algorithmId,
      algorithm,
      eventKey,
      season: window.season,
      stateReadTeamKeys: stateScopeKeys([...scheduledTeams, ...pickedTeams]),
      coldStartTeamKeys: realScheduledTeams,
    });
    const model = upcomingModelOf(algorithm, state, sigma, rpRuleModule, rp, rpMeanShift);
    const touchedMetrics = algorithm.teamMetrics(state, scheduledTeams);

    const eventParams = { page: "event" as const, eventKey, algorithmId, version: algorithm.version };
    const existingEvent = await readExistingEvent(env, counter, eventParams);

    // Upcoming `sortTime` is the published value or nothing, never TBA's `time`.
    const upcomingSortTimes = existingUpcomingSortTimes(existingEvent);
    const upcoming: ScheduledMatchInput[] = stillUpcoming.map((m) => {
      const sortTime = upcomingSortTimes.get(m.matchKey);
      return {
        matchKey: m.matchKey,
        compLevel: m.compLevel,
        setNumber: m.setNumber,
        matchNumber: m.matchNumber,
        ...(sortTime !== undefined ? { sortTime } : {}),
        redTeams: m.redTeams,
        blueTeams: m.blueTeams,
        ...(alliancePicks !== undefined && m.compLevel !== "qm" ? { alliancePicks } : {}),
      };
    });

    let priced: PriceUpcomingResult;
    try {
      priced = priceUpcomingRows({ model, eventKey, season: window.season, eventType, upcoming });
    } catch (error) {
      // Rethrow. `upcoming: []` would tell the event page the schedule is over.
      const message = error instanceof Error ? error.message : String(error);
      logFailure("upcoming-pricing-failed", {
        eventKey,
        algorithmId,
        upcoming: upcoming.length,
        error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX),
      });
      throw error;
    }

    const eventMergeParams = {
      existing: existingEvent,
      eventKey,
      season: window.season,
      algorithmId,
      algorithmVersion: algorithm.version,
      eventType: fetchedEventType,
      newlyFolded: [],
      newPredictions: new Map<string, Prediction>(),
      upcoming: priced.event,
      newBands: new Map<string, MatchBand>(),
      touchedTeams: scheduledTeams,
      touchedMetrics,
      playedRowFacts: new Map<string, PlayedRowFacts>(),
      liveSigma: sigma?.scoreFor(realScheduledTeams),
      stamp,
    };
    const mergedEvent = mergeEventArtifact(eventMergeParams);
    const writtenEvent = await writeArtifactWithBootstrapRetry(env, counter, "event", eventParams, mergedEvent, algorithmId, () =>
      mergeEventArtifact({ ...eventMergeParams, existing: undefined })
    );
    // Counts come from the object just written, never from raw TBA JSON.
    const scheduleCounts = eventsListCountsOf(writtenEvent);
    if (scheduleCounts !== undefined) {
      recordEventsListCounts(eventsListFeed, touchedTeamsCompositeKey(algorithmId, window.season), algorithmId, window.season, eventKey, scheduleCounts);
    }

    for (const teamKey of realScheduledTeams) {
      const teamParams = { page: "team" as const, teamKey, year: window.season, algorithmId, version: algorithm.version };
      // Another event in this tick may rewrite the same team page.
      await teamLock.run(artifactKey(teamParams), async () => {
        const existingTeam = await readExistingTeam(env, counter, teamParams);
        // With `matches: []` the merge adds no history or record. Its resulting
        // `metricsBasis` of "last-official-match" is correct: no metric moved.
        const teamMergeParams = {
          existing: existingTeam,
          teamKey,
          season: window.season,
          algorithmId,
          algorithmVersion: algorithm.version,
          eventKey,
          matches: [],
          predictions: new Map<string, Prediction>(),
          metrics: touchedMetrics[teamKey] ?? {},
          bands: new Map<string, MatchBand>(),
          playedRowFacts: new Map<string, PlayedRowFacts>(),
          // One pricing call feeds both pages.
          upcomingRows: priced.team.filter((row) => row.redTeams.includes(teamKey) || row.blueTeams.includes(teamKey)),
          stamp,
          sigmaAfterTick: undefined,
        };
        const mergedTeam = mergeTeamSeasonArtifact(teamMergeParams);
        await writeArtifactWithBootstrapRetry(env, counter, "team", teamParams, mergedTeam, algorithmId, () =>
          mergeTeamSeasonArtifact({ ...teamMergeParams, existing: undefined })
        );
      });
    }
  }
}

/** Loaded at most once per tick and shared by every pass that needs it. */
export interface TickAlgorithmContext {
  readonly manifest: AlgorithmsManifest;
  readonly modules: ReadonlyMap<string, AlgorithmModule<any>>;
  readonly meta: TickMeta;
  readonly baselineGenerationByAlgorithm: ReadonlyMap<string, string | undefined>;
  /** When set, folding and every live write is suspended until the offline seed lands. */
  readonly mismatch: StateGenerationMismatch | undefined;
  /** The season D1's state belongs to. */
  readonly stateSeason: number;
}

const NO_ROSTER_PASS = { rostersPolled: 0, rosterTeamsAppended: 0 } as const;

interface RosterPassResult {
  readonly rostersPolled: number;
  readonly rosterTeamsAppended: number;
}

/**
 * One conditional roster poll per open window, appending registered teams to
 * each event artifact. Runs before any match preflight, so a later write in the
 * same tick sees the new rows. It only appends missing teams; a republish fixes
 * an existing blank name or number. A throw stays with its window.
 */
async function runRosterPass(
  env: Env,
  counter: SubrequestCounter,
  tbaCtx: TbaClientContext,
  windows: readonly LiveWindowEntry[],
  nowIso: string,
  stamp: Stamp,
  algorithmContext: () => Promise<TickAlgorithmContext>,
  cursors: ReadonlyMap<string, EventCursor>
): Promise<RosterPassResult> {
  const eventKeys = sortEventKeys(windows.map((w) => w.eventKey));
  const seasonByEventKey = new Map(windows.map((w) => [w.eventKey, w.season]));

  let rostersPolled = 0;
  let rosterTeamsAppended = 0;
  // A state generation mismatch stops events that have not started yet.
  let suspended = false;

  await mapWithConcurrency(eventKeys, EVENT_CONCURRENCY, async (eventKey) => {
    if (suspended) return;
    const season = seasonByEventKey.get(eventKey);
    if (season === undefined) return;
    try {
      const cachedEtag = cursors.get(eventKey)?.rosterEtag ?? undefined;
      counter.spend(1);
      const poll = await pollEventTeams(tbaCtx, eventKey, cachedEtag);
      rostersPolled++;
      if (poll.status === "not-modified") return;

      const etagChanged = poll.etag !== undefined && poll.etag !== cachedEtag;
      const roster = tbaEventTeamsSimpleResponseSchema.parse(poll.body);
      if (roster === null || roster.length === 0) {
        if (etagChanged) {
          counter.spend(1);
          await writeEventRosterEtag(env.DB, eventKey, poll.etag ?? null, nowIso);
        }
        return;
      }

      const { modules, mismatch, stateSeason } = await algorithmContext();
      if (mismatch !== undefined) {
        // Write nothing, not even the etag: consuming it would strand the
        // roster until TBA's etag changed. Warn once per tick.
        if (!suspended) console.warn(JSON.stringify({ msg: "roster-suspended", reason: "state-generation-mismatch", eventKey }));
        suspended = true;
        return;
      }
      // New rows would carry another season's ratings. The etag stays unwritten
      // so the roster lands after this season's seed.
      if (season !== stateSeason) {
        console.error(JSON.stringify({ msg: "roster-suspended", reason: "state-season-mismatch", eventKey, eventSeason: season, stateSeason }));
        return;
      }

      const rosterRows: RosterTeamRow[] = roster.map((team) => ({ teamKey: team.key, teamNumber: team.team_number, nickname: team.nickname ?? "" }));
      const rosterKeys = rosterRows.map((row) => row.teamKey);

      for (const [algorithmId, algorithm] of modules) {
        const eventParams = { page: "event" as const, eventKey, algorithmId, version: algorithm.version };
        const existingEvent = await readExistingEvent(env, counter, eventParams);
        const publishedKeys = new Set((existingEvent?.teams ?? []).map((row) => row.teamKey));
        const missingTeams = rosterKeys.filter((teamKey) => !publishedKeys.has(teamKey));
        if (missingTeams.length === 0) continue;

        const { state, sigma } = await resumeAlgorithmState({
          db: env.DB,
          counter,
          algorithmId,
          algorithm,
          eventKey,
          season,
          stateReadTeamKeys: stateScopeKeys(missingTeams),
          coldStartTeamKeys: missingTeams.filter((teamKey) => !isDemoTeamKey(teamKey)),
        });
        const touchedMetrics = algorithm.teamMetrics(state, missingTeams);

        const eventMergeParams = {
          existing: existingEvent,
          eventKey,
          season,
          algorithmId,
          algorithmVersion: algorithm.version,
          eventType: undefined,
          newlyFolded: [],
          newPredictions: new Map<string, Prediction>(),
          // `upcoming` overrides on merge: `[]` would wipe the priced schedule.
          upcoming: existingEvent?.upcoming ?? [],
          newBands: new Map<string, MatchBand>(),
          touchedTeams: [],
          touchedMetrics,
          playedRowFacts: new Map<string, PlayedRowFacts>(),
          rosterRows,
          liveSigma: sigma?.scoreFor(missingTeams.filter((teamKey) => !isDemoTeamKey(teamKey))),
          stamp,
        };
        const mergedEvent = mergeEventArtifact(eventMergeParams);
        await writeArtifactWithBootstrapRetry(env, counter, "event", eventParams, mergedEvent, algorithmId, () =>
          mergeEventArtifact({ ...eventMergeParams, existing: undefined })
        );
        rosterTeamsAppended += missingTeams.length;
      }

      // Last, so a throw above leaves the etag unwritten and the next tick retries.
      if (etagChanged) {
        counter.spend(1);
        await writeEventRosterEtag(env.DB, eventKey, poll.etag ?? null, nowIso);
      }
    } catch (err) {
      logFailure("roster-failed", { eventKey, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return { rostersPolled, rosterTeamsAppended };
}

/**
 * Runs a Phase A section under the D1 fold lease; call it inside `locks.state`.
 * Waits until `locks.deadlineMs`, then throws `FoldLeaseTimeoutError`, which
 * reverts the claim. A lease statement that throws fails open: the tick folds
 * unguarded.
 */
async function withFoldLease<T>(env: Env, counter: SubrequestCounter, locks: TickLocks, eventKey: string, section: () => Promise<T>): Promise<T> {
  let held = false;
  if (!locks.foldLeaseUnavailable) {
    try {
      held = await acquireFoldLease(env.DB, locks.tickId, locks.clock, locks.deadlineMs, () => counter.spend(1));
    } catch (error) {
      locks.foldLeaseUnavailable = true;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(JSON.stringify({ msg: "fold-lease-unavailable", error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) }));
    }
    if (!locks.foldLeaseUnavailable && !held) throw new FoldLeaseTimeoutError(eventKey);
  }
  try {
    return await section();
  } finally {
    if (held) {
      counter.spend(1);
      await releaseFoldLease(env.DB, locks.tickId);
    }
  }
}

async function processEvent(
  env: Env,
  counter: SubrequestCounter,
  tbaCtx: TbaClientContext,
  algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>,
  window: LiveWindowEntry,
  nowIso: string,
  stamp: Stamp,
  touchedTeamsByAlgorithm: Map<string, Map<string, TouchedTeamInfo>>,
  eventsListFeed: EventsListFeed,
  /** For the district pass, keyed by event. Only district events write to it. */
  matchDerivedState: Map<string, MatchDerivedEventState>,
  live: LiveTickContext,
  locks: TickLocks,
  /** A promoted event's probe result; no second cursor read or poll. */
  preflight?: { readonly cursor: EventCursor; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string }
): Promise<EventOutcome> {
  const eventKey = window.eventKey;

  try {
    let cursor: EventCursor;
    let pollEtag: string | undefined;
    let rawMatchesUnknown: readonly unknown[];
    let matchesLastModified: string | undefined;

    if (preflight) {
      cursor = preflight.cursor;
      pollEtag = preflight.etag;
      rawMatchesUnknown = preflight.matches;
      matchesLastModified = preflight.lastModified;
    } else {
      counter.spend(1);
      cursor = (await readEventCursor(env.DB, eventKey)) ?? { eventKey, tbaEtag: null, lastFoldedMatchKey: null, lastPolledAt: null, lastAdvancedAt: null, rosterEtag: null };

      counter.spend(1);
      const poll = await pollEventMatches(tbaCtx, eventKey, cursor.tbaEtag ?? undefined);
      if (poll.status === "not-modified") return { status: "unchanged" };
      pollEtag = poll.etag;
      rawMatchesUnknown = poll.matches;
      matchesLastModified = poll.lastModified;
    }

    const rawMatches = tbaMatchListSchema.parse(rawMatchesUnknown);

    // Derived above the empty fold return on purpose: a district points category
    // can finish without any new played match.
    if (typeof window.districtKey === "string" && window.districtKey.length > 0) {
      matchDerivedState.set(eventKey, deriveMatchDerivedEventState(rawMatches));
    }
    live.phaseFacts.set(eventKey, deriveLivePhaseFacts(rawMatches));
    // The live-windows manifest has no real start_date; this approximation
    // feeds only normalizeMatch's rarely used sortTime fallback.
    const approxStartDateIso = new Date(window.startMs).toISOString();
    // Match order here must equal the publisher's (`compareCorpusMatchOrder`), or
    // a seeded cursor points at the wrong place.
    const { orderedMatchKeys, newlyFolded, stillUpcoming } = splitEventMatches(rawMatches, approxStartDateIso, cursor);
    live.ingest.endpointChanged(eventKey, "matches", { lastModified: matchesLastModified, detail: { played: rawMatches.length - stillUpcoming.length, scheduled: stillUpcoming.length } });

    // A backfill failure must not stop the fold or pricing.
    try {
      await runLateBreakdownBackfill(env, counter, algorithmModules, window, rawMatches, orderedMatchKeys, cursor, approxStartDateIso, stamp, live, locks.team);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logFailure("late-breakdown-backfill-failed", { eventKey, error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) });
      live.ingest.failure(eventKey, "breakdown-backfill", error);
    }

    const writePollEtag = async (): Promise<void> => {
      if (pollEtag !== undefined && pollEtag !== cursor.tbaEtag) {
        counter.spend(1);
        await writeEventCursor(env.DB, { ...cursor, tbaEtag: pollEtag, lastPolledAt: nowIso });
      }
    };

    if (newlyFolded.length === 0) {
      if (stillUpcoming.length === 0) {
        await writePollEtag();
        return { status: "unchanged" };
      }

      await runScheduleOnlyPricing(env, counter, tbaCtx, algorithmModules, window, stillUpcoming, stamp, locks.team, eventsListFeed);
      live.ingest.eventPublished(eventKey);
      // Etag after the writes: writing it first and then throwing would leave
      // TBA answering 304 for a schedule never priced.
      await writePollEtag();
      return { status: "priced" };
    }

    const touchedTeams = [...new Set(newlyFolded.flatMap((m) => [...m.redTeams, ...m.blueTeams]))].sort();
    // `touchedTeams` keeps demo keys for event standings and the state read.
    const realTouchedTeams = touchedTeams.filter((teamKey) => !isDemoTeamKey(teamKey));
    // Scheduled teams must be read too: an unloaded team has no Sigma belief,
    // which silently drops the band and RP from its upcoming match.
    const scheduledTeams = [...new Set(stillUpcoming.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
    const alliancePicks = await fetchAlliancePicks(tbaCtx, counter, eventKey, [...newlyFolded, ...stillUpcoming]);
    // A pick moves a team by where the other picked teams stand, so all of them are read.
    const stateReadTeamKeys = stateScopeKeys([...touchedTeams, ...scheduledTeams, ...(alliancePicks?.flat() ?? [])]);
    const lastFoldedMatchKey = newlyFolded[newlyFolded.length - 1]!.matchKey;

    // A webhook tick is cancelled 30 s after the response, and a claim cancelled
    // before its state write would lose the match. So it claims nothing past its
    // deadline; no etag is written, so the next cron tick folds these.
    if (locks.claimDeadlineMs !== undefined && locks.clock() >= locks.claimDeadlineMs) {
      console.log(JSON.stringify({ msg: "tick-deadline-skip", eventKey }));
      return { status: "unchanged" };
    }
    counter.spend(1);
    const claimed = await claimEventAdvance(env.DB, eventKey, cursor.lastFoldedMatchKey, lastFoldedMatchKey, pollEtag ?? cursor.tbaEtag, nowIso);
    if (!claimed) {
      return { status: "unchanged" };
    }

    try {
      const { eventType, fetchedEventType, week } = await fetchEventTypeAndWeek(tbaCtx, counter, eventKey);

      const newlyFoldedResults = newlyFolded.map((m) => toMatchResult(m, eventType, week, alliancePicks));
      // Each match's own sort_time as the tick normalized it: the `t` of its as-of row.
      const sortTimeByMatchKey = new Map(newlyFolded.map((m) => [m.matchKey, m.sortTime]));

      // Phase A: every algorithm reads, folds and writes state; all must
      // succeed before any artifact write.
      const perAlgorithm = new Map<string, PerAlgorithmFold>();

      // One event, in one invocation, at a time: two folds from the same league
      // row would drop one event's contribution.
      await locks.state.run(() => withFoldLease(env, counter, locks, eventKey, async () => {
        for (const [algorithmId, algorithm] of algorithmModules) {
          // The read includes the demo keys and the demo pseudo team, or demo
          // ratings would restart from the prior on every tick.
          const {
            rows,
            state: initialState,
            sigma,
            rpRuleModule,
            rp,
            rpMeanShift,
          } = await resumeAlgorithmState({
            db: env.DB,
            counter,
            algorithmId,
            algorithm,
            eventKey,
            season: window.season,
            stateReadTeamKeys,
            coldStartTeamKeys: realTouchedTeams,
          });

          let state = initialState;
          const winOddsVarianceFor = (roster: readonly string[]): number | undefined =>
            sigma === undefined ? undefined : sigma.bandVarianceFor(roster);
          // OPR and EPA publish no Match Band.
          const displayBandFor = (
            view: { redTeams: readonly string[]; blueTeams: readonly string[] },
            redWinOddsVariance: number | undefined,
            blueWinOddsVariance: number | undefined
          ): MatchBand => {
            if (sigma === undefined) return {};
            const red = sigmaMatchBandVariance(view.redTeams.length, redWinOddsVariance);
            const blue = sigmaMatchBandVariance(view.blueTeams.length, blueWinOddsVariance);
            return { ...(red !== undefined ? { red } : {}), ...(blue !== undefined ? { blue } : {}) };
          };

          // Loaded teams, not known ones: a loaded team with no RP belief is a
          // debut team, priced from the season's population.
          const rpLoadedTeams = new Set([...touchedTeams, ...scheduledTeams]);

          // Played row RP. Mirrors `SigmaScoutLayer.#rpFieldsFor`; change them
          // together. Empty for EPA, whose prediction already carries RP odds.
          const rpFieldsFor = (
            view: { redTeams: readonly string[]; blueTeams: readonly string[]; eventType: number; matchKey: string; compLevel: MatchResult["compLevel"] },
            prediction: Prediction,
            redBandVariance: number | undefined,
            blueBandVariance: number | undefined
          ): Partial<Prediction> => {
            if (rp === undefined || rpRuleModule === undefined || rpMeanShift === undefined) return {};
            if (!isRpEligibleEventType(view.eventType)) return {};
            if (redBandVariance === undefined || blueBandVariance === undefined) return {};
            // `momentsFor` would price an unloaded team as if it had no history:
            // give no pmf rather than a wrong one.
            for (const teamKey of [...view.redTeams, ...view.blueTeams]) {
              if (!rpLoadedTeams.has(teamKey)) return {};
            }

            const pmf = analyticRpPmf({
              // The mean shift applies only to a fully warm roster.
              red: rpMeanShift.apply(rp.momentsFor(view.redTeams, prediction.redScore, redBandVariance), rosterIsFullyWarm(rp, view.redTeams)),
              blue: rpMeanShift.apply(rp.momentsFor(view.blueTeams, prediction.blueScore, blueBandVariance), rosterIsFullyWarm(rp, view.blueTeams)),
              ruleModule: rpRuleModule,
              eventType: view.eventType,
              compLevel: view.compLevel,
              pRedWin: prediction.pRedWin,
            });

            const decomposition: Partial<Prediction> =
              pmf.outcome !== undefined && pmf.redBonusPmf !== undefined && pmf.blueBonusPmf !== undefined
                ? {
                    matchOutcomePmf: [pmf.outcome.pRedWin, pmf.outcome.pTie, pmf.outcome.pBlueWin],
                    redOutcomeRp: [pmf.outcome.winRp, pmf.outcome.tieRp, 0],
                    blueOutcomeRp: [0, pmf.outcome.tieRp, pmf.outcome.winRp],
                    redBonusRpPmf: pmf.redBonusPmf,
                    blueBonusRpPmf: pmf.blueBonusPmf,
                  }
                : {};

            return {
              redRpPmf: pmf.redPmf,
              blueRpPmf: pmf.bluePmf,
              ...(pmf.redBonusProbabilities !== undefined ? { redBonusRp: pmf.redBonusProbabilities } : {}),
              ...(pmf.blueBonusProbabilities !== undefined ? { blueBonusRp: pmf.blueBonusProbabilities } : {}),
              ...decomposition,
            };
          };

          const observedBonusSides = new Map<string, ParsedBonusSides>();

          /** Mirrors `SigmaScoutLayer.#foldObservedThresholds`; change them together. */
          const foldObservedRp = (result: MatchResult, folds: boolean): void => {
            if (rp === undefined || rpRuleModule === undefined) return;
            if (!isRpEligibleEventType(result.eventType)) return;
            if (!result.hasScoreBreakdown || result.scoreBreakdownRaw === null) return;
            let redBonusFlags: Readonly<Record<string, boolean>> | undefined;
            let blueBonusFlags: Readonly<Record<string, boolean>> | undefined;
            for (const side of ["red", "blue"] as const) {
              try {
                const parsed = rpRuleModule.parse(JSON.parse(result.scoreBreakdownRaw), side, result.eventType);
                // Capture flags before the fold, so a throwing fold cannot lose
                // them. They publish even for a match that does not fold.
                if (side === "red") redBonusFlags = parsed.bonusFlags;
                else blueBonusFlags = parsed.bonusFlags;
                if (folds) rp.fold(side === "red" ? result.redTeams : result.blueTeams, parsed.thresholdVariables);
              } catch {
                // An unparseable breakdown is skipped, not fatal.
              }
            }
            observedBonusSides.set(result.matchKey, { red: redBonusFlags, blue: blueBonusFlags });
          };

          const newBands = new Map<string, { red?: number; blue?: number }>();
          const newPredictions = new Map<string, Prediction>();
          const asOf = capturesAsOf(algorithm) ? new AsOfTickCapture(asOfVarsOf(rpRuleModule)) : undefined;
          const asOfView = (): AsOfModelView => ({ state, sigma, rp, meanShift: rpMeanShift });
          for (const result of newlyFoldedResults) {
            const asOfBefore = asOf?.before(result, asOfView());
            const prediction = algorithm.predict(state, toLeakProofUpcoming(result));
            // Predict before update: a match's result must not feed its own band or RP.
            const redWinOddsVariance = winOddsVarianceFor(result.redTeams);
            const blueWinOddsVariance = winOddsVarianceFor(result.blueTeams);
            newBands.set(result.matchKey, displayBandFor(result, redWinOddsVariance, blueWinOddsVariance));
            newPredictions.set(result.matchKey, {
              ...prediction,
              ...rpFieldsFor(result, prediction, redWinOddsVariance, blueWinOddsVariance),
            });
            // Preseason Week 0 is priced but never folded. `update` and
            // `foldMatch` check this themselves; the other three need `folds`.
            const folds = foldsIntoRatings(result.eventType);
            state = algorithm.update(state, result);
            sigma?.foldMatch(result, prediction);
            // Before the threshold fold, so the residual uses the mean the match was priced from.
            if (folds && rp !== undefined) rpMeanShift?.observeMatch(rp, result);
            foldObservedRp(result, folds);
            // Talent after `foldMatch`, so a match never informs its own prior.
            if (folds && sigma !== undefined) {
              const roster = [...result.redTeams, ...result.blueTeams];
              const metrics = algorithm.teamMetrics(state, roster);
              for (const teamKey of roster) {
                const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
                if (total !== undefined) sigma.observeTalent(teamKey, total);
              }
            }
            asOf?.after(result, sortTimeByMatchKey.get(result.matchKey), asOfBefore, asOfView());
          }

          const touchedMetrics = algorithm.teamMetrics(state, touchedTeams);
          const touchedSigma = new Map<string, number>();
          if (sigma !== undefined) {
            for (const teamKey of realTouchedTeams) touchedSigma.set(teamKey, sigma.sigmaFor(teamKey));
          }
          // `scoreFor`, not `sigmaFor`: a never seen team gets no Sigma, not the prior's.
          const eventSigma: ReadonlyMap<string, number> =
            sigma !== undefined
              ? sigma.scoreFor([...new Set([...touchedTeams, ...scheduledTeams])].filter((teamKey) => !isDemoTeamKey(teamKey)))
              : new Map<string, number>();

          const upcomingModel = upcomingModelOf(algorithm, state, sigma, rpRuleModule, rp, rpMeanShift);

          // Sigma and RP data are added to the rows after `serializeState`, so
          // no algorithm serializer knows about them.
          let candidateRows = serializeState(algorithmId, algorithm.version, state, stamp);
          if (rp !== undefined) candidateRows = withRpBeliefs(candidateRows, rp.beliefsByTeam());
          if (rpMeanShift !== undefined) candidateRows = withRpMeanShift(candidateRows, rpMeanShift.toState());
          const rpPopulation = rp?.populationState();
          if (rpPopulation !== undefined) candidateRows = withRpPopulation(candidateRows, rpPopulation);
          if (sigma !== undefined) {
            candidateRows = withSigmaPopulation(withSigmaBeliefs(candidateRows, sigma.beliefsByTeam()), sigma.population());
          }
          // Write only teams that played. Scheduled teams were read too and did
          // not move, but their `stateJson` key order differs from the
          // publisher's seed, so `selectChangedRows` would call them changed.
          const advancedTeamKeys = new Set(stateScopeKeys(touchedTeams));
          candidateRows = candidateRows.filter((row) => row.scopeKind !== "team" || advancedTeamKeys.has(row.scopeKey));
          const changedRows = selectChangedRows(rows, candidateRows);

          counter.spend(1);
          await writeScopedState(env.DB, changedRows); // a throw reverts the claim and aborts the whole event

          perAlgorithm.set(algorithmId, { algorithm, newPredictions, touchedMetrics, newBands, touchedSigma, eventSigma, observedBonusSides, upcomingModel, ...(asOf !== undefined ? { asOf } : {}) });
        }
      }));

      live.ingest.matchesFolded(eventKey, matchArrivalFacts(rawMatchesUnknown, new Set(newlyFolded.map((m) => m.matchKey))));
      return await runPhaseBAndReport(env, counter, window, eventKey, eventType, fetchedEventType, rawMatches, newlyFolded, newlyFoldedResults, stillUpcoming, touchedTeams, realTouchedTeams, perAlgorithm, touchedTeamsByAlgorithm, eventsListFeed, stamp, live, locks, alliancePicks);
    } catch (phaseAError) {
      // Revert the claim so a later tick can fold these matches.
      counter.spend(1);
      await writeEventCursor(env.DB, cursor);
      throw phaseAError;
    }
  } catch (err) {
    // Log it, or the failure is invisible: the tick still reports ok.
    logFailure("event-failed", { eventKey, error: err instanceof Error ? err.message : String(err) }, "error");
    live.ingest.failure(eventKey, "event", err);
    return { status: "failed" };
  }
}

/**
 * Phase B: best effort artifact writes, outside Phase A's claim revert. A
 * failure still leaves the event "advanced", with some artifacts stale.
 * `eventType` gates only the `teams/{year}` feed, never event or team pages.
 */
async function runPhaseBAndReport(
  env: Env,
  counter: SubrequestCounter,
  window: LiveWindowEntry,
  eventKey: string,
  eventType: number,
  fetchedEventType: number | undefined,
  rawMatches: readonly TbaMatch[],
  newlyFolded: readonly CorpusMatch[],
  newlyFoldedResults: readonly MatchResult[],
  stillUpcoming: readonly ScheduledMatchFacts[],
  touchedTeams: readonly string[],
  realTouchedTeams: readonly string[],
  perAlgorithm: ReadonlyMap<string, PerAlgorithmFold>,
  touchedTeamsByAlgorithm: Map<string, Map<string, TouchedTeamInfo>>,
  eventsListFeed: EventsListFeed,
  stamp: Stamp,
  live: LiveTickContext,
  locks: TickLocks,
  alliancePicks: readonly (readonly string[])[] | undefined
): Promise<EventOutcome> {
  try {
    // Bonus flags describe the match, not the model, so any capture will do.
    const observedBonusSides = new Map<string, ParsedBonusSides>();
    for (const info of perAlgorithm.values()) {
      for (const [matchKey, sides] of info.observedBonusSides) {
        if (!observedBonusSides.has(matchKey)) observedBonusSides.set(matchKey, sides);
      }
    }
    const playedRowFacts = playedRowFactsFor(window.season, rawMatches, newlyFolded, newlyFoldedResults, observedBonusSides);

    for (const [algorithmId, info] of perAlgorithm) {
      const eventParams = { page: "event" as const, eventKey, algorithmId, version: info.algorithm.version };
      const existingEvent = await readExistingEvent(env, counter, eventParams);

      // Upcoming `sortTime` is the published value or nothing, never TBA's `time`.
      const upcomingSortTimes = existingUpcomingSortTimes(existingEvent);
      const scheduledInputs: ScheduledMatchInput[] = stillUpcoming.map((m) => {
        const sortTime = upcomingSortTimes.get(m.matchKey);
        return {
          matchKey: m.matchKey,
          compLevel: m.compLevel,
          setNumber: m.setNumber,
          matchNumber: m.matchNumber,
          ...(sortTime !== undefined ? { sortTime } : {}),
          redTeams: m.redTeams,
          blueTeams: m.blueTeams,
          ...(alliancePicks !== undefined && m.compLevel !== "qm" ? { alliancePicks } : {}),
        };
      });
      let priced: PriceUpcomingResult;
      try {
        priced =
          scheduledInputs.length === 0
            ? { event: [], team: [] }
            : priceUpcomingRows({ model: info.upcomingModel, eventKey, season: window.season, eventType, upcoming: scheduledInputs });
      } catch (error) {
        // Rethrow. `upcoming: []` would tell the event page the schedule is over.
        const message = error instanceof Error ? error.message : String(error);
        logFailure("upcoming-pricing-failed", {
          eventKey,
          algorithmId,
          upcoming: scheduledInputs.length,
          error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX),
        });
        throw error;
      }

      const eventMergeParams = {
        existing: existingEvent,
        eventKey,
        season: window.season,
        algorithmId,
        algorithmVersion: info.algorithm.version,
        eventType: fetchedEventType,
        newlyFolded: newlyFoldedResults,
        newPredictions: info.newPredictions,
        upcoming: priced.event,
        newBands: info.newBands,
        touchedTeams,
        touchedMetrics: info.touchedMetrics,
        playedRowFacts,
        liveSigma: info.eventSigma,
        stamp,
      };
      const mergedEvent = mergeEventArtifact(eventMergeParams);
      const writtenEvent = await writeArtifactWithBootstrapRetry(env, counter, "event", eventParams, mergedEvent, algorithmId, () =>
        mergeEventArtifact({ ...eventMergeParams, existing: undefined })
      );

      // Offseason events count too. Before the team loop, so a team write that
      // throws does not lose it.
      const foldCounts = eventsListCountsOf(writtenEvent);
      if (foldCounts !== undefined) {
        recordEventsListCounts(eventsListFeed, touchedTeamsCompositeKey(algorithmId, window.season), algorithmId, window.season, eventKey, foldCounts);
      }

      const isOfficial = isOfficialEventType(eventType);
      const compositeKey = touchedTeamsCompositeKey(algorithmId, window.season);
      // This event's own feed, merged into the shared map after the loop. Holding
      // the shared map across the awaits would let two events drop each other's
      // teams.
      const eventFeed = new Map<string, { metrics: Record<string, TeamMetric> | undefined; matchDelta: number; recordDelta: TeamRecord }>();
      // Touched teams not in this set are new to the event (event count).
      const teamsSeenAtEvent = new Set((existingEvent?.matches ?? []).flatMap((m) => [...m.redTeams, ...m.blueTeams]));

      // Team pages update for offseason events too; only `teams/{year}` is gated.
      for (const teamKey of realTouchedTeams) {
        const teamMatches = newlyFoldedResults.filter((m) => m.redTeams.includes(teamKey) || m.blueTeams.includes(teamKey));

        const teamParams = { page: "team" as const, teamKey, year: window.season, algorithmId, version: info.algorithm.version };
        // Locked: two events sharing a team would each merge over the same stale read.
        await locks.team.run(artifactKey(teamParams), async () => {
          const existingTeam = await readExistingTeam(env, counter, teamParams);
          const teamMergeParams = {
            existing: existingTeam,
            teamKey,
            season: window.season,
            algorithmId,
            algorithmVersion: info.algorithm.version,
            eventKey,
            matches: teamMatches,
            predictions: info.newPredictions,
            metrics: info.touchedMetrics[teamKey] ?? {},
            bands: info.newBands,
            playedRowFacts,
            // One pricing call feeds both pages, so they cannot disagree.
            upcomingRows: priced.team.filter((row) => row.redTeams.includes(teamKey) || row.blueTeams.includes(teamKey)),
            stamp,
            sigmaAfterTick: info.touchedSigma.get(teamKey),
          };
          const mergedTeam = mergeTeamSeasonArtifact(teamMergeParams);
          await writeArtifactWithBootstrapRetry(env, counter, "team", teamParams, mergedTeam, algorithmId, () =>
            mergeTeamSeasonArtifact({ ...teamMergeParams, existing: undefined })
          );
        });

        if (!isOfficial) continue;
        const priorInEvent = eventFeed.get(teamKey);
        eventFeed.set(teamKey, {
          metrics: info.touchedMetrics[teamKey] ?? priorInEvent?.metrics,
          matchDelta: (priorInEvent?.matchDelta ?? 0) + teamMatches.length,
          recordDelta: teamMatches.reduce((record, m) => incrementRecord(record, teamKey, m), priorInEvent?.recordDelta ?? NO_RECORD),
        });
      }

      // No `await` from here to the `set`, so no other event can interleave.
      if (isOfficial) {
        const seasonMap = touchedTeamsByAlgorithm.get(compositeKey) ?? new Map<string, TouchedTeamInfo>();
        for (const [teamKey, entry] of eventFeed) {
          const prior = seasonMap.get(teamKey);
          seasonMap.set(teamKey, {
            metrics: entry.metrics ?? prior?.metrics ?? {},
            matchDelta: (prior?.matchDelta ?? 0) + entry.matchDelta,
            recordDelta: addRecords(prior?.recordDelta ?? NO_RECORD, entry.recordDelta),
            eventDelta: (prior?.eventDelta ?? 0) + (entry.matchDelta > 0 && !teamsSeenAtEvent.has(teamKey) ? 1 : 0),
          });
        }
        touchedTeamsByAlgorithm.set(compositeKey, seasonMap);
      }
    }
    live.ingest.eventPublished(eventKey);
  } catch (phaseBError) {
    // State already advanced, so log and carry on.
    logFailure("phase-b-failed", { eventKey, error: (phaseBError instanceof Error ? phaseBError.message : String(phaseBError)).slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) });
    live.ingest.failure(eventKey, "phase-b", phaseBError);
  }

  // Outside the artifact catch: a later match rewrites an artifact, but as-of
  // rows not written here are never captured again.
  for (const [algorithmId, info] of perAlgorithm) {
    if (info.asOf === undefined) continue;
    try {
      if (info.asOf.error !== undefined) throw info.asOf.error;
      const asOf = info.asOf;
      // Locked: the shared season object's conditional put tolerates only one conflict.
      await locks.asOf.run(() =>
        writeAsOfFolds(env, counter, {
          eventKey,
          season: window.season,
          vars: asOf.vars,
          folds: asOf.folds,
          stamp: { ...stamp, algorithmId, algorithmVersion: info.algorithm.version },
        })
      );
    } catch (asOfError) {
      logFailure("asof-write-failed", { eventKey, algorithmId, error: (asOfError instanceof Error ? asOfError.message : String(asOfError)).slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) });
    }
  }

  return { status: "advanced" };
}

type TierableTeamMetric = { value: number; spread?: number; percentile?: number; tier?: "rare" | "epic" | "legendary" };

/**
 * A touched teams row keeps its published tiers and Sigma entry, so a live
 * update never shows a false Common. Tiers are not re-ranked until the next
 * offline publish (too costly here).
 */
export function touchedTeamsRowMetrics(
  priorMetrics: Readonly<Record<string, TierableTeamMetric>> | undefined,
  freshMetrics: Readonly<Record<string, TeamMetric>>
): Record<string, TierableTeamMetric> {
  const result: Record<string, TierableTeamMetric> = {};
  for (const [key, metric] of Object.entries(freshMetrics)) {
    const priorTier = priorMetrics?.[key]?.tier;
    result[key] = priorTier !== undefined ? { ...metric, tier: priorTier } : metric;
  }
  // Appended last to keep publish.ts's key order; a fresh entry wins.
  for (const key of [SIGMA_METRIC_KEY]) {
    const carried = priorMetrics?.[key];
    if (carried !== undefined && !(key in result)) result[key] = carried;
  }
  return result;
}

/**
 * Merges this tick's touched teams into `teams/{year}`. It is incremental: the
 * Worker has no corpus. The schema decodes to record form `metrics`, so every
 * write must re-encode positionally.
 */
async function runGlobalRebuild(env: Env, counter: SubrequestCounter, algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>, touchedTeamsByAlgorithm: ReadonlyMap<string, Map<string, TouchedTeamInfo>>, stamp: Stamp): Promise<boolean> {
  if (touchedTeamsByAlgorithm.size === 0) return true;

  for (const [compositeKey, teamInfos] of touchedTeamsByAlgorithm) {
    if (teamInfos.size === 0) continue;
    const separatorIndex = compositeKey.lastIndexOf("::");
    const algorithmId = compositeKey.slice(0, separatorIndex);
    const season = Number(compositeKey.slice(separatorIndex + 2));
    const algorithm = algorithmModules.get(algorithmId);
    if (!algorithm) continue;

    const params = { page: "teams" as const, year: season, algorithmId, version: algorithm.version };

    let existing: TeamsArtifact | undefined;
    try {
      const text = await readArtifactObject(env, counter, artifactKey(params));
      existing = text === undefined ? undefined : TeamsArtifactSchema.parse(JSON.parse(text));
    } catch {
      return false;
    }

    const existingRows = existing?.teams ?? [];
    const touchedKeys = new Set(teamInfos.keys());
    const rows = [
      ...existingRows.filter((row) => !touchedKeys.has(row.teamKey)),
      ...[...teamInfos.entries()].map(([teamKey, info]) => {
        const prior = existingRows.find((row) => row.teamKey === teamKey);
        // The spread keeps publisher owned fields (`country`, `stateProv`, `districtKey`).
        return {
          ...prior,
          teamKey,
          teamNumber: prior?.teamNumber ?? fallbackTeamNumber(teamKey),
          nickname: prior?.nickname ?? "",
          record: addRecords(prior?.record ?? NO_RECORD, info.recordDelta),
          metrics: touchedTeamsRowMetrics(prior?.metrics, roundTeamMetricRecord(info.metrics)),
          eventCount: (prior?.eventCount ?? 0) + info.eventDelta,
          matchCount: (prior?.matchCount ?? 0) + info.matchDelta,
        };
      }),
    ];

    const metricKeys = deriveMetricKeyOrder(rows.map((row) => row.metrics));
    const candidate = {
      schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
      generation: stamp.generation,
      computedAt: stamp.computedAt,
      algorithmId,
      algorithmVersion: algorithm.version,
      season,
      metricKeys,
      teams: rows.map((row) => ({ ...row, metrics: encodeTeamsRowMetrics(row.metrics, metricKeys) })),
    };
    try {
      await writeArtifactObject(env, counter, "teams", params, candidate);
    } catch {
      return false;
    }
  }
  return true;
}

export interface RunTickDeps {
  readonly nowMs?: number;
  /** Test only. */
  readonly buildAlgorithmModules?: (algorithmsManifest: AlgorithmsManifest, liveAlgorithmIds: readonly string[]) => Map<string, AlgorithmModule<any>>;
  /** Test only. */
  readonly ingestClock?: () => number;
  /** Test only. */
  readonly tickId?: string;
  /** Test only. The real clock for the fold lease wait; never `nowMs`, because the wait sleeps. */
  readonly leaseClock?: () => number;
  /**
   * Real clock limit for waiting on the fold lease. When the caller sets it (a
   * webhook tick), it also stops new fold claims. Defaults to `FOLD_LEASE_TTL_MS`
   * from the start of the fold loop.
   */
  readonly deadlineMs?: number;
  /**
   * Limits a webhook tick to these events. It then skips the recently ended
   * district watch and never writes the tick meta row.
   */
  readonly onlyEventKeys?: readonly string[];
  /** For log lines only; behaviour keys on `onlyEventKeys`. */
  readonly trigger?: "cron" | "webhook";
}

export interface TickResult {
  readonly eventsConsidered: number;
  readonly eventsAdvanced: number;
  /** Failed events plus probes that threw. */
  readonly eventsFailed: number;
  /** Probe windows checked, promoted or not. */
  readonly eventsProbed: number;
  readonly eventsPromoted: number;
  /** Priced without folding. Not also counted in `eventsConsidered` or `eventsAdvanced`. */
  readonly eventsPriced: number;
  /** Roster polls that completed, 304 or 200. */
  readonly rostersPolled: number;
  /** Summed over algorithms and events. */
  readonly rosterTeamsAppended: number;
  readonly tbaRequests: number;
  readonly subrequestsUsed: number;
  readonly globalRebuildRan: boolean;
  /** D1 is not yet seeded for this generation; folding is suspended. */
  readonly stateGenerationMismatch: boolean;
  /** Districts the district pass processed. */
  readonly districtsConsidered: number;
  readonly districtsRefreshed: number;
  /** Processed, nothing to write. */
  readonly districtsUnchanged: number;
  readonly districtsFailed: number;
  /** Also zero when the ingest log flush failed. */
  readonly ingestRowsWritten: number;
  /** Rankings and alliances requests that completed. */
  readonly officialDataPolled: number;
  /** Event artifacts the official data pass rewrote. */
  readonly officialDataWritten: number;
  /** Windows another tick still held. */
  readonly eventsSkippedInFlight: number;
}

type CoreTickResult = Omit<TickResult, "ingestRowsWritten">;

const NO_DISTRICT_REFRESH: DistrictRefreshResult = { districtsConsidered: 0, districtsRefreshed: 0, districtsUnchanged: 0, districtsFailed: 0 };

/**
 * One tick. The `finally` releases the event leases, then flushes the ingest
 * log after the fold, so a failing log write can neither fail nor delay a fold.
 */
export async function runTick(env: Env, deps: RunTickDeps = {}): Promise<TickResult> {
  const startMs = deps.nowMs ?? Date.now();
  const live: LiveTickContext = { ingest: new IngestLogBuffer(new Date(startMs).toISOString(), deps.ingestClock), phaseFacts: new Map() };
  let core: CoreTickResult;
  let releaseAttempted = false;
  let flushAttempted = false;
  let ingestRowsWritten = 0;
  try {
    core = await runTickCore(env, deps, live);
  } finally {
    if (live.leaseTickId !== undefined) {
      releaseAttempted = true;
      await releaseEventLeases(env.DB, live.leaseTickId);
    }
    flushAttempted = live.ingest.rows().length > 0;
    ingestRowsWritten = await flushIngestLog(env.DB, live.ingest);
  }
  return { ...core, ingestRowsWritten, subrequestsUsed: core.subrequestsUsed + (releaseAttempted ? 1 : 0) + (flushAttempted ? 1 : 0) };
}

interface LeasedWindows {
  readonly held: readonly LiveWindowEntry[];
  readonly skippedKeys: readonly string[];
}

/**
 * Leases every open window; one another tick holds is skipped. Fails open: a
 * lease outage must never stop the site folding.
 */
async function leaseOpenWindows(
  env: Env,
  subrequests: SubrequestCounter,
  live: LiveTickContext,
  openWindows: readonly LiveWindowEntry[],
  tickId: string,
  nowMs: number
): Promise<LeasedWindows> {
  subrequests.spend(1);
  let heldKeys: Set<string>;
  try {
    heldKeys = await acquireEventLeases(env.DB, openWindows.map((w) => w.eventKey), tickId, nowMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(JSON.stringify({ msg: "event-lease-unavailable", error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) }));
    return { held: openWindows, skippedKeys: [] };
  }
  if (heldKeys.size > 0) live.leaseTickId = tickId;
  const skippedKeys = [...new Set(openWindows.map((w) => w.eventKey).filter((eventKey) => !heldKeys.has(eventKey)))].sort();
  if (skippedKeys.length > 0) console.log(JSON.stringify({ msg: "events-in-flight", tickId, skipped: skippedKeys }));
  return { held: openWindows.filter((w) => heldKeys.has(w.eventKey)), skippedKeys };
}

async function runTickCore(env: Env, deps: RunTickDeps, live: LiveTickContext): Promise<CoreTickResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const stamp: Stamp = { generation: `tick-${nowMs}`, computedAt: nowIso };

  const subrequests = new SubrequestCounter();
  const tbaCounter = new TbaRequestCounter();
  const tbaCtx = createTbaContext(env, tbaCounter);

  // Parsed on every tick, idle ones included, so a misconfigured deploy
  // surfaces within a minute.
  const liveAlgorithmIds = parseLiveAlgorithmIds(env.LIVE_ALGORITHM_IDS);

  subrequests.spend(1);
  const tickWindows = await loadTickWindowsAt(env, nowMs, DISTRICT_AWARDS_WATCH_MS);
  // Filter a webhook tick here, before the idle exit and the leases.
  let openWindows: readonly LiveWindowEntry[];
  let recentlyEndedWindows: readonly LiveWindowEntry[];
  if (deps.onlyEventKeys !== undefined) {
    const onlyKeys = new Set(deps.onlyEventKeys);
    openWindows = tickWindows.live.filter((w) => onlyKeys.has(w.eventKey));
    recentlyEndedWindows = [];
    const liveKeys = new Set(tickWindows.live.map((w) => w.eventKey));
    for (const eventKey of onlyKeys) {
      if (!liveKeys.has(eventKey)) console.log(JSON.stringify({ msg: "webhook-event-not-live", eventKey, trigger: deps.trigger ?? "cron" }));
    }
  } else {
    openWindows = tickWindows.live;
    recentlyEndedWindows = tickWindows.recentlyEnded;
  }
  // District windows that are live or recently ended.
  const watchWindowsFor = (windows: readonly LiveWindowEntry[]): LiveWindowEntry[] => [
    ...windows.filter((w) => typeof w.districtKey === "string" && w.districtKey.length > 0),
    ...recentlyEndedWindows,
  ];

  // Lazy, so a tick that needs none of this pays nothing. The promise is cached,
  // not the value, so concurrent callers load once. A rejected load is dropped
  // so a later caller retries.
  let tickAlgorithmContext: Promise<TickAlgorithmContext> | undefined;
  const loadAlgorithmContext = async (): Promise<TickAlgorithmContext> => {
    subrequests.spend(1);
    const manifest = await loadAlgorithmsManifest(env);
    const buildModules = deps.buildAlgorithmModules ?? buildAlgorithmModules;
    const modules = buildModules(manifest, liveAlgorithmIds);

    subrequests.spend(1);
    const liveAlgorithmModuleIds = [...modules.keys()];
    const { meta, baselineGenerationByAlgorithm } = await readTickState(env.DB, liveAlgorithmModuleIds);

    const mismatch = detectStateGenerationMismatch(manifest.generation, liveAlgorithmModuleIds, baselineGenerationByAlgorithm);
    return { manifest, modules, meta, baselineGenerationByAlgorithm, mismatch, stateSeason: stateSeasonOf(manifest) };
  };
  const algorithmContext = (): Promise<TickAlgorithmContext> => {
    if (tickAlgorithmContext !== undefined) return tickAlgorithmContext;
    const loading = loadAlgorithmContext();
    tickAlgorithmContext = loading;
    loading.catch(() => {
      if (tickAlgorithmContext === loading) tickAlgorithmContext = undefined;
    });
    return loading;
  };

  // The idle district passes run before the mismatch return, so they ask lazily.
  const districtPassSuspended = async (): Promise<boolean> => (await algorithmContext()).mismatch !== undefined;

  const idle = { eventsConsidered: 0, eventsAdvanced: 0, eventsFailed: 0, eventsProbed: 0, eventsPromoted: 0, eventsPriced: 0, ...NO_ROSTER_PASS, globalRebuildRan: false, stateGenerationMismatch: false, ...NO_OFFICIAL_DATA };
  if (openWindows.length === 0) {
    const districtWatchWindows = watchWindowsFor(openWindows);
    if (districtWatchWindows.length === 0) {
      return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...NO_DISTRICT_REFRESH, eventsSkippedInFlight: 0 };
    }
    // A district event that just ended may still get awards.
    const districtRefresh = await runDistrictRefresh(env, subrequests, tbaCtx, { windows: [], watchWindows: districtWatchWindows, matchDerivedState: new Map(), isSuspended: districtPassSuspended, stamp, nowIso });
    return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...districtRefresh, eventsSkippedInFlight: 0 };
  }

  // Every pass below sees only the windows this tick leased.
  const tickId = deps.tickId ?? crypto.randomUUID();
  const leased = await leaseOpenWindows(env, subrequests, live, openWindows, tickId, nowMs);
  const liveEvents = leased.held;
  const eventsSkippedInFlight = leased.skippedKeys.length;
  const districtWatchWindows = watchWindowsFor(liveEvents);

  if (liveEvents.length === 0) {
    // No district pass here: the tick holding the leases runs it, and two at once
    // would rewrite the same artifact.
    return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...NO_DISTRICT_REFRESH, eventsSkippedInFlight };
  }

  // Probes run before the expensive setup (see `runProbes`).
  const foldableWindows = liveEvents.filter((w) => !w.inferred);
  const probeWindows = liveEvents.filter((w) => w.inferred);

  const probeResult: ProbePassResult = probeWindows.length > 0 ? await runProbes(env, subrequests, tbaCtx, probeWindows, nowIso) : { promoted: new Map(), eventsProbed: 0, eventsFailed: 0 };

  // The roster pass covers every open window, so it runs before the early return.
  const openCursors = await readOpenWindowCursors(env.DB, subrequests, liveEvents);
  const rosterResult = await runRosterPass(env, subrequests, tbaCtx, liveEvents, nowIso, stamp, algorithmContext, openCursors);

  if (foldableWindows.length === 0 && probeResult.promoted.size === 0) {
    // Nothing to fold. The district and live event passes still run; both cost
    // little or nothing when nothing is due.
    const districtRefresh = await runDistrictRefresh(env, subrequests, tbaCtx, { windows: [], watchWindows: districtWatchWindows, matchDerivedState: new Map(), isSuspended: districtPassSuspended, stamp, nowIso });
    const officialData = await runLiveEventPass(env, subrequests, { windows: liveEvents, cursors: openCursors, live, nowIso, tbaCtx, algorithmContext, stamp });
    return {
      eventsConsidered: 0,
      eventsAdvanced: 0,
      eventsFailed: probeResult.eventsFailed,
      eventsProbed: probeResult.eventsProbed,
      eventsPromoted: 0,
      eventsPriced: 0,
      ...rosterResult,
      tbaRequests: tbaCounter.total,
      subrequestsUsed: subrequests.used,
      globalRebuildRan: false,
      stateGenerationMismatch: false,
      ...districtRefresh,
      ...officialData,
      eventsSkippedInFlight,
    };
  }

  const { manifest: algorithmsManifest, modules: algorithmModules, meta, mismatch, stateSeason } = await algorithmContext();

  // D1 is not yet seeded for the manifest's generation. Folding would double
  // fold or skip matches forever, so write nothing at all.
  if (mismatch !== undefined) {
    console.warn(JSON.stringify({ msg: "state-generation-mismatch", manifestGeneration: mismatch.manifestGeneration, markers: mismatch.markers }));
    return {
      eventsConsidered: 0,
      eventsAdvanced: 0,
      eventsFailed: probeResult.eventsFailed,
      eventsProbed: probeResult.eventsProbed,
      eventsPromoted: 0,
      eventsPriced: 0,
      ...rosterResult,
      tbaRequests: tbaCounter.total,
      subrequestsUsed: subrequests.used,
      globalRebuildRan: false,
      stateGenerationMismatch: true,
      ...NO_DISTRICT_REFRESH,
      ...NO_OFFICIAL_DATA,
      eventsSkippedInFlight,
    };
  }

  // Refuse events of another season: only the offline run carries state across a
  // season boundary, so these numbers could not be reproduced.
  const promotedWindows = liveEvents.filter((w) => probeResult.promoted.has(w.eventKey));
  const candidateWindows = [...foldableWindows, ...promotedWindows];
  const refusedWindows = candidateWindows.filter((w) => w.season !== stateSeason);
  for (const w of refusedWindows) console.error(JSON.stringify({ msg: "state-season-mismatch", eventKey: w.eventKey, eventSeason: w.season, stateSeason }));
  const inSeasonWindows = candidateWindows.filter((w) => w.season === stateSeason);
  const orderedEventKeys = rotate(sortEventKeys(inSeasonWindows.map((w) => w.eventKey)), meta.rotationOffset);
  const liveEventByKey = new Map(inSeasonWindows.map((w) => [w.eventKey, w]));

  let eventsConsidered = 0;
  let eventsAdvanced = 0;
  let eventsFailed = probeResult.eventsFailed + refusedWindows.length;
  let eventsPromoted = 0;
  let eventsPriced = 0;
  const touchedTeamsByAlgorithm = new Map<string, Map<string, TouchedTeamInfo>>();
  const eventsListFeed: EventsListFeed = new Map();
  const matchDerivedState = new Map<string, MatchDerivedEventState>();
  // The real clock, never `nowMs`, because the lease wait sleeps.
  const leaseClock = deps.leaseClock ?? Date.now;
  const locks: TickLocks = {
    state: createSerialLock(),
    asOf: createSerialLock(),
    team: createKeyedLock(),
    tickId,
    clock: leaseClock,
    deadlineMs: deps.deadlineMs ?? leaseClock() + FOLD_LEASE_TTL_MS,
    claimDeadlineMs: deps.deadlineMs,
    foldLeaseUnavailable: false,
  };

  const settled = await mapWithConcurrency(orderedEventKeys, EVENT_CONCURRENCY, async (eventKey) => {
    const window = liveEventByKey.get(eventKey);
    if (!window) return undefined;
    const preflight = probeResult.promoted.get(eventKey);
    const outcome = await processEvent(env, subrequests, tbaCtx, algorithmModules, window, nowIso, stamp, touchedTeamsByAlgorithm, eventsListFeed, matchDerivedState, live, locks, preflight);
    return { outcome, promoted: preflight !== undefined };
  });

  // `processEvent` catches its own failures, so a rejection should not happen.
  // If one does, rethrow it before any later pass runs.
  let rejection: { reason: unknown } | undefined;
  for (const result of settled) {
    if (result.status === "rejected") {
      rejection ??= { reason: result.reason };
      continue;
    }
    if (result.value === undefined) continue;
    const { outcome, promoted } = result.value;
    if (promoted) eventsPromoted++;
    if (outcome.status === "unchanged") continue;
    if (outcome.status === "priced") {
      eventsPriced++;
      continue;
    }

    eventsConsidered++;
    if (outcome.status === "advanced") {
      eventsAdvanced++;
    } else {
      eventsFailed++;
    }
  }
  if (rejection !== undefined) throw rejection.reason;

  const globalRebuildRan = await runGlobalRebuild(env, subrequests, algorithmModules, touchedTeamsByAlgorithm, stamp);

  // Never throws.
  await runEventsListRebuild(env, subrequests, algorithmModules, eventsListFeed, stamp);

  // After the event loop, which collects `matchDerivedState`. Never throws.
  // Districts in `windows` run every tick; those only in `watchWindows` run
  // every 5 minutes.
  const districtRefresh = await runDistrictRefresh(env, subrequests, tbaCtx, { windows: [...foldableWindows, ...promotedWindows], watchWindows: districtWatchWindows, matchDerivedState, stamp, nowIso });

  // After the fold loop, so it merges TBA rankings and alliances into the
  // artifacts the fold just wrote.
  const officialData: LiveEventPassResult = await runLiveEventPass(env, subrequests, { windows: liveEvents, cursors: openCursors, live, nowIso, tbaCtx, algorithmContext, stamp });

  // A webhook tick would always reset the cron's rotation to 0, so it never writes it.
  if (deps.onlyEventKeys === undefined) {
    const newMeta: TickMeta = {
      rotationOffset: orderedEventKeys.length > 0 ? (meta.rotationOffset + eventsAdvanced) % orderedEventKeys.length : 0,
    };
    subrequests.spend(1);
    await writeTickMeta(env.DB, newMeta, nowIso);
  }

  return {
    eventsConsidered,
    eventsAdvanced,
    eventsFailed,
    eventsProbed: probeResult.eventsProbed,
    eventsPromoted,
    eventsPriced,
    ...rosterResult,
    tbaRequests: tbaCounter.total,
    subrequestsUsed: subrequests.used,
    globalRebuildRan,
    stateGenerationMismatch: false,
    ...districtRefresh,
    ...officialData,
    eventsSkippedInFlight,
  };
}

/** `fetch` serves TBA webhooks only. */
export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const startedMs = Date.now();
    // Hourly, beside the tick: the calendar only changes windows hours away.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0) ctx.waitUntil(refreshCalendar(env));
    const hourly = new Date(controller.scheduledTime).getUTCMinutes() === 0;
    // Beside the tick: with no event open the tick never reads the generation, and a publish lands then.
    ctx.waitUntil(ensureSeeded(env));
    const tick = runTick(env);
    ctx.waitUntil(reportTick(tick, startedMs));
    // Beside the report, never inside it: the alert pass must not change what the dashboard records.
    ctx.waitUntil(
      tick.then(
        (result) => raiseAlerts(env, { ok: true, result }, { hourly }),
        (error: unknown) => raiseAlerts(env, { ok: false, error: error instanceof Error ? error.message : String(error) }, { hourly })
      )
    );
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleTbaWebhook(request, env, ctx, { runTick });
  },
} satisfies ExportedHandler<Env>;
