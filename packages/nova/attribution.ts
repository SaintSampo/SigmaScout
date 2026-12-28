// Reporting only, run after the holdout. The frozen model is not changed by anything here.
import { HOLDOUT, run, line } from "./run.js";
import { SPR_FROZEN, type NovaParams } from "./model.js";
const full: Partial<NovaParams> = { seasonScale: true, joint: true, indOn: true, indTrust: 4, pickGain: 0.4 };
const spr = run({ ...SPR_FROZEN }, 2026, HOLDOUT);
const arms: Record<string, Partial<NovaParams>> = {
  "full model": full,
  "without season scale": { ...full, seasonScale: false },
  "without linked ratings": { ...full, joint: false },
  "without solo evidence": { ...full, indOn: false },
  "without picks": { ...full, pickGain: 0 },
};
for (const [k, v] of Object.entries(arms)) console.log(line(k, run({ ...SPR_FROZEN, ...v }, 2026, HOLDOUT), spr));
