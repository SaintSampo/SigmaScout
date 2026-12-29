/**
 * Points each robot scored by itself, from `score_breakdown` fields that name a robot. Robot N is
 * the N-th team listed on the alliance. A season without a `case` returns `null` and SPR uses
 * alliance scores only.
 */
type Side = Record<string, unknown>;
const s = (a: Side, k: string): string => (typeof a[k] === "string" ? (a[k] as string) : "");

function robotPoints(year: number, a: Side, n: number): number | null {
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
      return null;
  }
}


/** One alliance's robot points in station order, or `null` if unavailable or not three robots. */
export function soloPoints(season: number, parsedBreakdown: unknown, side: "red" | "blue", rosterSize: number): number[] | null {
  if (rosterSize !== 3 || parsedBreakdown === null || typeof parsedBreakdown !== "object") return null;
  const alliance = (parsedBreakdown as Record<string, unknown>)[side];
  if (alliance === null || typeof alliance !== "object") return null;
  const out: number[] = [];
  for (let n = 1; n <= 3; n += 1) {
    const points = robotPoints(season, alliance as Side, n);
    if (points === null) return null;
    out.push(points);
  }
  return out;
}
