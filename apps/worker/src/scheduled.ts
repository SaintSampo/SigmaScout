/**
 * The cron tick: read what is live, ask TBA what changed, advance the shared
 * prediction state, and rewrite only the artifacts that moved. `runTick`
 * holds all the logic, testable without a `ScheduledController`.
 *
 * ORDER: update, then state write, then artifact write, never the reverse.
 * `processEvent` runs Phase A (fold and write every live algorithm's state)
 * and only after every Phase A write succeeds, Phase B (artifacts). A
 * rejected Phase A write aborts the whole event without advancing the
 * cursor: `event_cursor` has no per-algorithm granularity, so a partial
 * advance would desync the un-advanced algorithms forever.
 *
 * NO SUBREQUEST BUDGET (quick task 260923-3w4). Every event used to have its
 * subrequest cost estimated up front and defer whole if it did not fit, and
 * three Phase B operations ran only when a subrequest was left over. All of it
 * existed for the free plan's 50 subrequests per invocation; Workers Paid
 * allows 10,000 and the most expensive tick ever measured here spent 26, so the
 * deferral paths were unreachable code at every call site. `SubrequestCounter`
 * is all that survives, and only to feed the tick log's `subrequestsUsed`.
 *
 * TICK META: the rotation offset lives in `event_cursor` under the sentinel key
 * `TICK_META_EVENT_KEY`, with a JSON blob in `lastFoldedMatchKey`.
 *
 * PER-TEAM ARTIFACTS ARE WRITTEN AGAIN (quick task 260923-3w6, reversing
 * 260917-jr4): one read and one merge-write per touched team per live algorithm,
 * carrying that team's newly-played rows AND its priced upcoming rows for the
 * event. The write is unconditional; only the `teams/{year}` feed is gated on
 * officialness. Known accepted limitation, recorded in
 * `.planning/todos/completed/live-merges-drop-percentiles.md`: a live-merged row
 * carries no percentile number. That file closed 2026-09-27 (quick task
 * 260927-uen) — the tier box still resolves from `tierCuts`, on the team
 * page header too, and the missing percentile NUMBER is accepted rather than
 * open.
 *
 * GLOBAL REBUILD: an incremental merge of the teams this tick touched into the
 * year-wide `teams` table. With no corpus access it is never a from-scratch
 * recompute (that is `pnpm publish:seasons`). A touched row's `record`,
 * `matchCount` and `eventCount` move by what this tick folded.
 *
 * TIERS: a touched row keeps the prior row's published `tier` per metric and
 * its published Sigma entry, so the Teams list never shows a false Common
 * mid-event. Re-ranking every row was measured too costly for the CPU budget.
 *
 * OFFICIAL-PLAY SCOPE: summary quantities cover official play only
 * (`isOfficialEventType`), matching `publish.ts`, at two gates: the
 * `teams/{year}` leaderboard feed and `seasonStats.record`
 * (`incrementRecord`). An offseason event still folds into per-event and
 * per-team artifacts. The `-1` "detail fetch failed" event type counts as
 * official, so a failed fetch keeps the leaderboard updating.
 *
 * UPCOMING MATCHES ARE PRICED HERE AGAIN (quick task 260923-3w6, reversing
 * 260915-isq). Phase B prices every still-upcoming match through
 * `priceUpcomingRows` — the same function the offline publisher's rows and the
 * web's own pricer go through — from the model Phase A captured at end of fold.
 * The published `sortTime` is the one input that comes off the existing
 * artifact rather than the model; it is never re-derived from TBA's `time`.
 *
 * THE ROSTER PASS (quick task 260925-uy5) runs over every OPEN live window,
 * probe and measured alike, BEFORE any match preflight: ONE conditional
 * `GET /event/{key}/teams/simple` per window per tick, its ETag in
 * `event_cursor.roster_etag`, appending the teams TBA says are registered to each
 * algorithm's event artifact with their real numbers and names. Roster-before-
 * preflight is the ordering that lets a schedule-only write later in the same tick
 * see those rows already merged, so the artifact never loses a row between the
 * two writes. A 304, an empty roster and an already-complete roster each cost
 * nothing beyond the etag.
 *
 * AN EMPTY FOLD IS NOT NECESSARILY A NO-OP (quick task 260925-uy5). A 200 that
 * moves no match past the cursor but leaves matches ON THE SCHEDULE runs
 * `runScheduleOnlyPricing`: the same state read, accumulator resume and pricing
 * model the fold path builds, then Phase B's event and per-team merges, with NO
 * `algorithm_state` write and NO claim (nothing folded, so there is no anchor to
 * move). That is what lets a promoted event publish priced upcoming rows and a
 * real roster before its first score, and it reports `eventsPriced` rather than
 * `eventsAdvanced`. Only an empty fold with an empty schedule still returns
 * `unchanged`.
 *
 * Between 260915-isq and 260923-3w6 the tick instead wrote schedule-only rows
 * and spliced a `state` block (a verbatim copy of the event's D1 rows) into the
 * artifact for the BROWSER to price from. That existed for one reason — the free
 * plan's 10 ms of CPU per tick — and the block, its splice, its completion read
 * and its two warn lines are all deleted. An artifact still carrying a block
 * from before the reversal has it DROPPED on the next tick.
 *
 * PLAYED ROWS go through the offline publisher's own shared builders
 * (`publishedRows.ts`'s `eventPlayedRow`/`teamSeasonPlayedRow`), so a live row
 * and the republished row for the same match agree by construction rather
 * than by intention. TBA's reported time, the youtube video key and the
 * actual per-bonus flags all come from the tick's own poll: the flags reuse
 * the breakdown Phase A's RP fold already parsed (`observedBonusSides`), so
 * the common path pays no second parse, and only a live tier with no
 * RP-publishing algorithm parses in Phase B. With no TBA-reported time the
 * row keeps the value already published for that match, or carries no
 * `sortTime` key — never the window-start approximation (260915-isq). A
 * failed event-detail fetch leaves the event RP-ineligible, so the flags
 * publish `null` ("not derivable"), which heals at the next republish.
 * `coldStart` is corpus-global (`corpusColdStartIndex`) and is therefore
 * NEVER published live; it is the one tested exception to row parity.
 *
 * NO EPHEMERAL BLOCKS AND NO LIVE ROSTER (quick task 260923-3w6). The tick used
 * to splice two extra objects' worth of data into the event artifact — a `state`
 * block for the browser to price from (260915-isq) and a `live` block of
 * per-match metric rows for the browser to overlay onto a team page (260918-16t)
 * — plus a `v1/live-roster/{eventKey}.json` object so a robot page could DISCOVER
 * an event no publish had ever written (260921-5qw). All three existed because
 * the tick could not afford to write the team artifact itself. It writes it
 * again, so the team page reads its own file: the blocks and the roster object
 * are gone, and an artifact still carrying either block has it dropped on the
 * next write.
 *
 * AS-OF STATE (quick task 261005-5g0, Part 2): for SPR only, the fold loop
 * reads every folded team's tuple before and after each match and the league
 * tuple after it (`asOfCapture.ts`), and Phase B folds those rows into the
 * event's `v1/asof/` INDEX, `v1/asof-log/` LOG and the season's
 * `v1/asof-season/` object: three R2 reads and three writes per event per
 * tick that folds a match. Best effort and AFTER the artifact writes, in its
 * own catch, so a failure logs one `asof-write-failed` line and the event
 * still reports "advanced". Nothing about the fold, the D1 rows or the
 * existing artifacts changes.
 *
 * DEMO TEAMS: the algorithms already exclude demo teams in
 * `update()`/`predict()`. `realTouchedTeams` strips demo keys before Phase A
 * scope keys and Phase B team artifacts, so a demo key gets no D1 row and no
 * team page. `mergeEventArtifact` still gets the unfiltered roster, matching
 * `publish.ts`'s `eventTeamKeys`.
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
} from "../../../packages/harness/stateSnapshot.js";
import { type ParsedBonusSides } from "../../../packages/harness/publishedRows.js";
import {
  layerPricesRankingPoints,
  SIGMA_METRIC_KEY,
  SigmaScoreAccumulator,
  sigmaMatchBandVariance,
  usesSigmaScore,
} from "../../../packages/harness/sigmaScore.js";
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
} from "../../../packages/harness/pageArtifacts.js";
import { priceUpcomingRows, type PriceUpcomingResult, type ScheduledMatchInput, type UpcomingPricingModel } from "../../../packages/harness/upcomingPricing.js";
import { roundMetric, roundPmf, roundProbability, roundTo, ROUNDING_RULE } from "../../../packages/harness/rounding.js";
import { DISTRICT_AWARDS_WATCH_MS, PUBLISHED_ALGORITHM_IDS, stateSeasonOf, type AlgorithmsManifest, type LiveWindowEntry } from "../../../packages/harness/manifestSchemas.js";
import { loadAlgorithmsManifest, loadTickWindowsAt } from "./liveWindows.js";
// Phase B's merge path, in its own module (see `artifactMerge.ts`'s header for
// why it was extracted and why it stays). The edge runs one way only: the tick
// imports the merge, never the reverse.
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
import { TICK_META_EVENT_KEY, stateBaselineEventKey } from "../../../packages/harness/stateBaseline.js";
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

// ---------------------------------------------------------------------------
// Tick meta (the rotation offset) plus the per-algorithm state-baseline marker
// (quick task 260920-q75) — read together, in the ONE subrequest this section
// already spent on the sentinel alone. See
// `packages/harness/stateBaseline.ts` for the shared key contract and
// `readEventCursors` (`stateStore.ts`) for why this costs no extra round trip.
// ---------------------------------------------------------------------------

/**
 * One field, deliberately still an object. It carried
 * `lastGlobalRebuildAtMs` until quick task 260923-3w4 deleted the
 * fixed-interval rebuild trigger it gated; the JSON blob shape is kept so a
 * stale value written by an older Worker deserializes to the default instead of
 * failing, and so a second field can return without a migration.
 */
interface TickMeta {
  readonly rotationOffset: number;
}

const DEFAULT_TICK_META: TickMeta = { rotationOffset: 0 };

export interface TickState {
  readonly meta: TickMeta;
  /** This tick's LIVE algorithm ids only (`algorithmModules.keys()`), each mapped to what its `event_cursor` baseline marker holds — `undefined` for a missing row (today's live D1 bootstrap state, or an algorithm never seeded a marker for). */
  readonly baselineGenerationByAlgorithm: ReadonlyMap<string, string | undefined>;
}

/**
 * Replaces the old `readTickMeta`: the SAME one subrequest (`readEventCursors`
 * over a small, fixed key list), now also naming each live algorithm's
 * state-baseline marker key alongside the tick-meta sentinel.
 */
async function readTickState(db: D1Database, algorithmIds: readonly string[]): Promise<TickState> {
  const keys = [TICK_META_EVENT_KEY, ...algorithmIds.map((id) => stateBaselineEventKey(id))];
  const cursors = await readEventCursors(db, keys);

  let meta = DEFAULT_TICK_META;
  const metaCursor = cursors.get(TICK_META_EVENT_KEY);
  if (metaCursor && metaCursor.lastFoldedMatchKey !== null) {
    try {
      const parsed = JSON.parse(metaCursor.lastFoldedMatchKey) as Partial<TickMeta>;
      // An unrecognized field (a pre-260923-3w4 `lastGlobalRebuildAtMs`) is
      // read past, never rejected.
      meta = { rotationOffset: typeof parsed.rotationOffset === "number" ? parsed.rotationOffset : 0 };
    } catch {
      meta = DEFAULT_TICK_META;
    }
  }

  const baselineGenerationByAlgorithm = new Map<string, string | undefined>();
  for (const id of algorithmIds) {
    // A baseline row's `lastFoldedMatchKey` holds a BARE generation string —
    // never JSON (see `stateBaseline.ts`'s header) — so it is read as-is.
    baselineGenerationByAlgorithm.set(id, cursors.get(stateBaselineEventKey(id))?.lastFoldedMatchKey ?? undefined);
  }

  return { meta, baselineGenerationByAlgorithm };
}

async function writeTickMeta(db: D1Database, meta: TickMeta, nowIso: string): Promise<void> {
  await writeEventCursor(db, { eventKey: TICK_META_EVENT_KEY, tbaEtag: null, lastFoldedMatchKey: JSON.stringify(meta), lastPolledAt: null, lastAdvancedAt: nowIso, rosterEtag: null });
}

/** What a state-generation mismatch's one warn line carries — never more than the manifest generation and each live algorithm's own marker (never a TBA value, never an artifact body). */
export interface StateGenerationMismatch {
  readonly manifestGeneration: string;
  /** Per live algorithm id: what its marker actually holds, or `null` for a missing row (never `undefined` — this is serialized straight into the warn line's JSON). */
  readonly markers: Readonly<Record<string, string | null>>;
}

/**
 * `undefined` when every one of `algorithmIds`' markers equals
 * `manifestGeneration` (the healthy, common-case control arm) — otherwise the
 * full picture of what disagreed. Compared for the LIVE tier only
 * (`algorithmModules.keys()`, the ids `runTick` passes in): an algorithm that
 * never folds live cannot desync its state from the cursor, and a partial
 * publish (`--algorithm spr`) must not brick folding for a tier it did not
 * touch. See this quick task's PLAN.md "Design decisions" for why a mismatch
 * on ANY live algorithm suspends the WHOLE tick rather than just that one:
 * `event_cursor` has no per-algorithm granularity, so a partial fold would
 * desync the un-advanced algorithms.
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

// ---------------------------------------------------------------------------
// Algorithm module construction, once per tick
// ---------------------------------------------------------------------------

/**
 * Every published algorithm folds live (quick task 260923-3w8). This default
 * deliberately EQUALS the tracked `LIVE_ALGORITHM_IDS` in `wrangler.toml`: a
 * deploy that fails to carry tracked vars through would otherwise silently
 * NARROW the tier, and a narrowed tier is invisible — opr and epa would simply
 * stop moving mid-event while the site kept serving them as live, which is
 * exactly the failure the `live-tier-defaulted` warn line exists to make
 * audible rather than to make harmless.
 *
 * The tier was `spr` alone from 260822-wqt to 2026-09-23, held by the free
 * plan's 50-subrequest cap and then by its 10 ms CPU cap; Workers Paid retired
 * both on 2026-09-22 and quick task 260923-3w4 deleted the cap and the deferral
 * machinery it gated. Widening it then cost what it had always cost — opr and
 * epa advance match by match instead of refreshing at the manual event-weekend
 * re-baseline (D-12), which changes numbers the site has already published — and
 * that was paid for by shipping opr 6.0.0 and epa 13.0.0 under Jacob's decision
 * (260923-1tu-FINDINGS.md item C6), not avoided.
 *
 * Exported so the fallback and `liveAlgorithmTier.test.ts` share one default.
 */
export const DEFAULT_LIVE_ALGORITHM_IDS: readonly string[] = [...PUBLISHED_ALGORITHM_IDS];

