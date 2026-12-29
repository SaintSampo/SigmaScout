/**
 * End of tick pass: resolves each open event's phase, polls TBA rankings and alliances by phase,
 * writes them onto every live algorithm's event artifact, logs changes and stores the phase and
 * ETags in `event_cursor` under `liveIngestCursorKey`.
 *
 * With no fresh match list the stored phase is used, so alliance selection is picked up while no
 * match is played. An ETag is stored only when no algorithm's write was skipped (missing artifact,
 * state mismatch, failure), or the data would be stranded until TBA's ETag changed.
 *
 * It never throws: it runs before `writeTickMeta`. A failure is confined to one endpoint or one
 * event.
 */
import { liveIngestCursorKey } from "../../../packages/harness/stateBaseline.js";
import type { LiveWindowEntry } from "../../../packages/harness/manifestSchemas.js";
import { artifactKey, type EventArtifact } from "../../../packages/harness/pageArtifacts.js";
import { normalizeEventAlliances } from "../../../packages/ingest/alliances.js";
import { normalizeEventRankings } from "../../../packages/ingest/rankings.js";
import { tbaAllianceResponseSchema, tbaEventRankingsResponseSchema } from "../../../packages/ingest/schemas.js";
import { checkLiveEventArtifactShape } from "./artifactShapeCheck.js";
import { readArtifactObject, writeArtifactObject } from "./artifactWriter.js";
import type { Stamp } from "./artifactMerge.js";
import { deriveEventPhase, endpointsToPoll, type EventPhase } from "./eventPhase.js";
import { INGEST_LOG_PRUNE_SQL, INGEST_LOG_RETENTION_DAYS, type LiveTickContext } from "./ingestLog.js";
import { parseLiveIngestState, serializeLiveIngestState, type LiveIngestState } from "./liveIngestState.js";
import { applyOfficialAlliances, applyOfficialRankings } from "./officialStandings.js";
import { readEventCursors, writeEventCursor, type EventCursor } from "./stateStore.js";
import { sortEventKeys, type SubrequestCounter } from "./subrequestCounter.js";
import { EVENT_CONCURRENCY, mapWithConcurrency } from "./boundedConcurrency.js";
import { pollEventAlliances, pollEventRankings, type TbaClientContext } from "./tbaPoll.js";
import type { Env } from "./env.js";

/** D1 allows 100 bound parameters per statement; 90 keys per read leaves headroom. */
const CURSOR_READ_KEYS_PER_STATEMENT = 90;

/** Cursor and ingest state rows for every open window, read once per tick, one subrequest per 90 keys. */
export async function readOpenWindowCursors(db: Env["DB"], counter: SubrequestCounter, windows: readonly LiveWindowEntry[]): Promise<Map<string, EventCursor>> {
  const eventKeys = sortEventKeys(windows.map((w) => w.eventKey));
  const keys = [...eventKeys, ...eventKeys.map((eventKey) => liveIngestCursorKey(eventKey))];
  const merged = new Map<string, EventCursor>();
  // An empty list still costs one subrequest, so pinned counts do not depend on it.
  const chunkCount = Math.max(1, Math.ceil(keys.length / CURSOR_READ_KEYS_PER_STATEMENT));
  for (let i = 0; i < chunkCount; i++) {
    counter.spend(1);
    const chunk = await readEventCursors(db, keys.slice(i * CURSOR_READ_KEYS_PER_STATEMENT, (i + 1) * CURSOR_READ_KEYS_PER_STATEMENT));
    for (const [key, cursor] of chunk) merged.set(key, cursor);
  }
  return merged;
}

/** What the pass needs of the algorithm context, typed here so it imports nothing from `scheduled.ts`. */
export interface PassAlgorithmContext {
  readonly modules: ReadonlyMap<string, { readonly version: string }>;
  /** Anything but `undefined` suspends every live write. */
  readonly mismatch: unknown;
}

export interface LiveEventPassOptions {
  /** Every open window, foldable and probe. */
  readonly windows: readonly LiveWindowEntry[];
  /** From `readOpenWindowCursors`. */
  readonly cursors: ReadonlyMap<string, EventCursor>;
  readonly live: LiveTickContext;
  readonly nowIso: string;
  readonly tbaCtx: TbaClientContext;
  /** Loaded lazily, so a tick that polls nothing never pays for it. */
  readonly algorithmContext: () => Promise<PassAlgorithmContext>;
  /** Written onto every artifact the pass rewrites. */
  readonly stamp: Stamp;
}

