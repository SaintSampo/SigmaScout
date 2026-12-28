/**
 * A made up season where every robot's true steadiness is known, to see which
 * way of sharing an alliance's miss finds it. Run: npx tsx packages/nova/sigmaSim.ts
 */
import { EvenSigma, OwnSigma, type SigmaEstimator, type SigmaObservation, type SigmaOptions } from "./sigma.js";

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r: () => number): number => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

export function spearman(a: readonly number[], b: readonly number[]): number {
  const rank = (x: readonly number[]): number[] => {
    const idx = x.map((_, i) => i).sort((i, j) => x[i]! - x[j]!);
    const out = new Array<number>(x.length);
    idx.forEach((i, k) => { out[i] = k; });
    return out;
  };
  return pearson(rank(a), rank(b));
}
export function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i += 1) { ma += a[i]!; mb += b[i]!; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i += 1) { sab += (a[i]! - ma) * (b[i]! - mb); saa += (a[i]! - ma) ** 2; sbb += (b[i]! - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb);
}

const TEAMS = 1200, EVENTS_EACH = 3, PER_EVENT = 40, MATCHES_EACH = 12;
const RANK = [1, 0.7, 0.5].map((w) => (w * 3) / 2.2);

function simulate(seed: number, sharedNoise: number, soloShare: number, make: () => SigmaEstimator): { rel: number; leak: number } {
  const r = rng(seed);
  const rating = Array.from({ length: TEAMS }, () => 8 + 14 * Math.exp(0.6 * gauss(r)));
  const rel = Array.from({ length: TEAMS }, () => Math.exp(0.35 * gauss(r)));
  const sd = rating.map((t, i) => 0.35 * t * rel[i]!);
  const est = make();
  const partnerSd = new Array<number>(TEAMS).fill(0);
  const played = new Array<number>(TEAMS).fill(0);
  for (let round = 0; round < EVENTS_EACH; round += 1) {
    const order = rating.map((_, i) => i).sort(() => r() - 0.5);
    for (let e = 0; e < TEAMS / PER_EVENT; e += 1) {
      const field = order.slice(e * PER_EVENT, (e + 1) * PER_EVENT);
      for (let k = 0; k < MATCHES_EACH; k += 1) {
        const lineup = [...field].sort(() => r() - 0.5);
        for (let a = 0; a + 3 <= lineup.length; a += 3) {
          const ids = lineup.slice(a, a + 3);
          const byRating = [...ids].sort((x, y) => rating[y]! - rating[x]!);
          const weights = ids.map((id) => RANK[byRating.indexOf(id)]!);
          let actual = sharedNoise * gauss(r);
          let predicted = 0;
          const solo: number[] = [], soloExpected: number[] = [];
          ids.forEach((id, i) => {
            const own = sd[id]! * gauss(r);
            // Part of each robot's swing shows up in points that carry its name.
            const s = soloShare > 0 ? Math.sqrt(soloShare) * own / weights[i]! + 0.3 * sd[id]! * gauss(r) : 0;
            const shared = Math.sqrt(1 - soloShare) * own;
            actual += weights[i]! * (rating[id]! + shared) + s;
            predicted += weights[i]! * rating[id]!;
            solo.push(s); soloExpected.push(0);
            for (const other of ids) if (other !== id) { partnerSd[id]! += sd[other]!; played[id]! += 0.5; }
          });
          const o: SigmaObservation = { teams: ids.map(String), ratings: ids.map((id) => rating[id]!), weights, predicted, actual, solo: soloShare > 0 ? solo : null, soloExpected: soloShare > 0 ? soloExpected : null };
          est.fold(o);
        }
      }
    }
  }
  const got = rating.map((t, i) => est.sigma(String(i), t) / t);
  const truth = rel;
  const partners = partnerSd.map((s, i) => s / played[i]! / 2);
  return { rel: spearman(got, truth), leak: spearman(got, partners) };
}

if (process.argv[1]?.endsWith("sigmaSim.ts")) {
const base: SigmaOptions = { halfLife: 30, priorObs: 6, soloPriorObs: 6, carry: 0, solo: false };
const arms: Array<[string, () => SigmaEstimator, number]> = [
  ["even split, 6 match memory", () => new EvenSigma({ ...base, halfLife: 6, priorObs: 2 }), 0],
  ["even split, 30 match memory", () => new EvenSigma(base), 0],
  ["own share, 30 match memory", () => new OwnSigma(base), 0],
  ["own share, never forgets", () => new OwnSigma({ ...base, halfLife: 1e6 }), 0],
  ["even split + solo points", () => new EvenSigma({ ...base, solo: true }), 0.35],
  ["own share + solo points", () => new OwnSigma({ ...base, solo: true }), 0.35],
  ["own share, solo points ignored", () => new OwnSigma(base), 0.35],
];
console.log("How well each method ranks robots by true steadiness (1 = perfect), and how much it follows partners (0 = not at all)");
for (const noise of [0, 15]) {
  console.log(`\nfield noise ${noise} points`);
  for (const [label, make, solo] of arms) {
    let rel = 0, leak = 0;
    const N = 4;
    for (let s = 1; s <= N; s += 1) { const x = simulate(s, noise, solo, make); rel += x.rel / N; leak += x.leak / N; }
    console.log(`  ${label.padEnd(34)} truth ${rel.toFixed(3)}   partners ${leak.toFixed(3)}`);
  }
}
}
