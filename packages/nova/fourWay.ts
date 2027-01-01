/**
 * Context only: the three PRODUCTION modules replayed season by season the way
 * the publisher chains them (official play, `carrySeason` at each boundary),
 * scored on exactly the matches the new model is scored on.
 */
import { readFileSync } from "node:fs";
import { openCorpusReadOnly } from "../ingest/db.js";
import { buildSeasonStream, WalkForwardSimulator } from "../harness/replay.js";
import { seasonBoundaryFor } from "../harness/seasonBoundary.js";
import { opr } from "../core/algorithms/opr.js";
import { epa } from "../core/algorithms/epa.js";
import { spr } from "../core/algorithms/spr.js";
import type { AlgorithmModule } from "../core/algorithms/types.js";
import { HOLDOUT, run, summarize, line, type Row } from "./run.js";
import { SPR_FROZEN, type NovaParams } from "./model.js";

const frozen = JSON.parse(readFileSync("packages/nova/frozen-params.json", "utf8")) as { params: Partial<NovaParams> };
const nova = run({ ...SPR_FROZEN, ...frozen.params }, 2026, HOLDOUT);
const research = run({ ...SPR_FROZEN }, 2026, HOLDOUT);
const byKey = new Map(nova.rows.map((r) => [r.m.matchKey, r.m]));

const db = openCorpusReadOnly("data/corpus.sqlite");
const algorithms = [opr, epa, spr] as unknown as AlgorithmModule<unknown>[];
const seasons = [2016, 2017, 2018, 2019, 2020, 2022, 2023, 2024, 2025, 2026];
const rows = new Map<string, Row[]>(algorithms.map((a) => [a.id, []]));
let live: ReadonlyMap<string, unknown> | undefined;
seasons.forEach((season, i) => {
  const stream = buildSeasonStream(db, season);
  const teams = [...new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
  const boundary = seasonBoundaryFor(seasons, i);
  let initial: Map<string, unknown> | undefined;
  if (live !== undefined) {
    initial = new Map();
    for (const a of algorithms) { const prior = live.get(a.id); if (a.carrySeason && prior !== undefined) initial.set(a.id, a.carrySeason(prior, boundary)); }
  }
  const recs = new WalkForwardSimulator(stream).runAll(algorithms, teams, initial);
  live = recs.carryStates;
  for (const r of recs) { const m = byKey.get(r.match.matchKey); if (m !== undefined) rows.get(r.algorithmId)!.push({ m, p: r.prediction.pRedWin }); }
});
db.close();
for (const a of algorithms) { const s = summarize(rows.get(a.id)!); console.log(line(`${a.id}@${a.version} (production) n=${s.n}`, s)); }
console.log(line(`SPR research copy n=${research.n}`, research));
console.log(line(`new model n=${nova.n}`, nova));