/** An id in `LIVE_ALGORITHM_IDS` that is not one of `PUBLISHED_ALGORITHM_IDS` — unambiguously a typo in tracked config, never auto-corrected. */
export class UnknownLiveAlgorithmIdError extends Error {
  constructor(id: string) {
    super(`parseLiveAlgorithmIds: "${id}" is not a known algorithm id (accepted: ${PUBLISHED_ALGORITHM_IDS.join(", ")}) — check LIVE_ALGORITHM_IDS in apps/worker/wrangler.toml for a typo.`);
    this.name = "UnknownLiveAlgorithmIdError";
  }
}

/**
 * The live tier came out empty after filtering the algorithms manifest.
 * Thrown because a tick that folds nothing would still claim and advance
 * the event cursor, marking matches folded that no state ever saw, and its
 * log line would look healthy.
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
 * Parses `Env.LIVE_ALGORITHM_IDS` (comma-separated) into the tier that folds
 * live this tick.
 *  - Unset or empty: `DEFAULT_LIVE_ALGORITHM_IDS` plus one
 *    `live-tier-defaulted` warn line. Defaulting to the full published set is
 *    correct BECAUSE that set is what tracked config deploys (see that
 *    constant): a default narrower than the tracked value would answer a
 *    missing binding by quietly publishing stale numbers, which reads as
 *    healthy. Throwing instead would stop freshness over a config omission.
 *    The warn line is how the omission is caught; only the ids are logged,
 *    never another binding value.
 *  - An id not in `PUBLISHED_ALGORITHM_IDS`: throws `UnknownLiveAlgorithmIdError`.
 * Called at the top of `runTick` so a misconfigured deploy fails on the next
 * tick, not when an event goes live months later.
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

/** Builds exactly the modules `algorithmsManifest` names, narrowed to `liveAlgorithmIds` (published and folded-live are different sets). Called once per tick; every event reuses the same instances. Throws `EmptyLiveAlgorithmTierError` on an empty result. */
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
    // Any other id throws — an unknown id must be loud, not plausible.
    throw new UnknownLiveAlgorithmIdError(entry.id);
  }
  if (modules.size === 0) {
    throw new EmptyLiveAlgorithmTierError();
  }
  return modules;
}

/** Algorithms with event-scoped state (OPR's per-event ratings), whose event row must be loaded before a tick folds into it. EPA and SPR are team-scoped only. */
export const EVENT_SCOPED_ALGORITHM_IDS = new Set(["opr"]);

/**
 * An algorithm's full selection list for one event's fold, in one
 * `readScopedState` statement (two scope kinds cost what one does).
 *
 * Never drop the event selection for an event-scoped algorithm: without that
 * row, `update()` rebuilds the accumulator from this tick's matches alone
 * and writes it back, silently overwriting the event's history with
 * well-formed but wrong rows.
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
  // Not yet seeded: cold-start via initState, since deserializeState throws
  // MissingLeagueRowError for this case. initState takes team keys, never
  // the event key, and never a demo key: the selection above reads demo keys,
  // but only so a seeded passenger-only row can be resumed.
  const state: any = hasLeagueRow ? deserializeState(algorithmId, rows) : algorithm.initState([...coldStartTeamKeys]);
  return { rows, state };
}

// ---------------------------------------------------------------------------
// The three things BOTH the fold path and the schedule-only path do (quick task
// 260925-uy5). Each was extracted out of `processEvent` VERBATIM — same calls,
// same order, same degrade behaviour — so that a posted-but-unscored schedule
// resolves its event type, resumes its accumulators and builds its pricing model
// by the SAME rule a fold does, rather than through a second copy that agrees
// until the day it does not. `scheduled.rowParity.test.ts` passing unmodified is
// the proof the fold path did not move.
// ---------------------------------------------------------------------------

/**
 * The event detail's `event_type` and `week`, which the live-windows manifest
 * lacks. ONE subrequest, and a failed or unparseable fetch DEGRADES (RP
 * ineligible, week unplaced) rather than failing the event.
 *
 * `eventType` is the tick's working value, `-1` when the fetch did not land;
 * `fetchedEventType` is what an artifact may PUBLISH, `undefined` in that same
 * case so the sentinel never reaches R2; `week` is `null`, not a sentinel,
 * because TBA's own contract is nullable and corpus week 0 is a real week.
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
    // degrade gracefully — see this function's doc comment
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
  /** Already through `stateScopeKeys` by the caller — the raw keys plus the demo pseudo-team key. */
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
 * Phase A's per-algorithm PREFIX: the one scoped state read and every level-2
 * accumulator resumed from its rows. Nothing here folds — it is exactly the work
 * both paths need before they diverge.
 *
 * ORDER AND CALLS ARE THE FOLD PATH'S, UNCHANGED: `selectionsFor`, then
 * `counter.spend(scopedStateReadStatements(selections))` BEFORE the read, then
 * `loadOrInitState`, then `SigmaScoreAccumulator.fromBeliefs` over
 * `readSigmaBeliefs`/`readSigmaPopulation` (a fresh accumulator would see only
 * this event, and without the population the talent prior silently falls back to
 * its flat form), then the INDEXED `RP_RULE_MODULES[season]` lookup — never
 * `rpRuleModuleForSeason`, which throws, so a season with no registered rules
 * gets no accumulator rather than failing the tick — then
 * `RpMomentsAccumulator.fromBeliefs` and `RpMeanShiftAccumulator.fromState`.
 *
 * The RP accumulator always resumes with the RP cold-team prior on, the
 * production model since SPR 9.0.0: `fromBeliefs` gets the population summary
 * `readRpPopulation` finds on the spr league row (state shape 17), and the mean
 * shift comes off the same row (shape 16). Both discard another season's
 * state, so a new season resumes an empty population and an unshifted mean.
 */
async function resumeAlgorithmState(params: ResumeAlgorithmStateParams): Promise<ResumedAlgorithmState> {
  const { db, counter, algorithmId, algorithm, eventKey, season, stateReadTeamKeys, coldStartTeamKeys } = params;

  const selections = selectionsFor(algorithmId, eventKey, stateReadTeamKeys);
  // One statement per `MAX_SCOPE_KEYS_PER_READ` keys — SQLite's
  // bound-parameter limit, not a budget. A full championship-division roster
  // is the only realistic way past one.
  counter.spend(scopedStateReadStatements(selections));
  const { rows, state } = await loadOrInitState(db, algorithmId, selections, algorithm, coldStartTeamKeys);

  const sigma = usesSigmaScore(algorithmId) ? SigmaScoreAccumulator.fromBeliefs(readSigmaBeliefs(rows), readSigmaPopulation(rows)) : undefined;
  // The LAYER's RP machinery (accumulator, mean shift) is SPR's alone. EPA
  // publishes RP odds too since 14.0.0, but its own `predict` prices them from
  // bonus RP slots that ride EPA's own D1 rows (state shape 18) and fold inside
  // `algorithm.update`, so it resumes none of this (quick task 260929-mat).
  const rpRuleModule = layerPricesRankingPoints(algorithmId) ? RP_RULE_MODULES[season] : undefined;
  const rpBeliefs = readRpBeliefs(rows);
  const rp =
    rpRuleModule !== undefined ? RpMomentsAccumulator.fromBeliefs(rpRuleModule, rpBeliefs, { population: readRpPopulation(rows) }) : undefined;
  const rpMeanShift = rpRuleModule !== undefined ? RpMeanShiftAccumulator.fromState(rpRuleModule, readRpMeanShift(rows)) : undefined;

  return { rows, state, sigma, rpRuleModule, rp, rpMeanShift };
}

/**
 * The `UpcomingPricingModel` `priceUpcomingRows` wants, from a resumed (or
 * end-of-fold) state.
 *
 * `sigmaScores: sigma?.scoreByTeam()`, NEVER `bandVarianceFor`: the offline
 * publisher gives a never-seen team no Sigma Score at all, while
 * `bandVarianceFor` prices one from the prior — that difference is a played-row
 * rule, and applying it to an upcoming row would publish a number the next
 * republish silently changes. The accumulators are passed by reference and only
 * READ downstream (`momentsFor`, `apply`); nothing in pricing folds.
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

// ---------------------------------------------------------------------------
// TBA match -> core algorithm types
// ---------------------------------------------------------------------------

/**
 * The event's alliance picks for the algorithms that read them (SPR), or
 * `undefined` when no listed match is a playoff match, the selection has not
 * happened, or TBA could not be read. Asked for fresh each tick an event has a
 * playoff match to fold or price: the fold must not depend on which tick the
 * live pass last stored the selection in. A failure is logged and the tick
 * goes on without picks; the next playoff match asks again.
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
    // DQ keys must be threaded, never defaulted: `isFullyDqZeroScoreAlliance`
    // fails OPEN on an absent field, so omitting them would silently skip the
    // whole-alliance-DQ exclusion the offline publish applies.
    redDqs: match.redDqs,
    blueDqs: match.blueDqs,
    eventType,
    // Threaded, never defaulted: `null` means TBA gives no week, while corpus
    // week 0 is a real week (Statbotics' week 1), so a fabricated `0` would
    // enrol a championship match in the week-1 calibration population.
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

// ---------------------------------------------------------------------------
// Artifact merge: read the existing published object (if any) and apply only
// what THIS tick changed — never a full corpus-based rebuild (the Worker has
// no corpus access at all).
//
// The merge itself lives in `./artifactMerge.js`. These re-exports keep the
// symbols importable from `./scheduled.js`, which is where the merge-parity
// tests (`scheduled.mergePreservation`, `scheduled.officialRecord`,
// `scheduled.rowParity`, `scheduled.test`) reach for them.
//
// `mergeTeamSeasonArtifact` IS DELIBERATELY KEPT, and kept exported, even
// though NOTHING on the live path calls it any more (260917-jr4 removed the
// last caller). It is what the successor of quick task 260923-3w4 reinstates
// the tick's per-team artifact write through; see that function's own doc
// comment in `artifactMerge.ts`.
// ---------------------------------------------------------------------------

export { mergeEventArtifact, mergeTeamSeasonArtifact, playedRowFactsFor, touchedEventTeamMetrics };
/** Re-exported from `boundedConcurrency.ts`: the per-event concurrency every tick pass uses (quick task 261018-3ju). */
export { EVENT_CONCURRENCY };
export type { PlayedRowFacts };

/** What Phase A hands Phase B for one algorithm. */
interface PerAlgorithmFold {
  readonly algorithm: AlgorithmModule<any>;
  readonly newPredictions: Map<string, Prediction>;
  readonly touchedMetrics: Record<string, Record<string, TeamMetric>>;
  /** Match Band per newly-folded match key. */
  readonly newBands: ReadonlyMap<string, MatchBand>;
  /**
   * This algorithm's END-OF-TICK state and level-2 accumulators, as the shared
   * `priceUpcomingRows` wants them (quick task 260923-3w6). Phase B prices every
   * still-upcoming match from this, which is why Phase A's D1 read covers every
   * team on the remaining schedule and not just the ones a match touched.
   *
   * Captured at the same instant as `touchedMetrics` and `touchedSigma`, after
   * every fold, so an upcoming match is priced from a state that has seen every
   * played match — the offline publisher's own rule.
   */
  readonly upcomingModel: UpcomingPricingModel;
  /**
   * Sigma Score per real touched team, read at end of tick, the same instant
   * as `touchedMetrics`, so Total and Sigma always pair. Empty (never
   * omitted) when `usesSigmaScore` is false.
   */
  readonly touchedSigma: ReadonlyMap<string, number>;
  /**
   * Sigma at end of tick for every non demo team this tick touched or the remaining
   * schedule names, and that holds a Sigma belief (`scoreFor`, so a team the
   * accumulator has never seen is absent). Read at the same instant as
   * `touchedSigma`. Phase B passes it to the event merge as `liveSigma`, which
   * writes it onto a row with no published Sigma. Empty when `usesSigmaScore` is
   * false.
   */
  readonly eventSigma: ReadonlyMap<string, number>;
  /**
   * The per-side `bonusFlags` this algorithm's Phase A RP fold ALREADY parsed
   * out of each newly-folded match's breakdown, by match key; a side whose
   * parse threw is `undefined`. A pure pass-through of a value the fold
   * computed anyway, so Phase B publishes the actual bonus flags without a
   * second breakdown parse against the tick's CPU budget. Empty for an
   * algorithm whose ranking points the layer does not price (OPR, and EPA,
   * whose own `update` parses inside its slot fold), in which case Phase B
   * falls back to parsing.
   */
  readonly observedBonusSides: ReadonlyMap<string, ParsedBonusSides>;
  /**
   * The as-of rows Phase A captured for this algorithm, in fold order (quick
   * task 261005-5g0). Present for SPR only (`capturesAsOf`); Phase B folds them
   * into the event's as-of objects after the artifact writes.
   */
  readonly asOf?: AsOfTickCapture;
}

/**
 * THE READ PATH IS STRUCTURAL, NOT SCHEMA-VALIDATING, since 260915-t7o's fix
 * F2. `artifactShapeCheck.ts` holds the whole argument for that trade; the two
 * facts that matter at this call site are (a) the object was already schema-
 * validated by whichever writer put it in R2, so a read-side parse was a
 * SECOND validation of the same bytes, and (b) `writeArtifactObject`'s own
 * `schema.parse` is retained, so nothing malformed can still reach R2.
 *
 * The "corrupt artifact -> `undefined` -> bootstrap merge" contract is
 * unchanged: both guards return `undefined` for an object their merge cannot
 * survive, and `JSON.parse` failures are caught here exactly as before. What a
 * guard can no longer catch — a bad ROW inside a well-shaped artifact — now
 * surfaces at the write instead, which is what
 * `writeArtifactWithBootstrapRetry` below exists to handle.
 */
async function readExistingEvent(
  env: Env,
  counter: SubrequestCounter,
  params: { page: "event"; eventKey: string; algorithmId: string; version: string }
): Promise<EventArtifact | undefined> {
  const text = await readArtifactObject(env, counter, artifactKey(params));
  if (text === undefined) return undefined;
  // It returned the fetched body's byte length alongside the artifact until quick
  // task 260923-3w6: the `live` block's size trim was priced off it, here rather
  // than in the merge, so the guard cost no second stringify. The block is gone
  // and nothing else ever read the number.
  try {
    return checkLiveEventArtifactShape(JSON.parse(text));
  } catch {
    return undefined; // unparseable JSON -- degrade to a fresh bootstrap rather than fail the event
  }
}

/**
 * The team-season half of the read path, back on the live path with the per-team
 * write (quick task 260923-3w6). Structural, not schema-validating, for exactly
 * the reasons `readExistingEvent` above states — and `checkTeamSeasonArtifactShape`
 * has been sitting in `artifactShapeCheck.ts` waiting for this caller to return.
 */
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
    return undefined; // unparseable JSON -- degrade to a fresh bootstrap rather than fail the event
  }
}

