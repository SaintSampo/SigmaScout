/**
 * Per event state the tick remembers, stored as JSON in the `last_folded_match_key` column of
 * `liveIngestCursorKey(eventKey)`. Parsing never throws: bad values fall back to defaults, so a blob
 * from a later version cannot take down the tick. Keys serialise in a fixed order so a text
 * comparison detects change.
 */
import { EVENT_PHASES, type EventPhase } from "./eventPhase.js";

export interface LiveIngestState {
  readonly phase: EventPhase;
  readonly rankingsEtag: string | null;
  readonly alliancesEtag: string | null;
  readonly rankingsSeen: boolean;
  readonly alliancesSeen: boolean;
  readonly rankingsChangedAt: string | null;
  readonly alliancesChangedAt: string | null;
}

export const DEFAULT_LIVE_INGEST_STATE: LiveIngestState = {
  phase: "no-schedule",
  rankingsEtag: null,
  alliancesEtag: null,
  rankingsSeen: false,
  alliancesSeen: false,
  rankingsChangedAt: null,
  alliancesChangedAt: null,
};

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function parseLiveIngestState(text: string | null | undefined): LiveIngestState {
  if (typeof text !== "string" || text.length === 0) return DEFAULT_LIVE_INGEST_STATE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return DEFAULT_LIVE_INGEST_STATE;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULT_LIVE_INGEST_STATE;
  const record = parsed as Record<string, unknown>;
  const phase = EVENT_PHASES.find((candidate) => candidate === record.phase) ?? DEFAULT_LIVE_INGEST_STATE.phase;
  return {
    phase,
    rankingsEtag: stringOrNull(record.rankingsEtag),
    alliancesEtag: stringOrNull(record.alliancesEtag),
    rankingsSeen: boolOr(record.rankingsSeen, false),
    alliancesSeen: boolOr(record.alliancesSeen, false),
    rankingsChangedAt: stringOrNull(record.rankingsChangedAt),
    alliancesChangedAt: stringOrNull(record.alliancesChangedAt),
  };
}

export function serializeLiveIngestState(state: LiveIngestState): string {
  return JSON.stringify({
    phase: state.phase,
    rankingsEtag: state.rankingsEtag,
    alliancesEtag: state.alliancesEtag,
    rankingsSeen: state.rankingsSeen,
    alliancesSeen: state.alliancesSeen,
    rankingsChangedAt: state.rankingsChangedAt,
    alliancesChangedAt: state.alliancesChangedAt,
  });
}
