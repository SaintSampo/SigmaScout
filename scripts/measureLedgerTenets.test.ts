/**
 * The pure tests run everywhere. The corpus tests skip when the local district files are absent.
 *
 * The corrupted fixture tests matter most: a checker that cannot fail looks the same as one that
 * finds nothing. A `lockedAward` finish is not a broken Locked promise, and has its own test.
 * Zero violations is also what a broken sweep prints, so the corpus tests pin floors on positions
 * visited, slots held back and pooled locks.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PAGE_ARTIFACT_SCHEMA_VERSION, type DistrictArtifact } from "../packages/harness/pageArtifacts.js";
import type { LockStatus } from "../packages/core/districts/locks.js";
import {
  LOCAL_DISTRICT_DIR,
  censusOf,
  districtTierFinalVerdicts,
  loadDistrictArtifacts,
  outcomeForLockedOutShown,
  outcomeForLockedShown,
  publishedFinalVerdicts,
  sweepDistrict,
} from "./measureLedgerTenets.js";

// Measured over data/local-publish/districts.

export const MEASURED_SEASONS = 109;
export const MEASURED_INDEX_FILES = 10;
export const MEASURED_SKIPPED_NO_CAPACITY = 0;
export const MEASURED_POSITIONS = 4022;
export const MEASURED_TEAM_POSITIONS = 921_658;
export const MEASURED_LOCKED_SHOWN = 76_909;
export const MEASURED_LOCKED_OUT_SHOWN = 167_429;
export const MEASURED_LOCKED_AWARD_CHIP_SHOWN = 24_466;
/** A `Locked out` display that ends `contending` in the yardstick. */
export const MEASURED_LOCKED_OUT_UNRESOLVED_TIES = 0;
export const MEASURED_TENET_A_VIOLATIONS = 0;
export const MEASURED_TENET_B_VIOLATIONS = 0;
/** Pinned as floors so a reservation that silently stops firing fails. */
export const MEASURED_RESERVED_SLOTS_TOTAL = 26_604;
export const MEASURED_POSITIONS_WITH_RESERVED_SLOTS = 3_804;
/** Pinned as floors so a pooled argument that silently stops firing fails. */
export const MEASURED_LOCKED_BY_POOLED_ONLY = 6_457;
export const MEASURED_POSITIONS_WITH_POOLED_ONLY_LOCK = 1_066;

/**
 * Positions that catch a missing slot reservation: playoffs decided, Impact award not yet posted. A slot is
 * held back there. Each is checked by name so a regression cannot hide behind a count.
 */
export const FIXED_TENET_A_VIOLATION_ROWS: readonly string[] = [
  "2020fnc/frc4795/2020ncash:playoffs",
  "2020pch/frc5219/2020gaalb:playoffs",
  "2020pch/frc5632/2020gaalb:playoffs",
  "2020pch/frc7514/2020gaalb:playoffs",
  "2020pnw/frc1432/2020wabel:playoffs",
  "2020pnw/frc1510/2020wabel:playoffs",
  "2020pnw/frc1432/2020wayak:playoffs",
  "2020pnw/frc1510/2020wayak:playoffs",
  "2020pnw/frc1432/2020orsal:playoffs",
  "2020pnw/frc1510/2020orsal:playoffs",
  "2020pnw/frc1432/2020waahs:playoffs",
  "2020pnw/frc1510/2020waahs:playoffs",
  "2025fnc/frc3229/2025ncpem:playoffs",
];

const FINISHED_EVENT_STATE = {
  qualMatchesPlayed: 60,
  qualMatchesTotal: 60,
  alliancesPicked: true,
  playoffsDone: true,
  awardsPosted: true,
} as const;

const NO_LOCK = {
  status: "contending",
  pointsToLock: null,
  threatCount: 0,
  cutLinePoints: null,
  allocationNote: null,
} as const;

/**
 * One district, one finished event, three teams, one dcmp slot. The points are chosen so the
 * `playoffs` step (award still open) is the first position where the points math can say anything.
 */
