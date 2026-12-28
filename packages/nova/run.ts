import { accuracyCall, outcomeTarget } from "../core/scoring/brier.js";
import { isSurrogateAffected } from "../spr/data.js";
import { loadNova, loadPicks, type NovaMatch } from "./data.js";
import { NovaModel, type NovaParams } from "./model.js";

/** Parsed match stream, cached under the git-ignored data folder. Delete it after an ingest. */
export const CACHE = "data/nova-matches.cache.json";
export const DESIGN = [2016, 2017, 2018, 2019, 2020, 2022];
export const HOLDOUT = [2023, 2024, 2025, 2026];

let ms: NovaMatch[] | null = null;
let picks: Map<string, string[][]> | null = null;
export const data = (): NovaMatch[] => (ms ??= loadNova("data/corpus.sqlite", CACHE));
export const pickData = (): Map<string, string[][]> => (picks ??= loadPicks("data/corpus.sqlite"));

export interface Row { m: NovaMatch; p: number }
export interface Summary { acc: number; brier: number; n: number; perYear: Map<number, { acc: number; brier: number; n: number }>; rows: Row[] }

/** Walk forward: predict, score, then update. `stopAfter` keeps later seasons unread. */
export function run(params: NovaParams, stopAfter: number, scoreYears: readonly number[], filter?: (m: NovaMatch) => boolean): Summary {
  const model = new NovaModel(params);
  const rows: Row[] = [];
  const score = new Set(scoreYears);
  const pk = params.pickGain > 0 ? pickData() : null;
  const picked = new Set<string>();
  // Picks are made after an event's last qualification match. A few events have
  // timestamps that sort a playoff match earlier than that, so the picks wait
  // for the schedule, which is known in advance and says nothing about results.
  const lastQual = new Map<string, number>();
  data().forEach((m, i) => { if (m.compLevel === "qm") lastQual.set(m.eventKey, i); });
  let index = -1;
  for (const m of data()) {
    index += 1;
    if (m.year > stopAfter) break;
    const isElim = m.compLevel !== "qm";
    const input = { redTeams: m.redTeams, blueTeams: m.blueTeams, year: m.year, isElim, eventKey: m.eventKey };
    if (pk !== null && isElim && !picked.has(m.eventKey) && index > (lastQual.get(m.eventKey) ?? -1)) {
      picked.add(m.eventKey);
      const a = pk.get(m.eventKey);
      if (a !== undefined) { model.predict(input); model.applyPicks(a, input); }
    }
    const pred = model.predict(input);
    if (score.has(m.year) && !isSurrogateAffected(m) && (filter === undefined || filter(m))) rows.push({ m, p: pred.pRed });
    const outcome = m.winner === "red" ? 1 : m.winner === "blue" ? 0 : 0.5;
    model.update(input, m.redOut, m.blueOut, m.redInd, m.blueInd, m.redCat, m.blueCat, outcome, pred);
  }
  return summarize(rows);
}

export function summarize(rows: Row[]): Summary {
  const per = new Map<number, { c: number; d: number; b: number; n: number }>();
  for (const { m, p } of rows) {
    let y = per.get(m.year);
    if (!y) { y = { c: 0, d: 0, b: 0, n: 0 }; per.set(m.year, y); }
    const call = accuracyCall({ pRedWin: p, actualWinner: m.winner });
    if (call !== null) { y.d += 1; if (call) y.c += 1; }
    y.b += (p - outcomeTarget(m.winner)) ** 2; y.n += 1;
  }
  let c = 0, d = 0, b = 0, n = 0;
  const perYear = new Map<number, { acc: number; brier: number; n: number }>();
  for (const [yr, y] of per) { c += y.c; d += y.d; b += y.b; n += y.n; perYear.set(yr, { acc: y.c / y.d, brier: y.b / y.n, n: y.n }); }
  return { acc: c / d, brier: b / n, n, perYear, rows };
}

export function line(label: string, s: Summary, base?: Summary): string {
  const yrs = [...s.perYear.keys()].sort();
  const cell = (a: { acc: number; brier: number }, b?: { acc: number; brier: number }): string =>
    b ? `${((a.acc - b.acc) * 100 >= 0 ? "+" : "") + ((a.acc - b.acc) * 100).toFixed(2)}/${((a.brier - b.brier) * 1e4 >= 0 ? "+" : "") + ((a.brier - b.brier) * 1e4).toFixed(1)}` : `${(a.acc * 100).toFixed(2)}/${a.brier.toFixed(4)}`;
  return `${label.padEnd(34)} ${cell(s, base).padEnd(15)} | ${yrs.map((y) => cell(s.perYear.get(y)!, base?.perYear.get(y)).padEnd(13)).join(" ")}`;
}
