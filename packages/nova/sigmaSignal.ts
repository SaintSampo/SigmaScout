/**
 * How much of a robot's steadiness can be seen at all, before any estimator.
 * Each team's matches in a season are dealt into two piles. If steadiness is
 * a real, visible trait, the two piles agree. Usage: npx tsx packages/nova/sigmaSignal.ts
 */
import { spearman } from "./sigmaSim.js";
import { trace } from "./sigmaTrace.js";

const records = trace();
const years = [...new Set(records.map((r) => r.year))];
console.log("year   teams  alliance miss  own points  own points (raw)   next year: alliance / own");
let prev: Map<string, { a: number; s: number }> | null = null;
for (const y of years) {
  const season = records.filter((r) => r.year === y && r.qual);
  // Typical squared miss at each predicted score, so strong alliances are not just "bigger".
  const order = season.map((_, i) => i).sort((a, b) => season[a]!.predicted - season[b]!.predicted);
  const norm = new Array<number>(season.length);
  const size = Math.ceil(season.length / 20);
  for (let s = 0; s < order.length; s += size) {
    const part = order.slice(s, s + size);
    const mean = part.reduce((a, i) => a + (season[i]!.actual - season[i]!.predicted) ** 2, 0) / part.length;
    for (const i of part) norm[i] = mean;
  }
  type Pile = { a: number[]; s: number[]; raw: number[]; n: number };
  const teams = new Map<string, [Pile, Pile]>();
  season.forEach((r, i) => {
    r.teams.forEach((t, k) => {
      let p = teams.get(t);
      if (p === undefined) { p = [{ a: [], s: [], raw: [], n: 0 }, { a: [], s: [], raw: [], n: 0 }]; teams.set(t, p); }
      const pile = p[(p[0].n + p[1].n) % 2]!;
      pile.n += 1;
      pile.a.push((r.actual - r.predicted) ** 2 / norm[i]!);
      if (r.solo !== null && r.soloExpected !== null) { pile.s.push((r.solo[k]! - r.soloExpected[k]!) ** 2); pile.raw.push(r.solo[k]!); }
    });
  });
  const mean = (x: number[]): number => x.reduce((a, b) => a + b, 0) / x.length;
  const sd = (x: number[]): number => { const m = mean(x); return Math.sqrt(mean(x.map((v) => (v - m) ** 2))); };
  const full = [...teams.entries()].filter(([, p]) => p[0].n >= 10 && p[1].n >= 10);
  const solo = full.filter(([, p]) => p[0].s.length >= 10 && p[1].s.length >= 10);
  const now = new Map<string, { a: number; s: number }>();
  for (const [t, p] of full) now.set(t, { a: mean([...p[0].a, ...p[1].a]), s: p[0].s.length + p[1].s.length > 0 ? mean([...p[0].s, ...p[1].s]) : NaN });
  let ya = NaN, ys = NaN;
  if (prev !== null) {
    const both = [...now.keys()].filter((t) => prev!.has(t));
    ya = spearman(both.map((t) => now.get(t)!.a), both.map((t) => prev!.get(t)!.a));
    const bs = both.filter((t) => !Number.isNaN(now.get(t)!.s) && !Number.isNaN(prev!.get(t)!.s));
    if (bs.length > 100) ys = spearman(bs.map((t) => now.get(t)!.s), bs.map((t) => prev!.get(t)!.s));
  }
  prev = now;
  console.log(
    `${y}  ${String(full.length).padStart(5)}  ${spearman(full.map(([, p]) => mean(p[0].a)), full.map(([, p]) => mean(p[1].a))).toFixed(3).padStart(10)}  ` +
    `${(solo.length > 100 ? spearman(solo.map(([, p]) => mean(p[0].s)), solo.map(([, p]) => mean(p[1].s))).toFixed(3) : "n/a").padStart(10)}  ` +
    `${(solo.length > 100 ? spearman(solo.map(([, p]) => sd(p[0].raw)), solo.map(([, p]) => sd(p[1].raw))).toFixed(3) : "n/a").padStart(12)}        ${ya.toFixed(3)} / ${ys.toFixed(3)}`,
  );
}
