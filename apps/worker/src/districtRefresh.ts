/**
 * The district pass: merges TBA's district rankings and awards into the published
 * `v1/district/{key}.json` through the shared merge (`districtRankingsMerge.ts`) and writes it back.
 * `scheduled.ts` imports this, never the reverse.
 *
 * It never throws. It runs before `writeTickMeta`, so a throw would cost the rotation offset and
 * starve the tail of the live event list. The Worker has no corpus, so a missing district artifact
 * is skipped, never created, and an empty rankings payload throws inside the merge before any row
 * changes. Never import the corpus, `better-sqlite3`, `node:` modules or the simulation code.
 *
 * Watch set. Awards and award points often reach TBA after an event's live window closes. So events
 * the tick processed are "live" members, and district windows that are live or ended within
 * `DISTRICT_AWARDS_WATCH_MS` (24 h) are "watched" members. The offline manifest builder keeps closed
 * district windows for the same time. A watched `inferred` window needs proof of a folded match.
 *
 * Cadence, read off the tick's UTC minute, so nothing is stored:
 *   - a district with a live member runs every tick;
 *   - others run every `DISTRICT_QUIET_CADENCE_MINUTES`;
 *   - every `DISTRICT_FORCED_LOOK_MINUTES` rankings are asked with no ETag and the gate always
 *     passes. That picks up settled lists, republished artifacts and lost cursor writes.
 * The idle call sites pass `isSuspended`, checked once before any TBA request.
 *
 * The awards flag. `state.awardsPosted` releases the Locks reserved slots, so this pass must never
 * raise it early. It only measures: it gives the merge the published flag, the awards lists, and
 * which lists have been unchanged for 60 minutes (`AWARDS_SETTLE_MS`) and for 12 hours. The merge
 * decides (`packages/core/districts/eventAwards.ts`), and records winners from every list in hand
 * whatever the flag says.
 *
 * Awards cursor row `__event_awards__:{eventKey}`: `tbaEtag` is the ETag of the last merged list,
 * `lastAdvancedAt` when that ETag last changed (the settle clock), `lastPolledAt` when it was last
 * written. A null ETag is a retry marker. A list with no ETag never reads as settled.
 *
 * Order for one district:
 *   1. Ask rankings, conditional except on a forced look.
 *   2. Ask awards for each member with a cursor row, conditional.
 *   3. Gate: go on only if rankings or a list changed, a match was observed, or it is a forced look.
 *      A quiet district costs no R2 read.
 *   4. Read the artifact.
 *   5. Forced look only: catch up older events still waiting for awards.
 *   6. Per member, ask with no ETag where the merge needs a list and none is in hand.
 *   7. Build one candidate, and put it if it differs.
 *   8. Write cursors last, awards before rankings: if an awards write throws, the next tick's
 *      rankings request is a 200 again and the awards are asked again.
 * A failed awards ask is not fatal to the district. It leaves the flag as it was, and if the flag
 * still waits it writes a retry marker.
 *
 * Worst case subrequests per district, with M members and C catch up events (C at most 8):
 * 3M + 2C + 5 on a forced look (plus a read per further 90 candidates), else 3M + 4, or M + 1 if the
 * gate fails.
 *
 * Limits. Awards landing after the watch ends wait for the catch up or the next republish. A further
 * recipient of an already listed award type, or an award first listed after 12 quiet hours, can
 * land after the flag is true: it is recorded, but its held slot was already released.
 */
