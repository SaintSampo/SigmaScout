import { DESIGN, run, line } from "./run.js";
import { SPR_FROZEN } from "./model.js";
const s = run(SPR_FROZEN, 2022, DESIGN);
console.log(line("nova@all-off (must equal SPR)", s));
for (const [y, v] of [...s.perYear].sort()) console.log(y, v.n, (v.acc * 100).toFixed(2), v.brier.toFixed(4));
