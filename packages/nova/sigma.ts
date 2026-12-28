/**
 * Candidates for the ± next to a rating: how much one robot's own
 * contribution moves from match to match, in points.
 *
 * The alliance score is the only thing observed, so the question is how to
 * hand an alliance's miss to its three robots.
 *
 * `EvenSigma` gives each robot a third of the miss. Every robot on an alliance
 * gets the same evidence, so a steady robot inherits its partners' swings.
 *
 * `OwnSigma` asks how much of the miss each robot most likely caused, given
 * what is already believed about all three. A robot believed steady is handed
 * little of a big miss; a robot believed shaky is handed most of it. Over a
 * schedule of changing partners that separates the robots. Where a robot's own
 * points are published, their miss is measured directly and never shared.
 */

export interface SigmaObservation {
  teams: readonly string[];
  ratings: readonly number[];
  weights: readonly number[];
  predicted: number;
  actual: number;
  solo: readonly number[] | null;
  soloExpected: readonly number[] | null;
}

export interface SigmaEstimator {
  /** The ± for a team at this rating, from everything folded so far. */
  sigma(team: string, rating: number): number;
  /** Expected spread of an alliance's score around its prediction. */
  band(o: SigmaObservation): number;
  fold(o: SigmaObservation): void;
  newSeason(): void;
}

export interface SigmaOptions {
  /** Half life of the evidence, in a team's own matches. */
  halfLife: number;
  /** Weight of the starting belief about the shared part, in matches. */
  priorObs: number;
  /** Weight of the starting belief about a robot's own points, in matches. */
  soloPriorObs: number;
  /** Fraction of a team's evidence kept across a season boundary. */
  carry: number;
  /** Read each robot's own points directly where they are published. */
  solo: boolean;
}

interface Belief { w: number; s: number; ws: number; ss: number }

const FLOOR = 1;

/** Running answer to "how big is a typical robot's swing, for its rating". */
class Typical {
  private num = 0;
  private den = 0;
  add(sq: number, rating: number): void {
    const t = Math.max(rating, FLOOR);
    this.num += sq;
    this.den += t * t;
  }
  variance(rating: number, fallback: number): number {
    const t = Math.max(rating, FLOOR);
    return this.den > 0 ? (this.num / this.den) * t * t : fallback;
  }
  fade(f: number): void { this.num *= f; this.den *= f; }
}

abstract class Base implements SigmaEstimator {
  protected readonly beliefs = new Map<string, Belief>();
  protected readonly typical = new Typical();
  protected readonly typicalSolo = new Typical();
  protected readonly decay: number;
  constructor(protected readonly o: SigmaOptions) {
    this.decay = 0.5 ** (1 / o.halfLife);
  }

  protected belief(team: string): Belief {
    let b = this.beliefs.get(team);
    if (b === undefined) { b = { w: 0, s: 0, ws: 0, ss: 0 }; this.beliefs.set(team, b); }
    return b;
  }

  /** Shrink a team's own evidence toward what is typical for its rating. */
  protected blend(w: number, s: number, prior: number, priorObs = this.o.priorObs): number {
    return (priorObs * prior + s) / (priorObs + w);
  }

  protected sharedVar(team: string, rating: number): number {
    const b = this.beliefs.get(team);
    const prior = this.typical.variance(rating, 25);
    return b === undefined ? prior : this.blend(b.w, b.s, prior);
  }

  protected soloVar(team: string, rating: number): number {
    if (!this.o.solo) return 0;
    const b = this.beliefs.get(team);
    const prior = this.typicalSolo.variance(rating, 0);
    return b === undefined ? prior : this.blend(b.ws, b.ss, prior, this.o.soloPriorObs);
  }

  sigma(team: string, rating: number): number {
    return Math.sqrt(this.sharedVar(team, rating) + this.soloVar(team, rating));
  }

  newSeason(): void {
    for (const b of this.beliefs.values()) {
      b.w *= this.o.carry; b.s *= this.o.carry; b.ws *= this.o.carry; b.ss *= this.o.carry;
    }
    // Typical swing sizes belong to a game, so most of last year's is let go.
    this.typical.fade(0.02);
    this.typicalSolo.fade(0.02);
  }

  protected put(team: string, rating: number, sq: number): void {
    const b = this.belief(team);
    b.w = this.decay * b.w + 1;
    b.s = this.decay * b.s + sq;
    this.typical.add(sq, rating);
  }

  /** Fold each robot's own points and return the miss that is left to share. */
  protected foldSolo(o: SigmaObservation): number {
    let miss = o.actual - o.predicted;
    if (!this.o.solo || o.solo === null || o.soloExpected === null) return miss;
    for (let i = 0; i < o.teams.length; i += 1) {
      const d = o.solo[i]! - o.soloExpected[i]!;
      miss -= d;
      const b = this.belief(o.teams[i]!);
      b.ws = this.decay * b.ws + 1;
      b.ss = this.decay * b.ss + d * d;
      this.typicalSolo.add(d * d, o.ratings[i]!);
    }
    return miss;
  }

  abstract band(o: SigmaObservation): number;
  abstract fold(o: SigmaObservation): void;
}

export class EvenSigma extends Base {
  band(o: SigmaObservation): number {
    let v = 0;
    o.teams.forEach((t, i) => { v += this.sharedVar(t, o.ratings[i]!) + this.soloVar(t, o.ratings[i]!); });
    // A third of the miss each means the three shares add to a third of the
    // alliance's variance, so the band multiplies it back.
    return Math.sqrt(o.teams.length * v);
  }

  fold(o: SigmaObservation): void {
    const share = this.foldSolo(o) / o.teams.length;
    o.teams.forEach((t, i) => this.put(t, o.ratings[i]!, share * share));
  }
}

export class OwnSigma extends Base {
  band(o: SigmaObservation): number {
    let v = 0;
    o.teams.forEach((t, i) => {
      v += o.weights[i]! ** 2 * this.sharedVar(t, o.ratings[i]!) + this.soloVar(t, o.ratings[i]!);
    });
    return Math.sqrt(v);
  }

  fold(o: SigmaObservation): void {
    // Read all three beliefs before any of them moves.
    const v = o.teams.map((t, i) => this.sharedVar(t, o.ratings[i]!));
    const miss = this.foldSolo(o);
    let total = 0;
    v.forEach((vi, i) => { total += o.weights[i]! ** 2 * vi; });
    if (!(total > 0)) return;
    o.teams.forEach((t, i) => {
      const c = o.weights[i]!;
      const g = (c * v[i]!) / total;
      // Expected square of this robot's own swing, given the alliance's miss.
      this.put(t, o.ratings[i]!, v[i]! - g * c * v[i]! + g * g * miss * miss);
    });
  }
}
