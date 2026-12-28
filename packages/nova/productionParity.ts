/**
 * Production SPR replayed the way the publisher chains seasons, against the
 * research model it was ported from, on the same official matches.
 * Usage: npx tsx packages/nova/productionParity.ts
 */
import { openCorpusReadOnly } from "../corpus/db.js";
import { buildSeasonStream, WalkForwardSimulator } from "../harness/replay.js";
import { seasonBoundaryFor } from "../harness/seasonBoundary.js";
import { spr } from "../core/algorithms/spr.js";
import type { AlgorithmModule } from "../core/algorithms/types.js";
import { DESIGN, HOLDOUT, run, summarize, line, type Row } from "./run.js";
import { SHIPPED } from "./shipped.js";

const all = [...DESIGN, ...HOLDOUT];
const research = run(SHIPPED, 2026, all);
const byKey = new Map(research.rows.map((r) => [r.m.matchKey, r]));
const db = openCorpusReadOnly("data/corpus.sqlite");
const algorithms = [spr] as unknown as AlgorithmModule<unknown>[];
const rows: Row[] = [];
const gaps = new Map<number, number[]>();
let live: ReadonlyMap<string, unknown> | undefined;
all.forEach((season, i) => {
  const stream = buildSeasonStream(db, season);
  const teams = [...new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
  let initial: Map<string, unknown> | undefined;
  if (live !== undefined) initial = new Map([[spr.id, spr.carrySeason!(live.get(spr.id) as never, seasonBoundaryFor(all, i))]]);
  const recs = new WalkForwardSimulator(stream).runAll(algorithms, teams, initial);
  live = recs.carryStates;
  for (const r of recs) {
    const twin = byKey.get(r.match.matchKey);
    if (twin === undefined) continue;
    rows.push({ m: twin.m, p: r.prediction.pRedWin });
    let g = gaps.get(season);
    if (g === undefined) { g = []; gaps.set(season, g); }
    g.push(Math.abs(r.prediction.pRedWin - twin.p));
  }
});
db.close();
for (const years of [DESIGN, HOLDOUT]) {
  const want = new Set(years);
  console.log(line(`production ${spr.version}`, summarize(rows.filter((r) => want.has(r.m.year)))));
  console.log(line("research, as shipped", summarize(research.rows.filter((r) => want.has(r.m.year)))));
}
for (const [season, g] of gaps) {
  g.sort((a, b) => a - b);
  console.log(`${season}: ${g.length} matches, win chance gap median ${g[Math.floor(g.length / 2)]!.toExponential(1)}, 99th pct ${g[Math.floor(g.length * 0.99)]!.toExponential(1)}, max ${g[g.length - 1]!.toExponential(1)}`);
}
