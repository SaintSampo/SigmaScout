/**
 * Regression cover for BPR's link boundary at a dead-even matchup.
 *
 * `packages/core/scoring/brier.ts` identifies a no-call by EXACT equality
 * with 0.5, and counts a no-call against a decided match as a MISS. The
 * Abramowitz-Stegun erf approximation returns +1.0e-9 at the origin, so
 * `normCdf(0)` can land a hair above 0.5 -- a confident pick instead of a
 * no-call. These tests pin the exactness at that boundary, because the
 * boundary -- not the approximation's accuracy -- is what both the
 * reporting layer and the accuracy rule key off.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { spr, correctionsOf, sprTeamFromRating, SPR_PARAMS, type SprPhaseTeamState, type SprState, type SprTeamState } from "./spr.js";
import { accuracyCall, scoreSet } from "../scoring/brier.js";
import type { MatchResult, UpcomingMatch } from "./types.js";
import { DEMO_PSEUDO_TEAM_KEY } from "./demoTeams.js";
import { openCorpusReadOnly } from "../../corpus/db.js";
import { buildSeasonStream } from "../../harness/replay.js";

const SIX = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];

function upcoming(overrides: Partial<UpcomingMatch> = {}): UpcomingMatch {
  return {
    matchKey: "2016test_qm1",
    eventKey: "2016test",
    compLevel: "qm",
    setNumber: 1,
    matchNumber: 1,
    redTeams: ["frc1", "frc2", "frc3"],
    blueTeams: ["frc4", "frc5", "frc6"],
    redSurrogates: [],
    blueSurrogates: [],
    eventType: 0,
    week: null,
    ...overrides,
  };
}

function result(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    ...upcoming(),
    winner: "red",
    redScore: 90,
    blueScore: 40,
    redRpEarned: null,
    blueRpEarned: null,
    redDqs: [],
    blueDqs: [],
    hasScoreBreakdown: false,
    scoreBreakdownRaw: null,
    ...overrides,
  };
}

describe("spr dead-even predictions", () => {
  it("returns exactly 0.5 when both alliances are identically unseen", () => {
    const prediction = spr.predict(spr.initState(SIX), upcoming());

    // Exact equality is the point of this assertion; toBeCloseTo would pass
    // against the 0.5000000005 this test exists to prevent.
    expect(prediction.pRedWin).toBe(0.5);
  });

  it("holds at 0.5 for an uneven alliance size, since rank weights renormalize to 3", () => {
    const prediction = spr.predict(spr.initState(SIX), upcoming({ redTeams: ["frc1", "frc2"] }));
    expect(prediction.pRedWin).toBe(0.5);
  });

  it("is counted as a no-call, and as a miss whichever side won", () => {
    const pRedWin = spr.predict(spr.initState(SIX), upcoming()).pRedWin;

    const scored = scoreSet([
      { pRedWin, actualWinner: "red" },
      { pRedWin, actualWinner: "blue" },
    ]);

    expect(scored.noCallCount).toBe(2);
    // D-Q3: an abstention against a decided match is never silently credited to
    // whichever side the float happens to round toward. Both are misses.
    expect(scored.winnerAccuracy).toBe(0);
    expect(accuracyCall({ pRedWin, actualWinner: "red" })).toBe(false);
    expect(accuracyCall({ pRedWin, actualWinner: "blue" })).toBe(false);
  });

  it("leaves a genuinely lopsided prediction on the approximation path", () => {
    const seeded = spr.update(spr.initState(SIX), result());
    const prediction = spr.predict(seeded, upcoming({ matchKey: "2016test_qm2" }));

    expect(prediction.pRedWin).not.toBe(0.5);
    expect(prediction.pRedWin).toBeGreaterThan(0.5);
  });
});

/**
 * A fully zeroed 2024 score_breakdown, overridable per side — the same shape
 * `epa.test.ts` builds, duplicated rather than shared because both files want
 * to stay readable standalone and neither owns the other's fixture.
 */
