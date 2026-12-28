/**
 * Judges ± candidates on real matches. Nobody can see one robot's swing
 * directly, so each candidate is scored on what can be checked later:
 *
 *   next   A team's ± before an event, taken relative to what is normal for
 *          its rating, against how far that team's alliances then missed at
 *          the event, relative to normal. A real trait shows up again.
 *   solo   The same, against the swing of the robot's own published points at
 *          the event. This one has no partners in it at all.
 *   band   How well the three ±s together say which matches will be wild.
 *   cover  Share of alliance scores inside one band. 68% is the honest value.
 *
 * Usage: npx tsx packages/nova/sigmaStudy.ts design|test [arms.json]
 */
import { readFileSync } from "node:fs";
import { SigmaScoreAccumulator } from "../harness/sigmaScore.js";
import { acrossSigmaBoundary, seasonOwnPopulation } from "../harness/sigmaCarry.js";
import { DESIGN, HOLDOUT } from "./run.js";
import { EvenSigma, OwnSigma, type SigmaEstimator, type SigmaObservation, type SigmaOptions } from "./sigma.js";
import { pearson, spearman } from "./sigmaSim.js";
import { trace, type AllianceRecord } from "./sigmaTrace.js";

/** The ± the site publishes today, fed the same predictions. */
class LiveSigma implements SigmaEstimator {
  private acc = new SigmaScoreAccumulator();
  private carriedIn = { sumSquares: 0, talentSquares: 0, count: 0 };
  sigma(team: string, rating: number): number {
    this.acc.observeTalent(team, rating);
    return this.acc.sigmaFor(team);
  }
  band(o: SigmaObservation): number {
    let v = 0;
    o.teams.forEach((t, i) => { v += this.sigma(t, o.ratings[i]!) ** 2; });
    return Math.sqrt(o.teams.length * v);
  }
  fold(o: SigmaObservation): void {
    o.teams.forEach((t, i) => this.acc.observeTalent(t, o.ratings[i]!));
    this.acc.foldAlliance(o.teams, o.actual, o.predicted);
  }
  newSeason(): void {
    const population = seasonOwnPopulation(this.acc.population(), this.carriedIn);
    this.acc = SigmaScoreAccumulator.fromBeliefs(acrossSigmaBoundary(this.acc.beliefsByTeam()), population);
    this.carriedIn = population;
  }
}

/**
 * The live ± with one change: where a robot's own points are published, their
 * miss is measured on that robot alone, and only the rest of the alliance's
 * miss is split three ways. `soloCarry` keeps last season's own points belief.
 */
class LiveSoloSigma implements SigmaEstimator {
  private shared = new SigmaScoreAccumulator();
  private own = new SigmaScoreAccumulator();
  private sharedIn = { sumSquares: 0, talentSquares: 0, count: 0 };
  private ownIn = { sumSquares: 0, talentSquares: 0, count: 0 };
  private ownSeen = false;
  constructor(private readonly soloCarry: boolean) {}
  private parts(team: string, rating: number): [number, number] {
    this.shared.observeTalent(team, rating);
    this.own.observeTalent(team, rating);
    return [this.shared.sigmaFor(team), this.ownSeen ? this.own.sigmaFor(team) : 0];
  }
  sigma(team: string, rating: number): number {
    const [a, b] = this.parts(team, rating);
    return Math.sqrt(a * a + b * b);
  }
  band(o: SigmaObservation): number {
    let v = 0;
    o.teams.forEach((t, i) => {
      const [a, b] = this.parts(t, o.ratings[i]!);
      // Only the shared part was cut in three, so only it is multiplied back.
      v += o.teams.length * a * a + b * b;
    });
    return Math.sqrt(v);
  }
  fold(o: SigmaObservation): void {
    o.teams.forEach((t, i) => { this.shared.observeTalent(t, o.ratings[i]!); this.own.observeTalent(t, o.ratings[i]!); });
    let miss = o.actual - o.predicted;
    if (o.solo !== null && o.soloExpected !== null) {
      this.ownSeen = true;
      for (let i = 0; i < o.teams.length; i += 1) {
        const d = o.solo[i]! - o.soloExpected[i]!;
        miss -= d;
        this.own.fold(o.teams[i]!, d);
      }
    }
    for (const t of o.teams) this.shared.fold(t, miss / o.teams.length);
  }
  newSeason(): void {
    const population = seasonOwnPopulation(this.shared.population(), this.sharedIn);
    this.shared = SigmaScoreAccumulator.fromBeliefs(acrossSigmaBoundary(this.shared.beliefsByTeam()), population);
    this.sharedIn = population;
    if (this.soloCarry) {
      const p = seasonOwnPopulation(this.own.population(), this.ownIn);
      this.own = SigmaScoreAccumulator.fromBeliefs(acrossSigmaBoundary(this.own.beliefsByTeam()), p);
      this.ownIn = p;
    } else {
      this.own = new SigmaScoreAccumulator();
      this.ownIn = { sumSquares: 0, talentSquares: 0, count: 0 };
    }
    this.ownSeen = false;
  }
}