/** A `console.warn`ed error message is bounded here: a zod issue list over a large artifact is long, and a log line is not a debugger. Ids and counts carry the diagnosis; the message only points at it. */
const WRITE_RETRY_ERROR_MESSAGE_MAX = 300;

/**
 * `writeArtifactObject`, plus the degrade-to-bootstrap behaviour the read-side
 * schema parse used to provide (260915-t7o fix F2).
 *
 * WHY THIS IS NOT OPTIONAL. `EventArtifactSchema` has no `.catch`
 * anywhere in it. Before F2, a corrupt published artifact failed the READ
 * parse, the read helper returned `undefined`, and the tick published a
 * fresh bootstrap — self-healing on the next tick. After F2 a corruption the
 * structural guard does not see (a bad row inside a well-shaped artifact)
 * survives the read, rides the merge, and throws in `writeArtifactObject`,
 * where `runPhaseBAndReport`'s blanket catch swallows it. That event would then
 * stop publishing PERMANENTLY, every tick, with the same object read back each
 * time. Re-running the merge with no existing artifact restores the old
 * outcome at the new detection point.
 *
 * BOTH `"event"` AND `"team"` REACH HERE AGAIN (quick task 260923-3w6). Between
 * 260917-jr4 and that task only `"event"` did; the argument above is what made the
 * `"team"` branch worth keeping through the gap, and it is now load-bearing for
 * the same reason it was before — one corrupt published team artifact must not
 * stop that team publishing permanently.
 *
 * TWO FAILURES ARE DELIBERATELY NOT RETRIED:
 *   - one where the subrequest was already counted, i.e. the R2 `put` itself
 *     failed. A retry there would spend a SECOND subrequest for one artifact and
 *     break the per-tick accounting `scheduled.rp.test.ts` pins. Validation runs
 *     before `counter.spend`, so an unmoved count is an exact witness that the
 *     failure was pre-put.
 *   - `ArtifactSecretLeakError`. A bootstrap merge is not the remedy for a
 *     leaked secret, and re-serializing is not worth the chance of writing it.
 *
 * IT RETURNS THE OBJECT IT ACTUALLY WROTE (quick task 261024-jdz): the merged
 * candidate, or the bootstrap rebuild when the retry ran. The events list row is
 * derived from it, because a bootstrap rewrite carries only this tick's rows and
 * the list must match what the event page really carries. Callers that do not
 * need it ignore the result.
 *
 * The log line carries the artifact key, the algorithm id and a truncated
 * error message only — never an artifact body, a TBA value or an env value. That
 * is the rule every warn line in this file follows.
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
  // Outside the catch: a throw HERE is a genuine failure of the bootstrap
  // itself and belongs to the caller's blanket catch, not to a third attempt.
  const bootstrapped = rebuildAsBootstrap();
  await writeArtifactObject(env, counter, page, params, bootstrapped);
  return bootstrapped;
}

/**
 * THE LATE SCORE BREAKDOWN BACKFILL (quick task 261017-doy). Runs on every
 * poll that returned a full match list, BEFORE the fold and the schedule-only
 * pricing, so whatever those paths read back from R2 already carries the
 * filled rows and preserves them through their own merges.
 *
 * Per live algorithm: one event artifact read; a write only when a played row
 * at or before the fold cursor gained a ranking-point fact it was published
 * without; then one read and one write per team on a filled row. Nothing is
 * read when no folded match carries a breakdown, and nothing is normalized
 * except the rows with a gap. See `lateBreakdownBackfill.ts` for why the gap
 * exists and what is and is not written.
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
  /** The tick's team page lock (quick task 261019-oim): each team artifact's read, patch and write below runs one at a time per artifact key. */
  teamLock: KeyedLock
): Promise<void> {
  const eventKey = window.eventKey;
  const cutoff = foldedCutoffIndex(cursor, orderedMatchKeys);
  if (cutoff < 0) return;
  const foldedKeys = new Set(orderedMatchKeys.slice(0, cutoff + 1));

  // The prefilter: a folded match with no breakdown yet has nothing to give.
  let anyFoldedBreakdown = false;
  for (const raw of rawMatches) {
    if (foldedKeys.has(raw.key) && raw.score_breakdown != null) {
      anyFoldedBreakdown = true;
      break;
    }
  }
  if (!anyFoldedBreakdown) return;

  // Algorithm-independent, so computed once per match key across the tier.
  const factsCache = new Map<string, LateBreakdownFacts>();

  for (const [algorithmId, algorithm] of algorithmModules) {
    const eventParams = { page: "event" as const, eventKey, algorithmId, version: algorithm.version };
    const existing = await readExistingEvent(env, counter, eventParams);
    if (existing === undefined) continue;

    const gapKeys = existing.matches.filter((row) => foldedKeys.has(row.matchKey) && rowHasBreakdownGap(row)).map((row) => row.matchKey);
    if (gapKeys.length === 0) continue;

    // The artifact's own resolved event type: `-1` (the failed-detail
    // sentinel) when it carries none, which withholds the bonus flags and
    // nothing else, exactly as the fold's own row builder would.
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
      // One team page at a time per artifact key (quick task 261019-oim): another
      // event folding this team in the same tick reads and rewrites it too.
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

// ---------------------------------------------------------------------------
// Per-event processing
// ---------------------------------------------------------------------------

/**
 * The tick's locks (quick task 261018-3ju). Events run concurrently, but two
 * objects are read and rewritten by every event: each algorithm's league row in
 * `algorithm_state` (Phase A) and the as-of season object in R2. A section that
 * touches either runs inside its lock, one event at a time. Each team page
 * artifact is read, merged and rewritten by every event that touched the team,
 * so those sections run inside `team`, one at a time per artifact key (quick task
 * 261019-oim).
 *
 * NOTHING CAN DEADLOCK. No section takes a second lock, and the three team
 * sections (the Phase B team loop, the late breakdown backfill and schedule-only
 * pricing) all run outside `state`.
 *
 * THE FOLD LEASE (quick task 261019-oim) is the cross-invocation half of
 * `state`: every Phase A section, already inside `state`, first waits for the
 * `#fold` lease in D1 (see `withFoldLease`). The tick id, the real clock and the
 * deadline it waits on live here, and so does the once-per-tick fail-open flag.
 */
interface TickLocks {
  readonly state: SerialLock;
  readonly asOf: SerialLock;
  readonly team: KeyedLock;
  readonly tickId: string;
  readonly clock: () => number;
  readonly deadlineMs: number;
  /**
   * The instant after which `processEvent` takes no new fold claim (quick task
   * 261019-ooj): `deps.deadlineMs` when the caller set one (a webhook tick),
   * and `undefined` for a cron tick, which claims at any point in its run as it
   * always has. The fold lease wait above stops at `deadlineMs` either way.
   */
  readonly claimDeadlineMs: number | undefined;
  /** Set when a fold lease statement threw: the rest of the tick folds unguarded and warns no more. */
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

/**
 * `"advanced"` carried an `eventComplete: boolean` until quick task 260923-3w4 —
 * "this event just folded its last scheduled match" — which was one of the two
 * triggers for the global rebuild. The rebuild now runs on every tick that
 * touched a team, so that trigger is subsumed rather than dropped, and the field
 * had no other reader. It is not kept as an unread flag: an outcome field nothing
 * branches on is a claim the next reader has to disprove.
 */
type EventOutcome =
  | { readonly status: "advanced" }
  | { readonly status: "failed" }
  | { readonly status: "unchanged" }
  /** A 200 that moved no match past the cursor but left matches on the schedule: priced upcoming rows and the artifacts were written, nothing folded, no `algorithm_state` row was written and no claim was taken (quick task 260925-uy5). */
  | { readonly status: "priced" };

function touchedTeamsCompositeKey(algorithmId: string, season: number): string {
  return `${algorithmId}::${season}`;
}

/**
 * Overlap safety: an optimistic compare-and-swap on
 * `event_cursor.last_folded_match_key`, made before any state is read, so
 * two overlapping invocations can never fold the same matches. Only the
 * invocation whose `UPDATE ... WHERE last_folded_match_key IS <value read>`
 * matches a row proceeds.
 *
 * `IS`, not `=`, so a bound `NULL` (nothing folded yet) compares correctly.
 * A zero-row UPDATE is ambiguous (no row vs. lost race); the
 * `INSERT ... WHERE NOT EXISTS` fallback inserts only a genuinely absent row.
 *
 * Callers must write the cursor back if later work fails, or a rejected
 * Phase A write would desync the cursor from `algorithm_state`.
 *
 * NEITHER STATEMENT NAMES `roster_etag` (quick task 260925-uy5), so a fold can
 * never clobber what the roster pass wrote, and the INSERT leaves the column
 * NULL — an event whose first tick folds a match polls its roster
 * unconditionally on the next one.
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

// ---------------------------------------------------------------------------
// Probe windows (260920-lny): a zero-match event's `inferred: true` window
// proves matches exist before anything expensive runs. See
// `packages/harness/manifests.ts`'s `buildLiveWindowsManifest` header and
// `manifestSchemas.ts`'s doc comment on `inferred` for the two-sided
// contract this section implements the Worker's half of.
// ---------------------------------------------------------------------------

/**
 * The result of the two calls a probe (or a foldable event's own preflight)
 * always makes first: the cursor read, then the conditional TBA poll.
 *  - `"not-modified"`: TBA returned 304 — nothing changed since the cursor's etag.
 *  - `"ok"`: a 200, with the RAW (not yet `tbaMatchListSchema`-validated) match
 *    array. A probe reads only `.length` off it — see `runProbes` — so an
 *    idle probe never pays to parse a payload it is about to discard.
 *
 * There is no third `"deferred"` case any more: quick task 260923-3w4 deleted
 * the subrequest budget the two calls used to be gated behind.
 */
export type EventPreflightResult =
  | { readonly status: "not-modified"; readonly cursor: EventCursor }
  | { readonly status: "ok"; readonly cursor: EventCursor; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string };

/**
 * `processEvent`'s own first two calls, extracted so a probe can pay for them
 * ONCE and hand the result to `processEvent` as a preflight — a promoted
 * event is never polled twice. Two subrequests, same as before extraction.
 */
async function eventPreflight(env: Env, counter: SubrequestCounter, tbaCtx: TbaClientContext, eventKey: string): Promise<EventPreflightResult> {
  counter.spend(1);
  const cursor: EventCursor = (await readEventCursor(env.DB, eventKey)) ?? { eventKey, tbaEtag: null, lastFoldedMatchKey: null, lastPolledAt: null, lastAdvancedAt: null, rosterEtag: null };

  counter.spend(1);
  const poll = await pollEventMatches(tbaCtx, eventKey, cursor.tbaEtag ?? undefined);
  if (poll.status === "not-modified") return { status: "not-modified", cursor };
  return { status: "ok", cursor, etag: poll.etag, matches: poll.matches, ...(poll.lastModified !== undefined ? { lastModified: poll.lastModified } : {}) };
}

/** What `runProbes` hands back to `runTick`: promoted events (probe saw real matches — keyed by event key, ready to pass straight into `processEvent` as its preflight) plus the two tallies the tick's tail line reports. A throwing probe is confined to itself and counted in `eventsFailed`, never in `eventsProbed`. */
interface ProbePassResult {
  readonly promoted: ReadonlyMap<string, { readonly cursor: EventCursor; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string }>;
  readonly eventsProbed: number;
  readonly eventsFailed: number;
}

/**
 * Answers liveness for EVERY open `inferred: true` window, EVERY tick, spending
 * ONE cheap conditional TBA request per probe and nothing else — no
 * algorithms-manifest read, no `buildAlgorithmModules`, no D1 batch, no artifact
 * write. Called from `runTick` BEFORE all three of those, and THAT ORDERING IS
 * LOAD-BEARING: moving this pass below them would restore exactly the condition
 * `.planning/debug/resolved/worker-tick-exceeds-cpu-budget.md` cause B
 * describes, where a phantom `inferred: true` window kept the tick on the
 * full, expensive live path.
 *
 * NO PER-TICK CAP AND NO ROTATION SLOT since quick task 260923-3w4. Until then
 * this probed at most `MAX_PROBES_PER_TICK` (6) windows, the slice chosen by a
 * clock-derived offset (`floor(nowMs / 60_000)`), so an offseason weekend with
 * many concurrently-open windows could not spend the free plan's 50-subrequest
 * budget on discovery alone. At 10,000 per invocation the 40 real windows of
 * 2026-09-20's manifest cost 80 subrequests to probe in full, and probing all of
 * them every tick removes the up-to-`ceil(n/6)`-minute discovery lag a
 * just-started offseason event used to sit behind — the lag that missed Chezy
 * Champs 2026 is exactly what this whole pass exists to prevent, so buying the
 * rest of it for 80 subrequests is the point. The order stays sorted for
 * determinism; nothing is sliced off it, so `rotate` is not used here at all.
 *
 *  - A `"not-modified"` (304) preflight ends that probe: nothing changed.
 *  - An `"ok"` preflight whose raw match array is EMPTY ends that probe too,
 *    after writing the cursor's etag back if it changed — `.length` is read off
 *    the raw array; `tbaMatchListSchema` never runs here, so an idle probe
 *    parses nothing.
 *  - An `"ok"` preflight with a NON-empty array promotes: the window and its
 *    already-paid-for preflight are kept for `runTick` to feed straight into
 *    `processEvent`, so a promoted event issues exactly ONE TBA request this
 *    tick, never two.
 *  - A throw is confined to that probe alone, warned as a JSON line carrying
 *    only the event key and the error message (never a TBA key or a header —
 *    this file's standing log rule), and counted as failed rather than probed.
 */
async function runProbes(env: Env, counter: SubrequestCounter, tbaCtx: TbaClientContext, probeWindows: readonly LiveWindowEntry[], nowIso: string): Promise<ProbePassResult> {
  const ordered = sortEventKeys(probeWindows.map((w) => w.eventKey));

  const promoted = new Map<string, { cursor: EventCursor; etag: string | undefined; matches: readonly unknown[]; lastModified?: string }>();
  let eventsProbed = 0;
  let eventsFailed = 0;

  // Up to `EVENT_CONCURRENCY` probes in flight (quick task 261018-3ju), started
  // in sorted order. The try/catch stays INSIDE the per-event function, so a
  // throw is still confined to its own probe and the two counters keep their
  // meaning; `promoted` is keyed per event, so concurrent sets cannot collide.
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
      console.warn(JSON.stringify({ msg: "probe-failed", eventKey, error: err instanceof Error ? err.message : String(err) }));
    }
  });

  return { promoted, eventsProbed, eventsFailed };
}

