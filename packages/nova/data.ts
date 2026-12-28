/**
 * Match stream for the research model: the shared SPR stream plus what each
 * single robot did (TBA's per-robot breakdown fields) and the alliance picks.
 */
import Database from "better-sqlite3";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadMatches, type BprMatch } from "../spr/data.js";

export interface NovaMatch extends BprMatch {
  /** Points each robot scored alone, station order; null when TBA sent no breakdown. */
  redInd: number[] | null;
  blueInd: number[] | null;
  /** What each robot did, as TBA's own per-robot labels joined in key order. No point values. */
  redCat: string[] | null;
  blueCat: string[] | null;
}

type Side = Record<string, unknown>;
const s = (a: Side, k: string): string => (typeof a[k] === "string" ? (a[k] as string) : "");

/** Points robot `n` (1-3) scored by itself, from fields that name the robot. */
export function robotPoints(year: number, a: Side, n: number): number {
  switch (year) {
    case 2016: {
      const v = s(a, `robot${n}Auto`);
      return v === "Crossed" ? 10 : v === "Reached" ? 2 : 0;
    }
    case 2017:
      return s(a, `robot${n}Auto`) === "Mobility" ? 5 : 0;
    case 2018: {
      const e = s(a, `endgameRobot${n}`);
      return (s(a, `autoRobot${n}`) === "AutoRun" ? 5 : 0) + (e === "Climbing" ? 30 : e === "Parking" ? 5 : 0);
    }
    case 2019: {
      const pre = s(a, `preMatchLevelRobot${n}`);
      const line = s(a, `habLineRobot${n}`) === "CrossedHabLineInSandstorm" ? (pre === "HabLevel2" ? 6 : 3) : 0;
      const e = s(a, `endgameRobot${n}`);
      return line + (e === "HabLevel1" ? 3 : e === "HabLevel2" ? 6 : e === "HabLevel3" ? 12 : 0);
    }
    case 2020: {
      const e = s(a, `endgameRobot${n}`);
      return (s(a, `initLineRobot${n}`) === "Exited" ? 5 : 0) + (e === "Hang" ? 25 : e === "Park" ? 5 : 0);
    }
    case 2022: {
      const e = s(a, `endgameRobot${n}`);
      return (s(a, `taxiRobot${n}`) === "Yes" ? 2 : 0) + (e === "Low" ? 4 : e === "Mid" ? 6 : e === "High" ? 10 : e === "Traversal" ? 15 : 0);
    }
    case 2023: {
      const au = s(a, `autoChargeStationRobot${n}`) === "Docked" ? (s(a, "autoBridgeState") === "Level" ? 12 : 8) : 0;
      const e = s(a, `endGameChargeStationRobot${n}`);
      const eg = e === "Docked" ? (s(a, "endGameBridgeState") === "Level" ? 10 : 6) : e === "Park" ? 2 : 0;
      return (s(a, `mobilityRobot${n}`) === "Yes" ? 3 : 0) + au + eg;
    }
    case 2024: {
      const e = s(a, `endGameRobot${n}`);
      const stage = e === "StageLeft" || e === "StageRight" || e === "CenterStage";
      const mic = stage && a[`mic${e === "CenterStage" ? "CenterStage" : e}`] === true;
      return (s(a, `autoLineRobot${n}`) === "Yes" ? 2 : 0) + (e === "Parked" ? 1 : stage ? (mic ? 4 : 3) : 0);
    }
    case 2025: {
      const e = s(a, `endGameRobot${n}`);
      return (s(a, `autoLineRobot${n}`) === "Yes" ? 3 : 0) + (e === "Parked" ? 2 : e === "ShallowCage" ? 6 : e === "DeepCage" ? 12 : 0);
    }
    case 2026: {
      const e = s(a, `endGameTowerRobot${n}`);
      return (s(a, `autoTowerRobot${n}`) === "Level1" ? 15 : 0) + (e === "Level1" ? 10 : e === "Level2" ? 20 : e === "Level3" ? 30 : 0);
    }
    default:
      return 0;
  }
}

