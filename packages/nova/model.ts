/**
 * Research model. With every new mechanism off it is SPR at its frozen
 * parameters (checked by `parity.ts`), so each mechanism's effect is measured
 * against the real incumbent and not against a re-implementation.
 *
 * Team state is x = [e, L, S]:
 *   L, S  slow talent and fast form of the team's total contribution, as in SPR
 *   e     the team's own offset in what its robot does alone (climbs, leaving
 *         the start line), which TBA reports per robot
 *
 * Three things are new.
 *
 * 1. SOLO EVIDENCE. Every other public model sees only the alliance score and
 *    has to guess how to split it three ways. TBA also says what each single
 *    robot did. Those actions rise with overall strength, so each one is a
 *    direct reading of ONE robot. How strongly they rise, how much teams differ
 *    and how noisy one match is are all measured from the season as it is
 *    played, so a new game needs no setup.
 *
 * 2. LINKED RATINGS. Inside an event the model keeps the covariance BETWEEN
 *    teams. If two partners scored well together and one later proves weak,
 *    the other is credited. OPR has this but no memory; filters like EPA and
 *    SPR have memory but not this.
 *
 * 3. PICKS. Alliance selection is a ranking made by people with scouting data
 *    no public model sees. The pick order corrects the model's own ordering.
 */

export interface NovaParams {
  obsSd: number;
  qSlow: number;
  rhoFast: number;
  qFast: number;
  priorVar: number;
  fastPriorVar: number;
  rookieMean: number;
  seasonVar: number;
  tau0: number;
  tauLr: number;
  scaleMinLr: number;
  w2: number;
  w3: number;
  softCredit: boolean;

  /** Reset the point scale to a running mean inside each season. Off reproduces SPR. */
  seasonScale: boolean;

  /** Use per-robot observations. Off reproduces SPR. */
  indOn: boolean;
  /** Score a robot's labelled actions by the mean rating of robots that did the same, not by game points. */
  learned: boolean;
  /** Multiplier on the measured noise variance of one robot's solo reading. */
  indTrust: number;
  /** Solo observations seen this season before they are used. */
  indWarmup: number;

  /** Keep covariance between teams inside an event. Off reproduces SPR. */
  joint: boolean;

  /** Trust in alliance selection as evidence. 0 ignores picks and reproduces SPR. */
  pickGain: number;
}

export const SPR_FROZEN: NovaParams = {
  obsSd: 1, qSlow: 0.00002, rhoFast: 0.9, qFast: 0.015, priorVar: 0.1, fastPriorVar: 0.25,
  rookieMean: 0.55, seasonVar: 0.03, tau0: 1, tauLr: 0.005, scaleMinLr: 0.01, w2: 0.7, w3: 0.5,
  softCredit: true,
  seasonScale: false, indOn: false, learned: false, indTrust: 1, indWarmup: 300,
  joint: false, pickGain: 0,
};

/** Covariance of every team at one event, 3 states per team, row-major and symmetric. */
class EventCov {
  n = 0;
  cap = 16;
  P = new Float64Array(16 * 3 * 16 * 3);
  readonly teams: TeamState[] = [];

  add(s: TeamState, block: readonly number[]): number {
    if (this.n === this.cap) {
      const oldD = this.cap * 3;
      this.cap *= 2;
      const D = this.cap * 3;
      const next = new Float64Array(D * D);
      for (let r = 0; r < oldD; r += 1) next.set(this.P.subarray(r * oldD, r * oldD + oldD), r * D);
      this.P = next;
    }
    const i = this.n;
    this.n += 1;
    this.teams.push(s);
    const D = this.cap * 3;
    for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) this.P[(i * 3 + a) * D + i * 3 + b] = block[a * 3 + b]!;
    return i;
  }
}

interface TeamState {
  x: [number, number, number];
  ev: EventCov;
  idx: number;
  evKey: string;
  eInit: boolean;
  /** This season's running mean and count of the team's solo reading. */
  aMean: number;
  aN: number;
  lastYear: number;
}