interface Scores { next: number; solo: number; band: number; cover: number; strength: number; n: number }

/** Mean of `y` inside 20 equal sized bins of `x`, returned as a lookup on x. */
function binned(x: readonly number[], y: readonly number[]): (v: number) => number {
  const idx = x.map((_, i) => i).sort((a, b) => x[a]! - x[b]!);
  const edges: number[] = [], means: number[] = [];
  const size = Math.ceil(idx.length / 20);
  for (let s = 0; s < idx.length; s += size) {
    const part = idx.slice(s, s + size);
    edges.push(x[part[part.length - 1]!]!);
    means.push(part.reduce((a, i) => a + y[i]!, 0) / part.length);
  }
  return (v) => { let k = 0; while (k < edges.length - 1 && v > edges[k]!) k += 1; return Math.max(means[k]!, 1e-9); };
}

/** What is left of log(y) after a straight line on log(x). */
function detrend(x: readonly number[], y: readonly number[]): number[] {
  const lx = x.map((v) => Math.log(Math.max(v, 1))), ly = y.map((v) => Math.log(Math.max(v, 1e-6)));
  const n = lx.length;
  const mx = lx.reduce((a, b) => a + b, 0) / n, my = ly.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i += 1) { sxy += (lx[i]! - mx) * (ly[i]! - my); sxx += (lx[i]! - mx) ** 2; }
  const b = sxy / sxx;
  return ly.map((v, i) => v - my - b * (lx[i]! - mx));
}

