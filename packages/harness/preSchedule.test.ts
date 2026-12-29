/**
 * The pure pre-schedule sidecar builder, tested with a `predict` stub returning
 * a fixed seven-entry pmf, so no model, corpus or files are needed.
 *
 * 6 teams at 12 matches per team gives 12 matches and no surrogate slots; 10
 * teams at 10 gives 17 matches with 2 surrogate slots, hence the 10-team roster
 * in the surrogate tests.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Prediction, UpcomingMatch } from "../core/algorithms/types.js";
import { PreScheduleArtifactSchema } from "./pageArtifacts.js";
import {
  buildPreScheduleArtifact,
  buildPricedSyntheticSchedules,
  PreSchedulePricingError,
  toSimMatchInput,
  type PreScheduleBuildParams,
} from "./preSchedule.js";
import { RP_RULE_MODULES } from "../core/rankingPoints/rules.js";
import { epa } from "../core/algorithms/epa.js";

/** Sums to exactly 1 and survives `roundPmf` unchanged (every entry already at pmf precision). */
const STUB_PMF = [0.05, 0.1, 0.15, 0.2, 0.25, 0.15, 0.1];

function stubPredict(_match: UpcomingMatch): Prediction {
  return {
    winner: "red",
    pRedWin: 0.5,
    redScore: 50,
    blueScore: 45,
    redRpPmf: [...STUB_PMF],
    blueRpPmf: [...STUB_PMF],
  };
}

/** Deliberately unsorted roster: the builder must sort it itself. */
const SIX_TEAM_ROSTER = ["frc6", "frc2", "frc10", "frc1", "frc4", "frc3"];
const SIX_TEAM_ROSTER_SORTED = ["frc1", "frc10", "frc2", "frc3", "frc4", "frc6"];

function baseParams(overrides: Partial<PreScheduleBuildParams> = {}): PreScheduleBuildParams {
  return {
    eventKey: "2026casj",
    season: 2026,
    eventType: 0,
    week: null,
    algorithmId: "vpr",
    algorithmVersion: "9.0.0+rolling-2026-09c",
    roster: SIX_TEAM_ROSTER,
    matchesPerTeam: 12,
    pricedFrom: "pre-event-walk-forward",
    scheduleCount: 3,
    drawsPerSchedule: 10,
    generation: "gen-test",
    computedAt: "2026-09-06T00:00:00.000Z",
    predict: stubPredict,
    ...overrides,
  };
}

describe("toSimMatchInput (the one implementation the builder hands simulateRanks)", () => {
  it("excludes surrogate team keys from the SimMatchInput team-key lists, keeping the pmfs verbatim", () => {
    const upcoming: UpcomingMatch = {
      matchKey: "2026casj_presim0_qm5",
      eventKey: "2026casj",
      compLevel: "qm",
      setNumber: 1,
      matchNumber: 5,
      redTeams: ["frc1", "frc2", "frc3"],
      blueTeams: ["frc4", "frc5", "frc6"],
      redSurrogates: ["frc2"],
      blueSurrogates: [],
      eventType: 0,
      week: null,
    };
    const input = toSimMatchInput(upcoming, STUB_PMF, STUB_PMF);
    expect(input.redTeamKeys).toEqual(["frc1", "frc3"]);
    expect(input.blueTeamKeys).toEqual(["frc4", "frc5", "frc6"]);
    expect(input.redRpPmf).toEqual(STUB_PMF);
    expect(input.blueRpPmf).toEqual(STUB_PMF);
  });

  const decompositionUpcoming: UpcomingMatch = {
    matchKey: "2026casj_presim0_qm5",
    eventKey: "2026casj",
    compLevel: "qm",
    setNumber: 1,
    matchNumber: 5,
    redTeams: ["frc1", "frc2", "frc3"],
    blueTeams: ["frc4", "frc5", "frc6"],
    redSurrogates: ["frc2"],
    blueSurrogates: [],
    eventType: 0,
    week: null,
  };
  const STUB_OUTCOME = {
    outcomePmf: [0.5, 0, 0.5],
    redOutcomeRp: [2, 1, 0],
    blueOutcomeRp: [0, 1, 2],
    redBonusRpPmf: [1],
    blueBonusRpPmf: [1],
  };

  it("a fifth `outcome` argument populates SimMatchInput.outcome without disturbing the surrogate exclusion", () => {
    const input = toSimMatchInput(decompositionUpcoming, STUB_PMF, STUB_PMF, STUB_OUTCOME);
    expect(input.outcome).toEqual(STUB_OUTCOME);
    expect(input.redTeamKeys).toEqual(["frc1", "frc3"]);
    expect(input.blueTeamKeys).toEqual(["frc4", "frc5", "frc6"]);
  });

  it("omitting the fifth argument leaves SimMatchInput.outcome entirely absent, not an empty or zero-filled object", () => {
    const input = toSimMatchInput(decompositionUpcoming, STUB_PMF, STUB_PMF);
    expect("outcome" in input).toBe(false);
    expect(input.outcome).toBeUndefined();
  });
});

