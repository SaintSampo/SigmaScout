/**
 * The four event state facts the district ledger reads from a match list. Pure. The fifth,
 * `awardsPosted`, cannot come from matches: `districtRankingsMerge.ts` resolves it.
 * `packages/harness/publishDistricts.ts` derives the same facts from the corpus, and the two must agree.
 *
 *  - `qualMatchesPlayed`: `qm` rows that are played, by `isPlayed`.
 *  - `qualMatchesTotal`: the number of `qm` rows. None gives `null` (unknown length), not 0, which
 *    would read as a complete empty event.
 *  - `alliancesPicked`: some non qual row has teams on both sides. An unfilled bracket row does not
 *    count.
 *  - `playoffsDone`: there are non qual rows, all played, and some final names a winner. A tied
 *    final awaiting replay, or no playoffs at all, is false.
 */
import { isPlayed } from "../../../packages/ingest/normalize.js";
import type { TbaMatch } from "../../../packages/ingest/schemas.js";

/** The four facts a match list can answer. */
export interface MatchDerivedEventState {
  readonly qualMatchesPlayed: number;
  readonly qualMatchesTotal: number | null;
  readonly alliancesPicked: boolean;
  readonly playoffsDone: boolean;
}

export function deriveMatchDerivedEventState(matches: readonly TbaMatch[]): MatchDerivedEventState {
  let qualCount = 0;
  let qualPlayed = 0;
  let nonQualCount = 0;
  let nonQualUnplayed = 0;
  let alliancesPicked = false;
  let finalsDecided = false;

  for (const match of matches) {
    if (match.comp_level === "qm") {
      qualCount++;
      if (isPlayed(match)) qualPlayed++;
      continue;
    }

    nonQualCount++;
    if (!isPlayed(match)) nonQualUnplayed++;
    if (match.alliances.red.team_keys.length > 0 && match.alliances.blue.team_keys.length > 0) alliancesPicked = true;
    if (match.comp_level === "f" && (match.winning_alliance === "red" || match.winning_alliance === "blue")) finalsDecided = true;
  }

  return {
    qualMatchesPlayed: qualPlayed,
    qualMatchesTotal: qualCount === 0 ? null : qualCount,
    alliancesPicked,
    playoffsDone: nonQualCount > 0 && nonQualUnplayed === 0 && finalsDecided,
  };
}
