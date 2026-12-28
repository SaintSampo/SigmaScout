import { readFileSync } from "node:fs";
import { DESIGN, run, line } from "./run.js";
import { SPR_FROZEN, type NovaParams } from "./model.js";
const variants: Record<string, Partial<NovaParams>> = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const baseOver: Partial<NovaParams> = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) : {};
const base = run({ ...SPR_FROZEN }, 2022, DESIGN);
console.log(line("SPR", base));
if (process.argv[3]) console.log(line("base", run({ ...SPR_FROZEN, ...baseOver }, 2022, DESIGN), base));
const elim = (m: { compLevel: string }) => m.compLevel !== "qm";
const baseE = process.argv[4] ? run({ ...SPR_FROZEN }, 2022, DESIGN, elim) : null;
for (const [name, over] of Object.entries(variants)) {
  console.log(line(name, run({ ...SPR_FROZEN, ...baseOver, ...over }, 2022, DESIGN), base));
  if (baseE) console.log(line("   playoffs only", run({ ...SPR_FROZEN, ...baseOver, ...over }, 2022, DESIGN, elim), baseE));
}