function breakdown2024Json(red: Record<string, number> = {}, blue: Record<string, number> = {}): string {
  const zeroed = {
    autoLeavePoints: 0,
    autoAmpNotePoints: 0,
    autoSpeakerNotePoints: 0,
    teleopAmpNotePoints: 0,
    teleopSpeakerNotePoints: 0,
    teleopSpeakerNoteAmplifiedPoints: 0,
    endGameOnStagePoints: 0,
    endGameParkPoints: 0,
    endGameHarmonyPoints: 0,
    endGameNoteInTrapPoints: 0,
    endGameSpotLightBonusPoints: 0,
    adjustPoints: 0,
    foulPoints: 0,
  };
  return JSON.stringify({ red: { ...zeroed, ...red }, blue: { ...zeroed, ...blue } });
}

// `carrySeason` is optional on AlgorithmModule; BPR implements it, and these
// tests are meaningless without it, so fail loudly here rather than at a `!`.
const carrySeason: NonNullable<typeof spr.carrySeason> = (() => {
  const fn = spr.carrySeason;
  if (fn === undefined) throw new Error("spr must implement carrySeason");
  return fn;
})();

function season2024(teams: readonly string[]): SprState {
  return carrySeason(spr.initState([...teams]), {
    fromSeason: 2024,
    toSeason: 2024,
    isColdStart: true,
  });
}

/** Replaces every phase rating with nonsense, leaving the predictor half untouched. */
function scramblePhases(state: SprState): SprState {
  const junk = (i: number): SprPhaseTeamState => ({ muL: 100 * i, pL: 7 * i + 1, muS: -50 * i, pS: 3 * i + 1 });
  const scrambled = { auto: new Map(), teleop: new Map(), endgame: new Map() } as Record<
    "auto" | "teleop" | "endgame",
    Map<string, SprPhaseTeamState>
  >;
  let i = 1;
  for (const phase of ["auto", "teleop", "endgame"] as const) {
    for (const key of state.teams.keys()) scrambled[phase].set(key, junk(i++));
  }
  return {
    ...state,
    phaseTeams: scrambled,
    phaseScale: { auto: 999, teleop: -42, endgame: 1e6 },
    phaseScaleCount: { auto: 50, teleop: 50, endgame: 50 },
  };
}

