/** Side by side ± for one season's strongest teams, for an eye test. Usage: npx tsx packages/nova/sigmaReport.ts 2026 */
import { OwnSigma } from "./sigma.js";
import { SigmaScoreAccumulator } from "../harness/sigmaScore.js";
import { trace } from "./sigmaTrace.js";

const year = Number(process.argv[2] ?? 2026);
const records = trace().filter((r) => r.year === year);
const est = new OwnSigma({ halfLife: 1e6, priorObs: 100, soloPriorObs: 6, carry: 0, solo: true });
const noSolo = new OwnSigma({ halfLife: 1e6, priorObs: 100, soloPriorObs: 6, carry: 0, solo: false });
const live = new SigmaScoreAccumulator();
const rating = new Map<string, number>();
const n = new Map<string, number>();
for (const r of records) {
  r.teams.forEach((t, k) => { rating.set(t, r.ratings[k]!); live.observeTalent(t, r.ratings[k]!); n.set(t, (n.get(t) ?? 0) + 1); });
  est.fold(r); noSolo.fold(r);
  live.foldAlliance(r.teams, r.actual, r.predicted);
}
const top = [...rating.entries()].filter(([t]) => (n.get(t) ?? 0) >= 20).sort((a, b) => b[1] - a[1]).slice(0, 25);
console.log(`${year}: team, matches, rating, live ±, new ±, shared part, own points part`);
for (const [t, x] of top) {
  const s = est.sigma(t, x), sh = noSolo.sigma(t, x);
  console.log(`${t.padEnd(9)} ${String(n.get(t)).padStart(3)}  ${x.toFixed(1).padStart(6)}  ${live.sigmaFor(t).toFixed(1).padStart(5)}  ${s.toFixed(1).padStart(5)}  ${sh.toFixed(1).padStart(5)}  ${Math.sqrt(Math.max(s * s - sh * sh, 0)).toFixed(1).padStart(5)}`);
}
const all = [...rating.entries()].filter(([t]) => (n.get(t) ?? 0) >= 20);
const ratio = (f: (t: string, x: number) => number): string => {
  const r = all.map(([t, x]) => f(t, x) / Math.max(x, 1)).sort((a, b) => a - b);
  return `${r[Math.floor(r.length * 0.1)]!.toFixed(2)} to ${r[Math.floor(r.length * 0.9)]!.toFixed(2)}`;
};
console.log(`± as a share of rating, middle 80% of teams: live ${ratio((t) => live.sigmaFor(t))}, new ${ratio((t, x) => est.sigma(t, x))}`);
