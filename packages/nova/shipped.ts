/**
 * The version that ships as SPR 12.0: season scale, solo evidence and picks,
 * without linked ratings. Usage: npx tsx packages/nova/shipped.ts
 */
import { SPR_FROZEN, type NovaParams } from "./model.js";
import { DESIGN, HOLDOUT, line, run } from "./run.js";

export const SHIPPED: NovaParams = { ...SPR_FROZEN, seasonScale: true, indOn: true, indTrust: 4, pickGain: 0.4 };
if (process.argv[1]?.endsWith("shipped.ts")) {
  for (const years of [DESIGN, HOLDOUT]) {
    const spr = run(SPR_FROZEN, 2026, years);
    const s = run(SHIPPED, 2026, years);
    console.log(line("SPR", spr));
    console.log(line("SPR 12.0 as shipped", s));
    console.log(line("difference", s, spr));
  }
}