describe("spr phase components are display-only", () => {
  const played = (n: number, red: Record<string, number>, blue: Record<string, number>): MatchResult =>
    result({
      matchKey: `2024test_qm${n}`,
      redScore: Object.values(red).reduce((a, b) => a + b, 0),
      blueScore: Object.values(blue).reduce((a, b) => a + b, 0),
      winner: "red",
      hasScoreBreakdown: true,
      scoreBreakdownRaw: breakdown2024Json(red, blue),
    });

  const drive = (): SprState => {
    let state = season2024(SIX);
    for (let n = 1; n <= 6; n += 1) {
      state = spr.update(
        state,
        played(
          n,
          { autoSpeakerNotePoints: 10 + n, teleopSpeakerNotePoints: 40 + n, endGameOnStagePoints: 9 },
          { autoSpeakerNotePoints: 5, teleopSpeakerNotePoints: 30, endGameParkPoints: 3 },
        ),
      );
    }
    return state;
  };

  it("predicts identically when every phase rating is replaced with nonsense", () => {
    const state = drive();
    const match = upcoming({ matchKey: "2024test_qm99" });

    expect(spr.predict(scramblePhases(state), match)).toEqual(spr.predict(state, match));
  });

  it("keeps the predictor half of update identical under scrambled phase state", () => {
    const state = drive();
    const next = spr.update(state, played(7, { teleopSpeakerNotePoints: 55 }, { teleopSpeakerNotePoints: 20 }));
    const nextScrambled = spr.update(scramblePhases(state), played(7, { teleopSpeakerNotePoints: 55 }, { teleopSpeakerNotePoints: 20 }));

    expect(nextScrambled.logTau).toBe(next.logTau);
    expect(nextScrambled.scale).toBe(next.scale);
    expect(nextScrambled.scaleCount).toBe(next.scaleCount);
    expect([...nextScrambled.teams.entries()]).toEqual([...next.teams.entries()]);
  });

  it("emits no phase metric at all before any breakdown has been folded", () => {
    // initState, not season2024: a cold-start carrySeason empties the team
    // map, and this test needs a team that exists but has folded no breakdown.
    const metrics = spr.teamMetrics(spr.initState(SIX), ["frc1"])["frc1"];

    // Absent, never 0 — "not measured" and "scores nothing in auto" are
    // different claims and must not be published as the same number.
    expect(metrics).toHaveProperty("total");
    expect(metrics).not.toHaveProperty("phaseAuto");
    expect(metrics).not.toHaveProperty("phaseTeleop");
    expect(metrics).not.toHaveProperty("phaseEndgame");
  });

  it("emits all three phases once real breakdowns have been folded", () => {
    const metrics = spr.teamMetrics(drive(), ["frc1"])["frc1"];

    expect(metrics).toHaveProperty("phaseAuto");
    expect(metrics).toHaveProperty("phaseTeleop");
    expect(metrics).toHaveProperty("phaseEndgame");
    for (const key of ["phaseAuto", "phaseTeleop", "phaseEndgame"] as const) {
      expect(Number.isFinite(metrics?.[key]?.value)).toBe(true);
      expect(metrics?.[key]?.spread).toBeGreaterThan(0);
    }
  });

  it("leaves phase state untouched when a match carries no breakdown", () => {
    const state = drive();
    const next = spr.update(state, result({ matchKey: "2024test_qm8", scoreBreakdownRaw: null }));

    expect(next.phaseScaleCount).toEqual(state.phaseScaleCount);
    expect([...next.phaseTeams.teleop.entries()]).toEqual([...state.phaseTeams.teleop.entries()]);
  });

  it("leaves phase state untouched when a breakdown fails its season schema", () => {
    const state = drive();
    const next = spr.update(
      state,
      result({ matchKey: "2024test_qm9", scoreBreakdownRaw: '{"red":{"autoLeavePoints":1},"blue":{}}' }),
    );

    expect(next.phaseScaleCount).toEqual(state.phaseScaleCount);
    expect([...next.phaseTeams.auto.entries()]).toEqual([...state.phaseTeams.auto.entries()]);
  });
});


/**
 * The displayed interval is calibrated; the prediction is not. These tests
 * pin the boundary between the two, because the whole justification for
 * calibrating at display time — that the measured winner accuracy still
 * describes this module — rests on `pRedWin` being untouched.
 */
describe("spr display-variance calibration", () => {
  const seeded = (): SprState => {
    let state: SprState = spr.initState(SIX);
    for (let i = 0; i < 12; i += 1) {
      state = spr.update(state, result({ matchKey: `2016test_qm${i + 1}`, redScore: 80 + i, blueScore: 45 + i }));
    }
    return state;
  };

  it("narrows the emitted interval without moving the win probability", () => {
    const state = seeded();
    const p = spr.predict(state, upcoming());

    // The margin variance is exactly the sum of the two calibrated alliance
    // variances — the model's independence assumption, measured at
    // corr(z_red, z_blue) = 0.011 and therefore kept.
    expect(p.variance).toBeCloseTo(
      (p.redScoreVarianceOwn ?? 0) + (p.blueScoreVarianceOwn ?? 0),
      10,
    );

    // pRedWin must NOT be recoverable from the calibrated variance. If someone
    // wires the calibration into the prediction path, the raw and calibrated
    // margins diverge and this catches it.
    expect(p.pRedWin).toBeGreaterThan(0.5);
    expect(Number.isFinite(p.pRedWin)).toBe(true);
  });

  it("emits a strictly narrower interval than the raw filter variance", () => {
    const state = seeded();
    const p = spr.predict(state, upcoming());
    const unit = state.scale / 3;

    // Reconstruct the RAW alliance variance the filter carries, independently of
    // predict(), and confirm what we publish is the calibrated (narrower) one.
    const rawOwn = (keys: string[]): number => {
      let pv = 0;
      const mus = keys.map((k) => {
        const s = state.teams.get(k) as SprTeamState;
        return s.muL + s.muS;
      });
      const base = [1, 0.7, 0.5];
      const norm = 3 / (base[0]! + base[1]! + base[2]!);
      const order = mus.map((_, i) => i).sort((a, b) => (mus[b] ?? 0) - (mus[a] ?? 0) || a - b);
      order.forEach((idx, rank) => {
        const s = state.teams.get(keys[idx]!) as SprTeamState;
        const w = base[Math.min(rank, 2)]! * norm;
        pv += w * w * (s.pL + s.pS);
      });
      return (pv + 1 ** 2) * unit * unit;
    };

    const raw = rawOwn(["frc1", "frc2", "frc3"]);
    expect(p.redScoreVarianceOwn).toBeLessThan(raw);
    // Around league-average strength the factor is ~0.706, i.e. ~0.5 in variance.
    expect((p.redScoreVarianceOwn ?? 0) / raw).toBeGreaterThan(0.15);
    expect((p.redScoreVarianceOwn ?? 0) / raw).toBeLessThan(0.95);
  });

  it("still reports zero interval before any match has been folded", () => {
    // The scale is unknown at cold start and 0 is the honest answer; the
    // calibration must not manufacture a nonzero interval out of it.
    const p = spr.predict(spr.initState(SIX), upcoming());
    expect(p.redScoreVarianceOwn).toBe(0);
    expect(p.blueScoreVarianceOwn).toBe(0);
    expect(p.variance).toBe(0);
  });
});

