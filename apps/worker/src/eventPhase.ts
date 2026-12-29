/**
 * Where an event is in its day, from the match list, and which TBA endpoints to poll in each phase.
 * Pure. `alliances-posted` means a playoff row names both sides or the alliances endpoint returned
 * some. `complete` means every playoff row is played and one colour has two wins in a finals set.
 *
 * A phase can move backward (a tied finals replay adds a row), so nothing may assume it is monotone.
 * `finalsDecided` is stricter than `districtEventState.ts`'s `playoffsDone`: firing early would
 * stop the rankings poll while standings still change.
 */
import { isPlayed } from "../../../packages/ingest/normalize.js";
import type { TbaMatch } from "../../../packages/ingest/schemas.js";
import type { LiveIngestState } from "./liveIngestState.js";

export const EVENT_PHASES = ["no-schedule", "schedule-posted", "quals-in-progress", "quals-complete", "alliances-posted", "playoffs-in-progress", "complete"] as const;
export type EventPhase = (typeof EVENT_PHASES)[number];

/** The counts a phase is derived from. */
export interface LivePhaseFacts {
  readonly qualTotal: number;
  readonly qualPlayed: number;
  readonly playoffTotal: number;
  readonly playoffPlayed: number;
  /** Playoff rows with teams on both sides. A placeholder row is not an alliance selection. */
  readonly playoffWithBothAlliances: number;
  /** One colour holds two or more wins within a single finals set. */
  readonly finalsDecided: boolean;
}

export function deriveLivePhaseFacts(matches: readonly TbaMatch[]): LivePhaseFacts {
  let qualTotal = 0;
  let qualPlayed = 0;
  let playoffTotal = 0;
  let playoffPlayed = 0;
  let playoffWithBothAlliances = 0;
  // finals set number to wins per colour
  const finalsWins = new Map<number, { red: number; blue: number }>();

  for (const match of matches) {
    if (match.comp_level === "qm") {
      qualTotal++;
      if (isPlayed(match)) qualPlayed++;
      continue;
    }
    playoffTotal++;
    if (isPlayed(match)) playoffPlayed++;
    if (match.alliances.red.team_keys.length > 0 && match.alliances.blue.team_keys.length > 0) playoffWithBothAlliances++;
    if (match.comp_level === "f" && (match.winning_alliance === "red" || match.winning_alliance === "blue")) {
      const wins = finalsWins.get(match.set_number) ?? { red: 0, blue: 0 };
      wins[match.winning_alliance]++;
      finalsWins.set(match.set_number, wins);
    }
  }

  let finalsDecided = false;
  for (const wins of finalsWins.values()) if (wins.red >= 2 || wins.blue >= 2) finalsDecided = true;

  return { qualTotal, qualPlayed, playoffTotal, playoffPlayed, playoffWithBothAlliances, finalsDecided };
}

/** `alliancesKnown`: the alliances endpoint has returned some alliance. */
export function deriveEventPhase(facts: LivePhaseFacts, alliancesKnown: boolean): EventPhase {
  if (facts.qualTotal === 0 && facts.playoffTotal === 0) return "no-schedule";

  if (facts.playoffPlayed > 0) {
    return facts.finalsDecided && facts.playoffPlayed === facts.playoffTotal ? "complete" : "playoffs-in-progress";
  }

  if (facts.qualTotal > 0 && facts.qualPlayed < facts.qualTotal) {
    return facts.qualPlayed === 0 ? "schedule-posted" : "quals-in-progress";
  }

  // Quals are all played, or there are none (a playoff only event).
  if (facts.playoffWithBothAlliances > 0 || alliancesKnown) return "alliances-posted";
  return facts.qualTotal > 0 ? "quals-complete" : "schedule-posted";
}

/** How long after an official endpoint last changed it is still worth asking. */
export const OFFICIAL_DATA_SETTLE_MS = 30 * 60 * 1000;

export interface EndpointsToPoll {
  readonly rankings: boolean;
  readonly alliances: boolean;
}

/** Worth polling while never seen, or changed within the settle window. */
function stillSettling(seen: boolean, changedAt: string | null, nowMs: number): boolean {
  if (!seen) return true;
  if (changedAt === null) return false;
  const changedMs = Date.parse(changedAt);
  return !Number.isNaN(changedMs) && nowMs - changedMs < OFFICIAL_DATA_SETTLE_MS;
}

/** Which of TBA's two official endpoints the tick should poll for an event in `phase`. */
export function endpointsToPoll(phase: EventPhase, state: LiveIngestState, nowMs: number): EndpointsToPoll {
  switch (phase) {
    case "no-schedule":
    case "schedule-posted":
      return { rankings: false, alliances: false };
    case "quals-in-progress":
      return { rankings: true, alliances: false };
    case "quals-complete":
    case "alliances-posted":
      return { rankings: true, alliances: true };
    case "playoffs-in-progress":
      return { rankings: stillSettling(state.rankingsSeen, state.rankingsChangedAt, nowMs), alliances: true };
    case "complete":
      return {
        rankings: stillSettling(state.rankingsSeen, state.rankingsChangedAt, nowMs),
        alliances: stillSettling(state.alliancesSeen, state.alliancesChangedAt, nowMs),
      };
  }
}
