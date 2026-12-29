/**
 * Monte Carlo of final qualification ranks over the remaining matches, ranked by Ranking Score
 * (average RP per match). Zero runtime imports, so it runs in a browser Web Worker and in Node.
 *
 * With `outcome`, each match draws one shared result (red win, tie, blue win) and then each
 * alliance's bonus RP. Drawing the two totals independently could give both alliances the win.
 */

/** Mulberry32, kept here so the browser bundle needs no dependency. All randomness comes from it. */
export function mulberry32(seed: number): () => number {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let t2 = Math.imul(t ^ (t >>> 15), t | 1);
    t2 ^= t2 + Math.imul(t2 ^ (t2 >>> 7), t2 | 61);
    return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
  };
}

/** Index drawn from a pmf. The last index fallback only covers floating point residue. */
export function drawCategorical(pmf: readonly number[], rng: () => number): number {
  const u = rng();
  let cumulative = 0;
  for (let i = 0; i < pmf.length; i++) {
    cumulative += pmf[i]!;
    if (u < cumulative) return i;
  }
  return pmf.length - 1;
}

/** A pmf is empty or non finite. The sum to 1 check belongs to the publish schema (`isValidPmf`). */
export class InvalidPmfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPmfError";
  }
}

/** A match names a team missing from `baselines`. Dropping it would give plausible, wrong ranks. */
export class UnknownTeamKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnknownTeamKeyError";
  }
}

/**
 * One match's coupled draw. `outcomePmf` covers red win, tie, blue win (order set by
 * `EventMatchSchema.matchOutcomePmf`), and the outcome RP arrays align with it. Bonus RP pmfs are
 * drawn independently.
 */
export interface SimMatchOutcomeInput {
  readonly outcomePmf: readonly number[];
  readonly redOutcomeRp: readonly number[];
  readonly blueOutcomeRp: readonly number[];
  readonly redBonusRpPmf: readonly number[];
  readonly blueBonusRpPmf: readonly number[];
}

/**
 * One remaining match. The RP pmfs are totals. With `outcome` the draw is built from it instead. It
 * is one object so its five fields are all present or all absent.
 */
export interface SimMatchInput {
  readonly redTeamKeys: readonly string[];
  readonly blueTeamKeys: readonly string[];
  readonly redRpPmf: readonly number[];
  readonly blueRpPmf: readonly number[];
  readonly outcome?: SimMatchOutcomeInput;
}

/** One team's starting state going into the simulation. */
export interface SimTeamBaseline {
  readonly teamKey: string;
  /** A total, not a per match average: multiply TBA's Ranking Score by `matchesPlayed` first. */
  readonly earnedRpSum: number;
  readonly matchesPlayed: number;
}

/**
 * Called after each draw. `order[rank]` is the index into `baselines` of the team at `rank + 1`.
 *
 * `order` is one buffer reused on every draw: copy it to keep it. The hook gets no `rng`, so it
 * cannot change the results. It exists because per draw correlation is lost in the histograms.
 */
export type SimDrawHook = (order: readonly number[], baselines: readonly SimTeamBaseline[]) => void;

/** The complete output of one `simulateRanks` call. */
export interface SimResult {
  /** Per team draw counts, index 0 is rank 1. Structured cloneable, so it can cross a Worker. */
  readonly rankHistograms: ReadonlyMap<string, Int32Array>;
  readonly draws: number;
}

/**
 * Simulates every match given, in order. No remaining matches is valid. Inputs are validated once
 * up front, so bad data throws instead of giving plausible wrong results.
 */
