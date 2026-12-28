import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BprModel, DEFAULTS } from "../spr/model.js";
import { NovaModel, SPR_FROZEN } from "./model.js";

/** Deterministic pseudo-random stream, so the test needs no corpus. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface Fake {
  red: string[]; blue: string[]; year: number; isElim: boolean; eventKey: string;
  redOut: number; blueOut: number; redInd: number[]; blueInd: number[];
}

function stream(count: number): Fake[] {
  const rnd = lcg(7);
  const skill = Array.from({ length: 40 }, () => 5 + 30 * rnd());
  const out: Fake[] = [];
  for (let i = 0; i < count; i += 1) {
    const year = 2030 + Math.floor(i / (count / 3));
    const eventKey = `${year}ev${Math.floor(i / 60) % 4}`;
    const pool = [...skill.keys()].sort(() => rnd() - 0.5).slice(0, 6);
    const side = (ts: number[]): { out: number; ind: number[] } => {
      const ind: number[] = ts.map((t) => (rnd() < skill[t]! / 40 ? 10 : 0));
      return { out: Math.round(ts.reduce((p, t) => p + skill[t]! * (0.6 + 0.8 * rnd()), 0)) + ind.reduce((p, c) => p + c, 0), ind };
    };
    const r = side(pool.slice(0, 3));
    const b = side(pool.slice(3));
    out.push({
      red: pool.slice(0, 3).map((t) => `frc${t}`), blue: pool.slice(3).map((t) => `frc${t}`), year, isElim: i % 60 > 50, eventKey,
      redOut: r.out, blueOut: b.out, redInd: r.ind, blueInd: b.ind,
    });
  }
  return out;
}

const outcome = (m: Fake): number => (m.redOut > m.blueOut ? 1 : m.redOut < m.blueOut ? 0 : 0.5);

describe("the research model", () => {
  it("is SPR when every new mechanism is off", () => {
    const frozen = JSON.parse(readFileSync("packages/spr/frozen-params.json", "utf8")) as { params: object };
    const sprModel = new BprModel({ ...DEFAULTS, ...frozen.params });
    const nova = new NovaModel(SPR_FROZEN);
    for (const m of stream(900)) {
      const a = sprModel.predict(m.red, m.blue, m.year, m.isElim);
      const b = nova.predict({ redTeams: m.red, blueTeams: m.blue, year: m.year, isElim: m.isElim, eventKey: m.eventKey });
      expect(b.pRed).toBeCloseTo(a.pRed, 12);
      sprModel.update(m.red, m.blue, m.year, m.redOut, m.blueOut, 0, 0, outcome(m), m.isElim, a);
      nova.update({ redTeams: m.red, blueTeams: m.blue, year: m.year, isElim: m.isElim, eventKey: m.eventKey }, m.redOut, m.blueOut, m.redInd, m.blueInd, null, null, outcome(m), b);
    }
  });

  it("never reads a result before predicting it", () => {
    // Two streams that agree up to match k and differ after must agree on every prediction up to k.
    const base = stream(400);
    const changed = base.map((m, i) => (i >= 200 ? { ...m, redOut: m.redOut + 50, redInd: [0, 0, 0] } : m));
    const full = JSON.parse(readFileSync("packages/nova/frozen-params.json", "utf8")) as { params: object };
    const run = (ms: Fake[]): number[] => {
      const model = new NovaModel({ ...SPR_FROZEN, ...full.params });
      return ms.map((m) => {
        const input = { redTeams: m.red, blueTeams: m.blue, year: m.year, isElim: m.isElim, eventKey: m.eventKey };
        const p = model.predict(input);
        model.update(input, m.redOut, m.blueOut, m.redInd, m.blueInd, null, null, outcome(m), p);
        return p.pRed;
      });
    };
    const a = run(base);
    const b = run(changed);
    expect(b.slice(0, 201)).toEqual(a.slice(0, 201));
    expect(b.slice(201)).not.toEqual(a.slice(201));
  });
});