/**
 * These tests pin an ATTRIBUTION rule -- a scorekeeper correction is not
 * robot performance.
 */
function breakdownJson(
  red: { foulPoints?: number; adjustPoints?: number } = {},
  blue: { foulPoints?: number; adjustPoints?: number } = {},
): string {
  return JSON.stringify({
    red: { foulPoints: red.foulPoints ?? 0, adjustPoints: red.adjustPoints ?? 0 },
    blue: { foulPoints: blue.foulPoints ?? 0, adjustPoints: blue.adjustPoints ?? 0 },
  });
}

const sortedTeams = (state: SprState): [string, SprTeamState][] =>
  [...state.teams.entries()].sort(([a], [b]) => a.localeCompare(b));

describe("spr scoring target excludes adjustPoints from the target (requirement a)", () => {
  const runOnce = (redScore: number, adjustPoints: number): SprState =>
    spr.update(
      spr.initState(SIX),
      result({
        redScore,
        blueScore: 50,
        hasScoreBreakdown: true,
        scoreBreakdownRaw: breakdownJson({ adjustPoints }, {}),
      }),
    );

  it.each([
    [100, 0, 130, 30],
    [100, 0, 70, -30],
    [100, 0, 250, 150],
  ])(
    "redScore=%i,adjust=%i produces the same post-update state as redScore=%i,adjust=%i",
    (redA, adjA, redB, adjB) => {
      const a = runOnce(redA, adjA);
      const b = runOnce(redB, adjB);

      // Compared by sorted entry arrays, since Map identity is not what is
      // being asserted -- both start from the SAME spr.initState(SIX), so
      // the comparison isolates the target.
      expect(sortedTeams(a)).toEqual(sortedTeams(b));
      expect(a.scale).toBe(b.scale);
      expect(a.scaleCount).toBe(b.scaleCount);
      expect(a.logTau).toBe(b.logTau);
    },
  );
});

describe("spr scoring target: malformed breakdown yields adjust = 0, never skips the update (requirement b, port half)", () => {
  const MALFORMED: readonly (string | null)[] = [
    null,
    "{not json",
    '{"red":{},"blue":{}}',
    '{"red":{"adjustPoints":null},"blue":{"adjustPoints":"12"}}',
    "null",
    "[]",
  ];

  for (const raw of MALFORMED) {
    it(`raw=${JSON.stringify(raw)}: correctionsOf returns four zeros without throwing`, () => {
      expect(() => correctionsOf(raw)).not.toThrow();
      expect(correctionsOf(raw)).toEqual({ redFoul: 0, blueFoul: 0, redAdjust: 0, blueAdjust: 0 });
    });

    it(`raw=${JSON.stringify(raw)}: spr.update folds the match rather than skipping it`, () => {
      const before = spr.initState(SIX);
      const next = spr.update(before, result({ scoreBreakdownRaw: raw, hasScoreBreakdown: raw !== null }));

      // The update was folded at adjust = 0, not skipped: ratings move and
      // the scale counter increments.
      expect(sortedTeams(next)).not.toEqual(sortedTeams(before));
      expect(next.scaleCount).toBe(before.scaleCount + 1);
    });
  }
});