import { districtDetailKey, DistrictArtifactSchema, DistrictEventStateSchema, type DistrictArtifact, type DistrictEventState } from "../../../packages/harness/pageArtifacts.js";
import { applyDistrictEventState, applyDistrictRankings, type DistrictEventAwardInput } from "../../../packages/harness/districtRankingsMerge.js";
import { AWARDS_SETTLE_WITHOUT_IMPACT_MS, awardsListSettled } from "../../../packages/core/districts/eventAwards.js";
import { DISTRICT_KEY_PATTERN, EVENT_KEY_PATTERN } from "../../../packages/core/districts/keys.js";
import { districtRankingsCursorKey, eventAwardsCursorKey } from "../../../packages/harness/stateBaseline.js";
import { DISTRICT_AWARDS_WATCH_MS, type LiveWindowEntry } from "../../../packages/harness/manifestSchemas.js";
import { tbaEventAwardsResponseSchema } from "../../../packages/ingest/schemas.js";
import type { MatchDerivedEventState } from "./districtEventState.js";
import type { Stamp } from "./artifactMerge.js";
import { readArtifactObject, writeDistrictArtifactObject } from "./artifactWriter.js";
import { readEventCursors, writeEventCursor, type EventCursor } from "./stateStore.js";
import type { SubrequestCounter } from "./subrequestCounter.js";
import { pollDistrictRankings, pollEventAwards, type TbaClientContext, type TbaConditionalBody } from "./tbaPoll.js";
import type { Env } from "./env.js";

/**
 * District and event key shapes. Keys become TBA URL segments and R2 or D1 keys, so they are checked
 * first. Each kind is checked with its own pattern, even though they match the same strings today.
 */
export { DISTRICT_KEY_PATTERN, EVENT_KEY_PATTERN };

/** How often a watched district with nothing live runs, in minutes. */
export const DISTRICT_QUIET_CADENCE_MINUTES = 5;

/** How often rankings are asked with no ETag and the gate always passes, in minutes. */
export const DISTRICT_FORCED_LOOK_MINUTES = 15;

/** The most older waiting events one district asks about per forced look. */
export const DISTRICT_AWARDS_CATCH_UP_MAX = 8;

/** D1 allows 100 bound parameters per statement; 90 leaves headroom. */
const CURSOR_READ_KEYS_PER_STATEMENT = 90;

/**
 * Windows grouped by district, in sorted key order. A window's `districtKey` is the only way the
 * Worker learns a district exists. Absent or `null` contributes nothing.
 */