export function evaluate(make: () => SigmaEstimator, records: readonly AllianceRecord[], years: readonly number[]): Scores {
  const est = make();
  const want = new Set(years);
  let year = -1;
  const perYear = new Map<number, Scores>();
  // Per year working sets.
  let expected: (p: number) => number = () => 1;
  let visits = new Map<string, { sigma: number; rating: number; sum: number; n: number; soloSum: number; soloN: number }>();
  let playedThisYear = new Map<string, number>();
  let bandSq: number[] = [], missSq: number[] = [], pred: number[] = [];

  const close = (): void => {
    if (!want.has(year) || bandSq.length === 0) return;
    const rows = [...visits.values()].filter((v) => v.n >= 6);
    const rel = detrend(rows.map((r) => r.rating), rows.map((r) => r.sigma));
    const soloRows = rows.map((r, i) => ({ r, rel: rel[i]! })).filter((x) => x.r.soloN >= 6);
    const bandNorm = binned(pred, bandSq);
    let inside = 0;
    for (let i = 0; i < bandSq.length; i += 1) if (missSq[i]! <= bandSq[i]!) inside += 1;
    perYear.set(year, {
      next: spearman(rel, rows.map((r) => r.sum / r.n)),
      solo: soloRows.length > 200 ? spearman(soloRows.map((x) => x.rel), detrend(soloRows.map((x) => x.r.rating), soloRows.map((x) => Math.sqrt(x.r.soloSum / x.r.soloN) + 0.5))) : NaN,
      band: spearman(bandSq.map((b, i) => b / bandNorm(pred[i]!)), missSq.map((m, i) => m / expected(pred[i]!))),
      cover: inside / bandSq.length,
      strength: pearson(rows.map((r) => Math.log(Math.max(r.rating, 1))), rows.map((r) => Math.log(r.sigma))) ** 2,
      n: rows.length,
    });
  };

  let i = 0;
  while (i < records.length) {
    const y = records[i]!.year;
    let j = i;
    while (j < records.length && records[j]!.year === y) j += 1;
    const season = records.slice(i, j);
    close();
    if (year !== -1) est.newSeason();
    year = y;
    visits = new Map(); playedThisYear = new Map(); bandSq = []; missSq = []; pred = [];
    const quals = season.filter((r) => r.qual);
    expected = binned(quals.map((r) => r.predicted), quals.map((r) => (r.actual - r.predicted) ** 2));
    for (const r of season) {
      if (want.has(y) && r.qual) {
        const miss2 = (r.actual - r.predicted) ** 2;
        const b = est.band(r);
        bandSq.push(b * b); missSq.push(miss2); pred.push(r.predicted);
        r.teams.forEach((t, k) => {
          const key = `${t}|${r.event}`;
          let v = visits.get(key);
          if (v === undefined) {
            // Only a team with a season behind it has a belief worth testing.
            if ((playedThisYear.get(t) ?? 0) < 8) return;
            v = { sigma: est.sigma(t, r.ratings[k]!), rating: r.ratings[k]!, sum: 0, n: 0, soloSum: 0, soloN: 0 };
            visits.set(key, v);
          }
          v.sum += miss2 / expected(r.predicted); v.n += 1;
          if (r.solo !== null && r.soloExpected !== null) { v.soloSum += (r.solo[k]! - r.soloExpected[k]!) ** 2; v.soloN += 1; }
        });
      }
      est.fold(r);
      for (const t of r.teams) playedThisYear.set(t, (playedThisYear.get(t) ?? 0) + 1);
    }
    i = j;
  }
  close();
  const out: Scores = { next: 0, solo: 0, band: 0, cover: 0, strength: 0, n: 0 };
  let soloYears = 0;
  for (const s of perYear.values()) {
    out.next += s.next; out.band += s.band; out.cover += s.cover; out.strength += s.strength; out.n += s.n;
    if (!Number.isNaN(s.solo)) { out.solo += s.solo; soloYears += 1; }
  }
  const k = perYear.size;
  return { next: out.next / k, solo: out.solo / Math.max(soloYears, 1), band: out.band / k, cover: out.cover / k, strength: out.strength / k, n: out.n };
}

export type ArmSpec = { kind: "live" } | { kind: "liveSolo"; soloCarry: boolean } | ({ kind: "even" | "own" } & SigmaOptions);
export function build(spec: ArmSpec): () => SigmaEstimator {
  if (spec.kind === "live") return () => new LiveSigma();
  if (spec.kind === "liveSolo") return () => new LiveSoloSigma(spec.soloCarry);
  return spec.kind === "even" ? () => new EvenSigma(spec) : () => new OwnSigma(spec);
}

if (process.argv[1]?.endsWith("sigmaStudy.ts")) {
  const years = process.argv[2] === "test" ? HOLDOUT : DESIGN;
  const base: SigmaOptions = { halfLife: 30, priorObs: 8, soloPriorObs: 8, carry: 0, solo: false };
  const arms: Array<[string, ArmSpec]> = process.argv[3] !== undefined
    ? (JSON.parse(readFileSync(process.argv[3], "utf8")) as Array<[string, ArmSpec]>)
    : [
        ["live today", { kind: "live" }],
        ["even split", { kind: "even", ...base }],
        ["own share", { kind: "own", ...base }],
        ["even split + solo", { kind: "even", ...base, solo: true }],
        ["own share + solo", { kind: "own", ...base, solo: true }],
      ];
  const records = trace();
  console.log(`${years[0]}-${years[years.length - 1]}  ${"".padEnd(26)} next   solo   band   cover  strength`);
  for (const [label, spec] of arms) {
    const s = evaluate(build(spec), records, years);
    console.log(`${label.padEnd(36)} ${s.next.toFixed(3)}  ${s.solo.toFixed(3)}  ${s.band.toFixed(3)}  ${(s.cover * 100).toFixed(1)}%  ${s.strength.toFixed(2)}`);
  }
}