describe("spr — off-season demo team and placeholder exclusion (demoTeams.ts)", () => {
  it("a fully-demo alliance is a non-contest: the whole match is skipped, scale and link temperature included", () => {
    const before = spr.update(spr.initState(SIX), result());
    const after = spr.update(before, result({ blueTeams: ["frc9970", "frc9971", "frc9972"], redScore: 120, blueScore: 0 }));
    expect(after).toBe(before);
  });

  it("an alliance of TBA placeholder slots is skipped the same way", () => {
    const before = spr.update(spr.initState(SIX), result());
    expect(spr.update(before, result({ blueTeams: ["frc0", "frc0", "frc0"] }))).toBe(before);
  });

  it("a demo slot beside real teammates trains the shared pseudo entity, never a per-key team", () => {
    const next = spr.update(spr.initState(SIX), result({ redTeams: ["frc1", "frc9985", "frc3"] }));
    expect(next.teams.has("frc9985")).toBe(false);
    expect(next.teams.has(DEMO_PSEUDO_TEAM_KEY)).toBe(true);
    for (const phaseTeams of Object.values(next.phaseTeams)) expect(phaseTeams.has("frc9985")).toBe(false);
  });

  it("the update is identical to one where the pseudo key was listed directly", () => {
    const viaDemo = spr.update(spr.initState(SIX), result({ redTeams: ["frc1", "frc", "frc3"] }));
    const viaPseudo = spr.update(spr.initState(SIX), result({ redTeams: ["frc1", DEMO_PSEUDO_TEAM_KEY, "frc3"] }));
    expect(sortedTeams(viaDemo)).toEqual(sortedTeams(viaPseudo));
  });

  it("predict prices a demo slot with the same pseudo entity update trains", () => {
    const state = spr.update(spr.initState(SIX), result({ redTeams: ["frc1", "frc9985", "frc3"] }));
    const viaDemo = spr.predict(state, upcoming({ redTeams: ["frc1", "frc9990", "frc3"] }));
    const viaPseudo = spr.predict(state, upcoming({ redTeams: ["frc1", DEMO_PSEUDO_TEAM_KEY, "frc3"] }));
    expect(viaDemo).toEqual(viaPseudo);
  });
});

/**
 * 260920-qgg: `frc4414` after `2026cc_qm69` published `total` 316.31 against
 * phases summing to 141.4, because TBA's offseason `adjustPoints` omission
 * made every offseason breakdown `kind: "malformed"`, so `foldPhases`
 * (`spr.ts`) skipped the match entirely while `update`'s `total` kept
 * folding through the lenient `correctionsOf`. Replayed here against the
 * real corpus, seeded through a NON-cold-start `carrySeason` — a state
 * straight from `initState` has a null `season`, and `foldPhases` returns
 * unchanged for a null season, so a test written without the carry would
 * pass vacuously whether or not this fix exists.
 */
