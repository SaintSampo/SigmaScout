/**
 * SPR (Bayesian power rating): a Gaussian filter per team. Ratings are scale free:
 * r = 1 means one third of an average alliance output. The point scale is a trailing
 * average estimated online and cancels out of the win probability.
 *
 * Each team has a slow talent part and a fast form part that reverts to the mean.
 * An alliance's surprise is split in proportion to each team's variance.
 */

export interface BprParams {
  /** Observation noise sd on alliance output, normalized units. */
  obsSd: number;
  /** Process noise (variance) added to slow component per match played. */
  qSlow: number;
  /** Mean-reversion factor for the fast component, per match played. */
  rhoFast: number;
  /** Process noise (variance) for the fast component per match played. */
  qFast: number;
  /** Prior variance for a team never seen before. */
  priorVar: number;
  /** Prior variance of the fast component. */
  fastPriorVar: number;
  /** Prior mean rating for a never-seen team (1.0 = league average). */
  rookieMean: number;
  /** Season carryover: shrink of slow mean toward 1.0 at a season boundary. */
  seasonShrink: number;
  /** Variance added to the slow component at a season boundary. */
  seasonVar: number;
  /** Initial link temperature. */
  tau0: number;
  /** Online learning rate for log-tau. */
  tauLr: number;
  /** Model per-team foul-conceded rates and fold them into the margin. */
  foulOn: boolean;
  foulObsSd: number;
  foulQ: number;
  foulPriorVar: number;
  /** Observation weight multiplier for elimination matches. */
  elimWeight: number;
  /** Adaptation floor for the online season-scale estimate. */
  scaleMinLr: number;
  /**
   * Anti-additivity: teams are ranked within an alliance and weighted (1, w2, w3),
   * renormalized to sum to 3. w2 = w3 = 1 is plain addition (inert).
   */
  w2: number;
  w3: number;
  /**
   * Defense: how much a team lowers the opposing alliance's output. Easy to make
   * unidentifiable, so keep it tightly regularized. defPriorVar = 0 turns it off.
   */
  defPriorVar: number;
  defQ: number;
  /**
   * Huber clip on the standardized innovation, so a dead or tipped robot does not move
   * a rating at full weight. A very large value turns it off.
   */
  huberK: number;
  /**
   * Learning rate for a red side margin bias, fitted separately for quals and elims.
   * In elims the higher seed is usually red. It is learned, not hardcoded, in case that
   * convention changes. 0 turns it off.
   */
  biasLr: number;
  /**
   * Observation sd is `obsSd * (1 + obsSdSlope * (mu - 3) / 3)`: strong alliances are
   * noisier. 0 turns it off.
   */
  obsSdSlope: number;
  /**
   * Split an alliance's surprise by each robot's expected rank, not its sorted rank.
   * The sorted order is often a coin flip, and in playoffs a fixed alliance would lock
   * that accident in match after match.
   *
   * Only the credit split is softened. Prediction keeps the hard rank weights, because
   * softening it too scored worse. So the gain no longer matches the mean's weights:
   * a deliberate approximation, not a strict Kalman update. `false` turns it off.
   */
  softCredit: boolean;
}

export const DEFAULTS: BprParams = {
  obsSd: 0.45,
  qSlow: 0.0015,
  rhoFast: 0.85,
  qFast: 0.01,
  priorVar: 0.5,
  fastPriorVar: 0.05,
  rookieMean: 0.75,
  seasonShrink: 0.7,
  seasonVar: 0.25,
  tau0: 1.0,
  tauLr: 0.02,
  foulOn: true,
  foulObsSd: 0.35,
  foulQ: 0.004,
  foulPriorVar: 0.15,
  elimWeight: 1.0,
  scaleMinLr: 0.01,
  w2: 1.0,
  w3: 1.0,
  defPriorVar: 0,
  defQ: 0,
  huberK: 1e9,
  biasLr: 0,
  obsSdSlope: 0,
  softCredit: false,
};

interface TeamState {
  muL: number;
  pL: number;
  muS: number;
  pS: number;
  /** Foul-conceded rate, normalized units. */
  muF: number;
  pF: number;
  /** Defensive suppression applied to the opposing alliance, normalized units. */
  muD: number;
  pD: number;
  lastYear: number;
}

const SQRT2PI = Math.sqrt(2 * Math.PI);
const normPdf = (z: number): number => Math.exp(-0.5 * z * z) / SQRT2PI;