const SQRT2PI = Math.sqrt(2 * Math.PI);
const normPdf = (z: number): number => Math.exp(-0.5 * z * z) / SQRT2PI;
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
const normCdf = (z: number): number => (z === 0 ? 0.5 : 0.5 * (1 + erf(z / Math.SQRT2)));

function interpolateWeight(base: readonly number[], rank: number): number {
  const last = base.length - 1;
  const r = Math.min(last + 1, Math.max(1, rank));
  const lo = Math.min(last, Math.floor(r - 1));
  const hi = Math.min(last, lo + 1);
  const t = r - 1 - lo;
  return (base[lo] ?? 1) + t * ((base[hi] ?? 1) - (base[lo] ?? 1));
}

/** One alliance as the model saw it before the match, in rating units. Points = value * sc / 3. */
export interface SideTrace {
  mu: number;
  ratings: number[];
  weights: number[];
  /** What each robot was expected to score alone, or null while the season is too young to say. */
  solo: number[] | null;
}

export interface Prediction {
  pRed: number;
  d: number;
  v: number;
  /** Point scale before this match was seen. */
  sc: number;
  red: SideTrace;
  blue: SideTrace;
}

export interface MatchInput {
  redTeams: readonly string[];
  blueTeams: readonly string[];
  year: number;
  isElim: boolean;
  eventKey: string;
}

interface View {
  mu: number;
  states: TeamState[];
  weights: number[];
  credit: number[];
}

/** One term of a linear observation: coefficient `c` on state `a` of team `s`. */
type Term = [TeamState, number, number];

export class NovaModel {
  readonly p: NovaParams;
  private readonly teams = new Map<string, TeamState>();
  private events = new Map<string, EventCov>();
  private logTau: number;
  private scale = 0;
  private scaleCount = 0;
  private scaleYear = -1;
  private year = -1;
  /** Season statistics of the solo reading `a` and the rating `T` of the robot that produced it. */
  private n = 0;
  private sA = 0; private sAA = 0; private sT = 0; private sTT = 0; private sTA = 0;
  private noiseSum = 0; private noiseN = 0;
  private readonly catTable = new Map<string, { sum: number; n: number }>();

  constructor(params: NovaParams) {
    this.p = params;
    this.logTau = Math.log(params.tau0);
  }

  rating(key: string): number | undefined {
    const s = this.teams.get(key);
    return s === undefined ? undefined : s.x[1] + s.x[2];
  }

  // --- covariance access -------------------------------------------------

  private pg(s: TeamState, a: number, b: number): number {
    const D = s.ev.cap * 3;
    return s.ev.P[(s.idx * 3 + a) * D + s.idx * 3 + b]!;
  }

  private addDiag(s: TeamState, a: number, v: number): void {
    const D = s.ev.cap * 3;
    s.ev.P[(s.idx * 3 + a) * D + s.idx * 3 + a]! += v;
  }

  /** Multiply state `a` of team `s` by `f`: its row and column scale by f, its variance by f^2. */
  private scaleState(s: TeamState, a: number, f: number): void {
    const ev = s.ev;
    const D = ev.cap * 3;
    const r = s.idx * 3 + a;
    const lim = ev.n * 3;
    for (let j = 0; j < lim; j += 1) {
      ev.P[r * D + j]! *= f;
      ev.P[j * D + r]! *= f;
    }
  }

  /** Forget everything about state `a` of team `s` and give it variance `v`. */
  private resetState(s: TeamState, a: number, v: number): void {
    this.scaleState(s, a, 0);
    this.addDiag(s, a, v);
  }

  /** Variance of a team's total, L + S. */
  private tv(s: TeamState): number {
    return this.pg(s, 1, 1) + this.pg(s, 2, 2) + 2 * this.pg(s, 1, 2);
  }

  /** Variance of a linear combination of team states. Cross-team terms exist only inside one event. */
  private quad(terms: readonly Term[]): number {
    let v = 0;
    for (const [si, ai, ci] of terms) {
      const D = si.ev.cap * 3;
      const row = (si.idx * 3 + ai) * D;
      for (const [sj, aj, cj] of terms) {
        if (sj.ev !== si.ev) continue;
        if (sj !== si && !this.p.joint) continue;
        v += ci * cj * si.ev.P[row + sj.idx * 3 + aj]!;
      }
    }
    return v;
  }