/**
 * A POSTED BUT UNSCORED SCHEDULE, PRICED (quick task 260925-uy5). Reached when a
 * 200 moved no match past the cursor and the event still has upcoming matches —
 * the case that used to return `unchanged` and write nothing, leaving a promoted
 * event serving a stub with zero upcoming rows until its first score.
 *
 * It runs the fold path's own prefix and Phase B halves: `fetchEventTypeAndWeek`,
 * `resumeAlgorithmState`, `upcomingModelOf`, `priceUpcomingRows`,
 * `mergeEventArtifact` and `mergeTeamSeasonArtifact` — the SAME functions, so a
 * schedule-only row and the row the next fold (or the next republish) writes for
 * the same match agree by construction.
 *
 * WHAT IT DELIBERATELY DOES NOT DO:
 *  - NO `claimEventAdvance`. The claim is a compare-and-swap on the FOLD ANCHOR
 *    and nothing folds here, so there is no anchor to move and nothing for a
 *    second invocation to double-apply.
 *  - NO `writeScopedState`. Nothing advanced, so there is no changed row to
 *    write; writing one anyway would stamp a fresh `generation`/`computedAt`
 *    onto state that did not move.
 *  Two overlapping invocations both running this are therefore idempotent up to
 *  the artifact stamp, which is why this path needs no claim rather than wanting
 *  one it cannot have.
 *  - NO `touchedTeamsByAlgorithm` feed. No metric moved, so `teams/{year}` must
 *    not be rewritten from here.
 *
 * ACCEPTED CONSEQUENCE, STATED UP FRONT: the team-artifact write puts every
 * scheduled team through `touchedEventTeamMetrics`, which drops `percentile` from
 * `seasonStats.metrics`. That is the accepted
 * `.planning/todos/completed/live-merges-drop-percentiles.md` limitation (closed
 * 2026-09-27, quick task 260927-uen); this path makes it bite when the schedule
 * is POSTED rather than at the team's first folded match. The tier box still
 * resolves from `tierCuts`, on the team page header too, and there is
 * deliberately no second metrics path invented to avoid it.
 *
 * THROWS on any failure, the pricing throw included, so the caller leaves the
 * event's `tba_etag` unwritten and the next tick re-polls and retries.
 */
async function runScheduleOnlyPricing(
  env: Env,
  counter: SubrequestCounter,
  tbaCtx: TbaClientContext,
  algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>,
  window: LiveWindowEntry,
  stillUpcoming: readonly ScheduledMatchFacts[],
  stamp: Stamp,
  /** The tick's team page lock (quick task 261019-oim): each team artifact's read, merge and write below runs one at a time per artifact key. */
  teamLock: KeyedLock,
  /** The tick's events list feed (quick task 261024-jdz): declared in `runTick`, filled here with this event's counts after its artifact write. */
  eventsListFeed: EventsListFeed
): Promise<void> {
  const eventKey = window.eventKey;
  // Every team on the posted schedule — the event artifact's roster for this
  // path, and (demo keys stripped) the set of team artifacts it writes.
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

    // `sortTime` is an INPUT to pricing: the value already published for the
    // match, or no key at all — never re-derived from TBA's `time` (260915-isq).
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
      // The fold path's handler, verbatim: ids, a count and a truncated message
      // only, then RETHROWN. Never `upcoming: []` (that tells the event page the
      // schedule is over) and never an unpriced schedule-only row (the shape
      // 260923-3w6 exists to retire).
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        JSON.stringify({
          msg: "upcoming-pricing-failed",
          eventKey,
          algorithmId,
          upcoming: upcoming.length,
          error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX),
        })
      );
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
    // THE EVENTS LIST FEED (quick task 261024-jdz). This is the path that turns a
    // promoted event's 0/0 row into 0/N the tick its schedule is posted. Counts
    // come from the object just written, never from raw TBA JSON.
    const scheduleCounts = eventsListCountsOf(writtenEvent);
    if (scheduleCounts !== undefined) {
      recordEventsListCounts(eventsListFeed, touchedTeamsCompositeKey(algorithmId, window.season), algorithmId, window.season, eventKey, scheduleCounts);
    }

    for (const teamKey of realScheduledTeams) {
      const teamParams = { page: "team" as const, teamKey, year: window.season, algorithmId, version: algorithm.version };
      // One team page at a time per artifact key (quick task 261019-oim): another
      // event in the same tick can read, merge and rewrite this team's page too.
      await teamLock.run(artifactKey(teamParams), async () => {
        const existingTeam = await readExistingTeam(env, counter, teamParams);
        // With `matches: []` this merge appends no metric-history row, increments
        // no record, and creates the event's entry from `upcomingRows` alone —
        // which is the behaviour this path needs. Its `matches.every(...)`
        // resolution of `metricsBasis` to `"last-official-match"` on an empty match
        // list is HONEST here (nothing this tick changed the metrics) and is
        // deliberately not "fixed".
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
          // The SAME records the event artifact's `upcoming` came from, filtered to
          // this team's own matches — one pricing call feeds both pages.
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

/**
 * What the algorithms-manifest read, the module build and the tick-meta read
 * produce, loaded AT MOST ONCE per tick and shared by the roster pass and the
 * fold loop (quick task 260925-uy5). `runTick` owns the memo; this is only its
 * shape, named so `runRosterPass` can be handed an accessor rather than the
 * whole of `runTick`'s scope.
 */
export interface TickAlgorithmContext {
  readonly manifest: AlgorithmsManifest;
  readonly modules: ReadonlyMap<string, AlgorithmModule<any>>;
  readonly meta: TickMeta;
  readonly baselineGenerationByAlgorithm: ReadonlyMap<string, string | undefined>;
  /** `undefined` on the healthy path; otherwise folding AND every live write is suspended until the offline seed lands. */
  readonly mismatch: StateGenerationMismatch | undefined;
  /** The season D1's state belongs to. An event of any other season is refused, see `runTickCore`. */
  readonly stateSeason: number;
}

/** The two roster-pass figures `TickResult` reports, as zeros — the early returns the pass is deliberately unreachable from. */
const NO_ROSTER_PASS = { rostersPolled: 0, rosterTeamsAppended: 0 } as const;

interface RosterPassResult {
  readonly rostersPolled: number;
  readonly rosterTeamsAppended: number;
}

/**
 * THE ROSTER PASS (quick task 260925-uy5). ONE conditional
 * `GET /event/{key}/teams/simple` per OPEN LIVE WINDOW per tick — probe
 * (`inferred: true`) and measured (`inferred: false`) alike — appending the teams
 * TBA says are registered at an event to each algorithm's event artifact, with
 * their real numbers and names.
 *
 * WHY IT EXISTS. Until this pass, the tick never fetched an event's team
 * registration at all: a promoted event's roster only appeared as matches folded,
 * so an event whose schedule was posted but unscored served a stub with zero
 * teams. `event_cursor.roster_etag` is what keeps the cost of asking at nearly
 * nothing — an unchanged roster is a 304, which buys no body, no parse, no state
 * read and no R2 put.
 *
 * ORDERED BEFORE THE MATCH PREFLIGHT, deliberately: a schedule-only write later
 * in the same tick then sees the roster rows already merged, and the artifact
 * never loses rows between the two writes.
 *
 * NOT IN SCOPE, named so it is not mistaken for an oversight: upgrading an
 * EXISTING `teams` row whose `nickname` is `""` / `teamNumber` is `0` (the shape a
 * fold appends for a team it has no registration for). Roster-first ordering makes
 * that rare and a republish heals it; this path APPENDS MISSING TEAMS ONLY.
 *
 * A per-window throw is confined to that window, warned as `roster-failed` with
 * the event key and message only, and does NOT touch `eventsProbed`/`eventsFailed`
 * — a roster poll is not a probe.
 */
async function runRosterPass(
  env: Env,
  counter: SubrequestCounter,
  tbaCtx: TbaClientContext,
  windows: readonly LiveWindowEntry[],
  nowIso: string,
  stamp: Stamp,
  algorithmContext: () => Promise<TickAlgorithmContext>,
  /** Every open window's cursor row, read ONCE at the top of the tick by `readOpenWindowCursors` (it also carries each event's live ingest state row). */
  cursors: ReadonlyMap<string, EventCursor>
): Promise<RosterPassResult> {
  const eventKeys = sortEventKeys(windows.map((w) => w.eventKey));
  const seasonByEventKey = new Map(windows.map((w) => [w.eventKey, w.season]));

  // The cursors arrive from the caller since quick task 261004-uyc: the tick
  // reads them ONCE for the roster pass and the live event pass together, in the
  // same one subrequest the roster pass used to spend here. `eventPreflight` still
  // reads its own cursor afterwards and this one is deliberately NOT threaded into
  // it — that would change the per-event counter accounting `scheduled.rp.test.ts`
  // pins.
  let rostersPolled = 0;
  let rosterTeamsAppended = 0;
  // Set by the first event to see a state-generation mismatch (quick task
  // 261018-3ju). The sequential walk used to `return` from inside the loop at
  // that point, so no later event was polled; with up to `EVENT_CONCURRENCY`
  // events in flight, this flag stops any event that has not STARTED yet from
  // polling, and an event already in flight that reaches `algorithmContext()`
  // sees the same memoized mismatch and writes nothing either.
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
      // A 304 is the common case and costs nothing further — no parse, no state
      // read, no put, not even an etag write.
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
        // WRITE NOTHING AT ALL — not even the etag. A generation mismatch
        // suspends every live write, and consuming the etag while skipping the
        // write would strand the roster until TBA's own etag changed.
        // ONE warn line per tick, as the sequential walk's early return gave:
        // only the first in-flight event to see the mismatch logs it.
        if (!suspended) console.warn(JSON.stringify({ msg: "roster-suspended", reason: "state-generation-mismatch", eventKey }));
        suspended = true;
        return;
      }
      // A new team's row would carry ratings read from another season's state.
      // Nothing is written, the etag included, so the roster lands on the first
      // tick after the seed for this season does.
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
        // NO missing teams for this algorithm: no state read and no R2 put. The
        // etag write below is then the whole cost of having asked.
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
          // LOAD-BEARING: `upcoming` is an OVERRIDE key on this merge, so passing
          // `[]` would wipe the priced schedule this same tick is about to write
          // (or already wrote).
          upcoming: existingEvent?.upcoming ?? [],
          newBands: new Map<string, MatchBand>(),
          touchedTeams: [],
          touchedMetrics,
          playedRowFacts: new Map<string, PlayedRowFacts>(),
          rosterRows,
          // A registered team with a Sigma belief in the state this pass read gets it on
          // its appended row, like a team a match touched.
          liveSigma: sigma?.scoreFor(missingTeams.filter((teamKey) => !isDemoTeamKey(teamKey))),
          stamp,
        };
        const mergedEvent = mergeEventArtifact(eventMergeParams);
        await writeArtifactWithBootstrapRetry(env, counter, "event", eventParams, mergedEvent, algorithmId, () =>
          mergeEventArtifact({ ...eventMergeParams, existing: undefined })
        );
        rosterTeamsAppended += missingTeams.length;
        // No team-artifact write on this path, and no `touchedTeamsByAlgorithm`
        // feed: a registration is not a played match and moves no metric.
      }

      // LAST, and only after every algorithm's write succeeded — the same
      // placement, for the same reason, as the schedule-only path's poll etag: a
      // throw above leaves the etag unwritten, so the next tick re-polls, gets a
      // 200 and retries.
      if (etagChanged) {
        counter.spend(1);
        await writeEventRosterEtag(env.DB, eventKey, poll.etag ?? null, nowIso);
      }
    } catch (err) {
      console.warn(JSON.stringify({ msg: "roster-failed", eventKey, error: err instanceof Error ? err.message : String(err) }));
    }
  });

  return { rostersPolled, rosterTeamsAppended };
}

