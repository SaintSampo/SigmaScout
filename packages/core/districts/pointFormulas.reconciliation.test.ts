/**
 * Checks that the district point formulas reproduce TBA's reported values.
 *
 * Skips where `data/corpus.sqlite` is absent, which includes CI, so the pure
 * unit tests of each formula module still matter. Each block asserts its
 * population as well as zero mismatches, so an emptied table cannot pass. A
 * row's tier comes from its own `district_cmp` flag (see `pointModel.ts`).
 */
import { existsSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { openCorpusReadOnly } from "../../corpus/db.js";
import {
  bracketDecisionKey,
  bracketDecisionsFromPlayedMatches,
  BRACKET_REGISTERED_SEASONS,
  DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS,
  playoffPoints,
  routeBracket,
  type BracketResult,
  type DivisionedDcmpObservation,
  type PlayedBracketMatch,
} from "./bracket.js";
import { DISTRICT_REGISTERED_SEASONS } from "./pointModel.js";
import { districtTierWeight, qualPoints } from "./qualPoints.js";
import { selectionPoints } from "./selectionPoints.js";

const CORPUS_PATH = "data/corpus.sqlite";
const CORPUS_AVAILABLE = existsSync(CORPUS_PATH);
const SKIP_MESSAGE = `skipped: ${CORPUS_PATH} not found -- run the ingest pipeline (pnpm ingest:districts, pnpm ingest:rankings, pnpm ingest:alliances) first; a skipped reconciliation proves nothing`;

/** One entry of TBA's verbatim `district_rankings.event_points_raw` JSON array. */
interface EventPointsEntry {
  event_key: string;
  district_cmp: boolean;
  qual_points: number;
  alliance_points: number;
  elim_points: number;
  award_points: number;
}

interface DistrictRankingRow {
  team_key: string;
  event_points_raw: string;
}

interface EventRankingRow {
  event_key: string;
  team_key: string;
  rank: number;
  total_teams: number;
}

interface EventAllianceRow {
  event_key: string;
  alliance_number: number;
  picks: string;
}

interface PlayoffMatchRow {
  event_key: string;
  comp_level: string;
  set_number: number;
  match_number: number;
  winner: string | null;
  red_teams: string;
  blue_teams: string;
}

/** District tier `qual_points` entries per season. A floor: a shrinking scan is a regression. */
const EXPECTED_QUAL_CHECKED: Readonly<Record<number, number>> = {
  2016: 2314,
  2017: 2845,
  2018: 3055,
  2019: 3519,
  2020: 1193,
  2022: 2854,
  2023: 3146,
  2024: 3321,
  2025: 3464,
  2026: 4085,
};

/** Entries with no `event_rankings` row (only 2020 has any). A ceiling per season. */
const MAX_QUAL_UNRESOLVABLE: Readonly<Record<number, number>> = {
  2016: 0,
  2017: 0,
  2018: 0,
  2019: 0,
  2020: 75,
  2022: 0,
  2023: 0,
  2024: 0,
  2025: 0,
  2026: 0,
};

/** Running totals, printed once so the population can be eyeballed. */
const TOTALS: Record<string, number> = {};
function tally(label: string, amount: number): void {
  TOTALS[label] = (TOTALS[label] ?? 0) + amount;
}

afterAll(() => {
  if (!CORPUS_AVAILABLE) return;
  const lines = Object.entries(TOTALS)
    .map(([label, value]) => `  ${label}: ${value}`)
    .join("\n");
  console.log(`[pointFormulas.reconciliation] cross-season totals\n${lines}`);
});

/** Pick slots checked at eight alliance district events. A floor. */
const EXPECTED_SELECTION_CHECKED: Readonly<Record<number, number>> = {
  2016: 1477,
  2017: 1838,
  2018: 1952,
  2019: 2296,
  2020: 825,
  2022: 1731,
  2023: 2255,
  2024: 2380,
  2025: 2473,
  2026: 2982,
};

/**
 * Ceilings on the two selection exclusions: slots with no base tier entry (a
 * non-district team, or a district championship's own alliances) and alliances
 * at events without eight alliances.
 */
const MAX_SELECTION_ABSENT_TEAM_TOTAL = 4014;
const MAX_SELECTION_EXCLUDED_NON_EIGHT_TOTAL = 174;

/** Playoff populations over 2023 to 2026. Checked is a floor; each exclusion is a ceiling. */
const EXPECTED_PLAYOFF_CHECKED = 10_547;
const MAX_PLAYOFF_UNRECONCILABLE_EVENTS = 0;
const MAX_PLAYOFF_EXCLUDED_FOUR_ROBOT = 343;
const MAX_PLAYOFF_PRORATED_THREE_PICK = 1;
const MAX_PLAYOFF_ABSENT_TEAM = 205;

function loadDistrictRankings(db: ReturnType<typeof openCorpusReadOnly>, year: number): DistrictRankingRow[] {
  return db
    .prepare(
      `SELECT dr.team_key, dr.event_points_raw
       FROM district_rankings dr
       JOIN districts d ON d.district_key = dr.district_key
       WHERE d.year = ?`
    )
    .all(year) as DistrictRankingRow[];
}

function loadEventRankings(db: ReturnType<typeof openCorpusReadOnly>, year: number): EventRankingRow[] {
  return db
    .prepare(
      `SELECT er.event_key, er.team_key, er.rank, er.total_teams
       FROM event_rankings er
       JOIN events e ON e.event_key = er.event_key
       WHERE e.year = ?`
    )
    .all(year) as EventRankingRow[];
}

/** `${event_key}|${team_key}` -> that team's qualification rank and the event's field size. */
function indexEventRankings(rows: readonly EventRankingRow[]): Map<string, EventRankingRow> {
  const byKey = new Map<string, EventRankingRow>();
  for (const row of rows) byKey.set(`${row.event_key}|${row.team_key}`, row);
  return byKey;
}

interface QualBlockResult {
  checked: number;
  mismatches: string[];
  unresolvable: string[];
}

function reconcileQualPoints(year: number): QualBlockResult {
  const db = openCorpusReadOnly(CORPUS_PATH);
  let districtRankings: DistrictRankingRow[];
  let eventRankings: EventRankingRow[];
  try {
    districtRankings = loadDistrictRankings(db, year);
    eventRankings = loadEventRankings(db, year);
  } finally {
    db.close();
  }

  const rankingIndex = indexEventRankings(eventRankings);
  const result: QualBlockResult = { checked: 0, mismatches: [], unresolvable: [] };

  for (const row of districtRankings) {
    const entries = JSON.parse(row.event_points_raw) as EventPointsEntry[];
    for (const entry of entries) {
      // This block proves the base tier formula only.
      if (entry.district_cmp) continue;

      const ranking = rankingIndex.get(`${entry.event_key}|${row.team_key}`);
      if (ranking === undefined) {
        result.unresolvable.push(`${year} ${row.team_key} @ ${entry.event_key}`);
        continue;
      }

      result.checked++;
      const expected = qualPoints(ranking.rank, ranking.total_teams);
      if (expected !== entry.qual_points) {
        result.mismatches.push(
          `season ${year} team ${row.team_key} event ${entry.event_key}: rank ${ranking.rank} of ${ranking.total_teams} -> qualPoints expected ${expected}, TBA reported ${entry.qual_points}`
        );
      }
    }
  }

  return result;
}

function loadDistrictEventAlliances(db: ReturnType<typeof openCorpusReadOnly>, year: number): EventAllianceRow[] {
  return db
    .prepare(
      `SELECT ea.event_key, ea.alliance_number, ea.picks
       FROM event_alliances ea
       JOIN events e ON e.event_key = ea.event_key
       WHERE e.year = ? AND e.district_key IS NOT NULL
       ORDER BY ea.event_key, ea.alliance_number`
    )
    .all(year) as EventAllianceRow[];
}

/** Team to event to that team's base tier entry. */
function indexBaseTierEntriesByTeam(rows: readonly DistrictRankingRow[]): Map<string, Map<string, EventPointsEntry>> {
  const byTeam = new Map<string, Map<string, EventPointsEntry>>();
  for (const row of rows) {
    const entries = JSON.parse(row.event_points_raw) as EventPointsEntry[];
    let forTeam = byTeam.get(row.team_key);
    if (forTeam === undefined) {
      forTeam = new Map<string, EventPointsEntry>();
      byTeam.set(row.team_key, forTeam);
    }
    for (const entry of entries) {
      // Base tier only.
      if (entry.district_cmp) continue;
      forTeam.set(entry.event_key, entry);
    }
  }
  return byTeam;
}

interface SelectionBlockResult {
  checked: number;
  mismatches: string[];
  /** Pick slots whose team has no base tier entry: a non-district team. */
  absentTeam: number;
  /** Alliances dropped by the eight-alliance restriction. */
  excludedNonEight: number;
  /** Pick slots with only a dcmp tier entry. */
  dcmpTier: number;
}

/**
 * Checks `selectionPoints` against every pick slot at eight alliance district
 * events. The restriction matters: four alliance events (such as 2022's split
 * day events) use a different point model. It must stay on in committed tests.
 */
function reconcileSelectionPoints(year: number, restrictToEightAlliances = true): SelectionBlockResult {
  const db = openCorpusReadOnly(CORPUS_PATH);
  let alliances: EventAllianceRow[];
  let districtRankings: DistrictRankingRow[];
  try {
    alliances = loadDistrictEventAlliances(db, year);
    districtRankings = loadDistrictRankings(db, year);
  } finally {
    db.close();
  }

  const allianceCountByEvent = new Map<string, number>();
  for (const row of alliances) {
    allianceCountByEvent.set(row.event_key, (allianceCountByEvent.get(row.event_key) ?? 0) + 1);
  }

  const entriesByTeam = indexBaseTierEntriesByTeam(districtRankings);
  const result: SelectionBlockResult = { checked: 0, mismatches: [], absentTeam: 0, excludedNonEight: 0, dcmpTier: 0 };

  // Separates a non-district team from a district championship alliance in the exclusion counts.
  const dcmpEventKeysByTeam = new Map<string, Set<string>>();
  for (const row of districtRankings) {
    const entries = JSON.parse(row.event_points_raw) as EventPointsEntry[];
    for (const entry of entries) {
      if (!entry.district_cmp) continue;
      let keys = dcmpEventKeysByTeam.get(row.team_key);
      if (keys === undefined) {
        keys = new Set<string>();
        dcmpEventKeysByTeam.set(row.team_key, keys);
      }
      keys.add(entry.event_key);
    }
  }

  for (const row of alliances) {
    if (restrictToEightAlliances && allianceCountByEvent.get(row.event_key) !== 8) {
      result.excludedNonEight++;
      continue;
    }

    const picks = JSON.parse(row.picks) as string[];
    for (let pickIndex = 0; pickIndex < picks.length; pickIndex++) {
      const teamKey = picks[pickIndex]!;
      const entry = entriesByTeam.get(teamKey)?.get(row.event_key);
      if (entry === undefined) {
        if (dcmpEventKeysByTeam.get(teamKey)?.has(row.event_key) === true) result.dcmpTier++;
        else result.absentTeam++;
        continue;
      }

      result.checked++;
      const expected = selectionPoints(pickIndex, row.alliance_number);
      if (expected !== entry.alliance_points) {
        result.mismatches.push(
          `season ${year} event ${row.event_key} alliance ${row.alliance_number} pick ${pickIndex} team ${teamKey}: selectionPoints expected ${expected}, TBA reported ${entry.alliance_points}`
        );
      }
    }
  }

  return result;
}

function loadDistrictPlayoffMatches(db: ReturnType<typeof openCorpusReadOnly>, year: number): PlayoffMatchRow[] {
  return db
    .prepare(
      `SELECT m.event_key, m.comp_level, m.set_number, m.match_number, m.winner, m.red_teams, m.blue_teams
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE e.year = ? AND e.district_key IS NOT NULL AND m.comp_level IN ('sf', 'f')`
    )
    .all(year) as PlayoffMatchRow[];
}

/** A real match cannot resolve a winner. The event is counted, not failed. */
class UnreconcilableEventError extends Error {}

interface PlayoffBlockResult {
  checked: number;
  mismatches: string[];
  /** Events whose complete eight alliance bracket reconciled. */
  reconciledEvents: number;
  /** Events with a complete bracket that real matches could not route. */
  unreconcilableEvents: number;
  unreconcilableEventKeys: string[];
  /** Alliances without exactly three picks (backup robot proration). */
  excludedFourRobot: number;
  /** Three pick alliances with unequal `elim_points`: a backup played without being added to `picks`. */
  proratedThreePick: number;
  /** Pick slots whose team has no points entry (a non-district team). */
  absentTeam: number;
}

/** One routed bracket, as handed to a visitor. */
interface RoutedBracketVisit {
  year: number;
  eventKey: string;
  eventAlliances: readonly EventAllianceRow[];
  /** Every decisive sf and f row as an alliance result; a tie has no row. */
  playedRows: readonly PlayedBracketMatch[];
  routed: BracketResult;
  /** This team's entry for the event, if any. */
  entryFor: (teamKey: string) => EventPointsEntry | undefined;
}

/**
 * Routes every complete eight alliance district bracket from its real matches,
 * with the same `routeBracket` and decision map the browser uses, and checks
 * placement points against TBA's `elim_points`.
 *
 * The colour to alliance mapping is a local majority vote, since it tolerates a
 * backup robot missing from `picks` (2024onwat). A backup splits one slot's
 * points, so only three pick alliances are reconciled value by value.
 */
function reconcilePlayoffPoints(year: number, onRouted?: (visit: RoutedBracketVisit) => void): PlayoffBlockResult {
  const db = openCorpusReadOnly(CORPUS_PATH);
  let alliances: EventAllianceRow[];
  let matches: PlayoffMatchRow[];
  let districtRankings: DistrictRankingRow[];
  try {
    alliances = loadDistrictEventAlliances(db, year);
    matches = loadDistrictPlayoffMatches(db, year);
    districtRankings = loadDistrictRankings(db, year);
  } finally {
    db.close();
  }

  // Team to event to entry, at whichever tier.
  const entriesByTeam = new Map<string, Map<string, EventPointsEntry>>();
  for (const row of districtRankings) {
    let forTeam = entriesByTeam.get(row.team_key);
    if (forTeam === undefined) {
      forTeam = new Map<string, EventPointsEntry>();
      entriesByTeam.set(row.team_key, forTeam);
    }
    for (const entry of JSON.parse(row.event_points_raw) as EventPointsEntry[]) {
      forTeam.set(entry.event_key, entry);
    }
  }

  const alliancesByEvent = new Map<string, EventAllianceRow[]>();
  for (const row of alliances) {
    const list = alliancesByEvent.get(row.event_key);
    if (list === undefined) alliancesByEvent.set(row.event_key, [row]);
    else list.push(row);
  }

  const matchesByEvent = new Map<string, PlayoffMatchRow[]>();
  for (const row of matches) {
    const list = matchesByEvent.get(row.event_key);
    if (list === undefined) matchesByEvent.set(row.event_key, [row]);
    else list.push(row);
  }

  const result: PlayoffBlockResult = {
    checked: 0,
    mismatches: [],
    reconciledEvents: 0,
    unreconcilableEvents: 0,
    unreconcilableEventKeys: [],
    excludedFourRobot: 0,
    proratedThreePick: 0,
    absentTeam: 0,
  };

  for (const [eventKey, eventAlliances] of alliancesByEvent) {
    if (eventAlliances.length !== 8) continue;
    const eventMatches = matchesByEvent.get(eventKey);
    if (eventMatches === undefined) continue;

    const sfSets = new Set(eventMatches.filter((m) => m.comp_level === "sf").map((m) => m.set_number));
    const finalMatches = eventMatches.filter((m) => m.comp_level === "f");
    if (sfSets.size !== 13 || finalMatches.length < 2) continue;

    // For mapping a match's colour back to an alliance.
    const allianceByTeam = new Map<string, number>();
    for (const row of eventAlliances) {
      for (const teamKey of JSON.parse(row.picks) as string[]) allianceByTeam.set(teamKey, row.alliance_number);
    }

    /** The alliance most of a colour's teams belong to, or null. */
    function allianceOfColour(teamsJson: string): number | null {
      const votes = new Map<number, number>();
      for (const teamKey of JSON.parse(teamsJson) as string[]) {
        const allianceNumber = allianceByTeam.get(teamKey);
        if (allianceNumber === undefined) continue;
        votes.set(allianceNumber, (votes.get(allianceNumber) ?? 0) + 1);
      }
      let best: number | null = null;
      let bestVotes = 0;
      for (const [allianceNumber, count] of votes) {
        if (count > bestVotes) {
          best = allianceNumber;
          bestVotes = count;
        }
      }
      return best;
    }

    let routed;
    const playedRows: PlayedBracketMatch[] = [];
    try {
      // A tie carries no row, as in the browser.
      for (const row of eventMatches) {
        if (row.winner !== "red" && row.winner !== "blue") continue;
        const winningAllianceNumber = allianceOfColour(row.winner === "red" ? row.red_teams : row.blue_teams);
        if (winningAllianceNumber === null) {
          throw new UnreconcilableEventError(
            `${eventKey} ${row.comp_level}${row.set_number} match ${row.match_number}: the winning colour maps to no alliance`
          );
        }
        playedRows.push({
          compLevel: row.comp_level,
          setNumber: row.set_number,
          matchNumber: row.match_number,
          winningAllianceNumber,
        });
      }
      const decisions = bracketDecisionsFromPlayedMatches(playedRows);

      routed = routeBracket((allianceA, allianceB, setId, matchNumber) => {
        const winningAlliance = decisions.get(bracketDecisionKey(setId, matchNumber));
        if (winningAlliance === undefined) {
          throw new UnreconcilableEventError(`${eventKey} ${setId} match ${matchNumber} has no decisive result`);
        }
        if (winningAlliance !== allianceA && winningAlliance !== allianceB) {
          throw new UnreconcilableEventError(
            `${eventKey} ${setId}: winning colour maps to alliance ${winningAlliance}, not ${allianceA} or ${allianceB}`
          );
        }
        return winningAlliance;
      });
    } catch (error) {
      if (error instanceof UnreconcilableEventError) {
        result.unreconcilableEvents++;
        result.unreconcilableEventKeys.push(eventKey);
        continue;
      }
      throw error;
    }

    result.reconciledEvents++;
    onRouted?.({
      year,
      eventKey,
      eventAlliances,
      playedRows,
      routed,
      entryFor: (teamKey) => entriesByTeam.get(teamKey)?.get(eventKey),
    });

    for (const row of eventAlliances) {
      const picks = JSON.parse(row.picks) as string[];
      if (picks.length !== 3) {
        result.excludedFourRobot++;
        continue;
      }
      const placement = routed.placementByAlliance.get(row.alliance_number)!;
      const resolved: { teamKey: string; tier: "district" | "dcmp"; observed: number }[] = [];
      for (const teamKey of picks) {
        const entry = entriesByTeam.get(teamKey)?.get(eventKey);
        if (entry === undefined) {
          result.absentTeam++;
          continue;
        }
        resolved.push({ teamKey, tier: entry.district_cmp ? "dcmp" : "district", observed: entry.elim_points });
      }
      if (resolved.length === 0) continue;

      const observedValues = new Set(resolved.map((r) => r.observed));
      if (observedValues.size > 1) {
        // A backup played without being listed in `picks` (2024onwat). The full
        // value players still prove the placement, so check the highest only.
        result.proratedThreePick++;
        const expected = playoffPoints(year, resolved[0]!.tier, placement);
        const highest = Math.max(...resolved.map((r) => r.observed));
        if (highest !== expected) {
          result.mismatches.push(
            `season ${year} event ${eventKey} alliance ${row.alliance_number} (prorated, values ${resolved
              .map((r) => `${r.teamKey}=${r.observed}`)
              .join(", ")}): routed placement ${placement} -> playoffPoints expected ${expected}, highest observed ${highest}`
          );
        }
        continue;
      }

      for (const { teamKey, tier, observed } of resolved) {
        result.checked++;
        const expected = playoffPoints(year, tier, placement);
        if (expected !== observed) {
          result.mismatches.push(
            `season ${year} event ${eventKey} alliance ${row.alliance_number} team ${teamKey} (${tier}): routed placement ${placement} -> playoffPoints expected ${expected}, TBA reported ${observed}`
          );
        }
      }
    }
  }

  return result;
}

/**
 * Re-measures `DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS` from the corpus:
 * alliance count, alliance number, point value, count.
 */
function measureDivisionedDcmpObservations(): {
  table: Map<number, Map<number, Map<number, number>>>;
  parentEvents: number;
  unresolvedAlliances: number;
  proratedAlliances: number;
} {
  const table = new Map<number, Map<number, Map<number, number>>>();
  let parentEvents = 0;
  let unresolvedAlliances = 0;
  let proratedAlliances = 0;

  const db = openCorpusReadOnly(CORPUS_PATH);
  try {
    for (const year of BRACKET_REGISTERED_SEASONS) {
      const alliances = loadDistrictEventAlliances(db, year);
      const districtRankings = loadDistrictRankings(db, year);
      const weight = districtTierWeight(year, "dcmp");

      const dcmpEntriesByTeam = new Map<string, Map<string, EventPointsEntry>>();
      for (const row of districtRankings) {
        let forTeam = dcmpEntriesByTeam.get(row.team_key);
        if (forTeam === undefined) {
          forTeam = new Map<string, EventPointsEntry>();
          dcmpEntriesByTeam.set(row.team_key, forTeam);
        }
        for (const entry of JSON.parse(row.event_points_raw) as EventPointsEntry[]) {
          if (entry.district_cmp) forTeam.set(entry.event_key, entry);
        }
      }

      const byEvent = new Map<string, EventAllianceRow[]>();
      for (const row of alliances) {
        const list = byEvent.get(row.event_key);
        if (list === undefined) byEvent.set(row.event_key, [row]);
        else list.push(row);
      }

      for (const [eventKey, eventAlliances] of byEvent) {
        const allianceCount = eventAlliances.length;
        if (allianceCount === 8) continue;
        parentEvents++;

        for (const row of eventAlliances) {
          const values = new Set<number>();
          for (const teamKey of JSON.parse(row.picks) as string[]) {
            const entry = dcmpEntriesByTeam.get(teamKey)?.get(eventKey);
            if (entry !== undefined) values.add(entry.elim_points / weight);
          }
          if (values.size === 0) {
            unresolvedAlliances++;
            continue;
          }
          if (values.size > 1) {
            proratedAlliances++;
            continue;
          }
          const points = [...values][0]!;
          let byNumber = table.get(allianceCount);
          if (byNumber === undefined) {
            byNumber = new Map<number, Map<number, number>>();
            table.set(allianceCount, byNumber);
          }
          let byPoints = byNumber.get(row.alliance_number);
          if (byPoints === undefined) {
            byPoints = new Map<number, number>();
            byNumber.set(row.alliance_number, byPoints);
          }
          byPoints.set(points, (byPoints.get(points) ?? 0) + 1);
        }
      }
    }
  } finally {
    db.close();
  }

  return { table, parentEvents, unresolvedAlliances, proratedAlliances };
}

describe.each(DISTRICT_REGISTERED_SEASONS)("season %i district point formula reconciliation", (year) => {
  if (!CORPUS_AVAILABLE) {
    it.skip(SKIP_MESSAGE, () => {});
    return;
  }

  it(`qualPoints(rank, fieldSize) reproduces every resolvable district-tier qual_points TBA reported in ${year}`, () => {
    const { checked, mismatches, unresolvable } = reconcileQualPoints(year);
    tally("qual.checked", checked);
    tally("qual.unresolvable", unresolvable.length);
    tally("qual.mismatches", mismatches.length);
    console.log(
      `[qual ${year}] checked=${checked} mismatches=${mismatches.length} unresolvable=${unresolvable.length}`
    );

    expect(
      mismatches,
      `${mismatches.length} qualification mismatch(es) in ${year}:\n${mismatches.slice(0, 20).join("\n")}`
    ).toEqual([]);

    // Population floor.
    expect(
      checked,
      `season ${year} checked only ${checked} district-tier qual_points entries, below the ${EXPECTED_QUAL_CHECKED[year]} measured on 2026-09-25 — an ingest regression shrank the scan`
    ).toBeGreaterThanOrEqual(EXPECTED_QUAL_CHECKED[year]!);

    // Unresolvable ceiling.
    expect(
      unresolvable.length,
      `season ${year} has ${unresolvable.length} district-tier entries with no event_rankings row (ceiling ${MAX_QUAL_UNRESOLVABLE[year]}):\n${unresolvable.slice(0, 20).join("\n")}`
    ).toBeLessThanOrEqual(MAX_QUAL_UNRESOLVABLE[year]!);

    // Guard against an empty scan.
    expect(checked).toBeGreaterThan(0);
  });

  it(`selectionPoints(pickIndex, allianceNumber) reproduces every resolvable alliance_points TBA reported at ${year}'s eight-alliance district events`, () => {
    const { checked, mismatches, absentTeam, excludedNonEight, dcmpTier } = reconcileSelectionPoints(year);
    tally("selection.checked", checked);
    tally("selection.mismatches", mismatches.length);
    tally("selection.absentTeam", absentTeam);
    tally("selection.excludedNonEight", excludedNonEight);
    tally("selection.dcmpTier", dcmpTier);
    console.log(
      `[selection ${year}] checked=${checked} mismatches=${mismatches.length} absentTeam=${absentTeam} excludedNonEightAlliances=${excludedNonEight} dcmpTierSlots=${dcmpTier}`
    );

    expect(
      mismatches,
      `${mismatches.length} selection mismatch(es) in ${year}:\n${mismatches.slice(0, 20).join("\n")}`
    ).toEqual([]);

    // Population floor.
    expect(
      checked,
      `season ${year} checked only ${checked} pick slots, below the ${EXPECTED_SELECTION_CHECKED[year]} measured on 2026-09-25 — an ingest regression shrank the scan`
    ).toBeGreaterThanOrEqual(EXPECTED_SELECTION_CHECKED[year]!);

    // Guard against an empty scan.
    expect(checked).toBeGreaterThan(0);
  });
});

describe.each(BRACKET_REGISTERED_SEASONS)("season %i playoff bracket reconciliation", (year) => {
  if (!CORPUS_AVAILABLE) {
    it.skip(SKIP_MESSAGE, () => {});
    return;
  }

  it(`routing ${year}'s real eight-alliance district brackets reproduces every resolvable elim_points TBA reported`, () => {
    const result = reconcilePlayoffPoints(year);
    tally("playoff.checked", result.checked);
    tally("playoff.mismatches", result.mismatches.length);
    tally("playoff.reconciledEvents", result.reconciledEvents);
    tally("playoff.unreconcilableEvents", result.unreconcilableEvents);
    tally("playoff.excludedFourRobotAlliances", result.excludedFourRobot);
    tally("playoff.proratedThreePickAlliances", result.proratedThreePick);
    tally("playoff.absentTeam", result.absentTeam);
    console.log(
      `[playoff ${year}] events=${result.reconciledEvents} unreconcilable=${result.unreconcilableEvents} checked=${result.checked} mismatches=${result.mismatches.length} excludedFourRobotAlliances=${result.excludedFourRobot} proratedThreePick=${result.proratedThreePick} absentTeam=${result.absentTeam}`
    );

    expect(
      result.mismatches,
      `${result.mismatches.length} playoff mismatch(es) in ${year}:\n${result.mismatches.slice(0, 20).join("\n")}`
    ).toEqual([]);
    expect(result.reconciledEvents, `season ${year} reconciled no complete brackets at all`).toBeGreaterThan(0);
    expect(result.checked).toBeGreaterThan(0);
  });
});

describe("playoff bracket populations and the divisioned-dcmp fallback, across 2023 through 2026", () => {
  if (!CORPUS_AVAILABLE) {
    it.skip(SKIP_MESSAGE, () => {});
    return;
  }

  it("reconciles at least 400 complete eight-alliance district brackets, with both exclusions pinned", () => {
    let checked = 0;
    let reconciledEvents = 0;
    let unreconcilableEvents = 0;
    const unreconcilableEventKeys: string[] = [];
    let excludedFourRobot = 0;
    let proratedThreePick = 0;
    let absentTeam = 0;
    for (const year of BRACKET_REGISTERED_SEASONS) {
      const result = reconcilePlayoffPoints(year);
      checked += result.checked;
      reconciledEvents += result.reconciledEvents;
      unreconcilableEvents += result.unreconcilableEvents;
      unreconcilableEventKeys.push(...result.unreconcilableEventKeys);
      excludedFourRobot += result.excludedFourRobot;
      proratedThreePick += result.proratedThreePick;
      absentTeam += result.absentTeam;
    }
    console.log(
      `[playoff totals] reconciledEvents=${reconciledEvents} unreconcilableEvents=${unreconcilableEvents} checked=${checked} excludedFourRobotAlliances=${excludedFourRobot} proratedThreePick=${proratedThreePick} absentTeam=${absentTeam}`
    );

    expect(
      reconciledEvents,
      `only ${reconciledEvents} complete eight-alliance district brackets reconciled across 2023 through 2026, below the 400 floor`
    ).toBeGreaterThanOrEqual(400);
    expect(
      unreconcilableEvents,
      `${unreconcilableEvents} complete bracket(s) could not be routed from their real matches, above the ceiling of ${MAX_PLAYOFF_UNRECONCILABLE_EVENTS}: ${unreconcilableEventKeys.join(", ")}`
    ).toBeLessThanOrEqual(MAX_PLAYOFF_UNRECONCILABLE_EVENTS);
    expect(
      excludedFourRobot,
      `${excludedFourRobot} alliances were excluded for carrying a backup robot, above the ${MAX_PLAYOFF_EXCLUDED_FOUR_ROBOT} measured during execution`
    ).toBeLessThanOrEqual(MAX_PLAYOFF_EXCLUDED_FOUR_ROBOT);
    expect(
      proratedThreePick,
      `${proratedThreePick} three-pick alliances show a prorated split, above the ${MAX_PLAYOFF_PRORATED_THREE_PICK} measured during execution`
    ).toBeLessThanOrEqual(MAX_PLAYOFF_PRORATED_THREE_PICK);
    expect(
      absentTeam,
      `${absentTeam} pick slots have no event_points entry, above the ${MAX_PLAYOFF_ABSENT_TEAM} measured during execution`
    ).toBeLessThanOrEqual(MAX_PLAYOFF_ABSENT_TEAM);
    expect(checked).toBeGreaterThanOrEqual(EXPECTED_PLAYOFF_CHECKED);
  });

  it("pays a losing finalist the base second place value, never more, and every row at base 25 sits on the winning alliance (quick task 261009-tx8)", () => {
    // The 2026 manual (11.1.3) pays 5 per Finals match won, which would let a
    // losing finalist that won one reach 25 (75 at DCMP). TBA does not pay that.
    // `PLAYOFF_PLACEMENT_MAX_POINTS` keeps 25 as a lock ceiling (the safe
    // side); this case shows the base value is right to print. Rows at base 25
    // are on the winning alliance.
    const tierOf = (entry: EventPointsEntry): "district" | "dcmp" => (entry.district_cmp ? "dcmp" : "district");
    let brackets = 0;
    let twoToOneFinals = 0;
    const atBaseAfterTwoToOne = { district: 0, dcmp: 0 };
    let aboveAfterTwoToOne = 0;
    let belowAfterTwoToOne = 0;
    let atBaseAfterSweep = 0;
    let aboveAfterSweep = 0;
    const atBase25 = { winner: 0, loser: 0, other: 0 };
    const above: string[] = [];

    for (const year of BRACKET_REGISTERED_SEASONS) {
      reconcilePlayoffPoints(year, ({ eventKey, eventAlliances, playedRows, routed, entryFor }) => {
        brackets++;
        const winner = routed.winnerBySet.get("f")!;
        const loser = routed.loserBySet.get("f")!;
        // Decided Finals rows, one per match number.
        const finalWinnerByMatch = new Map<number, number>();
        for (const row of playedRows) {
          if (row.compLevel === "f" && row.setNumber === 1) finalWinnerByMatch.set(row.matchNumber, row.winningAllianceNumber);
        }
        let loserWins = 0;
        for (const allianceNumber of finalWinnerByMatch.values()) if (allianceNumber === loser) loserWins++;
        if (loserWins === 1) twoToOneFinals++;

        for (const alliance of eventAlliances) {
          (JSON.parse(alliance.picks) as string[]).forEach((teamKey, slot) => {
            const entry = entryFor(teamKey);
            if (entry === undefined) return;
            const tier = tierOf(entry);
            const baseSecond = playoffPoints(year, tier, 2);
            // Second place is 20 before the tier weight.
            const weight = baseSecond / 20;
            if (entry.elim_points / weight === 25) {
              if (alliance.alliance_number === winner) atBase25.winner++;
              else if (alliance.alliance_number === loser) atBase25.loser++;
              else atBase25.other++;
            }
            // First three picks only: a fourth robot is prorated.
            if (alliance.alliance_number !== loser || slot >= 3) return;
            if (entry.elim_points > baseSecond) above.push(`${eventKey} ${teamKey} paid ${entry.elim_points}, base ${baseSecond}, Finals wins ${loserWins}`);
            if (loserWins === 1) {
              if (entry.elim_points === baseSecond) atBaseAfterTwoToOne[tier]++;
              else if (entry.elim_points > baseSecond) aboveAfterTwoToOne++;
              else belowAfterTwoToOne++;
            } else if (entry.elim_points === baseSecond) atBaseAfterSweep++;
            else if (entry.elim_points > baseSecond) aboveAfterSweep++;
          });
        }
      });
    }

    const atBaseTotal = atBaseAfterTwoToOne.district + atBaseAfterTwoToOne.dcmp;
    console.log(
      `[playoff finalist] brackets=${brackets} twoToOneFinals=${twoToOneFinals} losingFinalistAtBaseAfterTwoToOne=${atBaseTotal} (district=${atBaseAfterTwoToOne.district} dcmp=${atBaseAfterTwoToOne.dcmp}) aboveAfterTwoToOne=${aboveAfterTwoToOne} belowAfterTwoToOne=${belowAfterTwoToOne} atBaseAfterSweep=${atBaseAfterSweep} aboveAfterSweep=${aboveAfterSweep} rowsAtBase25: winner=${atBase25.winner} loser=${atBase25.loser} other=${atBase25.other}`
    );

    expect(above, `${above.length} losing finalist row(s) paid above the base second place value:\n${above.slice(0, 20).join("\n")}`).toEqual([]);
    expect(aboveAfterTwoToOne).toBe(0);
    expect(aboveAfterSweep).toBe(0);
    expect(
      atBaseTotal,
      `only ${atBaseTotal} losing finalist rows at exactly the base value after a 2 to 1 final, below the 329 measured on 2026-10-09`
    ).toBeGreaterThanOrEqual(329);
    expect(atBase25.loser, "a row at base 25 sits on a losing finalist, which the measurement of 2026-10-09 did not find").toBe(0);
    expect(atBase25.winner, `only ${atBase25.winner} rows at base 25 on a winning alliance, below the 13 measured on 2026-10-09`).toBeGreaterThanOrEqual(13);
    // Guard against an empty scan.
    expect(brackets).toBeGreaterThanOrEqual(400);
    expect(twoToOneFinals).toBeGreaterThan(0);
  });

  it("reproduces DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS exactly from the corpus, cell for cell", () => {
    const { table, parentEvents, unresolvedAlliances, proratedAlliances } = measureDivisionedDcmpObservations();
    console.log(
      `[divisioned dcmp] parentEvents=${parentEvents} unresolvedAlliances=${unresolvedAlliances} proratedAlliances=${proratedAlliances}`
    );

    expect(parentEvents, "the divisioned-dcmp parent population is not the 16 events Fact 2 measured").toBe(16);
    expect(proratedAlliances, "a prorated alliance appeared at a divisioned-dcmp parent, which Fact 2 did not observe").toBe(0);
    expect(unresolvedAlliances).toBe(7);

    // The measured and committed tables must carry the same alliance counts.
    expect([...table.keys()].sort((a, b) => a - b)).toEqual([2, 4]);

    for (const allianceCount of [2, 4] as const) {
      const measured = table.get(allianceCount)!;
      const committed = DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS[allianceCount];
      expect(
        [...measured.keys()].sort((a, b) => a - b),
        `alliance numbers observed at ${allianceCount}-alliance parents`
      ).toEqual(Object.keys(committed).map(Number).sort((a, b) => a - b));

      for (const [allianceNumber, byPoints] of measured) {
        const measuredEntries: DivisionedDcmpObservation[] = [...byPoints.entries()]
          .map(([points, count]) => ({ points, count }))
          .sort((a, b) => a.points - b.points);
        expect(
          measuredEntries,
          `committed DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS[${allianceCount}][${allianceNumber}] does not match the corpus`
        ).toEqual(committed[allianceNumber]);
      }
    }
  });
});

describe("alliance selection exclusion populations, summed across every registered season", () => {
  if (!CORPUS_AVAILABLE) {
    it.skip(SKIP_MESSAGE, () => {});
    return;
  }

  it("keeps both exclusions at or below the populations measured on 2026-09-25", () => {
    let absentTeam = 0;
    let dcmpTier = 0;
    let excludedNonEight = 0;
    let checked = 0;
    for (const year of DISTRICT_REGISTERED_SEASONS) {
      const result = reconcileSelectionPoints(year);
      absentTeam += result.absentTeam;
      dcmpTier += result.dcmpTier;
      excludedNonEight += result.excludedNonEight;
      checked += result.checked;
    }
    console.log(
      `[selection totals] checked=${checked} absentTeam=${absentTeam} dcmpTierSlots=${dcmpTier} unresolvedBaseTier=${absentTeam + dcmpTier} excludedNonEightAlliances=${excludedNonEight}`
    );

    expect(
      absentTeam + dcmpTier,
      `${absentTeam + dcmpTier} pick slots have no base-tier event_points entry, above the measured ${MAX_SELECTION_ABSENT_TEAM_TOTAL}`
    ).toBeLessThanOrEqual(MAX_SELECTION_ABSENT_TEAM_TOTAL);
    expect(
      excludedNonEight,
      `${excludedNonEight} alliances were excluded by the eight-alliance restriction, above the measured ${MAX_SELECTION_EXCLUDED_NON_EIGHT_TOTAL}`
    ).toBeLessThanOrEqual(MAX_SELECTION_EXCLUDED_NON_EIGHT_TOTAL);
    expect(checked).toBeGreaterThanOrEqual(20_209);
  });
});