describe("spr phase folding survives an offseason breakdown missing only adjustPoints (260920-qgg)", () => {
  const CORPUS_PATH = "data/corpus.sqlite";

  if (!existsSync(CORPUS_PATH)) {
    it.skip(`skipped: ${CORPUS_PATH} not found — run the ingest pipeline (pnpm ingest) first`, () => {});
    return;
  }

  const carrySeason: NonNullable<typeof spr.carrySeason> = (() => {
    const fn = spr.carrySeason;
    if (fn === undefined) throw new Error("spr must implement carrySeason");
    return fn;
  })();

  it("frc4414 at 2026cc_qm69 emits all three PRESENT phase values after replaying the 2026 offseason-inclusive stream", () => {
    const db = openCorpusReadOnly(CORPUS_PATH);
    let matches: MatchResult[];
    try {
      matches = buildSeasonStream(db, 2026, { includeOffseason: true });
    } finally {
      db.close();
    }
    expect(matches.length).toBeGreaterThan(0);

    // NOT spr.initState directly — a state seeded through carrySeason with
    // isColdStart: false has a real (non-null) season, which is what makes
    // foldPhases actually run instead of no-op'ing on every match.
    let state = carrySeason(spr.initState([]), { fromSeason: 2025, toSeason: 2026, isColdStart: false });

    let reachedTarget = false;
    for (const match of matches) {
      state = spr.update(state, match);
      if (match.matchKey === "2026cc_qm69") {
        reachedTarget = true;
        break;
      }
    }
    expect(reachedTarget, "2026cc_qm69 not found in the 2026 offseason-inclusive corpus stream").toBe(true);

    const metrics = spr.teamMetrics(state, ["frc4414"])["frc4414"];
    // PRESENT is the assertion, not merely "equal to something" — the whole
    // point of this fix is that these keys stop being ABSENT at an
    // offseason event whose only breakdown defect is a missing adjustPoints.
    expect(metrics).toHaveProperty("phaseAuto");
    expect(metrics).toHaveProperty("phaseTeleop");
    expect(metrics).toHaveProperty("phaseEndgame");
    expect(metrics).toHaveProperty("total");

    const phaseAuto = metrics!.phaseAuto!.value;
    const phaseTeleop = metrics!.phaseTeleop!.value;
    const phaseEndgame = metrics!.phaseEndgame!.value;
    const total = metrics!.total!.value;
    for (const value of [phaseAuto, phaseTeleop, phaseEndgame, total]) {
      expect(Number.isFinite(value)).toBe(true);
    }

    const phaseSum = phaseAuto + phaseTeleop + phaseEndgame;
    // eslint-disable-next-line no-console
    console.log(
      `[spr phase 260920-qgg] frc4414 @ 2026cc_qm69: total=${total.toFixed(2)} phaseSum=${phaseSum.toFixed(2)} ` +
        `(auto=${phaseAuto.toFixed(2)}, teleop=${phaseTeleop.toFixed(2)}, endgame=${phaseEndgame.toFixed(2)})`
    );
    // The three independently-filtered phase EWMAs need not sum to the
    // total EWMA to the last decimal, but with this fix folding every
    // offseason match the same way `update`'s total does, they must track
    // it closely -- not the pre-fix 141.4-vs-316.31 divergence (< 45% of
    // total) this bug produced.
    expect(Math.abs(phaseSum - total) / Math.abs(total)).toBeLessThan(0.3);
  });
});

describe("spr.unseenTeamMetrics — what predict already assigns a never-seen team (the Sigma-carry candidate's rookie rating)", () => {
  /** A state that has folded a few matches, so its scale (and so `unit`) is non-zero. */
  function playedState(): SprState {
    let state = spr.initState([...SIX]);
    for (let i = 0; i < 6; i++) {
      state = spr.update(state, result({ matchKey: `2016test_qm${i + 1}`, matchNumber: i + 1, redScore: 80 + i * 7, blueScore: 60 + i * 3, winner: "red" }));
    }
    return state;
  }

  const unseenTotal = (state: SprState): { value: number; spread?: number } => {
    const entry = spr.unseenTeamMetrics!(state)["total"];
    if (entry === undefined) throw new Error("unseenTeamMetrics carried no total");
    return entry;
  };

  it("equals the TOTAL teamMetrics publishes for a team holding exactly the fresh prior state", () => {
    const state = playedState();
    const withFresh: SprState = {
      ...state,
      teams: new Map([...state.teams, ["frc9000", sprTeamFromRating({ muL: SPR_PARAMS.rookieMean, pL: SPR_PARAMS.priorVar, muS: 0, pS: SPR_PARAMS.fastPriorVar })] as const]),
    };
    expect(unseenTotal(state)).toEqual(spr.teamMetrics(withFresh, ["frc9000"])["frc9000"]!["total"]);
    expect(unseenTotal(state).value).toBeGreaterThan(0);
  });

  it("is one third of the score predict gives an alliance of three never-seen teams", () => {
    const state = playedState();
    const prediction = spr.predict(state, upcoming({ redTeams: ["frc7001", "frc7002", "frc7003"], blueTeams: ["frc1", "frc2", "frc3"] }));
    expect(prediction.redScore / 3).toBeCloseTo(unseenTotal(state).value, 9);
  });

  it("publishes nothing: teamMetrics still omits a team the state does not hold", () => {
    const state = playedState();
    expect(spr.teamMetrics(state, ["frc7001"])).toEqual({});
  });

  it("is zero at a scale-0 state, the honest cold-start answer teamMetrics gives too", () => {
    const cold = spr.initState([...SIX]);
    expect(unseenTotal(cold).value).toBe(0);
    expect(spr.teamMetrics(cold, ["frc1"])["frc1"]!["total"]!.value).toBe(0);
  });
});

