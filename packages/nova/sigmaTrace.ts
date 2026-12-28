/**
 * One record per alliance per match: what the model expected before the match
 * and what happened, in points. The Sigma study reads these so that every
 * candidate is judged on the same walk forward predictions.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadPicks } from "./data.js";
import { NovaModel, SPR_FROZEN, type NovaParams, type SideTrace } from "./model.js";
import { data } from "./run.js";

export interface AllianceRecord {
  year: number;
  event: string;
  qual: boolean;
  teams: string[];
  /** Each robot's rating before the match, in points. */
  ratings: number[];
  /** How much each robot's rating counts toward the alliance score. */
  weights: number[];
  predicted: number;
  actual: number;
  /** Points each robot scored alone and what was expected of it, or null. */
  solo: number[] | null;
  soloExpected: number[] | null;
}

const TRACE = "data/nova-sigma-trace.cache.json";

export function trace(): AllianceRecord[] {
  if (existsSync(TRACE)) return JSON.parse(readFileSync(TRACE, "utf8")) as AllianceRecord[];
  const frozen = (JSON.parse(readFileSync("packages/nova/frozen-params.json", "utf8")) as { params: Partial<NovaParams> }).params;
  const params: NovaParams = { ...SPR_FROZEN, ...frozen };
  const model = new NovaModel(params);
  const picks = loadPicks("data/corpus.sqlite");
  const picked = new Set<string>();
  const lastQual = new Map<string, number>();
  data().forEach((m, i) => { if (m.compLevel === "qm") lastQual.set(m.eventKey, i); });
  const out: AllianceRecord[] = [];
  const seenThisYear = new Map<number, number>();
  data().forEach((m, index) => {
    const isElim = m.compLevel !== "qm";
    const input = { redTeams: m.redTeams, blueTeams: m.blueTeams, year: m.year, isElim, eventKey: m.eventKey };
    if (isElim && !picked.has(m.eventKey) && index > (lastQual.get(m.eventKey) ?? -1)) {
      picked.add(m.eventKey);
      const a = picks.get(m.eventKey);
      if (a !== undefined) { model.predict(input); model.applyPicks(a, input); }
    }
    const pred = model.predict(input);
    const count = seenThisYear.get(m.year) ?? 0;
    seenThisYear.set(m.year, count + 1);
    // The point scale restarts each season, so the first matches of a season
    // have no trustworthy conversion to points.
    if (count >= 100) {
      const unit = pred.sc / 3;
      const push = (teams: readonly string[], side: SideTrace, actual: number, ind: readonly number[] | null): void => {
        if (teams.length !== 3) return;
        const hasSolo = side.solo !== null && ind !== null && ind.length === 3;
        out.push({
          year: m.year, event: m.eventKey, qual: !isElim, teams: [...teams],
          ratings: side.ratings.map((r) => r * unit), weights: [...side.weights],
          predicted: side.mu * unit, actual,
          solo: hasSolo ? [...ind!] : null,
          soloExpected: hasSolo ? side.solo!.map((s) => s * unit) : null,
        });
      };
      push(m.redTeams, pred.red, m.redOut, m.redInd);
      push(m.blueTeams, pred.blue, m.blueOut, m.blueInd);
    }
    const outcome = m.winner === "red" ? 1 : m.winner === "blue" ? 0 : 0.5;
    model.update(input, m.redOut, m.blueOut, m.redInd, m.blueInd, m.redCat, m.blueCat, outcome, pred);
  });
  writeFileSync(TRACE, JSON.stringify(out));
  return out;
}
