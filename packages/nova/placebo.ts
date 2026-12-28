/**
 * Placebo checks. If the gain over SPR is real, it must vanish when the new
 * information is made wrong on purpose:
 *   wrong owner   each robot's own points are handed to the next robot along
 *   wrong picks   each event's picked teams are put in a scrambled order
 * Usage: npx tsx packages/nova/placebo.ts
 */
import { readFileSync } from "node:fs";
import { SPR_FROZEN, type NovaParams } from "./model.js";
import { data, HOLDOUT, line, pickData, run } from "./run.js";

const frozen = (JSON.parse(readFileSync("packages/nova/frozen-params.json", "utf8")) as { params: Partial<NovaParams> }).params;
const nova: NovaParams = { ...SPR_FROZEN, ...frozen };
const spr = run(SPR_FROZEN, 2026, HOLDOUT);
console.log(line("SPR", spr));
console.log(line("Nova", run(nova, 2026, HOLDOUT), spr));
console.log(line("Nova, solo off", run({ ...nova, indOn: false }, 2026, HOLDOUT), spr));
console.log(line("Nova, picks off", run({ ...nova, pickGain: 0 }, 2026, HOLDOUT), spr));

const rot = <T>(a: T[] | null): T[] | null => (a === null || a.length !== 3 ? a : [a[1]!, a[2]!, a[0]!]);
for (const m of data()) { m.redInd = rot(m.redInd); m.blueInd = rot(m.blueInd); }
console.log(line("wrong owner", run(nova, 2026, HOLDOUT), spr));
for (const m of data()) { m.redInd = rot(rot(m.redInd)); m.blueInd = rot(rot(m.blueInd)); }

let seed = 7;
const rand = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (const [key, alliances] of pickData()) {
  const firsts = alliances.map((a) => a[1]).filter((t): t is string => t !== undefined).sort(() => rand() - 0.5);
  const seconds = alliances.map((a) => a[2]).filter((t): t is string => t !== undefined).sort(() => rand() - 0.5);
  pickData().set(key, alliances.map((a) => [a[0]!, ...(a[1] !== undefined ? [firsts.pop()!] : []), ...(a[2] !== undefined ? [seconds.pop()!] : [])]));
}
console.log(line("wrong picks", run(nova, 2026, HOLDOUT), spr));
