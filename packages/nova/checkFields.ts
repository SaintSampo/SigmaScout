// Structural checks only: do the per-robot point values add up to TBA's own totals,
// and does "robot N" really mean the N-th listed team? No match outcome is read.
import Database from "better-sqlite3";
import { loadNova, robotPoints, robotPointsTotal } from "./data.js";
const db = new Database("data/corpus.sqlite", { readonly: true });
for (const y of [2016,2017,2018,2019,2020,2022,2023,2024,2025,2026]) {
  let ok = 0, bad = 0, na = 0; const ex: string[] = [];
  for (const r of db.prepare(`select m.match_key k, m.score_breakdown_raw r from matches m join events e using(event_key) where e.year=? and e.event_type between 0 and 6 and m.has_score_breakdown=1 and m.winner is not null`).iterate(y) as Iterable<{k:string;r:string}>) {
    let p: any; try { p = JSON.parse(r.r); } catch { continue; }
    for (const side of ["red","blue"]) { const a = p?.[side]; if (!a) continue; const t = robotPointsTotal(y, a); if (t === null || Number.isNaN(t)) { na++; continue; }
      const sum = robotPoints(y,a,1)+robotPoints(y,a,2)+robotPoints(y,a,3); if (sum === t) ok++; else { bad++; if (ex.length<3) ex.push(`${r.k}/${side} mine=${sum} tba=${t}`); } }
  }
  console.log(y, "sum check ok", ok, "bad", bad, "n/a", na, ex.join(" | "));
}
const ms = loadNova("data/corpus.sqlite", process.argv[2]);
// split-half reliability of per-team mean individual points, true mapping vs rotated
for (const y of [2016,2017,2018,2019,2020,2022,2023,2024,2025,2026]) {
  const res: string[] = [];
  let share = 0, tot = 0;
  for (const rot of [0,1]) {
    const acc = new Map<string, [number,number,number,number]>();
    let i = 0;
    for (const m of ms) { if (m.year !== y || m.compLevel !== "qm") continue; i++;
      for (const [teams, ind, out] of [[m.redTeams, m.redInd, m.redOut],[m.blueTeams, m.blueInd, m.blueOut]] as const) { if (!ind) continue;
        if (rot===0) { share += ind[0]!+ind[1]!+ind[2]!; tot += out; }
        teams.forEach((t, j) => { let a = acc.get(t); if (!a) { a=[0,0,0,0]; acc.set(t,a);} const v = ind[(j+rot)%3]!; const h = (i%2)*2; a[h]! += v; a[h+1]! += 1; }); } }
    const xs: number[] = [], ys: number[] = [];
    for (const a of acc.values()) if (a[1]>=4 && a[3]>=4) { xs.push(a[0]/a[1]); ys.push(a[2]/a[3]); }
    const mx = xs.reduce((p,c)=>p+c,0)/xs.length, my = ys.reduce((p,c)=>p+c,0)/ys.length;
    let sxy=0,sxx=0,syy=0; for (let k=0;k<xs.length;k++){sxy+=(xs[k]!-mx)*(ys[k]!-my);sxx+=(xs[k]!-mx)**2;syy+=(ys[k]!-my)**2;}
    res.push((sxy/Math.sqrt(sxx*syy)).toFixed(3));
  }
  console.log(y, "split-half r true/rotated", res.join(" / "), " share of points", (share/tot).toFixed(3));
}