export function simulateRanks(
  remainingMatches: readonly SimMatchInput[],
  baselines: readonly SimTeamBaseline[],
  draws: number,
  rng: () => number,
  onDraw?: SimDrawHook
): SimResult {
  const teamCount = baselines.length;
  const teamIndex = new Map<string, number>(baselines.map((baseline, i) => [baseline.teamKey, i]));
  const rankHistograms = new Map<string, Int32Array>(baselines.map((baseline) => [baseline.teamKey, new Int32Array(teamCount)]));

  function resolveTeamIndices(teamKeys: readonly string[], matchPosition: number): number[] {
    return teamKeys.map((teamKey) => {
      const index = teamIndex.get(teamKey);
      if (index === undefined) {
        throw new UnknownTeamKeyError(
          `simulateRanks: match at position ${matchPosition} names team "${teamKey}", which is absent from baselines`
        );
      }
      return index;
    });
  }

  function assertValidPmf(pmf: readonly number[], matchPosition: number, fieldName: string): void {
    if (pmf.length === 0) {
      throw new InvalidPmfError(`simulateRanks: match at position ${matchPosition} carries an empty ${fieldName}`);
    }
    for (const value of pmf) {
      if (!Number.isFinite(value)) {
        throw new InvalidPmfError(
          `simulateRanks: match at position ${matchPosition} carries a non-finite ${fieldName} entry (${value})`
        );
      }
    }
  }

  function assertFiniteVector(vector: readonly number[], matchPosition: number, fieldName: string): void {
    for (const value of vector) {
      if (!Number.isFinite(value)) {
        throw new InvalidPmfError(
          `simulateRanks: match at position ${matchPosition} carries a non-finite ${fieldName} entry (${value})`
        );
      }
    }
  }

  /** A short vector would give `NaN` at the drawn index. */
  function assertOutcomeVectorLength(vector: readonly number[], expectedLength: number, matchPosition: number, fieldName: string): void {
    if (vector.length !== expectedLength) {
      throw new InvalidPmfError(
        `simulateRanks: match at position ${matchPosition} carries a ${fieldName} of length ${vector.length}, expected ${expectedLength} (outcomePmf's own length)`
      );
    }
  }

  const resolvedMatches = remainingMatches.map((match, matchPosition) => {
    assertValidPmf(match.redRpPmf, matchPosition, "redRpPmf");
    assertValidPmf(match.blueRpPmf, matchPosition, "blueRpPmf");
    if (match.outcome !== undefined) {
      const { outcomePmf, redOutcomeRp, blueOutcomeRp, redBonusRpPmf, blueBonusRpPmf } = match.outcome;
      assertValidPmf(outcomePmf, matchPosition, "outcomePmf");
      assertValidPmf(redBonusRpPmf, matchPosition, "redBonusRpPmf");
      assertValidPmf(blueBonusRpPmf, matchPosition, "blueBonusRpPmf");
      assertFiniteVector(redOutcomeRp, matchPosition, "redOutcomeRp");
      assertFiniteVector(blueOutcomeRp, matchPosition, "blueOutcomeRp");
      assertOutcomeVectorLength(redOutcomeRp, outcomePmf.length, matchPosition, "redOutcomeRp");
      assertOutcomeVectorLength(blueOutcomeRp, outcomePmf.length, matchPosition, "blueOutcomeRp");
    }
    return {
      redIndices: resolveTeamIndices(match.redTeamKeys, matchPosition),
      blueIndices: resolveTeamIndices(match.blueTeamKeys, matchPosition),
      redRpPmf: match.redRpPmf,
      blueRpPmf: match.blueRpPmf,
      outcome: match.outcome,
    };
  });

  // Allocated once and reset each draw.
  const rpSum = new Float64Array(teamCount);
  const matchesPlayed = new Int32Array(teamCount);
  const order = new Array<number>(teamCount);

  /**
   * Average RP, then team key only so a seed reproduces output. TBA's real tiebreakers are not in
   * our data. No matches ranks as 0, not `NaN`, which would break the sort.
   */
  function compareByAvgRpDesc(a: number, b: number): number {
    const avgA = matchesPlayed[a]! > 0 ? rpSum[a]! / matchesPlayed[a]! : 0;
    const avgB = matchesPlayed[b]! > 0 ? rpSum[b]! / matchesPlayed[b]! : 0;
    if (avgA !== avgB) return avgB - avgA;
    const keyA = baselines[a]!.teamKey;
    const keyB = baselines[b]!.teamKey;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  }

  for (let draw = 0; draw < draws; draw++) {
    for (let i = 0; i < teamCount; i++) {
      rpSum[i] = baselines[i]!.earnedRpSum;
      matchesPlayed[i] = baselines[i]!.matchesPlayed;
    }

    for (const match of resolvedMatches) {
      let redRp: number;
      let blueRp: number;
      if (match.outcome !== undefined) {
        // This draw order fixes the rng stream; changing it changes every seeded output.
        const outcomeIndex = drawCategorical(match.outcome.outcomePmf, rng);
        const redBonusRp = drawCategorical(match.outcome.redBonusRpPmf, rng);
        const blueBonusRp = drawCategorical(match.outcome.blueBonusRpPmf, rng);
        redRp = match.outcome.redOutcomeRp[outcomeIndex]! + redBonusRp;
        blueRp = match.outcome.blueOutcomeRp[outcomeIndex]! + blueBonusRp;
      } else {
        // Independent draws, for artifacts without `outcome`.
        redRp = drawCategorical(match.redRpPmf, rng);
        blueRp = drawCategorical(match.blueRpPmf, rng);
      }
      for (const i of match.redIndices) {
        rpSum[i]! += redRp;
        matchesPlayed[i]! += 1;
      }
      for (const i of match.blueIndices) {
        rpSum[i]! += blueRp;
        matchesPlayed[i]! += 1;
      }
    }

    for (let i = 0; i < teamCount; i++) order[i] = i;
    order.sort(compareByAvgRpDesc);
    for (let rank = 0; rank < teamCount; rank++) {
      const teamI = order[rank]!;
      rankHistograms.get(baselines[teamI]!.teamKey)![rank]! += 1;
    }
    // After recording, so a hook cannot affect it.
    if (onDraw !== undefined) onDraw(order, baselines);
  }

  return { rankHistograms, draws };
}