function syntheticDistrict(finalStatuses: Readonly<Record<string, LockStatus>>): DistrictArtifact {
  const team = (teamKey: string, rank: number, qual: number, alliance: number, elim: number): DistrictArtifact["teams"][number] => {
    const total = qual + alliance + elim;
    return {
      teamKey,
      teamNumber: Number(teamKey.slice(3)),
      nickname: `Team ${teamKey.slice(3)}`,
      rank,
      pointTotal: total,
      rookieBonus: 0,
      adjustments: 0,
      eventPoints: [
        {
          eventKey: "9999zz1",
          eventName: "ZZ District Test Event",
          week: 1,
          tier: "district",
          qual,
          alliance,
          elim,
          award: 0,
          total,
          state: { ...FINISHED_EVENT_STATE },
        },
      ],
      remainingEvents: [],
      maxRemainingDistrict: 0,
      maxRemainingChamp: 0,
      qualifyingAwards: [],
      districtLock: { ...NO_LOCK, status: finalStatuses[teamKey] ?? "contending" },
      champLock: { ...NO_LOCK },
    };
  };

  return {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: "test",
    computedAt: "2026-09-25T00:00:00.000Z",
    districtKey: "9999zz",
    year: 2026,
    abbreviation: "zz",
    displayName: "ZZ Test District",
    dcmpSlots: 1,
    cmpSlots: 1,
    teams: [team("frc1", 1, 20, 16, 30), team("frc2", 2, 10, 0, 0), team("frc3", 3, 5, 0, 0)],
    insights: {
      teamCount: 3,
      eventCount: 1,
      dcmpCutLinePoints: null,
      cmpCutLinePoints: null,
      districtLockedCount: 0,
      districtEliminatedCount: 0,
      champLockedCount: 0,
      champEliminatedCount: 0,
    },
  };
}

/** The honest finish: frc1 took the single slot on points, the other two did not. */
const HONEST_FINISH = { frc1: "locked", frc2: "eliminated", frc3: "eliminated" } as const;