/** Alliance total of the same fields, as TBA scored it. Used only to check the point values. */
export function robotPointsTotal(year: number, a: Side): number | null {
  const n = (k: string): number => (typeof a[k] === "number" ? (a[k] as number) : NaN);
  switch (year) {
    case 2016: return n("autoReachPoints") + n("autoCrossingPoints");
    case 2017: return n("autoMobilityPoints");
    case 2018: return null; // endgamePoints includes Levitate, which no robot earned
    case 2019: return n("sandStormBonusPoints") + n("habClimbPoints");
    case 2020: return null; // endgamePoints includes the shared level bonus
    case 2022: return n("autoTaxiPoints") + n("endgamePoints");
    case 2023: return n("autoMobilityPoints") + n("autoChargeStationPoints") + n("endGameChargeStationPoints") + n("endGameParkPoints");
    case 2024: return n("autoLeavePoints") + n("endGameParkPoints") + n("endGameOnStagePoints") + n("endGameSpotLightBonusPoints");
    case 2025: return n("autoMobilityPoints") + n("endGameBargePoints");
    case 2026: return n("totalTowerPoints");
    default: return null;
  }
}

function sideInd(year: number, raw: unknown, side: "red" | "blue", nTeams: number): number[] | null {
  if (raw === null || typeof raw !== "object") return null;
  const a = (raw as Record<string, unknown>)[side];
  if (a === null || typeof a !== "object") return null;
  if (nTeams !== 3) return null;
  return [1, 2, 3].map((i) => robotPoints(year, a as Side, i));
}

/** Every breakdown field that names one robot (`endGameRobot2`, `robot2Auto`), with no season knowledge. */
function sideCat(raw: unknown, side: "red" | "blue", nTeams: number): string[] | null {
  if (raw === null || typeof raw !== "object" || nTeams !== 3) return null;
  const a = (raw as Record<string, unknown>)[side];
  if (a === null || typeof a !== "object") return null;
  const out = ["", "", ""];
  let any = false;
  for (const k of Object.keys(a as Side).sort()) {
    const mm = /[Rr]obot([123])/.exec(k);
    const v = (a as Side)[k];
    if (mm === null || typeof v !== "string") continue;
    out[Number(mm[1]) - 1] += `${v}|`;
    any = true;
  }
  return any ? out : null;
}

export function loadNova(corpusPath: string, cachePath?: string): NovaMatch[] {
  if (cachePath !== undefined && existsSync(cachePath)) return JSON.parse(readFileSync(cachePath, "utf8")) as NovaMatch[];
  const base = loadMatches(corpusPath);
  const db = new Database(corpusPath, { readonly: true });
  const raws = new Map<string, string | null>();
  for (const r of db.prepare(`select match_key k, score_breakdown_raw r from matches where has_score_breakdown=1`).iterate() as Iterable<{ k: string; r: string | null }>) raws.set(r.k, r.r);
  db.close();
  const out: NovaMatch[] = base.map((m) => {
    let parsed: unknown = null;
    const raw = raws.get(m.matchKey);
    if (raw) { try { parsed = JSON.parse(raw); } catch { parsed = null; } }
    return { ...m, redInd: sideInd(m.year, parsed, "red", m.redTeams.length), blueInd: sideInd(m.year, parsed, "blue", m.blueTeams.length), redCat: sideCat(parsed, "red", m.redTeams.length), blueCat: sideCat(parsed, "blue", m.blueTeams.length) };
  });
  if (cachePath !== undefined) writeFileSync(cachePath, JSON.stringify(out));
  return out;
}

export interface Picks { eventKey: string; alliances: string[][] }
export function loadPicks(corpusPath: string): Map<string, string[][]> {
  const db = new Database(corpusPath, { readonly: true });
  const out = new Map<string, string[][]>();
  for (const r of db.prepare(`select event_key e, alliance_number n, picks p from event_alliances order by event_key, alliance_number`).all() as { e: string; n: number; p: string }[]) {
    let a = out.get(r.e);
    if (!a) { a = []; out.set(r.e, a); }
    a.push(JSON.parse(r.p) as string[]);
  }
  db.close();
  return out;
}