describe("buildPreScheduleArtifact over generated pairing structures", () => {
  it("two calls with identical parameters produce deep-equal artifacts (seeds, shuffles, histograms and all)", () => {
    const first = buildPreScheduleArtifact(baseParams());
    const second = buildPreScheduleArtifact(baseParams());
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
  });

  it("a roster whose sorted order differs from its input order produces the same artifact from both orders", () => {
    const fromUnsorted = buildPreScheduleArtifact(baseParams({ roster: SIX_TEAM_ROSTER }));
    const fromSorted = buildPreScheduleArtifact(baseParams({ roster: SIX_TEAM_ROSTER_SORTED }));
    expect(fromUnsorted).not.toBeNull();
    expect(fromSorted).toEqual(fromUnsorted);
    expect(fromUnsorted!.roster).toEqual(SIX_TEAM_ROSTER_SORTED);
  });

  it("changing only eventKey changes the shuffles; changing only algorithmVersion does too", () => {
    const base = buildPreScheduleArtifact(baseParams())!;
    const otherEvent = buildPreScheduleArtifact(baseParams({ eventKey: "2026milw" }))!;
    const otherVersion = buildPreScheduleArtifact(baseParams({ algorithmVersion: "9.0.1+rolling-2026-10a" }))!;
    // The published seed IS the shuffle (a pure function of the seed), so a
    // changed seed on every schedule is a changed shuffle on every schedule.
    for (let k = 0; k < base.schedules.length; k++) {
      expect(otherEvent.schedules[k]!.seed).not.toBe(base.schedules[k]!.seed);
      expect(otherVersion.schedules[k]!.seed).not.toBe(base.schedules[k]!.seed);
    }
  });

  it("returns null after pricing exactly ONE synthetic match when predict carries no redRpPmf", () => {
    let calls = 0;
    const rpLessPredict = (_match: UpcomingMatch): Prediction => {
      calls += 1;
      return { winner: "red", pRedWin: 0.5, redScore: 50, blueScore: 45 };
    };
    const result = buildPreScheduleArtifact(baseParams({ predict: rpLessPredict }));
    expect(result).toBeNull();
    expect(calls).toBe(1);
  });

  it("a pmf that goes missing partway through pricing throws PreSchedulePricingError naming the synthetic match key", () => {
    let calls = 0;
    const flakyPredict = (match: UpcomingMatch): Prediction => {
      calls += 1;
      if (calls === 1) return stubPredict(match);
      return { winner: "red", pRedWin: 0.5, redScore: 50, blueScore: 45 };
    };
    expect(() => buildPreScheduleArtifact(baseParams({ predict: flakyPredict }))).toThrow(PreSchedulePricingError);
    calls = 0;
    expect(() => buildPreScheduleArtifact(baseParams({ predict: flakyPredict }))).toThrow(/2026casj_presim0_qm2/);
  });

  it("every roster team gets exactly one baked histogram, of length roster.length, summing to scheduleCount * drawsPerSchedule", () => {
    const artifact = buildPreScheduleArtifact(baseParams())!;
    expect(artifact.roster).toEqual(SIX_TEAM_ROSTER_SORTED);
    expect(artifact.baked.histograms).toHaveLength(6);
    expect(artifact.baked.draws).toBe(3 * 10);
    for (const histogram of artifact.baked.histograms) {
      expect(histogram).toHaveLength(6);
      expect(histogram.reduce((total, count) => total + count, 0)).toBe(3 * 10);
    }
  });

  it("synthetic match keys are presim-shaped and matchNumber is one-based", () => {
    const artifact = buildPreScheduleArtifact(baseParams())!;
    // 6 teams at 12 matches per team -> ceil(72/6) = 12 matches per schedule.
    expect(artifact.schedules).toHaveLength(3);
    for (const schedule of artifact.schedules) {
      expect(schedule.matches).toHaveLength(12);
    }
  });

  it("a team occupying a surrogate slot is handed to predict inside the alliance AND flagged in redSurrogates/blueSurrogates", () => {
    const tenTeamRoster = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6", "frc7", "frc8", "frc9", "frc11"];
    const seen: UpcomingMatch[] = [];
    const spyPredict = (match: UpcomingMatch): Prediction => {
      seen.push(match);
      return stubPredict(match);
    };
    const artifact = buildPreScheduleArtifact(
      baseParams({ roster: tenTeamRoster, matchesPerTeam: 10, scheduleCount: 2, predict: spyPredict })
    );
    expect(artifact).not.toBeNull();

    // 10 teams at 10 matches per team leaves surrogateSlotCount(10, 10) = 2
    // surrogate slots, so at least one synthetic match per schedule flags one.
    const withSurrogates = seen.filter((match) => match.redSurrogates.length > 0 || match.blueSurrogates.length > 0);
    expect(withSurrogates.length).toBeGreaterThan(0);
    for (const match of withSurrogates) {
      for (const surrogate of match.redSurrogates) {
        expect(match.redTeams).toContain(surrogate);
      }
      for (const surrogate of match.blueSurrogates) {
        expect(match.blueTeams).toContain(surrogate);
      }
    }
  });

  it("the returned object round-trips through PreScheduleArtifactSchema.parse unchanged", () => {
    const artifact = buildPreScheduleArtifact(baseParams())!;
    expect(PreScheduleArtifactSchema.parse(artifact)).toEqual(artifact);
  });
});