export interface LiveEventPassResult {
  /** Official data requests that completed, 304 or 200. */
  readonly officialDataPolled: number;
  /** Event artifacts rewritten. */
  readonly officialDataWritten: number;
}

/** For returns that skip the pass. */
export const NO_OFFICIAL_DATA: LiveEventPassResult = { officialDataPolled: 0, officialDataWritten: 0 };

type OfficialEndpoint = "rankings" | "alliances";

/** One endpoint's non empty 200, waiting to be merged. */
interface Gathered {
  readonly endpoint: OfficialEndpoint;
  /** Ranked teams or alliances, for the log row. */
  readonly count: number;
  readonly etag: string | null;
  readonly lastModified: string | undefined;
  readonly apply: (artifact: EventArtifact) => EventArtifact;
  /** This endpoint's share of an artifact as text, for comparison. */
  readonly projection: (artifact: EventArtifact) => string;
}

function rankingsProjection(artifact: EventArtifact): string {
  return JSON.stringify({
    teams: artifact.teams.map((row) => [row.teamKey, row.rank ?? null, row.record ?? null, row.rp ?? null]),
    standings: artifact.standings ?? null,
  });
}

function alliancesProjection(artifact: EventArtifact): string {
  return JSON.stringify(artifact.alliances ?? null);
}

