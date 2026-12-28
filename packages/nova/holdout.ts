/**
 * The one-shot test on 2023-2026. Parameters come from `frozen-params.json`,
 * chosen on 2016-2022 only. Both models replay the same matches through the
 * same scorer; the difference is bootstrapped by event.
 *
 * Pass rule, fixed before this was first run: pooled winner accuracy AND
 * pooled Brier must both be better than SPR on 2023-2026.
 */
import { readFileSync } from "node:fs";
import { eventBlockedBootstrap } from "../harness/eventBootstrap.js";
import { accuracyCall, outcomeTarget } from "../core/scoring/brier.js";
import { HOLDOUT, run, line } from "./run.js";
import { SPR_FROZEN, type NovaParams } from "./model.js";

const frozen = JSON.parse(readFileSync("packages/nova/frozen-params.json", "utf8")) as { params: Partial<NovaParams> };
const spr = run({ ...SPR_FROZEN }, 2026, HOLDOUT);
const nova = run({ ...SPR_FROZEN, ...frozen.params }, 2026, HOLDOUT);
console.log(line("SPR", spr));
console.log(line("new model", nova));
console.log(line("difference (pp / Brier x1e4)", nova, spr));

const units = spr.rows.map((r, i) => {
  const c = nova.rows[i]!;
  if (c.m.matchKey !== r.m.matchKey) throw new Error("rows not paired");
  const t = outcomeTarget(r.m.winner);
  const a = accuracyCall({ pRedWin: r.p, actualWinner: r.m.winner });
  const b = accuracyCall({ pRedWin: c.p, actualWinner: r.m.winner });
  return { eventKey: r.m.eventKey, year: r.m.year, elim: r.m.compLevel !== "qm", dBrier: (c.p - t) ** 2 - (r.p - t) ** 2, dAcc: a === null || b === null ? null : (b ? 1 : 0) - (a ? 1 : 0) };
});
type U = (typeof units)[number];
const mean = (xs: number[]): number => (xs.length ? xs.reduce((p, c) => p + c, 0) / xs.length : 0);
const report = (label: string, us: U[]): void => {
  const b = eventBlockedBootstrap(us, (s) => mean(s.map((u) => u.dBrier)));
  const a = eventBlockedBootstrap(us, (s) => mean(s.flatMap((u) => (u.dAcc === null ? [] : [u.dAcc]))));
  console.log(`${label.padEnd(12)} n=${String(us.length).padStart(6)}  accuracy ${(a.pointEstimate * 100).toFixed(2)}pp [${(a.percentile.lower * 100).toFixed(2)}, ${(a.percentile.upper * 100).toFixed(2)}]   Brier ${b.pointEstimate.toFixed(5)} [${b.percentile.lower.toFixed(5)}, ${b.percentile.upper.toFixed(5)}]`);
};
report("2023-2026", units);
for (const y of HOLDOUT) report(String(y), units.filter((u) => u.year === y));
report("quals", units.filter((u) => !u.elim));
report("playoffs", units.filter((u) => u.elim));