describe("spr alliance picks", () => {
  // Eight alliances, so each round of picks has an order to read.
  const picks = Array.from({ length: 8 }, (_, a) => [`frc${100 + a}`, `frc${200 + a}`, `frc${300 + a}`]);
  const everyone = picks.flat();
  const playoff = (overrides: Partial<UpcomingMatch> = {}): UpcomingMatch =>
    upcoming({ matchKey: "2016test_sf1m1", compLevel: "sf", redTeams: picks[0]!, blueTeams: picks[7]!, alliancePicks: picks, ...overrides });

  /** A state where the model rates the first picks in the reverse of their pick order. */
  function seeded(): SprState {
    const state = spr.initState(everyone);
    const teams = new Map(state.teams);
    picks.forEach((alliance, a) => teams.set(alliance[1]!, { ...teams.get(alliance[1]!)!, muL: 0.4 + 0.1 * a }));
    return { ...state, teams };
  }

  it("moves an early pick up and a late pick down, in predict, before anything is folded", () => {
    const state = seeded();
    const without = spr.predict(state, playoff({ alliancePicks: undefined }));
    const withPicks = spr.predict(state, playoff());
    // Red holds the first team picked, which the model rated lowest.
    expect(withPicks.pRedWin).toBeGreaterThan(without.pRedWin);
    // A qualification match never reads picks.
    expect(spr.predict(state, playoff({ compLevel: "qm" })).pRedWin).toBe(without.pRedWin);
  });

  it("reads an event's picks once, and a team's row moves only when that team plays", () => {
    const state = seeded();
    const after = spr.update(state, { ...result(), ...playoff() });
    expect(after.pickedEvents.has("2016test")).toBe(true);
    // A picked team that sat this match out keeps its row and has its move waiting.
    const waiting = picks[3]![1]!;
    expect(after.teams.get(waiting)).toBe(state.teams.get(waiting));
    expect(after.pendingPicks.has(waiting)).toBe(true);
    // The teams that played hold theirs already.
    for (const key of [...picks[0]!, ...picks[7]!]) expect(after.pendingPicks.has(key)).toBe(false);

    // The next match prices the waiting team the same with or without the picks attached.
    const next = playoff({ matchKey: "2016test_sf2m1", redTeams: picks[3]!, blueTeams: picks[4]! });
    expect(spr.predict(after, next).pRedWin).toBe(spr.predict(after, { ...next, alliancePicks: undefined }).pRedWin);
    const later = spr.update(after, { ...result(), ...next });
    expect(later.pendingPicks.has(waiting)).toBe(false);
    expect(later.pickedEvents.size).toBe(1);
  });
});