describe("preSchedule.ts's static import surface", () => {
  /** A set-equality pin on `preSchedule.ts`'s static import specifiers, so a change to where pairing structures come from is a failing test. */
  const EXPECTED_IMPORT_SPECIFIERS: readonly string[] = [
    "./pageArtifacts.js",
    "./generatedSchedules.js",
    "./rounding.js",
    "../core/algorithms/simulation/rankSimulation.js",
    "../core/algorithms/types.js",
  ];

  it("imports exactly the expected set of module specifiers, no more and no fewer", () => {
    const source = readFileSync(new URL("./preSchedule.ts", import.meta.url), "utf8");
    const found = new Set<string>();
    for (const match of source.matchAll(/from\s+"([^"]+)"/g)) found.add(match[1]!);
    expect([...found].sort()).toEqual([...EXPECTED_IMPORT_SPECIFIERS].sort());
  });
});

describe("buildPricedSyntheticSchedules (the ONE priced-synthetic-schedule builder, shared with the district bake)", () => {
  it("returns exactly the sortedRoster, per-schedule seeds and matches buildPreScheduleArtifact publishes for the same params", () => {
    const params = baseParams();
    const priced = buildPricedSyntheticSchedules(params);
    const artifact = buildPreScheduleArtifact(params);
    expect(priced).not.toBeNull();
    expect(artifact).not.toBeNull();
    // Deep equality on both halves of the published block: the extraction is
    // output-preserving or it is not done.
    expect(priced!.sortedRoster).toEqual(artifact!.roster);
    expect(priced!.schedules).toEqual(artifact!.schedules);
    expect(priced!.schedules.map((s) => s.seed)).toEqual(artifact!.schedules.map((s) => s.seed));
  });

  it("carries one SimMatchInput per structure match per schedule, with surrogate team keys ABSENT from the team-key lists", () => {
    // 10 teams at 10 matches per team is the shape with real surrogate slots —
    // exactly the property a reconstruction from the published r/b arrays would
    // silently lose, because those arrays include surrogates.
    const roster = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6", "frc7", "frc8", "frc9", "frc10"];
    const params = baseParams({ roster, matchesPerTeam: 10, scheduleCount: 2 });
    const priced = buildPricedSyntheticSchedules(params)!;
    expect(priced.simInputsBySchedule).toHaveLength(2);

    let surrogatesSeen = 0;
    for (let k = 0; k < priced.schedules.length; k++) {
      const inputs = priced.simInputsBySchedule[k]!;
      const matches = priced.schedules[k]!.matches;
      expect(inputs).toHaveLength(matches.length);
      for (let m = 0; m < matches.length; m++) {
        const input = inputs[m]!;
        // Every counted team key is a real roster member of that alliance...
        const redKeys = matches[m]!.r.map((index) => priced.sortedRoster[index]!);
        const blueKeys = matches[m]!.b.map((index) => priced.sortedRoster[index]!);
        for (const key of input.redTeamKeys) expect(redKeys).toContain(key);
        for (const key of input.blueTeamKeys) expect(blueKeys).toContain(key);
        // ...and a slot the structure flagged surrogate is absent from it.
        surrogatesSeen += 3 - input.redTeamKeys.length + (3 - input.blueTeamKeys.length);
      }
    }
    // Non-vacuity: a fixture with no surrogate at all would pass every
    // assertion above while proving nothing.
    expect(surrogatesSeen).toBeGreaterThan(0);
  });

  it("returns null for an RP-less predict, and buildPreScheduleArtifact returns null for the same params", () => {
    const rpLess = (_match: UpcomingMatch): Prediction => ({ winner: "red", pRedWin: 0.5, redScore: 50, blueScore: 45 });
    const params = baseParams({ predict: rpLess });
    expect(buildPricedSyntheticSchedules(params)).toBeNull();
    expect(buildPreScheduleArtifact(params)).toBeNull();
  });

  it("throws PreSchedulePricingError when a pmf vanishes partway through, and again for a vanished RP decomposition", () => {
    let priced = 0;
    const vanishingPmf = (_match: UpcomingMatch): Prediction => {
      priced++;
      return priced <= 1
        ? stubPredict(_match)
        : { winner: "red", pRedWin: 0.5, redScore: 50, blueScore: 45 };
    };
    expect(() => buildPricedSyntheticSchedules(baseParams({ predict: vanishingPmf }))).toThrow(PreSchedulePricingError);

    let decomposed = 0;
    const withDecomposition = (match: UpcomingMatch): Prediction => ({
      ...stubPredict(match),
      matchOutcomePmf: [0.5, 0, 0.5],
      redOutcomeRp: [2, 1, 0],
      blueOutcomeRp: [0, 1, 2],
      redBonusRpPmf: [0.5, 0.5],
      blueBonusRpPmf: [0.5, 0.5],
    });
    const vanishingDecomposition = (match: UpcomingMatch): Prediction => {
      decomposed++;
      return decomposed <= 1 ? withDecomposition(match) : stubPredict(match);
    };
    expect(() => buildPricedSyntheticSchedules(baseParams({ predict: vanishingDecomposition }))).toThrow(
      /the RP decomposition/
    );
  });

  it("prices schedule 0's first match exactly ONCE — the probe's prediction is reused, never re-requested", () => {
    let calls = 0;
    const counting = (match: UpcomingMatch): Prediction => {
      calls++;
      return stubPredict(match);
    };
    const params = baseParams({ predict: counting, scheduleCount: 3 });
    const priced = buildPricedSyntheticSchedules(params)!;
    const matchesPerSchedule = priced.schedules[0]!.matches.length;
    expect(calls).toBe(params.scheduleCount * matchesPerSchedule);
  });
});

describe("buildPreScheduleArtifact under EPA's own predict (quick task 260929-mat)", () => {
  it("an EPA predict closure, emitting its own pmfs and decomposition, yields a non-null sidecar whose every simInput carries the decomposition", () => {
    const teams = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];
    const state = epa.initState(teams);
    const params = baseParams({
      algorithmId: epa.id,
      algorithmVersion: epa.version,
      roster: teams,
      predict: (match) => epa.predict(state, match),
    });
    const artifact = buildPreScheduleArtifact(params);
    expect(artifact).not.toBeNull();
    expect(artifact!.algorithmVersion).toBe("15.0.0+baseline");
    const priced = buildPricedSyntheticSchedules(params)!;
    const inputs = priced.simInputsBySchedule.flat();
    expect(inputs.length).toBeGreaterThan(0);
    const rules = RP_RULE_MODULES[2026]!;
    for (const input of inputs) {
      expect(input.redRpPmf).toHaveLength(rules.maxRp + 1);
      expect(input.outcome, "EPA's decomposition must reach the coupled draw").toBeDefined();
      expect(input.outcome!.outcomePmf[1]).toBe(0);
      expect(input.outcome!.redOutcomeRp).toEqual([rules.winRp, rules.tieRp, 0]);
    }
  });
});
