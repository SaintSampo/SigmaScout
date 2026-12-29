/**
 * District Locks never takes a lock back, pinned on 2026cthar frc2067.
 *
 * The rule: no team may be shown Locked at one stop and not Locked at a later one.
 * The trap: playoff points settled or secured into teams' floors must be netted out of the
 * pooled remaining points, or they count twice and a pooled lock flips back
 * (`packages/core/districts/pooledLockInputs.ts`).
 *
 * The pinned numbers rest on a proven playoff pool of 216 per event
 * (`packages/core/districts/pointPool.ts`). The test calls the sweep's own exports
 * (`measureLedgerSettledTenets.ts`), so the stops and statuses are the tab's own.
 *
 * Gated on local, gitignored data: it skips with a message, never a silent pass. If a pin
 * moves, check the inputs first. No lock rule is changed to meet a pin.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DistrictArtifactSchema, type DistrictArtifact } from "../packages/harness/pageArtifacts.js";
import { openCorpusReadOnly } from "../packages/corpus/db.js";
import type { BracketSourceEvent } from "../apps/web/src/components/districts/districtLedgerRows.js";
import { bracketFromCorpus, CORPUS_PATH } from "./measureChampJointLocks.js";
import { districtTierFinalVerdicts } from "./measureLedgerTenets.js";
import {
  bracketSkipReason,
  settledDistrictContext,
  settledStops,
  statusesAtSettledStop,
  sweepSettledEvent,
} from "./measureLedgerSettledTenets.js";

const NE_PATH = "data/local-publish/districts/v1__district__2026ne.json";
const PIN_EVENT = "2026cthar";
const PIN_TEAM = "frc2067";

const STOP_LABELS = ["Alliances final", "Round 1", "Round 2", "Round 3", "Round 4", "Round 5", "Playoffs final, awards open"] as const;

const NE_AVAILABLE = existsSync(NE_PATH);
const CORPUS_AVAILABLE = existsSync(CORPUS_PATH);
const GATE_MESSAGE = `skipped: ${[NE_AVAILABLE ? undefined : NE_PATH, CORPUS_AVAILABLE ? undefined : CORPUS_PATH].filter((path) => path !== undefined).join(" and ")} absent (gitignored local data)`;

/** The local 2026ne artifact and 2026cthar's bracket from the corpus. Call only behind the gate. */
function loadPin(): { artifact: DistrictArtifact; bracket: BracketSourceEvent } {
  const artifact = DistrictArtifactSchema.parse(JSON.parse(readFileSync(NE_PATH, "utf8")));
  const db = openCorpusReadOnly(CORPUS_PATH);
  try {
    const bracket = bracketFromCorpus(db, new Map(), artifact.year, PIN_EVENT);
    if (bracket === undefined) throw new Error(`the corpus carries no alliances for ${PIN_EVENT}`);
    return { artifact, bracket };
  } finally {
    db.close();
  }
}