  /**
   * Fold one scalar observation. `credit` is the row used for the gain; the
   * innovation variance `sTot` was formed with the prediction's own row, which
   * is what keeps this identical to SPR when soft credit makes the two differ.
   */
  private observe(credit: readonly Term[], innov: number, sTot: number): void {
    if (!this.p.joint) {
      // Each team alone: its 3x3 block against its own terms.
      const byTeam = new Map<TeamState, number[]>();
      for (const [s, a, c] of credit) {
        let h = byTeam.get(s);
        if (h === undefined) { h = [0, 0, 0]; byTeam.set(s, h); }
        h[a]! += c;
      }
      for (const [s, h] of byTeam) {
        const D = s.ev.cap * 3;
        const o = s.idx * 3;
        const P = s.ev.P;
        const g = [0, 0, 0];
        for (let a = 0; a < 3; a += 1) g[a] = P[(o + a) * D + o]! * h[0]! + P[(o + a) * D + o + 1]! * h[1]! + P[(o + a) * D + o + 2]! * h[2]!;
        for (let a = 0; a < 3; a += 1) {
          s.x[a as 0 | 1 | 2] += (g[a]! / sTot) * innov;
          for (let b = 0; b < 3; b += 1) P[(o + a) * D + o + b]! -= (g[a]! * g[b]!) / sTot;
        }
        this.tidy(s);
      }
      return;
    }
    const ev = credit[0]![0].ev;
    const D = ev.cap * 3;
    const lim = ev.n * 3;
    const P = ev.P;
    const g = new Float64Array(lim);
    for (const [s, a, c] of credit) {
      if (s.ev !== ev) continue;
      const col = s.idx * 3 + a;
      for (let r = 0; r < lim; r += 1) g[r]! += P[r * D + col]! * c;
    }
    const k = innov / sTot;
    for (let i = 0; i < ev.n; i += 1) {
      const t = ev.teams[i]!;
      t.x[0] += g[i * 3]! * k;
      t.x[1] += g[i * 3 + 1]! * k;
      t.x[2] += g[i * 3 + 2]! * k;
    }
    for (let r = 0; r < lim; r += 1) {
      const gr = g[r]! / sTot;
      if (gr === 0) continue;
      const row = r * D;
      for (let c = 0; c < lim; c += 1) P[row + c]! -= gr * g[c]!;
    }
    for (const [s] of credit) this.tidy(s);
  }

  private tidy(s: TeamState): void {
    const D = s.ev.cap * 3;
    const o = s.idx * 3;
    const P = s.ev.P;
    // SPR tracks no L-S covariance inside a team and its parameters were chosen
    // that way. Keeping it was measured on 2016-2022 and did not help.
    P[(o + 1) * D + o + 2] = 0;
    P[(o + 2) * D + o + 1] = 0;
    if (P[o * D + o]! < 0) P[o * D + o] = 0;
    if (P[(o + 1) * D + o + 1]! < 1e-6) P[(o + 1) * D + o + 1] = 1e-6;
    if (P[(o + 2) * D + o + 2]! < 1e-6) P[(o + 2) * D + o + 2] = 1e-6;
  }

  // --- team lifecycle ----------------------------------------------------

  private eventOf(key: string): EventCov {
    let ev = this.events.get(key);
    if (ev === undefined) { ev = new EventCov(); this.events.set(key, ev); }
    return ev;
  }