/**
 * Runs one event's Phase A section under the D1 fold lease (quick task
 * 261019-oim), and is called INSIDE `locks.state`, so within one invocation the
 * sections are already one at a time and only another invocation can hold the
 * lease. It WAITS for the lease (each attempt one subrequest) until
 * `locks.deadlineMs`, then runs the section, and releases the lease (one more
 * subrequest) in a `finally`, whether the section returned or threw.
 *
 * Still held at the deadline: throws `FoldLeaseTimeoutError`, which the caller's
 * Phase A catch turns into a reverted claim and a `failed` event that the next
 * tick folds. A lease statement that THROWS (a missing table, a D1 outage) fails
 * open, as the event lease does: one `fold-lease-unavailable` line for the
 * tick, and this and every later section run unguarded.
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
  /** The tick's events list feed (quick task 261024-jdz), threaded as `touchedTeamsByAlgorithm` is: filled by the fold and schedule-only paths below, consumed by `runEventsListRebuild`. */
  eventsListFeed: EventsListFeed,
  /**
   * The district pass's collector (10-05), threaded exactly as
   * `touchedTeamsByAlgorithm` is — declared in `runTick`, passed in, filled by
   * this callee. Keyed by event key. Only an event whose window carries a
   * `districtKey` ever writes to it.
   */
  matchDerivedState: Map<string, MatchDerivedEventState>,
  /** The tick's ingest log buffer (quick task 261004-uyc). */
  live: LiveTickContext,
  /** The tick's locks (quick tasks 261018-3ju and 261019-oim): the sections that read and rewrite an object several events share run inside them, plus the fold lease's tick id, clock and deadline. */
  locks: TickLocks,
  /**
   * A probe's already-paid-for `eventPreflight` result (`runProbes`), for a
   * PROMOTED event only. When supplied, `processEvent` counts NO subrequest for
   * the cursor read or the poll and makes NO second TBA request for either —
   * the probe already paid for both. `undefined` for the ordinary (foldable,
   * `inferred: false`) path, which still runs its own preflight exactly as
   * before this parameter existed.
   */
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

    // THE DISTRICT STATE OBSERVATION (10-05), derived from the match list this
    // tick already paid for and placed HERE — above the `newlyFolded.length
    // === 0` return below — on purpose: a category can finish without moving a
    // single match past the cursor. Alliances are selected and nobody's point
    // total changes; a derivation below that return would miss exactly the
    // observation the ledger needs to turn a cell grey.
    //
    // Gated on the window carrying a `districtKey`, which is what keeps every
    // non-district event's behaviour byte-identical and keeps the derivation
    // off the hot path for the overwhelming majority of events.
    if (typeof window.districtKey === "string" && window.districtKey.length > 0) {
      matchDerivedState.set(eventKey, deriveMatchDerivedEventState(rawMatches));
    }
    // THE PHASE FACTS (quick task 261004-uyc), for EVERY event, so a non-district
    // event gets a phase too. `runLiveEventPass` reads them after the loop.
    live.phaseFacts.set(eventKey, deriveLivePhaseFacts(rawMatches));
    // The live-windows manifest has no real start_date; this approximation
    // feeds only normalizeMatch's rarely used sortTime fallback.
    const approxStartDateIso = new Date(window.startMs).toISOString();
    // ONE pass that orders the event, resolves the cursor anchor once, and runs
    // the full `normalizeMatch` only on the matches past it (260921-vzf). The
    // cursor an offline seed writes (`event_cursor.last_folded_match_key`) is
    // only meaningful if both sides agree on order — `compareCorpusMatchOrder`,
    // which `splitEventMatches` imports, is the Worker's half of that shared
    // contract with the publisher's own `selectMatchesChronological` (quick
    // task 260920-q75). Output-identical to normalizing everything; see
    // `matchSplit.ts`'s header for what that guarantees and
    // `test/matchSplit.test.ts` for the proof.
    const { orderedMatchKeys, newlyFolded, stillUpcoming } = splitEventMatches(rawMatches, approxStartDateIso, cursor);
    live.ingest.endpointChanged(eventKey, "matches", { lastModified: matchesLastModified, detail: { played: rawMatches.length - stillUpcoming.length, scheduled: stillUpcoming.length } });

    // THE LATE SCORE BREAKDOWN BACKFILL (quick task 261017-doy), on every full
    // match list and before either path below reads the artifacts back. A
    // failure here costs the backfill alone: the fold and the pricing run
    // regardless, and the next 200 retries it.
    try {
      await runLateBreakdownBackfill(env, counter, algorithmModules, window, rawMatches, orderedMatchKeys, cursor, approxStartDateIso, stamp, live, locks.team);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(JSON.stringify({ msg: "late-breakdown-backfill-failed", eventKey, error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) }));
      live.ingest.failure(eventKey, "breakdown-backfill", error);
    }

    // Unconditional since quick task 260923-3w4: this etag write used to sit
    // behind a `tryConsume` so it could never be the call that squeezed out an
    // event's real work. Skipping it costs a full payload on the next poll.
    const writePollEtag = async (): Promise<void> => {
      if (pollEtag !== undefined && pollEtag !== cursor.tbaEtag) {
        counter.spend(1);
        await writeEventCursor(env.DB, { ...cursor, tbaEtag: pollEtag, lastPolledAt: nowIso });
      }
    };

    if (newlyFolded.length === 0) {
      // Nothing folded AND nothing scheduled: there is genuinely nothing to
      // publish, which is the pre-260925-uy5 behaviour for every empty fold.
      if (stillUpcoming.length === 0) {
        await writePollEtag();
        return { status: "unchanged" };
      }

      // A POSTED, UNSCORED SCHEDULE (quick task 260925-uy5) — priced and
      // published rather than dropped.
      await runScheduleOnlyPricing(env, counter, tbaCtx, algorithmModules, window, stillUpcoming, stamp, locks.team, eventsListFeed);
      live.ingest.eventPublished(eventKey);
      // AFTER the writes, and that ORDER IS THE POINT, not an accident: writing
      // the etag first and then throwing would leave TBA answering 304 for a
      // schedule that was never priced, and nothing would retry until TBA's own
      // etag changed. On a throw the etag is not written, so the next tick
      // re-polls, gets a 200, and retries.
      await writePollEtag();
      return { status: "priced" };
    }

    const touchedTeams = [...new Set(newlyFolded.flatMap((m) => [...m.redTeams, ...m.blueTeams]))].sort();
    // Demo keys never seed a level-1 `team` row or a team artifact;
    // `touchedTeams` stays raw for the event artifact's standings and for the
    // state READ (see the selection below).
    const realTouchedTeams = touchedTeams.filter((teamKey) => !isDemoTeamKey(teamKey));
    // EVERY TEAM ON THE REMAINING SCHEDULE, whether or not it played this tick
    // (quick task 260923-3w6). Phase B prices the upcoming matches, and the
    // offline rule it must reproduce gives an alliance NO band and the match NO
    // ranking points when any roster team has no Sigma belief. Reading only the
    // touched teams would therefore make a scheduled match price differently
    // live and offline — silently, with a well-formed row either way.
    const scheduledTeams = [...new Set(stillUpcoming.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
    const alliancePicks = await fetchAlliancePicks(tbaCtx, counter, eventKey, [...newlyFolded, ...stillUpcoming]);
    // A pick moves a team by where the other picked teams stand, so all of them are read.
    const stateReadTeamKeys = stateScopeKeys([...touchedTeams, ...scheduledTeams, ...(alliancePicks?.flat() ?? [])]);
    const lastFoldedMatchKey = newlyFolded[newlyFolded.length - 1]!.matchKey;

    // Claim before any state is read; a lost claim means another invocation
    // is advancing this event and its work supersedes ours.
    //
    // NOTHING IS ESTIMATED FIRST any more (quick task 260923-3w4). The event's
    // whole remaining subrequest cost used to be estimated here (`2 + 4A`) and
    // the event deferred WHOLE if it did not fit, so that state never advanced
    // into a Phase B the budget could not finish. Workers Paid's 10,000
    // subrequests per invocation make that arithmetic unreachable; the Phase
    // A-before-Phase B ordering and the claim revert below are what still keep a
    // partial event from desyncing the cursor.
    //
    // THE DEADLINE STOPS THE CLAIM TOO (quick task 261019-ooj). A tick whose
    // caller set a deadline takes no new claim at or past it: a webhook tick
    // runs inside `waitUntil`, which Cloudflare cancels 30 s after the response,
    // and a claim cancelled before its state write would leave the match out of
    // live state. Returning here writes no poll etag (only the other branches
    // write it), so the next cron poll re-reads the same list and folds these
    // matches. A cron tick has no claim deadline (`claimDeadlineMs` undefined):
    // a slow cron tick still claims late, as it did before, rather than leaving
    // events at the back of a busy queue for a later tick that may be as slow.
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
      // The event detail supplies `event_type` (the RP eligibility gate) and
      // `week`, which the live-windows manifest lacks. Extracted whole by quick
      // task 260925-uy5 so the schedule-only path resolves them by the same
      // rule; its `-1`/`null` degrade behaviour is unchanged.
      const { eventType, fetchedEventType, week } = await fetchEventTypeAndWeek(tbaCtx, counter, eventKey);

      const newlyFoldedResults = newlyFolded.map((m) => toMatchResult(m, eventType, week, alliancePicks));
      // Each match's own sort_time as the tick normalized it: the `t` of its as-of row.
      const sortTimeByMatchKey = new Map(newlyFolded.map((m) => [m.matchKey, m.sortTime]));

      // Phase A: every algorithm reads, folds and writes state; all must
      // succeed before any artifact write.
      const perAlgorithm = new Map<string, PerAlgorithmFold>();

      // ONE EVENT AT A TIME THROUGH THE STATE READ, FOLD AND WRITE (quick task
      // 261018-3ju). Events now run concurrently, but every fold reads and writes
      // each algorithm's single league row, so two events folding at once would
      // both start from the same league row and the later write would drop the
      // earlier event's contribution. The tick's state lock keeps this section
      // sequential across events, exactly as the one-at-a-time walk was; the TBA
      // requests before it and the artifact writes after it still overlap.
      //
      // AND ONE INVOCATION AT A TIME (quick task 261019-oim): `withFoldLease`
      // first waits for the D1 fold lease, so a second invocation folding a
      // different event waits here too instead of erasing this one's league row.
      await locks.state.run(() => withFoldLease(env, counter, locks, eventKey, async () => {
        for (const [algorithmId, algorithm] of algorithmModules) {
          // The READ names every raw key plus the demo pseudo-team key
          // (`stateScopeKeys`), so a demo match resumes what the offline
          // publisher seeded: the pseudo-team row SPR and OPR predict a demo robot
          // from, and the passenger-only row its level-2 beliefs ride in. Reading
          // only `realTouchedTeams` restarted both from the prior on every tick
          // (quick task 260918-wfc). Since 260923-3w6 the key list also covers the
          // remaining schedule (`stateReadTeamKeys`), so Phase B can price it.
          //
          // Every accumulator below is resumed by `resumeAlgorithmState`, which
          // holds this prefix's calls and their order (quick task 260925-uy5).
          // Cold start still gets real keys only, so no demo key seeds a level-1
          // `team` row.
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
          // One alliance's win-odds variance, one accessor for every played
          // row. `rpFieldsFor` reads it; `displayBandFor` derives the published
          // band from it.
          const winOddsVarianceFor = (roster: readonly string[]): number | undefined =>
            sigma === undefined ? undefined : sigma.bandVarianceFor(roster);
          // The published Match Band, through the same helper the offline
          // `SigmaScoutLayer` uses. OPR and EPA publish no Match Band.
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

          // Every team whose state this tick READ (`stateReadTeamKeys` covers the
          // touched and scheduled teams); read by the partial-roster gate below.
          // Loaded, not known: a loaded team with no RP belief is a debut team,
          // which the RP cold-team prior prices from the season's population
          // exactly as the offline layer does (quick task 260928-spa).
          const rpLoadedTeams = new Set([...touchedTeams, ...scheduledTeams]);

          // One accessor for this tick's played-row RP. Mirrors
          // `SigmaScoutLayer.#rpFieldsFor`; change them together. Empty for EPA,
          // whose own prediction already carries its RP odds (kept by the spread
          // below, exactly as `foldPlayed` keeps them offline). An UPCOMING
          // match's RP comes from `priceUpcomingRows` instead, which mirrors the
          // same layer method — see `upcomingPricing.ts`.
          const rpFieldsFor = (
            view: { redTeams: readonly string[]; blueTeams: readonly string[]; eventType: number; matchKey: string; compLevel: MatchResult["compLevel"] },
            prediction: Prediction,
            redBandVariance: number | undefined,
            blueBandVariance: number | undefined
          ): Partial<Prediction> => {
            if (rp === undefined || rpRuleModule === undefined || rpMeanShift === undefined) return {};
            if (!isRpEligibleEventType(view.eventType)) return {};
            if (redBandVariance === undefined || blueBandVariance === undefined) return {};
            // Partial-roster gate: the Worker loads state only for teams touched
            // this tick, and `momentsFor` would price an unloaded team as if it
            // had no history. Every played roster team is touched, so it guards
            // played rows as defence in depth: an absent pmf, never a wrong one.
            for (const teamKey of [...view.redTeams, ...view.blueTeams]) {
              if (!rpLoadedTeams.has(teamKey)) return {};
            }

            const pmf = analyticRpPmf({
              // The mean shift applies per alliance, only to a fully-warm roster.
              red: rpMeanShift.apply(rp.momentsFor(view.redTeams, prediction.redScore, redBandVariance), rosterIsFullyWarm(rp, view.redTeams)),
              blue: rpMeanShift.apply(rp.momentsFor(view.blueTeams, prediction.blueScore, blueBandVariance), rosterIsFullyWarm(rp, view.blueTeams)),
              ruleModule: rpRuleModule,
              eventType: view.eventType,
              compLevel: view.compLevel,
              pRedWin: prediction.pRedWin,
            });

            // The five decomposition fields; winRp/tieRp come from the season's
            // rule module, never hardcoded, and an absent decomposition stays absent.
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

          /**
           * The per-side `bonusFlags` `foldObservedRp` below already parsed, by
           * match key — a pure pass-through to Phase B's `playedRowFactsFor`, so
           * publishing the actual bonus flags costs no second breakdown parse
           * against the tick's CPU budget. Nothing about the fold changes.
           */
          const observedBonusSides = new Map<string, ParsedBonusSides>();

          /** Folds one played match's OBSERVED threshold variables — the exact mirror of `SigmaScoutLayer.#foldObservedThresholds`, including its degrade-to-a-counted-skip try/catch. */
          const foldObservedRp = (result: MatchResult, folds: boolean): void => {
            if (rp === undefined || rpRuleModule === undefined) return;
            if (!isRpEligibleEventType(result.eventType)) return;
            if (!result.hasScoreBreakdown || result.scoreBreakdownRaw === null) return;
            let redBonusFlags: Readonly<Record<string, boolean>> | undefined;
            let blueBonusFlags: Readonly<Record<string, boolean>> | undefined;
            for (const side of ["red", "blue"] as const) {
              try {
                const parsed = rpRuleModule.parse(JSON.parse(result.scoreBreakdownRaw), side, result.eventType);
                // Captured BEFORE the fold, so a throwing fold cannot lose flags
                // the offline publisher would still have published.
                if (side === "red") redBonusFlags = parsed.bonusFlags;
                else blueBonusFlags = parsed.bonusFlags;
                // The flags above are an OBSERVATION and publish either way; only
                // the belief fold is withheld from a match that does not fold.
                if (folds) rp.fold(side === "red" ? result.redTeams : result.blueTeams, parsed.thresholdVariables);
              } catch {
                // A breakdown this season's module cannot parse contributes
                // nothing rather than failing the tick.
              }
            }
            observedBonusSides.set(result.matchKey, { red: redBonusFlags, blue: blueBonusFlags });
          };

          const newBands = new Map<string, { red?: number; blue?: number }>();
          const newPredictions = new Map<string, Prediction>();
          // The as-of capture (quick task 261005-5g0): reads only, around each match's fold steps below.
          const asOf = capturesAsOf(algorithm) ? new AsOfTickCapture(asOfVarsOf(rpRuleModule)) : undefined;
          const asOfView = (): AsOfModelView => ({ state, sigma, rp, meanShift: rpMeanShift });
          for (const result of newlyFoldedResults) {
            const asOfBefore = asOf?.before(result, asOfView());
            const prediction = algorithm.predict(state, toLeakProofUpcoming(result));
            // Predict-before-update: read the win odds before folding this match,
            // whose own result is not an admissible input to its band.
            const redWinOddsVariance = winOddsVarianceFor(result.redTeams);
            const blueWinOddsVariance = winOddsVarianceFor(result.blueTeams);
            newBands.set(result.matchKey, displayBandFor(result, redWinOddsVariance, blueWinOddsVariance));
            // RP from the pre-fold accumulator. The enriched prediction goes into
            // `newPredictions`, never a parallel map, so every row builder sees it.
            newPredictions.set(result.matchKey, {
              ...prediction,
              ...rpFieldsFor(result, prediction, redWinOddsVariance, blueWinOddsVariance),
            });
            // A preseason Week 0 match is PRICED above and never FOLDED
            // (`foldsIntoRatings`), the same rule `SigmaScoutLayer.foldPlayed`
            // applies offline. `update` and `foldMatch` gate themselves; the mean
            // shift, the threshold fold and the talent have no gate of their own.
            const folds = foldsIntoRatings(result.eventType);
            state = algorithm.update(state, result);
            sigma?.foldMatch(result, prediction);
            // After the RP read and before the threshold fold, so the residual is
            // taken against the mean the match was priced from.
            if (folds && rp !== undefined) rpMeanShift?.observeMatch(rp, result);
            foldObservedRp(result, folds);
            // Talent from the post-update state, as `SigmaScoutLayer.foldPlayed`
            // does: applying it before the fold would let a match inform its own prior.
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
          // Same instant as `touchedMetrics`, read-only, zero subrequests; scoped
          // to `realTouchedTeams` like its only consumer, the team artifact loop.
          const touchedSigma = new Map<string, number>();
          if (sigma !== undefined) {
            for (const teamKey of realTouchedTeams) touchedSigma.set(teamKey, sigma.sigmaFor(teamKey));
          }
          // The event row's live Sigma: `scoreFor`, never `sigmaFor`, so a scheduled
          // team the accumulator has never seen gets no Sigma rather than the prior's.
          const eventSigma: ReadonlyMap<string, number> =
            sigma !== undefined
              ? sigma.scoreFor([...new Set([...touchedTeams, ...scheduledTeams])].filter((teamKey) => !isDemoTeamKey(teamKey)))
              : new Map<string, number>();

          // What Phase B prices the remaining schedule from (quick task
          // 260923-3w6), captured at end of fold so an upcoming match is priced
          // from a state that has seen every played match. `upcomingModelOf` holds
          // the `scoreByTeam()`-not-`bandVarianceFor` rule.
          const upcomingModel = upcomingModelOf(algorithm, state, sigma, rpRuleModule, rp, rpMeanShift);

          // Passengers ride back into the rows after `serializeState`, so no
          // algorithm serializer knows they exist, at zero added subrequests.
          let candidateRows = serializeState(algorithmId, algorithm.version, state, stamp);
          if (rp !== undefined) candidateRows = withRpBeliefs(candidateRows, rp.beliefsByTeam());
          // The mean shift rides on the LEAGUE row.
          if (rpMeanShift !== undefined) candidateRows = withRpMeanShift(candidateRows, rpMeanShift.toState());
          // So does the RP population summary (shape 17), which `foldObservedRp`
          // has grown with every alliance this tick folded.
          const rpPopulation = rp?.populationState();
          if (rpPopulation !== undefined) candidateRows = withRpPopulation(candidateRows, rpPopulation);
          if (sigma !== undefined) {
            candidateRows = withSigmaPopulation(withSigmaBeliefs(candidateRows, sigma.beliefsByTeam()), sigma.population());
          }
          // WRITE ONLY THE TEAMS THIS TICK ACTUALLY ADVANCED (quick task
          // 260923-3w6). Phase A's read now covers every team on the remaining
          // SCHEDULE so Phase B can price it, which means `serializeState` emits a
          // row for each of them. None of those extra rows moved: `update()`, the
          // Sigma fold, the talent observation and the RP fold all touch only the
          // rosters of the matches just folded.
          //
          // They are not BYTE-identical to what D1 holds, though, and that is the
          // trap this filter exists for. The publisher's passenger chain attaches
          // Sigma beliefs BEFORE RP beliefs (`seedStateRows`) and the tick's
          // attaches RP first, so the two produce the same `stateJson` object with
          // a different KEY ORDER. Without this filter `selectChangedRows` would
          // read every roster team as changed and rewrite it on every tick,
          // stamping a fresh `generation`/`computedAt` onto state that never
          // advanced. The league row (and OPR's event row) are not filtered: those
          // DO move on every fold.
          const advancedTeamKeys = new Set(stateScopeKeys(touchedTeams));
          candidateRows = candidateRows.filter((row) => row.scopeKind !== "team" || advancedTeamKeys.has(row.scopeKey));
          const changedRows = selectChangedRows(rows, candidateRows);

          counter.spend(1);
          await writeScopedState(env.DB, changedRows); // may throw -- caught below, reverts the claim and aborts the WHOLE event (zero artifact puts)

          perAlgorithm.set(algorithmId, { algorithm, newPredictions, touchedMetrics, newBands, touchedSigma, eventSigma, observedBonusSides, upcomingModel, ...(asOf !== undefined ? { asOf } : {}) });
        }
      }));

      live.ingest.matchesFolded(eventKey, matchArrivalFacts(rawMatchesUnknown, new Set(newlyFolded.map((m) => m.matchKey))));
      return await runPhaseBAndReport(env, counter, window, eventKey, eventType, fetchedEventType, rawMatches, newlyFolded, newlyFoldedResults, stillUpcoming, touchedTeams, realTouchedTeams, perAlgorithm, touchedTeamsByAlgorithm, eventsListFeed, stamp, live, locks, alliancePicks);
    } catch (phaseAError) {
      // Revert the claim: state did not advance, so a later tick must be free
      // to fold these matches again. Unconditional since quick task 260923-3w4 —
      // it used to sit behind `tryConsume`, which meant a budget-exhausted tick
      // could leave the cursor claiming matches no state ever saw.
      counter.spend(1);
      await writeEventCursor(env.DB, cursor);
      throw phaseAError; // re-thrown -- caught by the outer try/catch below, event recorded "failed"
    }
  } catch (err) {
    // Otherwise a per-event failure is invisible (the tick still logs
    // `"ok":true`). Logs only the event key and error message, never the TBA
    // key or a response header/body.
    console.error(JSON.stringify({ msg: "event-failed", eventKey, error: err instanceof Error ? err.message : String(err) }));
    live.ingest.failure(eventKey, "event", err);
    return { status: "failed" };
  }
}

/** Phase B: best-effort artifact writes, kept out of Phase A's claim-reverting try/catch. A Phase B failure leaves the event "advanced" (state did advance); a skipped artifact stays stale until the team's next match at this event.
 *
 * `touchedTeams` (raw) feeds only the event standings; `realTouchedTeams`
 * scopes the event artifact's ephemeral `live` block rows (260918-16t). It
 * scoped the deleted metric sidecar's rows before that, and the
 * `team/{teamKey}/{year}` writes this tick no longer makes at all before that.
 *
 * `eventType` is passed explicitly (`newlyFoldedResults` can be empty) and
 * gates only the `touchedTeamsByAlgorithm` feed into `teams/{year}`. Event
 * and team artifact writes stay unconditional: an offseason event is fully
 * visible on its pages and only stops moving the season leaderboard. `-1`
 * counts as official. `fetchedEventType` is the value the event artifact
 * publishes, `undefined` when the detail fetch failed. */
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
  /** Schedule fields only, narrowed since 260921-vzf: the tick no longer normalizes an upcoming match, and this type is how the COMPILER proves nothing downstream reads a field it stopped producing. */
  stillUpcoming: readonly ScheduledMatchFacts[],
  touchedTeams: readonly string[],
  realTouchedTeams: readonly string[],
  perAlgorithm: ReadonlyMap<string, PerAlgorithmFold>,
  touchedTeamsByAlgorithm: Map<string, Map<string, TouchedTeamInfo>>,
  /** The tick's events list feed (quick task 261024-jdz): each algorithm's event write records this event's counts here. */
  eventsListFeed: EventsListFeed,
  stamp: Stamp,
  live: LiveTickContext,
  /**
   * The tick's locks. `asOf` (quick task 261018-3ju): the as-of write below
   * rewrites the season object every event shares, so it runs one event at a
   * time. `team` (quick task 261019-oim): each team artifact's read, merge and
   * write runs one at a time per artifact key.
   */
  locks: TickLocks,
  /** The event's alliance picks (`fetchAlliancePicks`), set on each upcoming playoff match priced below. */
  alliancePicks: readonly (readonly string[])[] | undefined
): Promise<EventOutcome> {
  try {
    // Algorithm-independent, so computed ONCE for the whole tick. The bonus
    // flags reuse whatever breakdown Phase A already parsed (any algorithm's
    // capture will do — they describe the match, not the model); only a tier
    // with no layer-priced RP algorithm falls back to parsing here.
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

      // THE REMAINING SCHEDULE, PRICED HERE (quick task 260923-3w6). The rows go
      // through the publisher's own builder inside `priceUpcomingRows`, from the
      // model Phase A captured, so a live row and the republished row for the
      // same match agree by construction — the same discipline the played rows
      // already follow through `publishedRows.ts`.
      //
      // `sortTime` is an INPUT to pricing, not something the merge can add
      // afterwards, so the published upcoming sort times are read here. A
      // scheduled match's sort time is never re-derived from TBA's `time`
      // (260915-isq): the published value, or no key at all.
      //
      // `eventType` is the tick's own resolved value, `-1` sentinel included,
      // exactly as the played rows' `rpFieldsFor` reads it — a failed detail
      // fetch makes the event RP-ineligible on both row kinds together.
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
        // Logged and rethrown, never degraded to an unpriced row: writing
        // `upcoming: []` would tell the event page the schedule was over, and
        // writing schedule-only rows would revive a shape 260923-3w6 exists to
        // retire. The rethrow lands in this function's blanket catch, so the
        // event's artifacts lag one tick while its state stays durable in D1 —
        // the same outcome any other Phase B failure has. The line carries the
        // ids and a truncated message only, never a row or a TBA value.
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          JSON.stringify({
            msg: "upcoming-pricing-failed",
            eventKey,
            algorithmId,
            upcoming: scheduledInputs.length,
            error: message.slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX),
          })
        );
        throw error;
      }

      // Held as one object so the bootstrap retry below re-runs THIS merge with
      // `existing: undefined` and nothing else changed -- a second parameter
      // list would be a second thing to keep in sync.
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

      // THE EVENTS LIST FEED (quick task 261024-jdz). UNCONDITIONAL, outside the
      // `isOfficial` gate below: an offseason event is displayed on the Events page,
      // so its Matches column has to move too. BEFORE the team loop because the event
      // artifact is already written at this point, even if a team write later throws
      // into the blanket catch. Counts come from the object actually written, which
      // is the bootstrap rebuild when the retry ran.
      const foldCounts = eventsListCountsOf(writtenEvent);
      if (foldCounts !== undefined) {
        recordEventsListCounts(eventsListFeed, touchedTeamsCompositeKey(algorithmId, window.season), algorithmId, window.season, eventKey, foldCounts);
      }

      // Only the `teams/{year}` feed is gated on officialness. The live rows
      // ride the event write above, which is unconditional — exactly as the
      // deleted sidecar write and, before it, the team-artifact write were.
      const isOfficial = isOfficialEventType(eventType);
      const compositeKey = touchedTeamsCompositeKey(algorithmId, window.season);
      // THIS EVENT'S OWN feed, merged into the shared map only after the team
      // loop below finishes (quick task 261018-3ju). Events now run
      // concurrently, and the loop awaits a read and a write per team: reading
      // the shared season map here and setting it back after the loop would let
      // two events sharing an algorithm and season each start from a fresh map,
      // and the later `set` would drop the earlier event's teams. `metrics` is
      // left `undefined` when this tick produced none, so the merge can fall back
      // to what an earlier event already recorded, exactly as the sequential
      // walk's `?? prior?.metrics` did.
      const eventFeed = new Map<string, { metrics: Record<string, TeamMetric> | undefined; matchDelta: number; recordDelta: TeamRecord }>();
      // Teams with a played match here before this tick: any other touched team
      // is at a new event, which is what the Teams list's event count counts.
      const teamsSeenAtEvent = new Set((existingEvent?.matches ?? []).flatMap((m) => [...m.redTeams, ...m.blueTeams]));

      // THE TEAM ARTIFACT WRITE IS BACK (quick task 260923-3w6), one read and one
      // write per touched team per algorithm, exactly as it was before 260917-jr4
      // removed it to save 7.6 ms of a 10 ms budget. The team page is one fetch
      // again, which the 2026-09-17 load test measured 2.1x faster than the
      // index-plus-event-file hybrid the removal forced.
      //
      // UNCONDITIONAL, unlike the `teams/{year}` feed below: an offseason event is
      // fully visible on its own pages and only stops moving the season
      // leaderboard. That split is the pre-260917-jr4 behaviour, preserved.
      for (const teamKey of realTouchedTeams) {
        const teamMatches = newlyFoldedResults.filter((m) => m.redTeams.includes(teamKey) || m.blueTeams.includes(teamKey));

        const teamParams = { page: "team" as const, teamKey, year: window.season, algorithmId, version: info.algorithm.version };
        // One team at two events folding in the same tick would otherwise merge
        // both events over the same stale read, and the later write would drop the
        // earlier event's matches (quick task 261019-oim): one page at a time per key.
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
            // The SAME records the event artifact's `upcoming` came from, filtered to
            // this team's own matches — one pricing call per algorithm feeds both
            // pages, so they cannot disagree about a scheduled match.
            upcomingRows: priced.team.filter((row) => row.redTeams.includes(teamKey) || row.blueTeams.includes(teamKey)),
            stamp,
            sigmaAfterTick: info.touchedSigma.get(teamKey),
          };
          const mergedTeam = mergeTeamSeasonArtifact(teamMergeParams);
          await writeArtifactWithBootstrapRetry(env, counter, "team", teamParams, mergedTeam, algorithmId, () =>
            mergeTeamSeasonArtifact({ ...teamMergeParams, existing: undefined })
          );
        });

        // `runGlobalRebuild`'s teams-of-the-year feed, gated on officialness and
        // summing this team's newly-folded match count. Unchanged.
        if (!isOfficial) continue;
        const priorInEvent = eventFeed.get(teamKey);
        eventFeed.set(teamKey, {
          metrics: info.touchedMetrics[teamKey] ?? priorInEvent?.metrics,
          matchDelta: (priorInEvent?.matchDelta ?? 0) + teamMatches.length,
          recordDelta: teamMatches.reduce((record, m) => incrementRecord(record, teamKey, m), priorInEvent?.recordDelta ?? NO_RECORD),
        });
      }

      // SYNCHRONOUS from here to the `set`: no `await`, so no other event's
      // merge can interleave. A throw in the loop above still lands nothing
      // from this algorithm (metrics replace, `matchDelta` adds).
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
    // Best-effort: state already advanced; some artifacts may lag. NOT silent any
    // more (quick task 261004-uyc): this bare catch is why nobody could say why
    // 2026vari showed no playoff rows. The line and the log row carry the event
    // key and a truncated message only.
    console.warn(JSON.stringify({ msg: "phase-b-failed", eventKey, error: (phaseBError instanceof Error ? phaseBError.message : String(phaseBError)).slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) }));
    live.ingest.failure(eventKey, "phase-b", phaseBError);
  }

  // THE AS-OF WRITE (quick task 261005-5g0), outside the artifact catch above so a
  // failed artifact write never costs the as-of rows: unlike an artifact, which the
  // team's next match rewrites, a match whose rows are not written here is never
  // captured again. Its own catch, one line, and the event stays "advanced".
  for (const [algorithmId, info] of perAlgorithm) {
    if (info.asOf === undefined) continue;
    try {
      if (info.asOf.error !== undefined) throw info.asOf.error;
      const asOf = info.asOf;
      // Inside the as-of lock since quick task 261018-3ju: the season object is
      // shared by every event, and its conditional put tolerates ONE conflict.
      // Events folding at once would otherwise race each other into a second.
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
      console.warn(JSON.stringify({ msg: "asof-write-failed", eventKey, algorithmId, error: (asOfError instanceof Error ? asOfError.message : String(asOfError)).slice(0, WRITE_RETRY_ERROR_MESSAGE_MAX) }));
    }
  }

  return { status: "advanced" };
}