/** Abramowitz-Stegun 7.1.26 error function; ~1e-7 absolute accuracy. */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-a * a);
  return s * y;
}
/** Returns exactly 0.5 at z = 0 (the approximation alone misses it). Keep in step with `packages/core/algorithms/spr.ts`. */
const normCdf = (z: number): number => (z === 0 ? 0.5 : 0.5 * (1 + erf(z / Math.SQRT2)));

/** `[1, w2, w3]` read at a fractional rank counted from 1. Exact at whole ranks. */
function interpolateWeight(base: readonly number[], rank: number): number {
  const last = base.length - 1;
  const r = Math.min(last + 1, Math.max(1, rank));
  const lo = Math.min(last, Math.floor(r - 1));
  const hi = Math.min(last, lo + 1);
  const t = r - 1 - lo;
  return (base[lo] ?? 1) + t * ((base[hi] ?? 1) - (base[lo] ?? 1));
}

export interface Prediction {
  /** P(red wins), in (0,1). */
  pRed: number;
  /** Predicted red-minus-blue margin in normalized units. */
  d: number;
  /** Total predictive variance of d, normalized units. */
  v: number;
  /** Predicted margin in points, using the current season-scale estimate. */
  marginPoints: number;
}

interface AllianceView {
  mu: number;
  pv: number;
  muF: number;
  pF: number;
  /** Summed defensive suppression this alliance applies to its opponent. */
  muD: number;
  pD: number;
  states: TeamState[];
  /** Contribution weight per team, aligned with `states`. */
  weights: number[];
  /** Weights used to split the innovation in `update`. See BprParams.softCredit. */
  creditWeights: number[];
}

export class BprModel {
  private readonly p: BprParams;
  private readonly teams = new Map<string, TeamState>();
  private logTau: number;
  /** Online estimate of the mean alliance output without fouls, in points. */
  private scale = 0;
  private scaleCount = 0;
  /** Red side margin offsets: index 0 = qualification, 1 = elimination. */
  private readonly bias = [0, 0];

  constructor(params: BprParams) {
    this.p = params;
    this.logTau = Math.log(params.tau0);
  }