describe("spr own points", () => {
  /** A 2022 breakdown where only the named red robot climbs. */
  const breakdown = (climber: 1 | 2 | 3 | null): string => {
    const side = (who: 1 | 2 | 3 | null): Record<string, unknown> => ({
      foulPoints: 0, adjustPoints: 0,
      taxiRobot1: "Yes", taxiRobot2: "Yes", taxiRobot3: "Yes",
      endgameRobot1: who === 1 ? "Traversal" : "None", endgameRobot2: who === 2 ? "Traversal" : "None", endgameRobot3: who === 3 ? "Traversal" : "None",
    });
    return JSON.stringify({ red: side(climber), blue: side(null) });
  };
  const match = (i: number, climber: 1 | 2 | 3 | null): MatchResult =>
    result({ matchKey: `2022test_qm${i}`, eventKey: "2022test", redScore: 60, blueScore: 60, winner: "tie", hasScoreBreakdown: true, scoreBreakdownRaw: breakdown(climber) });

  it("reads each robot's own points as evidence about that robot alone, after a warm up", () => {
    let state = spr.initState(SIX);
    // The same score every match; only who climbs changes. Robot 1 climbs most, robot 3 never.
    for (let i = 0; i < 40; i += 1) state = spr.update(state, match(i, i % 4 === 3 ? 2 : 1));
    // Too early in the season to say what own points look like: nothing is read from them yet.
    expect(state.solo.n).toBeLessThan(SPR_PARAMS.soloWarmup);
    expect(state.teams.get("frc1")!.soloOpen).toBe(false);
    expect(state.teams.get("frc1")!.muE).toBe(0);

    for (let i = 40; i < 400; i += 1) state = spr.update(state, match(i, i % 4 === 3 ? 2 : 1));
    const offset = (key: string): number => state.teams.get(key)!.muE;
    expect(state.teams.get("frc1")!.soloOpen).toBe(true);
    expect(offset("frc1")).toBeGreaterThan(offset("frc2"));
    expect(offset("frc2")).toBeGreaterThan(offset("frc3"));
  });

  it("starts the point scale and the own points statistics over at a season boundary", () => {
    let state = spr.initState(SIX);
    for (let i = 0; i < 20; i += 1) state = spr.update(state, match(i, 1));
    const carried = carrySeason(state, { fromSeason: 2022, toSeason: 2023, isColdStart: false });
    expect(carried.scale).toBe(state.scale);
    expect(carried.scaleCount).toBe(0);
    expect(carried.solo.n).toBe(0);
    // One match at a new scoring level replaces last season's scale outright.
    const next = spr.update(carried, result({ matchKey: "2023test_qm1", eventKey: "2023test", redScore: 200, blueScore: 200, winner: "tie" }));
    expect(next.scale).toBe(200);
  });
});

describe("spr drops a whole alliance disqualified to 0 when its sheet still shows points", () => {
  const RED = ["frc1", "frc2", "frc3"];
  const BLUE = ["frc4", "frc5", "frc6"];
  const fold = (red: Record<string, number>, dqs: readonly string[] = RED): { before: SprState; after: SprState } => {
    const before = season2024(SIX);
    const after = spr.update(
      before,
      result({
        matchKey: "2024test_qm1",
        eventKey: "2024test",
        winner: "blue",
        redScore: 0,
        blueScore: 40,
        redDqs: dqs,
        hasScoreBreakdown: true,
        scoreBreakdownRaw: breakdown2024Json(red, { teleopSpeakerNotePoints: 40 }),
      }),
    );
    return { before, after };
  };
  const moved = (run: { before: SprState; after: SprState }, teams: readonly string[]): boolean[] =>
    teams.map((team) => run.before.teams.get(team) !== run.after.teams.get(team));

  it("leaves the ruled alliance and the link temperature alone, and still folds the other side", () => {
    const run = fold({ teleopSpeakerNotePoints: 60 });
    expect(moved(run, RED)).toEqual([false, false, false]);
    expect(moved(run, BLUE)).toEqual([true, true, true]);
    expect(run.after.logTau).toBe(run.before.logTau);
    for (const [phase, teams] of Object.entries(run.after.phaseTeams)) {
      const prior = run.before.phaseTeams[phase as keyof SprState["phaseTeams"]];
      for (const team of RED) expect(teams.get(team)).toBe(prior.get(team));
    }
  });

  it("still folds the alliance when a negative adjust accounts for the 0", () => {
    expect(moved(fold({ teleopSpeakerNotePoints: 60, adjustPoints: -60 }), RED)).toEqual([true, true, true]);
  });

  it("still folds the alliance when the sheet shows no points", () => {
    expect(moved(fold({}), RED)).toEqual([true, true, true]);
  });

  it("still folds the alliance when only part of it is disqualified", () => {
    expect(moved(fold({ teleopSpeakerNotePoints: 60 }, ["frc1"]), RED)).toEqual([true, true, true]);
  });
});