export function liveDistrictsOf(windows: readonly LiveWindowEntry[]): Map<string, LiveWindowEntry[]> {
  const byDistrict = new Map<string, LiveWindowEntry[]>();
  for (const window of windows) {
    const districtKey = window.districtKey;
    if (typeof districtKey !== "string" || districtKey.length === 0) continue;
    const existing = byDistrict.get(districtKey);
    if (existing) existing.push(window);
    else byDistrict.set(districtKey, [window]);
  }
  return new Map([...byDistrict.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

/** Carried on every `TickResult`, so a silently failing district shows in the tick log. */
export interface DistrictRefreshResult {
  /** Districts due this tick with at least one member left. */
  readonly districtsConsidered: number;
  readonly districtsRefreshed: number;
  readonly districtsUnchanged: number;
  readonly districtsFailed: number;
}

const NO_DISTRICT_WORK: DistrictRefreshResult = { districtsConsidered: 0, districtsRefreshed: 0, districtsUnchanged: 0, districtsFailed: 0 };

export interface RunDistrictRefreshOptions {
  /** The windows the tick processed. Their events are live members. Empty on the idle call sites. */
  readonly windows: readonly LiveWindowEntry[];
  /** District windows that are live or inside the watch. Those not in `windows` are watched members. */
  readonly watchWindows?: readonly LiveWindowEntry[];
  /** Whether live writes are suspended (state generation mismatch). Idle call sites only. True or a throw skips the pass. */
  readonly isSuspended?: () => Promise<boolean>;
  /** This tick's per event observations from `processEvent`. An absent event had none. */
  readonly matchDerivedState: ReadonlyMap<string, MatchDerivedEventState>;
  readonly stamp: Stamp;
  readonly nowIso: string;
}

/** The cursor row for a key never written. */
function emptyCursor(eventKey: string): EventCursor {
  return { eventKey, tbaEtag: null, lastFoldedMatchKey: null, lastPolledAt: null, lastAdvancedAt: null, rosterEtag: null };
}

/** The published `state` for `eventKey`. Every row of an event carries the same block. */
function publishedStateFor(artifact: DistrictArtifact, eventKey: string): DistrictEventState | undefined {
  for (const team of artifact.teams) {
    for (const row of team.eventPoints) if (row.eventKey === eventKey && row.state !== undefined) return row.state;
    for (const row of team.remainingEvents) if (row.eventKey === eventKey && row.state !== undefined) return row.state;
  }
  return undefined;
}

/** True when the artifact carries at least one row for `eventKey`. */
function artifactCarriesEvent(artifact: DistrictArtifact, eventKey: string): boolean {
  return artifact.teams.some((team) => team.eventPoints.some((row) => row.eventKey === eventKey) || team.remainingEvents.some((row) => row.eventKey === eventKey));
}

/** One awards list fetched this tick, with the ETag of the response that carried it (`null` when TBA sent none). */
interface AwardsListInHand {
  readonly awards: readonly DistrictEventAwardInput[];
  readonly etag: string | null;
}

/** True when a stored `lastAdvancedAt` is a time the settle clock can read. */
function hasUsableChangeTime(lastAdvancedAt: string | null): boolean {
  return lastAdvancedAt !== null && Number.isFinite(Date.parse(lastAdvancedAt));
}

/** True when the cursor row must be written and stamped now: no row, a new ETag, or no usable change time. */
function awardsListChangedNow(stored: EventCursor | undefined, listEtag: string | null): boolean {
  if (stored === undefined) return true;
  if (stored.tbaEtag !== listEtag) return true;
  return listEtag !== null && !hasUsableChangeTime(stored.lastAdvancedAt);
}

/** Cursor rows read in chunks, one counted subrequest per statement. */
async function readCursorRows(db: Env["DB"], counter: SubrequestCounter, keys: readonly string[]): Promise<Map<string, EventCursor>> {
  const merged = new Map<string, EventCursor>();
  for (let start = 0; start < keys.length; start += CURSOR_READ_KEYS_PER_STATEMENT) {
    counter.spend(1);
    const chunk = await readEventCursors(db, keys.slice(start, start + CURSOR_READ_KEYS_PER_STATEMENT));
    for (const [key, cursor] of chunk) merged.set(key, cursor);
  }
  return merged;
}

/** One older event the catch up could ask about, with the week its rows carry. */
interface CatchUpCandidate {
  readonly eventKey: string;
  readonly week: number | null;
}

/**
 * Events the artifact says are done playing but not awards posted, and that are not members. Their
 * keys come from R2, so they are checked against `EVENT_KEY_PATTERN` before use. A row with a state
 * block wins over one without.
 */
function catchUpCandidates(artifact: DistrictArtifact, memberEventKeys: ReadonlySet<string>): CatchUpCandidate[] {
  const byEvent = new Map<string, { state: DistrictEventState | undefined; week: number | null }>();
  for (const team of artifact.teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      const known = byEvent.get(row.eventKey);
      if (known === undefined) byEvent.set(row.eventKey, { state: row.state, week: row.week });
      else if (known.state === undefined && row.state !== undefined) known.state = row.state;
    }
  }
  const candidates: CatchUpCandidate[] = [];
  for (const [eventKey, { state, week }] of byEvent) {
    if (state === undefined || !state.playoffsDone || state.awardsPosted) continue;
    if (memberEventKeys.has(eventKey) || !EVENT_KEY_PATTERN.test(eventKey)) continue;
    candidates.push({ eventKey, week });
  }
  return candidates;
}

/**
 * Never asked first, then asked longest ago, then by week (null last), then key. Each ask stamps
 * `lastPolledAt`, so an event that can never post cannot starve a newer one.
 */
function orderCatchUp(candidates: readonly CatchUpCandidate[], cursors: ReadonlyMap<string, EventCursor>): CatchUpCandidate[] {
  const lastAskedMs = (eventKey: string): number => {
    const lastPolledAt = cursors.get(eventAwardsCursorKey(eventKey))?.lastPolledAt ?? null;
    const parsed = lastPolledAt === null ? Number.NaN : Date.parse(lastPolledAt);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  const weekRank = (week: number | null): number => (week === null ? Number.POSITIVE_INFINITY : week);
  return [...candidates].sort((a, b) => {
    const askedA = lastAskedMs(a.eventKey);
    const askedB = lastAskedMs(b.eventKey);
    if (askedA !== askedB) return askedA < askedB ? -1 : 1;
    const weekA = weekRank(a.week);
    const weekB = weekRank(b.week);
    if (weekA !== weekB) return weekA < weekB ? -1 : 1;
    return a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0;
  });
}

/** One tick's district pass. See the file header. */
export async function runDistrictRefresh(env: Env, counter: SubrequestCounter, tbaCtx: TbaClientContext, options: RunDistrictRefreshOptions): Promise<DistrictRefreshResult> {
  const { windows, matchDerivedState, stamp, nowIso } = options;
  const nowMs = Date.parse(nowIso);

  // Processed windows are live members. Other watch windows still inside the watch are watched
  // members. The bound is applied here too, half open like the offline builder's.
  const liveEventKeys = new Set(windows.map((window) => window.eventKey));
  const memberEventKeys = new Set(liveEventKeys);
  const watchedOnly: LiveWindowEntry[] = [];
  for (const window of options.watchWindows ?? []) {
    if (memberEventKeys.has(window.eventKey)) continue;
    if (!(window.startMs <= nowMs && nowMs < window.endMs + DISTRICT_AWARDS_WATCH_MS)) continue;
    memberEventKeys.add(window.eventKey);
    watchedOnly.push(window);
  }
  const districts = liveDistrictsOf([...windows, ...watchedOnly]);
  if (districts.size === 0) return NO_DISTRICT_WORK;

  // An unreadable clock is no mark, so only districts with a live member run.
  const minute = Number.isFinite(nowMs) ? new Date(nowMs).getUTCMinutes() : Number.NaN;
  const forcedLook = minute % DISTRICT_FORCED_LOOK_MINUTES === 0;
  const quietMark = minute % DISTRICT_QUIET_CADENCE_MINUTES === 0;
  const due = new Map<string, LiveWindowEntry[]>();
  for (const [districtKey, members] of districts) {
    if (quietMark || members.some((member) => liveEventKeys.has(member.eventKey))) due.set(districtKey, members);
  }
  // Nothing due: nothing is spent.
  if (due.size === 0) return NO_DISTRICT_WORK;

  // A watched calendar window must prove a played match.
  const needsProof = (member: LiveWindowEntry): boolean => member.inferred && !liveEventKeys.has(member.eventKey);

  // One cursor read for the due districts. In a try because the pass never throws.
  const cursorKeys: string[] = [];
  for (const [districtKey, members] of due) {
    cursorKeys.push(districtRankingsCursorKey(districtKey));
    for (const member of members) {
      cursorKeys.push(eventAwardsCursorKey(member.eventKey));
      if (needsProof(member)) cursorKeys.push(member.eventKey);
    }
  }
  let cursors: Map<string, EventCursor>;
  try {
    cursors = await readCursorRows(env.DB, counter, cursorKeys);
  } catch (err) {
    console.warn(JSON.stringify({ msg: "district-cursor-read-failed", districts: due.size, error: err instanceof Error ? err.message : String(err) }));
    return { districtsConsidered: due.size, districtsRefreshed: 0, districtsUnchanged: 0, districtsFailed: due.size };
  }

  // Drop unproven calendar windows.
  const proven = new Map<string, LiveWindowEntry[]>();
  for (const [districtKey, members] of due) {
    const kept = members.filter((member) => !needsProof(member) || (cursors.get(member.eventKey)?.lastFoldedMatchKey ?? null) !== null);
    if (kept.length > 0) proven.set(districtKey, kept);
  }
  if (proven.size === 0) return NO_DISTRICT_WORK;

  // Checked once, before any TBA request.
  if (options.isSuspended !== undefined) {
    let suspended = true;
    let reason: string | undefined;
    try {
      suspended = await options.isSuspended();
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    if (suspended) {
      console.warn(JSON.stringify({ msg: "district-pass-suspended", districts: proven.size, ...(reason === undefined ? {} : { error: reason }) }));
      return NO_DISTRICT_WORK;
    }
  }

  let districtsRefreshed = 0;
  let districtsUnchanged = 0;
  let districtsFailed = 0;

  for (const [districtKey, memberWindows] of proven) {
    try {
      if (!DISTRICT_KEY_PATTERN.test(districtKey)) {
        districtsFailed++;
        console.warn(JSON.stringify({ msg: "district-key-rejected", districtKey }));
        continue;
      }

      const cursorKey = districtRankingsCursorKey(districtKey);
      const cursor = cursors.get(cursorKey) ?? emptyCursor(cursorKey);

      // Step 1. Rankings first, before any R2 read. No ETag on a forced look.
      counter.spend(1);
      const poll = await pollDistrictRankings(tbaCtx, districtKey, forcedLook ? undefined : (cursor.tbaEtag ?? undefined));

      // Each event is in at most one of these three.
      const awardsInHand = new Map<string, AwardsListInHand>();
      const awardsNotModified = new Set<string>();
      const awardsFailed = new Set<string>();

      /**
       * One awards request. A failure is no news for this event, not a failed district. The logged
       * reason never holds the TBA key or the payload.
       */
      const askAwards = async (eventKey: string, cachedEtag: string | undefined): Promise<void> => {
        counter.spend(1);
        let awardsPoll: TbaConditionalBody;
        try {
          awardsPoll = await pollEventAwards(tbaCtx, eventKey, cachedEtag);
        } catch (err) {
          awardsFailed.add(eventKey);
          console.warn(JSON.stringify({ msg: "district-awards-poll-failed", districtKey, eventKey, reason: err instanceof Error ? err.message : String(err) }));
          return;
        }
        if (awardsPoll.status === "not-modified") {
          awardsNotModified.add(eventKey);
          return;
        }
        const parsed = tbaEventAwardsResponseSchema.safeParse(awardsPoll.body);
        if (!parsed.success) {
          awardsFailed.add(eventKey);
          console.warn(JSON.stringify({ msg: "district-awards-poll-failed", districtKey, eventKey, reason: "the awards response failed the schema" }));
          return;
        }
        // A `null` body is TBA's "no awards structure yet": an empty list.
        awardsInHand.set(eventKey, { awards: parsed.data ?? [], etag: awardsPoll.etag ?? null });
      };

      // Step 2. Members with an awards cursor row are asked conditionally. A null ETag asks without
      // one.
      for (const entry of memberWindows) {
        if (!EVENT_KEY_PATTERN.test(entry.eventKey)) continue;
        const awardsCursor = cursors.get(eventAwardsCursorKey(entry.eventKey));
        if (awardsCursor === undefined) continue;
        await askAwards(entry.eventKey, awardsCursor.tbaEtag ?? undefined);
      }

      // Step 3, the gate. A changed list passes it, since a finished event's matches and rankings go
      // 304 and a late award would otherwise wait for a forced look.
      const observedAny = memberWindows.some((entry) => matchDerivedState.has(entry.eventKey));
      const awardsListChanged = awardsInHand.size > 0;
      if (!forcedLook && poll.status === "not-modified" && !observedAny && !awardsListChanged) {
        districtsUnchanged++;
        continue;
      }

      // Step 4.
      const artifactKeyString = districtDetailKey(districtKey);
      const existingText = await readArtifactObject(env, counter, artifactKeyString);
      if (existingText === undefined) {
        districtsFailed++;
        console.warn(JSON.stringify({ msg: "district-artifact-missing", districtKey, key: artifactKeyString }));
        continue;
      }
      const existing: DistrictArtifact = DistrictArtifactSchema.parse(JSON.parse(existingText));

      // Step 5, forced look only. Catch up rows join `cursors`, so later steps read them like a
      // member's.
      const catchUpEventKeys: string[] = [];
      if (forcedLook) {
        const districtMemberKeys = new Set(memberWindows.map((entry) => entry.eventKey));
        const candidates = catchUpCandidates(existing, districtMemberKeys);
        if (candidates.length > 0) {
          const rows = await readCursorRows(
            env.DB,
            counter,
            candidates.map((candidate) => eventAwardsCursorKey(candidate.eventKey))
          );
          for (const [key, row] of rows) cursors.set(key, row);
          for (const candidate of orderCatchUp(candidates, cursors).slice(0, DISTRICT_AWARDS_CATCH_UP_MAX)) catchUpEventKeys.push(candidate.eventKey);
        }
      }
      const catchUpSet = new Set(catchUpEventKeys);

      // Step 6. The state map and the lists the merge will read.
      const eventState = new Map<string, DistrictEventState>();
      const eventAwards = new Map<string, readonly DistrictEventAwardInput[]>();
      // Lists unchanged for an hour, judged on the row as it stood before this tick.
      const settledAwardEvents = new Set<string>();
      // The same test at 12 hours.
      const longSettledAwardEvents = new Set<string>();
      // Failed asks whose flag still waits get a retry marker.
      const retryMarkerEvents: string[] = [];

      /** Hands a list to the merge and marks it settled if its cursor row says so. */
      const handToMerge = (eventKey: string): void => {
        const inHand = awardsInHand.get(eventKey);
        if (inHand === undefined) return;
        eventAwards.set(eventKey, inHand.awards);
        const storedAwards = cursors.get(eventAwardsCursorKey(eventKey));
        if (awardsListSettled(storedAwards?.tbaEtag, storedAwards?.lastAdvancedAt, inHand.etag, nowMs)) settledAwardEvents.add(eventKey);
        if (awardsListSettled(storedAwards?.tbaEtag, storedAwards?.lastAdvancedAt, inHand.etag, nowMs, AWARDS_SETTLE_WITHOUT_IMPACT_MS)) longSettledAwardEvents.add(eventKey);
      };

      for (const entry of memberWindows) {
        const eventKey = entry.eventKey;
        const published = publishedStateFor(existing, eventKey);
        const observed = matchDerivedState.get(eventKey);
        // Nothing known about this event: publish no default.
        if (observed === undefined && published === undefined) continue;
        // No row for this event (registered since the last republish). Drop it here, or
        // `applyDistrictEventState` refuses. Its ETag is not stored.
        if (!artifactCarriesEvent(existing, eventKey)) continue;

        const matchDerived: MatchDerivedEventState =
          observed ?? {
            qualMatchesPlayed: published!.qualMatchesPlayed,
            qualMatchesTotal: published!.qualMatchesTotal,
            alliancesPicked: published!.alliancesPicked,
            playoffsDone: published!.playoffsDone,
          };

        // Awards never un-post. Only the shared merge can raise the flag.
        const carriedFlag = published?.awardsPosted === true;
        const hasAwardsRow = cursors.has(eventAwardsCursorKey(eventKey));

        if (!awardsInHand.has(eventKey) && !awardsFailed.has(eventKey) && EVENT_KEY_PATTERN.test(eventKey)) {
          // Unconditional ask, in three cases. The first two need the flag still waiting with no
          // list in hand, so the merge can read it against this tick's rankings.
          const waitingWithNoList = !carriedFlag && (awardsNotModified.has(eventKey) || !hasAwardsRow);
          // 1: the playoffs are done.
          const playoffsDone = matchDerived.playoffsDone;
          // 2: forced look, window ended. Playoffs that ran past the window leave `playoffsDone`
          // false with nothing left to observe it.
          const endedOnForcedLook = forcedLook && entry.endMs <= nowMs;
          // 3: the publisher set the flag, so there is no row yet. One ask creates it.
          const neverAsked = carriedFlag && !hasAwardsRow;
          if ((waitingWithNoList && (playoffsDone || endedOnForcedLook)) || neverAsked) await askAwards(eventKey, undefined);
        }

        eventState.set(eventKey, DistrictEventStateSchema.parse({ ...matchDerived, awardsPosted: carriedFlag }));

        // Every list in hand is merged, so winners are recorded at once.
        handToMerge(eventKey);
        if (awardsFailed.has(eventKey) && !carriedFlag) retryMarkerEvents.push(eventKey);
      }

      // Catch up events are asked once with no ETag. Nothing was observed, so they are not in the
      // state map.
      for (const eventKey of catchUpEventKeys) {
        await askAwards(eventKey, undefined);
        handToMerge(eventKey);
        if (awardsFailed.has(eventKey)) retryMarkerEvents.push(eventKey);
      }

      // Step 7. Keep the existing stamp so the comparison measures content only.
      const candidate =
        poll.status === "ok"
          ? applyDistrictRankings({ artifact: existing, rankings: poll.body, generation: existing.generation, computedAt: existing.computedAt, eventState, eventAwards, settledAwardEvents, longSettledAwardEvents })
          : applyDistrictEventState({ artifact: existing, eventState, eventAwards, settledAwardEvents, longSettledAwardEvents, generation: existing.generation, computedAt: existing.computedAt });

      // Step 8. A member's row is written only when its list changed, so its settle clock keeps
      // running. A catch up row is always written, so the order rotates.
      const awardsCursorWrites: EventCursor[] = [];
      const written = new Set<string>();
      for (const eventKey of eventAwards.keys()) {
        // The ETag of the merged list, stamped with this tick as its change time.
        const awardsKey = eventAwardsCursorKey(eventKey);
        const stored = cursors.get(awardsKey);
        const etag = awardsInHand.get(eventKey)!.etag;
        if (awardsListChangedNow(stored, etag)) {
          awardsCursorWrites.push({ ...(stored ?? emptyCursor(awardsKey)), tbaEtag: etag, lastPolledAt: nowIso, lastAdvancedAt: nowIso });
          written.add(eventKey);
        }
      }
      for (const eventKey of retryMarkerEvents) {
        // The retry marker: a null ETag, never the failed response's.
        const awardsKey = eventAwardsCursorKey(eventKey);
        const stored = cursors.get(awardsKey);
        if (stored === undefined || stored.tbaEtag !== null || catchUpSet.has(eventKey)) {
          awardsCursorWrites.push({ ...(stored ?? emptyCursor(awardsKey)), tbaEtag: null, lastPolledAt: nowIso });
          written.add(eventKey);
        }
      }
      for (const eventKey of catchUpEventKeys) {
        // Same list as stored: only the time asked moves.
        if (written.has(eventKey)) continue;
        const awardsKey = eventAwardsCursorKey(eventKey);
        awardsCursorWrites.push({ ...(cursors.get(awardsKey) ?? emptyCursor(awardsKey)), lastPolledAt: nowIso });
      }

      // Cursors are written last: caching an ETag before a failing put would get a 304 and leave the
      // artifact stale. Awards cursors go before the rankings cursor (file header, step 8).
      const writeCursors = async (): Promise<void> => {
        for (const awardsCursor of awardsCursorWrites) {
          counter.spend(1);
          await writeEventCursor(env.DB, awardsCursor);
        }
        if (poll.status === "ok" && poll.etag !== undefined && poll.etag !== cursor.tbaEtag) {
          counter.spend(1);
          await writeEventCursor(env.DB, { ...cursor, tbaEtag: poll.etag, lastPolledAt: nowIso });
        }
      };

      // Both sides come from the same schema parse, so key order matches and a false "unchanged" is
      // impossible.
      if (JSON.stringify(candidate) === JSON.stringify(existing)) {
        await writeCursors();
        districtsUnchanged++;
        continue;
      }

      const bytes = await writeDistrictArtifactObject(env, counter, districtKey, { ...candidate, generation: stamp.generation, computedAt: stamp.computedAt });
      await writeCursors();

      districtsRefreshed++;
      console.log(JSON.stringify({ msg: "district-refreshed", districtKey, bytes, teams: candidate.teams.length }));
    } catch (err) {
      districtsFailed++;
      console.warn(JSON.stringify({ msg: "district-refresh-failed", districtKey, error: err instanceof Error ? err.message : String(err) }));
    }
  }

  return { districtsConsidered: proven.size, districtsRefreshed, districtsUnchanged, districtsFailed };
}