describe("measureLedgerTenets — pure", () => {
  it("scores a Locked display against every final verdict, and treats lockedAward as indeterminate rather than as a failure", () => {
    expect(outcomeForLockedShown("locked")).toBe("kept");
    expect(outcomeForLockedShown("lockedAward")).toBe("award-qualified-at-now");
    expect(outcomeForLockedShown("eliminated")).toBe("violation");
    expect(outcomeForLockedShown("contending")).toBe("violation");
  });

  it("scores a Locked out display, separating a genuine reversal from a tie the model never resolved", () => {
    expect(outcomeForLockedOutShown("eliminated")).toBe("kept");
    expect(outcomeForLockedOutShown("locked")).toBe("violation");
    expect(outcomeForLockedOutShown("lockedAward")).toBe("award-qualified-at-now");
    expect(outcomeForLockedOutShown("contending")).toBe("unresolved-tie-at-now");
  });

  it("sweeps the synthetic district's six stage positions and really does display both promises", () => {
    const sweep = sweepDistrict(syntheticDistrict(HONEST_FINISH));
    // season start, quals done, alliance selection, playoffs, awards, now.
    expect(sweep.positions).toBe(6);
    expect(sweep.teamPositions).toBe(18);
    // frc1 reads Locked at awards and now. frc2 and frc3 read Locked out at playoffs, awards and
    // now. At playoffs frc1 is not Locked: the award is still open, so the single slot is held
    // back for it. The Locked out test uses the unreserved count.
    expect(sweep.lockedPointsShown).toBe(2);
    expect(sweep.lockedOutShown).toBe(6);
    expect(sweep.inRangeShown + sweep.outOfRangeShown).toBe(10);
    // The reservation fires at the four positions where awards are not yet posted.
    expect(sweep.positionsWithReservedSlots).toBe(4);
    expect(sweep.reservedSlotsTotal).toBe(4);
  });

  it("finds no violation when the final verdicts match what was displayed", () => {
    const sweep = sweepDistrict(syntheticDistrict(HONEST_FINISH));
    expect(sweep.violations).toEqual([]);
    expect(sweep.lockedKept).toBe(2);
    expect(sweep.lockedOutKept).toBe(6);
  });

  it("FAILS BOTH TENETS on a deliberately corrupted final verdict, proving the checker can fail", () => {
    // frc1 was shown Locked but is recorded eliminated (tenet A); frc2 was shown Locked out but is
    // recorded locked (tenet B). Scored against the artifact's verdicts, passed explicitly: the
    // default yardstick never reads `districtLock.status`.
    const corrupted = syntheticDistrict({ frc1: "eliminated", frc2: "locked", frc3: "eliminated" });
    const sweep = sweepDistrict(corrupted, publishedFinalVerdicts(corrupted));
    expect(sweep.lockedViolations).toBe(2);
    expect(sweep.lockedOutViolations).toBe(3);
    expect(sweep.violations).toHaveLength(5);

    const tenetA = sweep.violations.filter((v) => v.tenet === "A-locked-must-qualify-on-points");
    expect(tenetA.map((v) => v.teamKey)).toEqual(["frc1", "frc1"]);
    // No playoffs step: the held back slot means nothing shows Locked there.
    expect(tenetA.map((v) => v.positionKind)).toEqual(["awards", "now"]);
    expect(tenetA[0]?.finalStatus).toBe("eliminated");

    const tenetB = sweep.violations.filter((v) => v.tenet === "B-locked-out-must-not-qualify-on-points");
    expect(tenetB.map((v) => v.teamKey)).toEqual(["frc2", "frc2", "frc2"]);
    expect(tenetB[0]?.finalStatus).toBe("locked");

    // frc3 was displayed correctly, so a corrupted verdict must not smear onto it.
    expect(sweep.violations.some((v) => v.teamKey === "frc3")).toBe(false);
  });

  it("reports a lockedAward finish as indeterminate, never as a broken Locked promise", () => {
    const artifact = syntheticDistrict({ frc1: "lockedAward", frc2: "eliminated", frc3: "eliminated" });
    const sweep = sweepDistrict(artifact, publishedFinalVerdicts(artifact));
    expect(sweep.lockedAwardQualifiedAtNow).toBe(2);
    expect(sweep.lockedViolations).toBe(0);
    expect(sweep.violations).toEqual([]);
  });

  it("reports a contending finish under a Locked out display as an unresolved tie, not as a tenet B failure", () => {
    const artifact = syntheticDistrict({ frc1: "locked", frc2: "contending", frc3: "eliminated" });
    const sweep = sweepDistrict(artifact, publishedFinalVerdicts(artifact));
    expect(sweep.lockedOutUnresolvedTieAtNow).toBe(3);
    expect(sweep.lockedOutViolations).toBe(0);
    expect(sweep.violations).toEqual([]);
  });

  it("publishedFinalVerdicts reads each team's districtLock.status straight off the artifact", () => {
    const artifact = syntheticDistrict({ frc1: "eliminated", frc2: "locked", frc3: "contending" });
    expect([...publishedFinalVerdicts(artifact)]).toEqual([
      ["frc1", "eliminated"],
      ["frc2", "locked"],
      ["frc3", "contending"],
    ]);
  });

  it("districtTierFinalVerdicts is the standing with every district category final, recomputed and never read off the artifact", () => {
    const expected = [
      ["frc1", "locked"],
      ["frc2", "eliminated"],
      ["frc3", "eliminated"],
    ];
    expect([...districtTierFinalVerdicts(syntheticDistrict(HONEST_FINISH))]).toEqual(expected);
    // The artifact's own verdicts flipped: the yardstick does not move.
    expect([...districtTierFinalVerdicts(syntheticDistrict({ frc1: "eliminated", frc2: "locked", frc3: "eliminated" }))]).toEqual(expected);
  });

  it("championship points move neither the yardstick nor the sweep, so a started championship cannot trip it", () => {
    const plain = syntheticDistrict(HONEST_FINISH);
    // frc3, last on district points, would lead on the all tier total.
    const withChampionship: DistrictArtifact = {
      ...plain,
      teams: plain.teams.map((team) =>
        team.teamKey === "frc3"
          ? {
              ...team,
              pointTotal: team.pointTotal + 300,
              eventPoints: [
                ...team.eventPoints,
                {
                  eventKey: "9999zzcmp",
                  eventName: "ZZ District Championship",
                  week: 5,
                  tier: "dcmp" as const,
                  qual: 300,
                  alliance: 0,
                  elim: 0,
                  award: 0,
                  total: 300,
                  state: { ...FINISHED_EVENT_STATE },
                },
              ],
            }
          : team
      ),
    };
    expect(withChampionship.teams.find((team) => team.teamKey === "frc3")?.pointTotal).toBe(305);
    expect([...districtTierFinalVerdicts(withChampionship)]).toEqual([...districtTierFinalVerdicts(plain)]);
    expect(sweepDistrict(withChampionship)).toEqual(sweepDistrict(plain));
    expect(censusOf([sweepDistrict(withChampionship)])).toEqual(censusOf([sweepDistrict(plain)]));
  });

  it("no longer takes the artifact's own verdict as the yardstick: flipping districtLock.status alone trips nothing by default", () => {
    const corrupted = syntheticDistrict({ frc1: "eliminated", frc2: "locked", frc3: "eliminated" });
    const sweep = sweepDistrict(corrupted);
    expect(sweep.violations).toEqual([]);
    expect(sweep.lockedViolations).toBe(0);
    expect(sweep.lockedOutViolations).toBe(0);
    // The default sweep matches the honest one display for display.
    expect(sweep).toEqual(sweepDistrict(syntheticDistrict(HONEST_FINISH)));
    // The final census is the yardstick's, not the artifact's.
    expect({ locked: sweep.finalLocked, eliminated: sweep.finalEliminated }).toEqual({ locked: 1, eliminated: 2 });
  });

  it("reports a violation's final total as the DISTRICT TIER total, read through the tab's own bounds", () => {
    const corrupted = syntheticDistrict({ frc1: "eliminated", frc2: "locked", frc3: "eliminated" });
    const sweep = sweepDistrict(corrupted, publishedFinalVerdicts(corrupted));
    const atNow = sweep.violations.find((v) => v.teamKey === "frc1" && v.positionKind === "now")!;
    expect({ floor: atNow.floor, ceiling: atNow.ceiling, finalTotal: atNow.finalTotal }).toEqual({ floor: 66, ceiling: 66, finalTotal: 66 });
  });

  it("loads district DETAIL files, skips a null-capacity season by name, and never parses the per-year index as a district", () => {
    const dir = mkdtempSync(join(tmpdir(), "ma5-"));
    try {
      writeFileSync(join(dir, "v1__district__9999zz.json"), JSON.stringify(syntheticDistrict(HONEST_FINISH)));
      writeFileSync(
        join(dir, "v1__district__9999yy.json"),
        JSON.stringify({ ...syntheticDistrict(HONEST_FINISH), districtKey: "9999yy", dcmpSlots: null })
      );
      // This file has `districts` and no `teams`, so parsing it as a detail would throw.
      writeFileSync(
        join(dir, "v1__districts__9999.json"),
        JSON.stringify({ schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION, generation: "test", computedAt: "x", year: 9999, districts: [] })
      );

      const loaded = loadDistrictArtifacts(dir);
      expect(loaded.artifacts.map((a) => a.districtKey)).toEqual(["9999zz"]);
      expect(loaded.skippedNoCapacity).toEqual(["9999yy"]);
      expect(loaded.indexFilesSeen).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregates a census across seasons", () => {
    const census = censusOf([sweepDistrict(syntheticDistrict(HONEST_FINISH)), sweepDistrict(syntheticDistrict(HONEST_FINISH))]);
    expect(census.seasons).toBe(2);
    expect(census.positions).toBe(12);
    expect(census.teamPositions).toBe(36);
    expect(census.lockedViolations).toBe(0);
    expect(census.lockedOutViolations).toBe(0);
    expect(census.violationPositionKinds).toEqual([]);
  });
});

const CORPUS_PRESENT = existsSync(LOCAL_DISTRICT_DIR);

if (!CORPUS_PRESENT) {
  describe("measureLedgerTenets — corpus", () => {
    it.skip(`skipped: ${LOCAL_DISTRICT_DIR} is not present`, () => {
      expect(true).toBe(true);
    });
  });
} else {
  describe("measureLedgerTenets — corpus", () => {
    const loaded = loadDistrictArtifacts(LOCAL_DISTRICT_DIR);
    // One argument on purpose: Array.map would hand sweepDistrict the index as its yardstick.
    const sweeps = loaded.artifacts.map((artifact) => sweepDistrict(artifact));
    const census = censusOf(sweeps);

    it("sweeps every published district season, skipping none for an unpublished capacity", () => {
      expect(census.seasons).toBe(MEASURED_SEASONS);
      expect(loaded.skippedNoCapacity).toHaveLength(MEASURED_SKIPPED_NO_CAPACITY);
      expect(loaded.indexFilesSeen).toBe(MEASURED_INDEX_FILES);
    });

    it("pins the swept counts as floors — a sweep that quietly stopped visiting positions fails here", () => {
      expect(census.positions).toBeGreaterThanOrEqual(MEASURED_POSITIONS);
      expect(census.teamPositions).toBeGreaterThanOrEqual(MEASURED_TEAM_POSITIONS);
      expect(census.lockedPointsShown).toBeGreaterThanOrEqual(MEASURED_LOCKED_SHOWN);
      expect(census.lockedOutShown).toBeGreaterThanOrEqual(MEASURED_LOCKED_OUT_SHOWN);
      expect(census.lockedAwardShown).toBeGreaterThanOrEqual(MEASURED_LOCKED_AWARD_CHIP_SHOWN);
      // No team can reach a status the tab cannot draw at this tier.
      expect(census.prequalifiedShown).toBe(0);
      expect(census.capacityUnknownShown).toBe(0);
    });

    it("TENET B holds everywhere: no team displayed Locked out ever qualified on points", () => {
      expect(census.lockedOutViolations).toBe(MEASURED_TENET_B_VIOLATIONS);
      expect(sweeps.flatMap((s) => s.violations).filter((v) => v.tenet === "B-locked-out-must-not-qualify-on-points")).toEqual([]);
    });

    it("no Locked out display ends in an unresolved tie against the district tier final standing", () => {
      expect(census.lockedOutUnresolvedTieAtNow).toBe(MEASURED_LOCKED_OUT_UNRESOLVED_TIES);
    });

    it("TENET A holds everywhere: no team displayed Locked on points ever failed to qualify on points", () => {
      const tenetA = sweeps.flatMap((s) => s.violations).filter((v) => v.tenet === "A-locked-must-qualify-on-points");
      expect(census.lockedViolations).toBe(MEASURED_TENET_A_VIOLATIONS);
      expect(tenetA).toEqual([]);
    });

    it("carries no violation of either tenet at any position of any season", () => {
      expect(census.violationPositionKinds).toEqual([]);
      expect(sweeps.flatMap((s) => s.violations)).toEqual([]);
    });

    it("locks teams on the POOLED argument alone, so the pooled argument's gain is measured rather than assumed", () => {
      expect(census.lockedByPooledOnly).toBeGreaterThanOrEqual(MEASURED_LOCKED_BY_POOLED_ONLY);
      expect(census.positionsWithPooledOnlyLock).toBeGreaterThanOrEqual(MEASURED_POSITIONS_WITH_POOLED_ONLY_LOCK);
      // A zero pool would mean every pooled lock came from the unreachable cost branch.
      expect(census.pooledRemainingPointsTotal).toBeGreaterThan(0);
    });

    it("holds slots back, so the zeros above are earned rather than free", () => {
      // A reservation that stopped firing would also report zero violations.
      expect(census.reservedSlotsTotal).toBeGreaterThanOrEqual(MEASURED_RESERVED_SLOTS_TOTAL);
      expect(census.positionsWithReservedSlots).toBeGreaterThanOrEqual(MEASURED_POSITIONS_WITH_RESERVED_SLOTS);
    });

    it("names the thirteen positions that used to fail and finds every one of them clean", () => {
      // Checked by name so a regression cannot hide behind a headline count.
      const violationRows = new Set(sweeps.flatMap((s) => s.violations).map((v) => `${v.districtKey}/${v.teamKey}/${v.positionId}`));
      for (const row of FIXED_TENET_A_VIOLATION_ROWS) expect(violationRows.has(row), `${row} is failing again`).toBe(false);
    });

    it("a lockedAward finish under a Locked display is counted separately and never inflates the violation count", () => {
      expect(census.lockedAwardQualifiedAtNow).toBeGreaterThan(0);
      expect(census.lockedKept + census.lockedAwardQualifiedAtNow + census.lockedViolations).toBe(census.lockedPointsShown);
      expect(
        census.lockedOutKept + census.lockedOutAwardQualifiedAtNow + census.lockedOutUnresolvedTieAtNow + census.lockedOutViolations
      ).toBe(census.lockedOutShown);
    });
  });
}