describe("District Locks takes no lock back: 2026cthar frc2067 (261009-uhb)", () => {
  if (!NE_AVAILABLE || !CORPUS_AVAILABLE) {
    it.skip(GATE_MESSAGE, () => {});
    return;
  }
  const { artifact, bracket } = loadPin();
  const context = settledDistrictContext(artifact);
  const stops = settledStops(context.timeline, PIN_EVENT, bracket);
  const sweep = sweepSettledEvent(artifact, context, PIN_EVENT, bracket, districtTierFinalVerdicts(artifact));

  it("is sweepable and builds the seven stops from Alliances final to Playoffs final", () => {
    expect(bracketSkipReason(bracket)).toBeUndefined();
    expect(context.eventKeys).toContain(PIN_EVENT);
    expect(stops.map((stop) => stop.label)).toEqual([...STOP_LABELS]);
    expect(sweep.stops.map((record) => record.label)).toEqual([...STOP_LABELS]);
  });

  it("reads frc2067 In range at the first two stops and Locked on points at every stop from Round 2, by both tests, with nothing taken back", () => {
    const results = stops.map((stop) => {
      const result = statusesAtSettledStop(artifact, context, PIN_EVENT, stop, bracket, true).statuses.byTeam.get(PIN_TEAM);
      if (result === undefined) throw new Error(`${PIN_TEAM} has no status at ${stop.label}`);
      return result;
    });
    expect(results).toHaveLength(7);
    // At the proven pool of 216 the pooled argument does not reach frc2067 until its own
    // bracket has put points in floors.
    expect(results.map((result) => result.status)).toEqual(["inRange", "inRange", "locked", "locked", "locked", "locked", "locked"]);
    expect(results.map((result) => result.byAward)).toEqual(Array.from({ length: 7 }, () => false));
    // From Round 2 the secured playoff points in floors let both tests lock it.
    expect(results.map((result) => result.lockedBy)).toEqual([null, null, "both", "both", "both", "both", "both"]);
    // Once Locked, Locked at every later stop.
    const firstLocked = results.findIndex((result) => result.status === "locked");
    expect(firstLocked).toBe(2);
    expect(results.slice(firstLocked).every((result) => result.status === "locked")).toBe(true);
  });

  it("takes exactly the playoff points in floors off the pool at every stop: the settled points and the secured points, each once", () => {
    // The pool difference is the settled points plus the secured points, at every stop.
    expect(sweep.stops.map((record) => record.blunt.pooledRemainingPoints - record.settled.pooledRemainingPoints)).toEqual(
      sweep.stops.map((record) => record.settledPoints + record.securedPoints)
    );
    expect(sweep.stops.map((record) => record.blunt.pooledRemainingPoints - record.settled.pooledRemainingPoints)).toEqual([0, 0, 78, 120, 159, 181, 0]);
    // The district's whole pool: five events have Playoffs open at the first six stops, four at the last.
    expect(sweep.stops.map((record) => record.blunt.pooledRemainingPoints)).toEqual([4338, 4338, 4338, 4338, 4338, 4338, 4122]);
    // Settled points.
    expect(sweep.stops.map((record) => record.settledPoints)).toEqual([0, 0, 0, 0, 21, 60, 0]);
    // Secured points of teams still in the bracket, and the rows that hold them.
    expect(sweep.stops.map((record) => record.securedPoints)).toEqual([0, 0, 78, 120, 138, 121, 0]);
    expect(sweep.stops.map((record) => record.securedRows)).toEqual([0, 0, 6, 12, 9, 7, 0]);
    // Every settled value over a finished event is TBA's own number, so all are netted.
    expect(sweep.stops.map((record) => record.settledExact)).toEqual(sweep.stops.map((record) => record.settledRows));
  });

  it("loses nobody to the settled rule at any stop, and gains frc2067 and frc7407 from Round 2 and frc1699 from Round 4", () => {
    // The blunt rule does not lock frc2067 until the playoffs are final.
    expect(sweep.stops.map((record) => record.blunt.lockedOnPoints)).toEqual([5, 5, 5, 5, 5, 5, 9]);
    expect(sweep.stops.map((record) => record.settled.lockedOnPoints)).toEqual([5, 5, 7, 7, 8, 8, 9]);
    expect(sweep.stops.map((record) => record.lost)).toEqual(Array.from({ length: 7 }, () => []));
    // The settled rule locks frc2067 from Round 2 and the blunt rule does not.
    expect(sweep.stops.map((record) => record.gained)).toEqual([[], [], ["frc2067", "frc7407"], ["frc2067", "frc7407"], ["frc1699", "frc2067", "frc7407"], ["frc1699", "frc2067", "frc7407"], []]);
  });

  it("carries no tenet violation and no take back under either rule", () => {
    expect(sweep.violations).toEqual([]);
    expect(sweep.takeBackBlunt).toBe(0);
  });
});