// ---------------------------------------------------------------------------
// The slower-cadence global rebuild
// ---------------------------------------------------------------------------

/** One record-form teams-row metric entry, as `runGlobalRebuild` holds it. */
type TierableTeamMetric = { value: number; spread?: number; percentile?: number; tier?: "rare" | "epic" | "legendary" };

/**
 * The metrics record `runGlobalRebuild` writes for a touched teams row, so a
 * live update never paints a false Common on a team the last publish tiered.
 *
 * - Each fresh entry keeps the prior row's published `tier` for that key; a
 *   key the prior row lacks gets no tier, and "common" is never written.
 * - The prior `SIGMA_METRIC_KEY` entry is carried forward unchanged, since
 *   the live tick computes no season-final Sigma Score.
 *
 * Full tier re-derivation was measured too costly for the CPU budget.
 * Limitation: a touched team that crossed a tier cut keeps its old tier until
 * the next offline publish, other rows are not re-ranked, and a team with no
 * prior row gets no tier.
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
  // Appended after the fresh entries (a fresh entry of the same key wins), so
  // Sigma keeps publish.ts's position at the end of the record.
  for (const key of [SIGMA_METRIC_KEY]) {
    const carried = priorMetrics?.[key];
    if (carried !== undefined && !(key in result)) result[key] = carried;
  }
  return result;
}

/**
 * The slower-cadence rebuild. `TeamsArtifactSchema` decodes either shape on
 * R2 into record-form `metrics`; every write re-encodes positionally, which
 * keeps a live event from corrupting the season's teams artifact.
 */