function warnOfficialDataFailed(eventKey: string, endpoint: string, error: unknown): void {
  console.warn(JSON.stringify({ msg: "official-data-failed", endpoint, eventKey, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
}

export async function runLiveEventPass(env: Env, counter: SubrequestCounter, options: LiveEventPassOptions): Promise<LiveEventPassResult> {
  const { cursors, live, nowIso, tbaCtx, stamp } = options;
  const nowMs = Date.parse(nowIso);
  let officialDataPolled = 0;
  let officialDataWritten = 0;

  // The try stays inside the per event function, so a throw is confined to that event.
  await mapWithConcurrency(sortEventKeys(options.windows.map((w) => w.eventKey)), EVENT_CONCURRENCY, async (eventKey) => {
    try {
      const stateKey = liveIngestCursorKey(eventKey);
      const stored = parseLiveIngestState(cursors.get(stateKey)?.lastFoldedMatchKey);
      const facts = live.phaseFacts.get(eventKey);
      const derivePhase = (current: EventPhase, alliancesKnown: boolean): EventPhase => {
        if (facts !== undefined) return deriveEventPhase(facts, alliancesKnown);
        // With no fresh list, only the alliances answer can move the phase.
        return current === "quals-complete" && alliancesKnown ? "alliances-posted" : current;
      };
      const phase = derivePhase(stored.phase, stored.alliancesSeen);
      let state: LiveIngestState = { ...stored, phase };
      live.ingest.setPhase(eventKey, phase);

      const wanted = endpointsToPoll(phase, state, nowMs);

      // Gather: one conditional request per wanted endpoint.
      const gathered: Gathered[] = [];

      if (wanted.rankings) {
        try {
          counter.spend(1);
          const poll = await pollEventRankings(tbaCtx, eventKey, state.rankingsEtag ?? undefined);
          officialDataPolled++;
          if (poll.status === "ok") {
            const normalized = normalizeEventRankings(tbaEventRankingsResponseSchema.parse(poll.body), eventKey);
            if (normalized.length === 0) {
              // Empty is a real answer: keep the ETag, write nothing.
              state = { ...state, rankingsEtag: poll.etag ?? null };
            } else {
              gathered.push({
                endpoint: "rankings",
                count: normalized.length,
                etag: poll.etag ?? null,
                lastModified: poll.lastModified,
                apply: (artifact) => applyOfficialRankings(artifact, normalized),
                projection: rankingsProjection,
              });
            }
          }
        } catch (error) {
          warnOfficialDataFailed(eventKey, "rankings", error);
          live.ingest.failure(eventKey, "rankings", error);
        }
      }

      if (wanted.alliances) {
        try {
          counter.spend(1);
          const poll = await pollEventAlliances(tbaCtx, eventKey, state.alliancesEtag ?? undefined);
          officialDataPolled++;
          if (poll.status === "ok") {
            const normalized = normalizeEventAlliances(tbaAllianceResponseSchema.parse(poll.body));
            if (normalized.length === 0) {
              state = { ...state, alliancesEtag: poll.etag ?? null };
            } else {
              gathered.push({
                endpoint: "alliances",
                count: normalized.length,
                etag: poll.etag ?? null,
                lastModified: poll.lastModified,
                apply: (artifact) => applyOfficialAlliances(artifact, normalized),
                projection: alliancesProjection,
              });
            }
          }
        } catch (error) {
          warnOfficialDataFailed(eventKey, "alliances", error);
          live.ingest.failure(eventKey, "alliances", error);
        }
      }

      // Apply: at most one read and one write per algorithm.
      if (gathered.length > 0) {
        let skippedAlgorithm = false;
        let failed = false;
        const wrote = new Set<OfficialEndpoint>();
        try {
          const { modules, mismatch } = await options.algorithmContext();
          if (mismatch !== undefined) {
            // Store no ETag while skipping the write.
            skippedAlgorithm = true;
          } else {
            for (const [algorithmId, algorithm] of modules) {
              const params = { page: "event" as const, eventKey, algorithmId, version: algorithm.version };
              const text = await readArtifactObject(env, counter, artifactKey(params));
              let existing: EventArtifact | undefined;
              if (text !== undefined) {
                try {
                  existing = checkLiveEventArtifactShape(JSON.parse(text));
                } catch {
                  existing = undefined;
                }
              }
              if (existing === undefined) {
                skippedAlgorithm = true;
                continue;
              }
              let next: EventArtifact = existing;
              for (const item of gathered) next = item.apply(next);
              const changed = gathered.filter((item) => item.projection(next) !== item.projection(existing));
              if (changed.length === 0) continue;
              await writeArtifactObject(env, counter, "event", params, { ...next, generation: stamp.generation, computedAt: stamp.computedAt });
              officialDataWritten++;
              for (const item of changed) wrote.add(item.endpoint);
            }
          }
        } catch (error) {
          failed = true;
          for (const item of gathered) {
            warnOfficialDataFailed(eventKey, item.endpoint, error);
            live.ingest.failure(eventKey, item.endpoint, error);
          }
        }
        for (const item of gathered) {
          if (!skippedAlgorithm && !failed) {
            const changedAt = wrote.has(item.endpoint) ? nowIso : undefined;
            state =
              item.endpoint === "rankings"
                ? { ...state, rankingsEtag: item.etag, rankingsSeen: true, ...(changedAt !== undefined ? { rankingsChangedAt: changedAt } : {}) }
                : { ...state, alliancesEtag: item.etag, alliancesSeen: true, ...(changedAt !== undefined ? { alliancesChangedAt: changedAt } : {}) };
          }
          if (wrote.has(item.endpoint)) {
            live.ingest.endpointChanged(eventKey, item.endpoint, { lastModified: item.lastModified, detail: item.endpoint === "rankings" ? { rankedTeams: item.count } : { alliances: item.count } });
            live.ingest.endpointPublished(eventKey, item.endpoint);
          }
        }
      }

      // Alliances arriving moves the phase this tick.
      state = { ...state, phase: derivePhase(state.phase, state.alliancesSeen) };
      live.ingest.setPhase(eventKey, state.phase);

      // Persist the state once, and log a phase change.
      const stateText = serializeLiveIngestState(state);
      if (stateText === serializeLiveIngestState(stored)) return;

      // State is written before the phase row: if the write fails, the next tick retries and the log
      // never holds a transition the state does not.
      counter.spend(1);
      await writeEventCursor(env.DB, {
        eventKey: stateKey,
        tbaEtag: null,
        lastFoldedMatchKey: stateText,
        lastPolledAt: nowIso,
        lastAdvancedAt: null,
        rosterEtag: null,
      });
      if (state.phase === stored.phase) return;
      live.ingest.phaseChanged(eventKey, stored.phase, state.phase);

      if (state.phase === "complete") {
        const cutoff = new Date(Date.parse(nowIso) - INGEST_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
        counter.spend(1);
        await env.DB.prepare(INGEST_LOG_PRUNE_SQL).bind(cutoff).run();
      }
    } catch (error) {
      console.warn(JSON.stringify({ msg: "live-event-pass-failed", eventKey, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
      live.ingest.failure(eventKey, "live-event-pass", error);
    }
  });
  return { officialDataPolled, officialDataWritten };
}