  private state(key: string, m: MatchInput): TeamState {
    let s = this.teams.get(key);
    if (s === undefined) {
      const ev = this.eventOf(m.eventKey);
      s = { x: [0, this.p.rookieMean, 0], ev, idx: 0, evKey: m.eventKey, eInit: false, aMean: 0, aN: 0, lastYear: -1 };
      s.idx = ev.add(s, [0, 0, 0, 0, this.p.priorVar, 0, 0, 0, this.p.fastPriorVar]);
      this.teams.set(key, s);
    } else if (s.evKey !== m.eventKey) {
      // A team carries only its own 3x3 block to its next event. Links to
      // teams it left behind are dropped.
      const block: number[] = [];
      for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) block.push(this.pg(s, a, b));
      const ev = this.eventOf(m.eventKey);
      s.ev = ev;
      s.evKey = m.eventKey;
      s.idx = ev.add(s, block);
    }
    // Season carryover, applied lazily on a team's first match of a season, exactly as SPR does.
    if (s.lastYear !== m.year) {
      if (s.lastYear >= 0) {
        this.addDiag(s, 1, this.p.seasonVar);
        s.x[2] = 0;
        this.resetState(s, 2, this.p.fastPriorVar);
      }
      s.x[0] = 0;
      this.resetState(s, 0, 0);
      s.eInit = false;
      s.aMean = 0;
      s.aN = 0;
      s.lastYear = m.year;
    }
    return s;
  }

  private enterSeason(year: number): void {
    if (this.year === year) return;
    this.year = year;
    this.n = 0;
    this.sA = 0; this.sAA = 0; this.sT = 0; this.sTT = 0; this.sTA = 0;
    this.noiseSum = 0; this.noiseN = 0;
    this.catTable.clear();
    // Old events can be dropped once no team still points at them.
    const live = new Set<EventCov>();
    for (const s of this.teams.values()) live.add(s.ev);
    for (const [k, ev] of this.events) if (!live.has(ev)) this.events.delete(k);
  }

  private view(keys: readonly string[], m: MatchInput): View {
    const states = keys.map((k) => this.state(k, m));
    const mus = states.map((s) => s.x[1] + s.x[2]);
    const n = states.length;
    // Anti-additivity: weights (1, w2, w3) by rank inside the alliance, summing to 3.
    const base = [1, this.p.w2, this.p.w3];
    const order = mus.map((_, i) => i).sort((a, b) => mus[b]! - mus[a]! || a - b);
    let raw = 0;
    for (let rank = 0; rank < n; rank += 1) raw += base[Math.min(rank, 2)]!;
    const norm = raw > 0 ? 3 / raw : 1;
    const weights = new Array<number>(n).fill(1);
    for (let rank = 0; rank < n; rank += 1) weights[order[rank]!] = base[Math.min(rank, 2)]! * norm;

    let credit = weights;
    if (this.p.softCredit) {
      const rawC = new Array<number>(n).fill(1);
      for (let i = 0; i < n; i += 1) {
        let expected = 1;
        for (let j = 0; j < n; j += 1) {
          if (i === j) continue;
          const sd = Math.sqrt(Math.max(this.tv(states[i]!) + this.tv(states[j]!), 1e-12));
          expected += normCdf((mus[j]! - mus[i]!) / sd);
        }
        rawC[i] = interpolateWeight(base, expected);
      }
      let sum = 0;
      for (const w of rawC) sum += w;
      const cn = sum > 0 ? 3 / sum : 1;
      credit = rawC.map((w) => w * cn);
    }
    let mu = 0;
    for (let i = 0; i < n; i += 1) mu += weights[i]! * mus[i]!;
    return { mu, states, weights, credit };
  }

  private totalTerms(v: View, w: readonly number[], sign = 1): Term[] {
    const t: Term[] = [];
    v.states.forEach((s, i) => { t.push([s, 1, sign * w[i]!], [s, 2, sign * w[i]!]); });
    return t;
  }

  predict(m: MatchInput): Prediction {
    this.enterSeason(m.year);
    const red = this.view(m.redTeams, m);
    const blue = this.view(m.blueTeams, m);
    const d = red.mu - blue.mu;
    const v = this.quad([...this.totalTerms(red, red.weights), ...this.totalTerms(blue, blue.weights, -1)]) + 2 * this.p.obsSd ** 2;
    const z = d / (Math.exp(this.logTau) * Math.sqrt(Math.max(v, 1e-9)));
    const st = this.soloStats();
    const trace = (side: View): SideTrace => ({
      mu: side.mu,
      ratings: side.states.map((s) => s.x[1] + s.x[2]),
      weights: side.weights,
      solo: st.ready ? side.states.map((s) => st.phi + st.slope * (s.x[1] + s.x[2] - st.mT) + s.x[0]) : null,
    });
    return { pRed: Math.min(1 - 1e-6, Math.max(1e-6, normCdf(z))), d, v, sc: Math.max(this.scale, 1e-6), red: trace(red), blue: trace(blue) };
  }

  /** What this season's solo readings look like so far. */
  private soloStats(): { phi: number; mT: number; slope: number; noiseA: number; spreadE: number; ready: boolean } {
    const n0 = this.n;
    const phi = n0 > 0 ? this.sA / n0 : 0;
    const mT = n0 > 0 ? this.sT / n0 : 1;
    const varT = n0 > 0 ? Math.max(this.sTT / n0 - mT * mT, 1e-9) : 1;
    const slope = n0 > 0 ? Math.max(0, (this.sTA / n0 - mT * phi) / varT) : 0;
    const noiseA = this.noiseN > 0 ? this.noiseSum / this.noiseN : 0;
    const residVar = n0 > 0 ? this.sAA / n0 - phi * phi - slope * slope * varT : 0;
    const spreadE = Math.max(residVar - noiseA, 0.05 * noiseA);
    const ready = this.p.indOn && n0 >= this.p.indWarmup && this.noiseN > 50 && noiseA > 1e-9;
    return { phi, mT, slope, noiseA, spreadE, ready };
  }

  update(
    m: MatchInput,
    redOut: number,
    blueOut: number,
    redInd: readonly number[] | null,
    blueInd: readonly number[] | null,
    redCat: readonly string[] | null,
    blueCat: readonly string[] | null,
    outcome: number,
    pred: Prediction,
  ): void {
    // --- point scale: mean alliance output ---
    const obsMean = (redOut + blueOut) / 2;
    if (this.p.seasonScale && this.scaleYear !== m.year) {
      this.scaleYear = m.year;
      this.scaleCount = 0;
    }
    if (this.scaleCount === 0) this.scale = Math.max(obsMean, 1);
    this.scaleCount += 1;
    const lr = this.p.seasonScale ? 1 / (this.scaleCount + 1) : Math.max(this.p.scaleMinLr, 1 / (this.scaleCount + 1));
    this.scale += lr * (obsMean - this.scale);
    const sc = Math.max(this.scale, 1e-6);

    // --- link temperature, online gradient step on log loss ---
    const z = pred.d / (Math.exp(this.logTau) * Math.sqrt(Math.max(pred.v, 1e-9)));
    const dLdp = (pred.pRed - outcome) / Math.max(pred.pRed * (1 - pred.pRed), 1e-6);
    this.logTau = Math.min(Math.log(5), Math.max(Math.log(0.2), this.logTau + this.p.tauLr * dLdp * normPdf(z) * z));

    const red = this.view(m.redTeams, m);
    const blue = this.view(m.blueTeams, m);
    const R = this.p.obsSd ** 2;

    const { phi, mT, slope, noiseA, spreadE, ready: indReady } = this.soloStats();
    const learned = this.p.learned;
    const score = (c: string): number => {
      const e = this.catTable.get(c);
      return e === undefined ? mT : (e.sum + 10 * mT) / (e.n + 10);
    };

    // Both alliances are read against the pre-match state, then folded.
    const seen: Array<[TeamState, number, number, string]> = [];
    const plans: Array<{ side: View; u: number; a: number[] | null }> = [];
    for (const [side, out, ind, cat] of [[red, redOut, redInd, redCat], [blue, blueOut, blueInd, blueCat]] as const) {
      const k = side.states.length;
      const a = learned
        ? (cat !== null && cat.length === k ? cat.map(score) : null)
        : (ind !== null && ind.length === k ? ind.map((v) => (3 * v) / sc) : null);
      if (a !== null) side.states.forEach((s, i) => seen.push([s, a[i]!, s.x[1] + s.x[2], cat?.[i] ?? ""]));
      plans.push({ side, u: (3 * out) / sc, a: indReady ? a : null });
    }
    const whole = plans.map(({ side, u }) => ({ innov: u - side.mu, sTot: this.quad(this.totalTerms(side, side.weights)) + R }));

    plans.forEach(({ side, u, a }, pi) => {
      if (a === null) {
        this.observe(this.totalTerms(side, side.credit), whole[pi]!.innov, whole[pi]!.sTot);
        return;
      }
      const rA = this.p.indTrust * noiseA;
      // 1. What each robot was seen to do alone. Expected reading is
      //    phi + slope * (rating - mean rating) + the team's own offset e.
      for (let i = 0; i < a.length; i += 1) {
        const s = side.states[i]!;
        if (!s.eInit) {
          this.resetState(s, 0, spreadE);
          s.eInit = true;
        }
        const h: Term[] = [[s, 0, 1], [s, 1, slope], [s, 2, slope]];
        this.observe(h, a[i]! - (phi + slope * (s.x[1] + s.x[2] - mT) + s.x[0]), this.quad(h) + rA);
      }
      if (learned) {
        // A learned score is a reading of strength, not a slice of the score,
        // so the alliance total is then folded whole.
        let mu = 0;
        side.states.forEach((s, i) => { mu += side.weights[i]! * (s.x[1] + s.x[2]); });
        this.observe(this.totalTerms(side, side.credit), u - mu, this.quad(this.totalTerms(side, side.weights)) + R);
        return;
      }
      // 2. What is left of the alliance score once the solo points are taken
      //    out: the shared part, split by credit.
      let rem = u;
      let mean = 0;
      const h: Term[] = [];
      const hc: Term[] = [];
      for (let i = 0; i < a.length; i += 1) {
        const s = side.states[i]!;
        const t = s.x[1] + s.x[2];
        rem -= a[i]!;
        mean += side.weights[i]! * t - (phi + slope * (t - mT) + s.x[0]);
        const w = side.weights[i]! - slope;
        const c = side.credit[i]! - slope;
        h.push([s, 0, -1], [s, 1, w], [s, 2, w]);
        hc.push([s, 0, -1], [s, 1, c], [s, 2, c]);
      }
      this.observe(hc, rem - mean, Math.max(this.quad(h), 0) + Math.max(R - 3 * rA, 0.25 * R));
    });

    // --- season statistics, updated after use so they never see this match early ---
    for (const [st, av, t, c] of seen) {
      if (learned) {
        let e = this.catTable.get(c);
        if (e === undefined) { e = { sum: 0, n: 0 }; this.catTable.set(c, e); }
        e.sum += t;
        e.n += 1;
      }
      this.n += 1;
      this.sA += av; this.sAA += av * av; this.sT += t; this.sTT += t * t; this.sTA += t * av;
      if (st.aN > 0) {
        // (reading - running mean)^2 has expectation noise * (1 + 1/n).
        this.noiseSum += ((av - st.aMean) ** 2 * st.aN) / (st.aN + 1);
        this.noiseN += 1;
      }
      st.aN += 1;
      st.aMean += (av - st.aMean) / st.aN;
    }

    // --- time evolution, per match played ---
    for (const s of new Set<TeamState>([...red.states, ...blue.states])) {
      this.addDiag(s, 1, this.p.qSlow);
      s.x[2] *= this.p.rhoFast;
      this.scaleState(s, 2, this.p.rhoFast);
      this.addDiag(s, 2, this.p.qFast);
    }
  }

  /**
   * Alliance selection as evidence. Within each round of picks, every picked
   * team is pulled toward the rating the model itself holds at that pick's
   * place in the order. Captains are seeded, not picked, so they are left alone.
   */
  applyPicks(alliances: readonly (readonly string[])[], m: MatchInput): void {
    if (this.p.pickGain <= 0) return;
    const first: string[] = [];
    const second: string[] = [];
    for (const a of alliances) if (a[1] !== undefined) first.push(a[1]);
    for (let i = alliances.length - 1; i >= 0; i -= 1) {
      const t = alliances[i]![2];
      if (t !== undefined) second.push(t);
    }
    for (const group of [first, second]) {
      if (group.length < 4) continue;
      const states = group.map((k) => this.state(k, m));
      const sorted = states.map((s) => s.x[1] + s.x[2]).sort((a, b) => b - a);
      states.forEach((s, i) => {
        const v = this.tv(s);
        s.x[1] += ((this.p.pickGain * v) / (v + this.p.priorVar)) * (sorted[i]! - (s.x[1] + s.x[2]));
      });
    }
  }
}