  /** Each team's current rating (slow + fast). Diagnostic only. */
  snapshot(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [k, s] of this.teams) out.set(k, s.muL + s.muS);
    return out;
  }

  /** Observation variance for an alliance whose predicted output is `mu`. */
  private obsVar(mu: number): number {
    const s = this.p.obsSd * (1 + (this.p.obsSdSlope * (mu - 3)) / 3);
    return Math.max(0.05, s) ** 2;
  }

  private state(key: string): TeamState {
    let s = this.teams.get(key);
    if (s === undefined) {
      s = {
        muL: this.p.rookieMean,
        pL: this.p.priorVar,
        muS: 0,
        pS: this.p.fastPriorVar,
        muF: 0,
        pF: this.p.foulPriorVar,
        muD: 0,
        pD: this.p.defPriorVar,
        lastYear: -1,
      };
      this.teams.set(key, s);
    }
    return s;
  }

  /**
   * Season carryover, applied per team on its first match of a new season: a team that
   * skips a season is aged once, and no rating changes before that team plays.
   */
  private ageIntoSeason(s: TeamState, year: number): void {
    if (s.lastYear === year) return;
    if (s.lastYear >= 0) {
      s.muL = this.p.seasonShrink * s.muL + (1 - this.p.seasonShrink) * 1.0;
      s.pL += this.p.seasonVar;
      s.muS = 0;
      s.pS = this.p.fastPriorVar;
      s.pF += this.p.foulQ * 20;
      s.pD += this.p.defQ * 20;
    }
    s.lastYear = year;
  }

  private view(keys: readonly string[], year: number): AllianceView {
    const states: TeamState[] = [];
    const mus: number[] = [];
    for (const k of keys) {
      const s = this.state(k);
      this.ageIntoSeason(s, year);
      states.push(s);
      mus.push(s.muL + s.muS);
    }
    const n = states.length;

    // Rank strongest first and hand out (1, w2, w3), renormalized to sum to 3 so an
    // average alliance still predicts the season scale.
    const base = [1, this.p.w2, this.p.w3];
    const order = mus.map((_, i) => i).sort((a, b) => (mus[b] ?? 0) - (mus[a] ?? 0) || a - b);
    let raw = 0;
    for (let rank = 0; rank < n; rank += 1) raw += base[Math.min(rank, base.length - 1)] ?? 1;
    const norm = raw > 0 ? 3 / raw : 1;

    const weights = new Array<number>(n).fill(1);
    for (let rank = 0; rank < n; rank += 1) {
      const idx = order[rank];
      if (idx === undefined) continue;
      weights[idx] = (base[Math.min(rank, base.length - 1)] ?? 1) * norm;
    }

    let creditWeights = weights;
    if (this.p.softCredit) {
      const rawCredit = new Array<number>(n).fill(1);
      for (let i = 0; i < n; i += 1) {
        const si = states[i];
        if (si === undefined) continue;
        let expected = 1;
        for (let j = 0; j < n; j += 1) {
          if (i === j) continue;
          const sj = states[j];
          if (sj === undefined) continue;
          const sd = Math.sqrt(Math.max(si.pL + si.pS + sj.pL + sj.pS, 1e-12));
          expected += normCdf(((mus[j] ?? 0) - (mus[i] ?? 0)) / sd);
        }
        rawCredit[i] = interpolateWeight(base, expected);
      }
      let creditSum = 0;
      for (const w of rawCredit) creditSum += w;
      const creditNorm = creditSum > 0 ? 3 / creditSum : 1;
      creditWeights = rawCredit.map((w) => w * creditNorm);
    }

    let mu = 0;
    let pv = 0;
    let muF = 0;
    let pF = 0;
    let muD = 0;
    let pD = 0;
    for (let i = 0; i < n; i += 1) {
      const s = states[i];
      const w = weights[i];
      if (s === undefined || w === undefined) continue;
      mu += w * (mus[i] ?? 0);
      pv += w * w * (s.pL + s.pS);
      muF += s.muF;
      pF += s.pF;
      muD += s.muD;
      pD += s.pD;
    }
    return { mu, pv, muF, pF, muD, pD, states, weights, creditWeights };
  }

  /**
   * Diagnostic: the forecast for one alliance, to check that the filter's variance is
   * honest. Call before update() for the same match.
   */
  forecast(keys: readonly string[], year: number): { mu: number; v: number; scale: number } {
    const a = this.view(keys, year);
    return { mu: a.mu, v: a.pv + this.obsVar(a.mu), scale: this.scale };
  }

  /**
   * Must be called before update() for the same match. It does apply season carryover
   * and create unseen teams, but those depend only on year and team list, never the result.
   */
  predict(
    redTeams: readonly string[],
    blueTeams: readonly string[],
    year: number,
    isElim: boolean,
  ): Prediction {
    const red = this.view(redTeams, year);
    const blue = this.view(blueTeams, year);
    const bias = this.bias[isElim ? 1 : 0] ?? 0;

    // Red's foul points are conceded by blue, and vice versa.
    const foulTerm = this.p.foulOn ? blue.muF - red.muF : 0;
    const foulVar = this.p.foulOn ? red.pF + blue.pF + 2 * this.p.foulObsSd ** 2 : 0;

    // Each output is its own offense minus the opponent's defense.
    const d = red.mu - blue.muD - (blue.mu - red.muD) + foulTerm + bias;
    const v =
      red.pv +
      blue.pD +
      blue.pv +
      red.pD +
      this.obsVar(red.mu) +
      this.obsVar(blue.mu) +
      foulVar;
    const tau = Math.exp(this.logTau);
    const z = d / (tau * Math.sqrt(Math.max(v, 1e-9)));
    const pRed = Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z)));
    return { pRed, d, v, marginPoints: (d * this.scale) / 3 };
  }

  /** Both alliances are scored against the state before the match, then corrected. */
  update(
    redTeams: readonly string[],
    blueTeams: readonly string[],
    year: number,
    redOut: number,
    blueOut: number,
    redFoul: number,
    blueFoul: number,
    outcome: number,
    isElim: boolean,
    pred: Prediction,
  ): void {
    // Online season scale.
    const obsMean = (redOut + blueOut) / 2;
    if (this.scaleCount === 0) this.scale = Math.max(obsMean, 1);
    this.scaleCount += 1;
    const lr = Math.max(this.p.scaleMinLr, 1 / (this.scaleCount + 1));
    this.scale += lr * (obsMean - this.scale);
    const sc = Math.max(this.scale, 1e-6);

    // Link temperature: online gradient step on log loss.
    const tau = Math.exp(this.logTau);
    const z = pred.d / (tau * Math.sqrt(Math.max(pred.v, 1e-9)));
    const p = pred.pRed;
    const dLdp = (p - outcome) / Math.max(p * (1 - p), 1e-6);
    const grad = dLdp * normPdf(z) * z;
    this.logTau = Math.min(
      Math.log(5),
      Math.max(Math.log(0.2), this.logTau + this.p.tauLr * grad),
    );

    // Red side offset, same gradient. dz/dbias = 1/(tau*sd).
    if (this.p.biasLr > 0) {
      const idx = isElim ? 1 : 0;
      const dz = 1 / (tau * Math.sqrt(Math.max(pred.v, 1e-9)));
      const gBias = dLdp * normPdf(z) * dz;
      this.bias[idx] = Math.min(3, Math.max(-3, (this.bias[idx] ?? 0) - this.p.biasLr * gBias));
    }

    // Ratings.
    const w = isElim ? this.p.elimWeight : 1.0;
    const red = this.view(redTeams, year);
    const blue = this.view(blueTeams, year);
    const corr: Array<{ s: TeamState; dL: number; dS: number; dPL: number; dPS: number }> = [];

    const defCorr: Array<{ s: TeamState; dD: number; dPD: number }> = [];
    const sides: Array<readonly [AllianceView, AllianceView, number]> = [
      [red, blue, redOut],
      [blue, red, blueOut],
    ];
    for (const [side, opp, out] of sides) {
      const u = (3 * out) / sc; // observed alliance output, normalized
      const sTot = side.pv + opp.pD + this.obsVar(side.mu) / Math.max(w, 1e-6);

      // Huber clip.
      const rawInnov = u - (side.mu - opp.muD);
      const zr = Math.abs(rawInnov) / Math.sqrt(Math.max(sTot, 1e-9));
      const innov = zr > this.p.huberK ? (rawInnov * this.p.huberK) / zr : rawInnov;

      // Opposing defenders see this observation with H = -1.
      for (const ds of opp.states) {
        const kD = ds.pD / sTot;
        defCorr.push({ s: ds, dD: -kD * innov, dPD: -kD * ds.pD });
      }

      for (let i = 0; i < side.states.length; i += 1) {
        const s = side.states[i];
        const wi = side.creditWeights[i];
        if (s === undefined || wi === undefined) continue;
        // The observation row is H_i = wi. Under softCredit wi differs from the weight
        // used for `side.mu`, on purpose.
        const kL = (wi * s.pL) / sTot;
        const kS = (wi * s.pS) / sTot;
        corr.push({
          s,
          dL: kL * innov,
          dS: kS * innov,
          dPL: -kL * wi * s.pL,
          dPS: -kS * wi * s.pS,
        });
      }
    }

    // Foul rates: red's foul points measure blue's fouling.
    const foulCorr: Array<{ s: TeamState; dF: number; dPF: number }> = [];
    if (this.p.foulOn) {
      const concede: Array<readonly [AllianceView, number]> = [
        [blue, redFoul],
        [red, blueFoul],
      ];
      for (const [conceder, awarded] of concede) {
        const uf = (3 * awarded) / sc;
        const innovF = uf - conceder.muF;
        const sF = conceder.pF + this.p.foulObsSd ** 2;
        for (const s of conceder.states) {
          const kF = s.pF / sF;
          foulCorr.push({ s, dF: kF * innovF, dPF: -kF * s.pF });
        }
      }
    }

    for (const c of corr) {
      c.s.muL += c.dL;
      c.s.muS += c.dS;
      c.s.pL = Math.max(1e-6, c.s.pL + c.dPL);
      c.s.pS = Math.max(1e-6, c.s.pS + c.dPS);
    }
    for (const c of foulCorr) {
      c.s.muF += c.dF;
      c.s.pF = Math.max(1e-6, c.s.pF + c.dPF);
    }
    for (const c of defCorr) {
      c.s.muD += c.dD;
      c.s.pD = Math.max(0, c.s.pD + c.dPD);
    }

    // Process noise, per match played.
    const touched = new Set<TeamState>([...red.states, ...blue.states]);
    for (const s of touched) {
      s.pL += this.p.qSlow;
      s.muS *= this.p.rhoFast;
      s.pS = this.p.rhoFast ** 2 * s.pS + this.p.qFast;
      s.pF += this.p.foulQ;
      s.pD += this.p.defQ;
    }
  }
}