async function runGlobalRebuild(env: Env, counter: SubrequestCounter, algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>, touchedTeamsByAlgorithm: ReadonlyMap<string, Map<string, TouchedTeamInfo>>, stamp: Stamp): Promise<boolean> {
  if (touchedTeamsByAlgorithm.size === 0) return true; // trigger fired, nothing to merge — a legitimate no-op "ran"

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
      return false; // read or parse failure — report the rebuild as not run
    }

    const existingRows = existing?.teams ?? [];
    const touchedKeys = new Set(teamInfos.keys());
    const rows = [
      ...existingRows.filter((row) => !touchedKeys.has(row.teamKey)),
      ...[...teamInfos.entries()].map(([teamKey, info]) => {
        const prior = existingRows.find((row) => row.teamKey === teamKey);
        // Leading spread keeps publisher-owned optional fields (`country`,
        // `stateProv`, `districtKey`); tick-owned fields stay listed below.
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

    // Re-encode positionally: `rows` is always record-form.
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

// ---------------------------------------------------------------------------
// runTick / scheduled
// ---------------------------------------------------------------------------

export interface RunTickDeps {
  readonly nowMs?: number;
  /** Test-only: lets a test count `buildAlgorithmModules` calls to assert one construction per tick. */
  readonly buildAlgorithmModules?: (algorithmsManifest: AlgorithmsManifest, liveAlgorithmIds: readonly string[]) => Map<string, AlgorithmModule<any>>;
  /** Test-only: the clock the ingest log stamps its observed, folded and published times from. Defaults to `Date.now`. */
  readonly ingestClock?: () => number;
  /** Test-only: the id this tick's event leases are held under (quick task 261019-oim). Defaults to `crypto.randomUUID()`, generated only once the tick is past the idle exit. */
  readonly tickId?: string;
  /** Test-only: the REAL clock the fold lease's wait and deadline run on (quick task 261019-oim). Defaults to `Date.now`; never `nowMs`, because the wait sleeps. */
  readonly leaseClock?: () => number;
  /**
   * The real-clock instant after which this tick takes no new fold section: a
   * fold lease still held by another tick at this instant fails the event with
   * `FoldLeaseTimeoutError`, and the next tick folds it. Defaults to the lease
   * clock at the start of the fold loop plus `FOLD_LEASE_TTL_MS`. A webhook tick
   * passes a short one, because Cloudflare cancels it 30 s after the response.
   * When the caller sets it, the same instant also stops the fold CLAIM: an
   * event that reaches its claim at or after it takes none, logs
   * `tick-deadline-skip`, and is left for the next tick (quick task
   * 261019-ooj, see `processEvent`). The default deadline never stops a claim.
   */
  readonly deadlineMs?: number;
  /**
   * Restricts the tick to these events, for a webhook-triggered tick (quick
   * task 261019-ooj). The live windows are filtered to these keys before
   * anything else reads them, the 24 hour recently-ended district watch is
   * dropped, and the tick meta row (the cron's rotation offset) is never
   * written. A key with no live window logs `webhook-event-not-live` and costs
   * nothing beyond the one manifest read. Undefined, every live window, as the
   * cron has always run.
   */
  readonly onlyEventKeys?: readonly string[];
  /**
   * Who started the tick (quick task 261019-ooj): `"cron"` (the default) or
   * `"webhook"`. Recorded on the tick's own diagnostic lines only and never a
   * switch: every branch keys on `onlyEventKeys`.
   */
  readonly trigger?: "cron" | "webhook";
}

export interface TickResult {
  readonly eventsConsidered: number;
  readonly eventsAdvanced: number;
  /** A per-event failure, EITHER a folded/promoted event's own processing failure OR a probe that threw (`runProbes`) — both are confined to the one event/probe and counted here. */
  readonly eventsFailed: number;
  /** `inferred: true` windows this tick answered liveness for (`runProbes`), whether or not they promoted. Probed above zero and promoted zero is a healthy idle offseason weekend; probed above zero and promoted above zero is an event that has started. */
  readonly eventsProbed: number;
  /** Probe windows that saw real matches this tick and were folded via the normal live path, counted once per promoted event actually processed. */
  readonly eventsPromoted: number;
  /** Events that wrote priced upcoming rows without folding a match — a posted but unscored schedule (quick task 260925-uy5). Counted instead of, never alongside, `eventsConsidered`/`eventsAdvanced`. */
  readonly eventsPriced: number;
  /** Open live windows whose roster poll COMPLETED this tick, 304 or 200 (quick task 260925-uy5). A throwing poll is confined to its window and counted in neither this nor `eventsFailed`. */
  readonly rostersPolled: number;
  /** Registered teams APPENDED to an event artifact this tick, summed over algorithm-events. Together with `rostersPolled` this is how an operator confirms a stalled event picked up, from the tick log alone. */
  readonly rosterTeamsAppended: number;
  readonly tbaRequests: number;
  readonly subrequestsUsed: number;
  readonly globalRebuildRan: boolean;
  /** The offline seed for this generation has not been applied to D1 yet; folding is suspended, not broken. See `detectStateGenerationMismatch`. */
  readonly stateGenerationMismatch: boolean;
  /**
   * Districts the district pass PROCESSED this tick (quick task 261009-tx6):
   * a district with a member event the tick processed, on every tick, and a
   * district that only has an event in its 24 hour watch, on a tick whose UTC
   * minute is a multiple of 5. Zero on a tick where no district is due, and
   * zero against a manifest carrying no `districtKey`, which is every
   * manifest published before phase 10.
   */
  readonly districtsConsidered: number;
  /** Districts whose artifact this tick republished. */
  readonly districtsRefreshed: number;
  /** Processed districts with nothing to write: either nothing passed the gate (conditional requests only, no R2 read), or the artifact was read and the merge changed nothing, which is the usual outcome of a forced look. */
  readonly districtsUnchanged: number;
  /** Districts whose refresh threw, was refused, or found no published artifact, and every due district when the pass's own cursor read failed. Confined to the district pass: the tick still did everything else, and still wrote its rotation offset when it had one to write. */
  readonly districtsFailed: number;
  /** Rows the tick's ingest log flush wrote to D1 (quick task 261004-uyc). Zero on a tick that saw no change, and zero when the flush failed: the log never changes the fold's outcome. */
  readonly ingestRowsWritten: number;
  /** TBA rankings and alliances requests that COMPLETED this tick, 304 or 200, over every open event (quick task 261004-uyc). A throwing poll is confined to its event and counted in neither this nor `eventsFailed`. */
  readonly officialDataPolled: number;
  /** Event artifacts the official data pass rewrote this tick, summed over algorithms and events. Zero on a tick whose polls all answered 304. */
  readonly officialDataWritten: number;
  /** Open live windows another tick still held when this one started (quick task 261019-oim). Zero on an idle tick, and zero when the lease table could not be read, because then nothing is skipped. */
  readonly eventsSkippedInFlight: number;
}

/** What `runTickCore` returns: every `TickResult` field the wrapper does not own. */
type CoreTickResult = Omit<TickResult, "ingestRowsWritten">;

/**
 * The four district counts every `TickResult` return site carries, as zeros.
 * Two returns use it: the idle return when no district window is live or
 * inside its 24 hour watch (nothing to hand the pass), and the state
 * generation mismatch return, which suspends every live write. The other
 * returns carry the pass's own counts (quick task 261009-tx6).
 */
const NO_DISTRICT_REFRESH: DistrictRefreshResult = { districtsConsidered: 0, districtsRefreshed: 0, districtsUnchanged: 0, districtsFailed: 0 };

/**
 * One tick, with its ingest log (quick task 261004-uyc). The core does the work
 * and fills the buffer; this wrapper flushes it in a `finally`, after the fold,
 * so a failing log write can neither fail nor delay a fold. The flush is ONE
 * statement and costs ONE subrequest, and only when there is something to write.
 * The same `finally` first releases the tick's event leases (quick task
 * 261019-oim), in ONE never-throwing statement and ONE subrequest, whenever the
 * core took any, whether it returned or threw.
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

/** What `leaseOpenWindows` hands back: the windows this tick may process and the keys another tick still holds. */
interface LeasedWindows {
  readonly held: readonly LiveWindowEntry[];
  readonly skippedKeys: readonly string[];
}

/**
 * Takes this tick's event lease on every open window, in ONE D1 batch and ONE
 * subrequest (quick task 261019-oim). A window another unexpired tick still
 * holds is skipped: this tick neither polls nor writes anything for it. The
 * tick id goes on `live.leaseTickId` only when the tick holds at least one key,
 * because a tick holding nothing has nothing to release and saves that
 * subrequest.
 *
 * FAIL OPEN. When the batch throws (a missing `event_lease` table, a D1 outage)
 * the tick warns `event-lease-unavailable` once and processes every window
 * unguarded, with nothing to release: a lease outage must never stop the site
 * folding.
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

  // The one read that answers "is anything live", and since quick task
  // 261009-tx6 also "which district windows ended in the last 24 hours". Both
  // lists come out of the SAME single R2 read. `openWindows` is exactly what
  // `loadLiveEventsAt` returned here before, by the same scan (see its header
  // in `liveWindows.ts`). Every pass below reads `liveEvents`, which is this
  // list less the windows another tick still holds (quick task 261019-oim, see
  // `leaseOpenWindows`). An idle tick with no district in its watch (the
  // common case) still exits just below with zero TBA requests, no lease
  // statement and nothing spent but this read.
  subrequests.spend(1);
  const tickWindows = await loadTickWindowsAt(env, nowMs, DISTRICT_AWARDS_WATCH_MS);
  // THE ONE-EVENT TICK (quick task 261019-ooj). A webhook-triggered tick names
  // its events in `deps.onlyEventKeys`: the open windows are filtered to those
  // keys HERE, before the idle exit, the event lease and every pass below, so
  // the lease only ever sees the filtered windows. The recently-ended list is
  // dropped, so a one-event tick's district pass sees only the named event's
  // own district. Nothing below this block reads `tickWindows` directly.
  let openWindows: readonly LiveWindowEntry[];
  let recentlyEndedWindows: readonly LiveWindowEntry[];
  if (deps.onlyEventKeys !== undefined) {
    const onlyKeys = new Set(deps.onlyEventKeys);
    openWindows = tickWindows.live.filter((w) => onlyKeys.has(w.eventKey));
    recentlyEndedWindows = [];
    const liveKeys = new Set(tickWindows.live.map((w) => w.eventKey));
    for (const eventKey of onlyKeys) {
      // A key with no live window: the tick then takes the idle return below,
      // one manifest read and zero TBA requests, because nothing is watched.
      if (!liveKeys.has(eventKey)) console.log(JSON.stringify({ msg: "webhook-event-not-live", eventKey, trigger: deps.trigger ?? "cron" }));
    }
  } else {
    openWindows = tickWindows.live;
    recentlyEndedWindows = tickWindows.recentlyEnded;
  }
  // THE DISTRICT PASS'S WATCH SET: every district window that is live or
  // ended within the watch. Only the district pass reads it.
  const watchWindowsFor = (windows: readonly LiveWindowEntry[]): LiveWindowEntry[] => [
    ...windows.filter((w) => typeof w.districtKey === "string" && w.districtKey.length > 0),
    ...recentlyEndedWindows,
  ];

  // THE ALGORITHMS MANIFEST, THE MODULES AND THE TICK STATE, AT MOST ONCE PER
  // TICK (quick task 260925-uy5). The roster pass below and the fold loop further
  // down both need them, and the tick must not pay for them twice — nor pay for
  // them AT ALL on a tick that never reaches either. `scheduled.test.ts` pins one
  // `buildAlgorithmModules` call per tick, and its probe-only cases pin
  // `r2.getCallCount === 1`, which is what a lazy accessor keeps true: a 304
  // roster never triggers this at all.
  //
  // The body performs today's work in today's order and with today's counter
  // spends: the algorithms-manifest read, `buildModules`, `readTickState` (the
  // tick-meta sentinel plus every live algorithm's state-baseline marker, in the
  // one subrequest that used to buy the sentinel alone), then the mismatch check.
  //
  // DECLARED ABOVE THE FIRST EARLY RETURN since quick task 261009-tx6, with its
  // body unchanged: the idle return now hands the district pass a suspension
  // check that resolves this same memoized context.
  //
  // THE IN-FLIGHT PROMISE IS CACHED, NOT THE RESOLVED VALUE (quick task
  // 261018-3ju). The roster pass and the fold loop now run several events at
  // once, so two events can ask for the context before the first load has
  // finished; caching only the value would let both pass the "not loaded yet"
  // check and load twice. A load that REJECTS is dropped from the cache, so a
  // later caller retries exactly as a sequential caller did when nothing had
  // been memoized; callers already awaiting the failed load share its rejection.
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

  // What the two idle call sites hand the district pass in place of the
  // mismatch return the main call site sits below: the same question, asked
  // lazily. The pass calls it at most once, only after a district is due and
  // proven and before any TBA request, so a tick with no due district never
  // loads the algorithm context at all.
  const districtPassSuspended = async (): Promise<boolean> => (await algorithmContext()).mismatch !== undefined;

  const idle = { eventsConsidered: 0, eventsAdvanced: 0, eventsFailed: 0, eventsProbed: 0, eventsPromoted: 0, eventsPriced: 0, ...NO_ROSTER_PASS, globalRebuildRan: false, stateGenerationMismatch: false, ...NO_OFFICIAL_DATA };
  if (openWindows.length === 0) {
    // `watchWindowsFor(openWindows)` is the recently ended district windows
    // alone here, because nothing is open.
    const districtWatchWindows = watchWindowsFor(openWindows);
    // Nothing is live and no district window ended in the last 24 hours: the
    // tick has cost its one manifest read and ends here, as it always has.
    if (districtWatchWindows.length === 0) {
      return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...NO_DISTRICT_REFRESH, eventsSkippedInFlight: 0 };
    }
    // THE DISTRICT PASS, FROM AN IDLE TICK (quick task 261009-tx6). Nothing is
    // live, but a district event ended inside its watch: its awards and award
    // points are still to land. No window was processed, so the district runs
    // on the 5 minute cadence only, and on any other minute the pass returns
    // at once having spent nothing. It never throws.
    const districtRefresh = await runDistrictRefresh(env, subrequests, tbaCtx, { windows: [], watchWindows: districtWatchWindows, matchDerivedState: new Map(), isSuspended: districtPassSuspended, stamp, nowIso });
    // The two counters are read AFTER the pass.
    return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...districtRefresh, eventsSkippedInFlight: 0 };
  }

  // THE EVENT LEASE (quick task 261019-oim), after the idle exit (an idle tick
  // never generates a tick id and issues no lease statement) and before every
  // pass that touches an event. A window another unexpired tick still holds is
  // dropped from `liveEvents`, so the probes, the roster pass, the cursors, the
  // fold loop, the district pass and the live event pass below all see only
  // the windows this tick holds, with no further edit. The tick id is generated
  // on every tick that gets this far.
  const tickId = deps.tickId ?? crypto.randomUUID();
  const leased = await leaseOpenWindows(env, subrequests, live, openWindows, tickId, nowMs);
  const liveEvents = leased.held;
  const eventsSkippedInFlight = leased.skippedKeys.length;
  const districtWatchWindows = watchWindowsFor(liveEvents);

  if (liveEvents.length === 0) {
    // EVERY OPEN WINDOW IS IN FLIGHT in an older tick. This return deliberately
    // does NOT run the district pass: the tick holding the leases runs it, and
    // a second district pass from a tick that holds nothing would rewrite the
    // same district artifact concurrently.
    return { ...idle, tbaRequests: tbaCounter.total, subrequestsUsed: subrequests.used, ...NO_DISTRICT_REFRESH, eventsSkippedInFlight };
  }

  // Split into foldable (`inferred: false`, a real measured window) and
  // probe (`inferred: true`, liveness unproven) entries. THE PROBE PASS RUNS
  // HERE, BEFORE the algorithms-manifest read, `buildAlgorithmModules` and the
  // tick-meta read — deliberately. Moving it below any of those three would
  // restore exactly the condition
  // `.planning/debug/resolved/worker-tick-exceeds-cpu-budget.md` cause B
  // describes: a tick that pays the full expensive prefix for a window that
  // was never proven live. `loadLiveEventsAt`'s prefilter and the
  // `openWindows.length === 0` early exit above are unchanged.
  const foldableWindows = liveEvents.filter((w) => !w.inferred);
  const probeWindows = liveEvents.filter((w) => w.inferred);

  const probeResult: ProbePassResult = probeWindows.length > 0 ? await runProbes(env, subrequests, tbaCtx, probeWindows, nowIso) : { promoted: new Map(), eventsProbed: 0, eventsFailed: 0 };

  // (The lazy `algorithmContext` accessor the roster pass and the fold loop
  // share is declared above the first early return.)

  // THE ROSTER PASS, over EVERY open window — foldable and probe alike — and
  // placed HERE deliberately: after the probes (so a probe's cheap-idle ordering
  // is untouched) and BEFORE the early return below (so an event that has not
  // promoted still picks up its registration) and before any match preflight (so
  // a schedule-only write later in this tick sees the roster rows already
  // merged).
  // The one cursor read for every open window, the roster pass's and the live
  // event pass's alike (see `readOpenWindowCursors`).
  const openCursors = await readOpenWindowCursors(env.DB, subrequests, liveEvents);
  const rosterResult = await runRosterPass(env, subrequests, tbaCtx, liveEvents, nowIso, stamp, algorithmContext, openCursors);

  if (foldableWindows.length === 0 && probeResult.promoted.size === 0) {
    // Nothing foldable and nothing promoted: a probe-only (or fully idle
    // besides probes) tick ends here, having paid ONLY for `loadLiveEventsAt`
    // and each probe's own two calls — no algorithms manifest, no
    // `buildAlgorithmModules`, no D1 batch, no artifact write.
    //
    // THE ONE ADDITION (quick task 261004-uyc): the live event pass, so an open
    // event whose `/matches` answered 304 or never promoted is still asked for
    // its rankings and alliances from the phase it was last stored in. A window
    // whose stored phase wants neither costs nothing here: no request, no
    // algorithm context, no write, which keeps every cheap-idle pin above true.
    //
    // THE DISTRICT PASS, FROM A PROBE ONLY TICK (quick task 261009-tx6), placed
    // before the live event pass. No window was processed, so every district
    // in the watch runs on the 5 minute cadence only. A probe window that did
    // not promote is watched only when its own match cursor shows a folded
    // match: until then its district costs the pass one D1 read and no
    // request, which is the cheap-idle rule `runProbes` states, kept. A tick
    // with no district window in its watch hands the pass nothing, and the
    // pass returns at once having spent nothing. It never throws.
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

  // Something is foldable or was promoted: the shared context is loaded HERE if
  // the roster pass above did not already load it — `algorithmContext` is
  // memoized, so this is the same one read, one build and one tick-meta read the
  // tick has always paid for, in the same order.
  const { manifest: algorithmsManifest, modules: algorithmModules, meta, mismatch, stateSeason } = await algorithmContext();

  // A mismatch means D1 has not yet been seeded from the generation the R2
  // manifests now name — folding against it would either double-fold (a
  // seed-then-tick race) or silently skip matches forever (a tick-then-seed
  // race). Return BEFORE the event loop, before `runGlobalRebuild` and before
  // `writeTickMeta`: nothing is claimed, advanced, rebuilt or written. Probes
  // above already ran and are reported as usual; a promoted event is simply
  // never fed into the loop below, and the roster pass above wrote nothing for
  // the same reason (see `runRosterPass`).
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
      // Nor from here: a state-generation mismatch suspends EVERY live write
      // until the seed lands, districts included, and the official data pass
      // with them.
      ...NO_DISTRICT_REFRESH,
      ...NO_OFFICIAL_DATA,
      eventsSkippedInFlight,
    };
  }

  // AN EVENT OF ANOTHER SEASON THAN D1'S STATE IS REFUSED, LOUDLY. The offline
  // run carries state across a season boundary (ratings pulled back toward the
  // field, the Sigma carry, a fresh RP population); the Worker has no such
  // step, so folding or pricing a new season's event against the old season's
  // state would publish numbers no rebaseline reproduces. Each refused event
  // counts as failed on every tick until a seed for its season lands.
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
  // The events list's per-tick feed (quick task 261024-jdz). Only the fold and
  // schedule-only paths feed it; the roster pass, the late breakdown backfill and
  // the live event pass change neither `matches` nor `upcoming`.
  const eventsListFeed: EventsListFeed = new Map();
  // Filled by `processEvent` for district member events only; consumed by
  // `runDistrictRefresh` below.
  const matchDerivedState = new Map<string, MatchDerivedEventState>();
  // Phase A's state read, fold and write stay one event at a time, because every
  // fold rewrites each algorithm's shared league row; so does the as-of write,
  // because it rewrites the season object every event shares (see `processEvent`
  // and `runPhaseBAndReport`). Each team page's read, merge and write is one at a
  // time per page (quick task 261019-oim).
  // The fold lease's wait and deadline run on the REAL clock, never `nowMs`,
  // because the wait sleeps (quick task 261019-oim).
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

  // UP TO `EVENT_CONCURRENCY` EVENTS FOLD AT ONCE (quick task 261018-3ju),
  // started in `orderedEventKeys` order, so the rotation still decides who goes
  // first. Each event has its own fold claim and its own cursor rows, but every
  // fold reads and rewrites each algorithm's shared league row, so Phase A's
  // state read, fold and write run inside `locks.state`, one event at a time. The
  // shared collectors are keyed per event (`matchDerivedState`, the ingest log)
  // or merged synchronously (`touchedTeamsByAlgorithm`, see
  // `runPhaseBAndReport`).
  const settled = await mapWithConcurrency(orderedEventKeys, EVENT_CONCURRENCY, async (eventKey) => {
    const window = liveEventByKey.get(eventKey);
    if (!window) return undefined;
    // A promoted event's preflight was already paid for by `runProbes` — hand
    // it straight to `processEvent`, which then makes no second TBA request.
    const preflight = probeResult.promoted.get(eventKey);
    const outcome = await processEvent(env, subrequests, tbaCtx, algorithmModules, window, nowIso, stamp, touchedTeamsByAlgorithm, eventsListFeed, matchDerivedState, live, locks, preflight);
    return { outcome, promoted: preflight !== undefined };
  });

  // THE TALLIES, SYNCHRONOUSLY AND IN `orderedEventKeys` ORDER, after every
  // event has settled, so the counters mean exactly what they meant when the
  // loop was sequential. `processEvent` catches its own failures and returns
  // `failed`, so a `rejected` result should not happen; if one does, it is
  // rethrown here, after every other event has settled. A throw used to abort
  // the tick at that event and leave the rest unprocessed; now the rest have
  // already run, and the tick still aborts before the global rebuild, the
  // district pass, the live event pass and `writeTickMeta`, as it did before.
  let rejection: { reason: unknown } | undefined;
  for (const result of settled) {
    if (result.status === "rejected") {
      rejection ??= { reason: result.reason };
      continue;
    }
    if (result.value === undefined) continue;
    const { outcome, promoted } = result.value;
    if (promoted) eventsPromoted++;
    if (outcome.status === "unchanged") continue; // considered, but not counted toward advanced/failed
    // BEFORE `eventsConsidered++`, so every existing counter keeps the meaning
    // it had before this outcome existed — and the rotation offset keeps
    // advancing on `eventsAdvanced` alone.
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

  // EVERY TICK THAT TOUCHED A TEAM, since quick task 260923-3w4. This used to
  // fire on a 10-minute `GLOBAL_REBUILD_INTERVAL_MS` or on an event completing
  // its last scheduled match, because serializing the year-wide `teams` table
  // cost close to the whole free-plan CPU budget — so the Teams page could be up
  // to ten minutes behind an event page showing the same match. Workers Paid
  // allows 30 s of CPU per tick, and the cost of rebuilding every touched tick is
  // one R2 write per algorithm-season (~13k in a peak month against R2's 1M
  // Class A allowance, which the plan change did NOT raise — priced in
  // `260923-1tu-FINDINGS.md` item C3). `runGlobalRebuild` returns a no-op `true`
  // when nothing was touched, so an unchanged tick still writes nothing. The
  // event-completion trigger is subsumed: a completing event touched teams.
  const globalRebuildRan = await runGlobalRebuild(env, subrequests, algorithmModules, touchedTeamsByAlgorithm, stamp);

  // THE EVENTS LIST PATCH (quick task 261024-jdz), right behind the teams rebuild.
  // The Events page Matches column used to freeze at its publish-time value during
  // a live event because nothing here rewrote the list. Cost: one R2 read per
  // algorithm-season that wrote an event artifact this tick, plus one put only when
  // a count changed (Workers Paid since 2026-09-22; puts come out of R2's 1M Class A
  // allowance, the same budget the teams rebuild uses). An empty feed costs nothing,
  // so idle and 304 ticks are unchanged. It never throws, so a list failure cannot
  // cost the district pass, the live event pass or `writeTickMeta`.
  await runEventsListRebuild(env, subrequests, algorithmModules, eventsListFeed, stamp);

  // THE DISTRICT PASS (10-05), placed here deliberately:
  //  (a) AFTER the event loop, because the per-event state facts it writes are
  //      collected inside `processEvent` from the match list the loop already
  //      fetched;
  //  (b) BEFORE `writeTickMeta`, and `runDistrictRefresh` never throws, so a
  //      failing district can cost neither an event's fold nor this tick's
  //      rotation offset;
  //  (c) below the state generation mismatch return, so no `isSuspended` is
  //      passed here: a mismatch has already been excluded. The two idle
  //      returns above carry the pass's other two call sites, and they do
  //      pass one.
  // TWO LISTS (quick task 261009-tx6). `windows` is what the tick ACTUALLY
  // processed (foldable plus promoted): a district with one of those is live
  // and runs every tick. `watchWindows` is every district window that is live
  // or ended within the last 24 hours: a district that only has one of those
  // runs on the 5 minute cadence. A probe window that never promoted is still
  // not treated as live: `runProbes`'s header calls the cheap-idle ordering
  // load-bearing, and the pass asks a district on its account only once the
  // event's own cursor shows a folded match.
  const districtRefresh = await runDistrictRefresh(env, subrequests, tbaCtx, { windows: [...foldableWindows, ...promotedWindows], watchWindows: districtWatchWindows, matchDerivedState, stamp, nowIso });

  // THE LIVE EVENT PASS (quick task 261004-uyc): each open event's phase, TBA's
  // own rankings and alliances polled by that phase and written onto every live
  // algorithm's event artifact, a phase change logged and remembered. Never
  // throws. It runs AFTER the fold loop on purpose: it reads the artifact the
  // fold just wrote and merges TBA's data into that. The probe-only return above
  // carries the pass's other call site; the state-generation mismatch return
  // does not, because a mismatch suspends every live write.
  const officialData: LiveEventPassResult = await runLiveEventPass(env, subrequests, { windows: liveEvents, cursors: openCursors, live, nowIso, tbaCtx, algorithmContext, stamp });

  // THE ROTATION OFFSET BELONGS TO THE CRON (quick task 261019-ooj). A one-event
  // tick never writes it: `orderedEventKeys.length` would be 1 there, so the
  // offset would always reset to 0 and the cron's rotation would lose its place.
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

/**
 * One structured JSON line per invocation, so an idle tick is distinguishable
 * from a cron that never fires and Workers Observability can filter on
 * fields. Counts and durations only, never a key, artifact body or TBA response.
 * The fetch entry (quick task 261019-ooj) serves TBA webhooks only: it logs one
 * `tba-webhook-*` line at once and, for an accepted webhook, a tick line
 * carrying `trigger: "webhook"` and the `eventKey` when that tick ends.
 */
export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const startedMs = Date.now();
    // Once an hour, beside the tick and never ahead of it: the calendar only
    // adds or moves windows that open hours from now.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0) ctx.waitUntil(refreshCalendar(env));
    // No extras: the cron's tick line carries no `trigger` field (see `tickLog.ts`).
    ctx.waitUntil(reportTick(runTick(env), startedMs));
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleTbaWebhook(request, env, ctx, { runTick });
  },
} satisfies ExportedHandler<Env>;
