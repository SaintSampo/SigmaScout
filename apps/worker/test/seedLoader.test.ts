import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSeeded } from "../src/seedLoader.js";
import { drainFailures } from "../src/failureLog.js";
import { ALGORITHMS_MANIFEST_KEY } from "../src/liveWindows.js";
import { chunkStateRows, seedChunkKey, seedIndexKey, SEED_STATUS_KEY, type SeedIndex } from "../../../packages/wire/seedBundle.js";
import { stateBaselineEventKey } from "../../../packages/wire/stateBaseline.js";
import type { StateRow } from "../../../packages/wire/stateSnapshot.js";
import type { Env } from "../src/env.js";
import { FakeR2Bucket } from "./support/fakeR2.js";
import { algorithmsManifest } from "./support/tickFixtures.js";

const NOW = Date.parse("2027-02-01T12:00:00.000Z");
const GENERATION = "gen-new";
const COMPUTED_AT = "2027-02-01T11:00:00.000Z";

interface Cursor {
  lastFoldedMatchKey: string | null;
  tbaEtag: string | null;
}

/** The statements `seedLoader.ts` runs, over maps. Statements are applied in call order, so a test can read the order back. */
class SeedD1 {
  readonly state = new Map<string, StateRow>();
  readonly cursors = new Map<string, Cursor>();
  readonly leases = new Map<string, { tickId: string; expiresAt: string }>();
  readonly writes: string[] = [];
  failOn: string | undefined;

  prepare(sql: string) {
    let bound: unknown[] = [];
    const apply = (): number => {
      if (this.failOn !== undefined && sql.includes(this.failOn)) throw new Error("D1 down");
      if (sql.startsWith("DELETE FROM algorithm_state")) {
        for (const [key, row] of this.state) if (row.algorithmId === bound[0]) this.state.delete(key);
        this.writes.push(`delete:${String(bound[0])}`);
        return 1;
      }
      if (sql.startsWith("INSERT INTO algorithm_state")) {
        const [algorithmId, algorithmVersion, scopeKind, scopeKey, stateJson, generation, computedAt] = bound as string[];
        this.state.set(`${algorithmId}|${scopeKind}|${scopeKey}`, { algorithmId, algorithmVersion, scopeKind, scopeKey, stateJson, generation, computedAt } as StateRow);
        return 1;
      }
      if (sql.startsWith("INSERT INTO event_cursor") && sql.includes("WHERE EXISTS")) {
        const [key, generation, , algorithmId] = bound as string[];
        if (![...this.state.values()].some((row) => row.algorithmId === algorithmId && row.generation === generation)) return 0;
        this.cursors.set(key!, { lastFoldedMatchKey: generation!, tbaEtag: null });
        this.writes.push(`marker:${algorithmId!}`);
        return 1;
      }
      if (sql.startsWith("INSERT INTO event_cursor")) {
        this.cursors.set(bound[0] as string, { lastFoldedMatchKey: bound[1] as string | null, tbaEtag: null });
        this.writes.push(`cursor:${String(bound[0])}`);
        return 1;
      }
      if (sql.startsWith("INSERT INTO event_lease")) {
        const [key, tickId, leasedAt, expiresAt] = bound as string[];
        const held = this.leases.get(key!);
        if (held !== undefined && held.expiresAt > leasedAt!) return 0;
        this.leases.set(key!, { tickId: tickId!, expiresAt: expiresAt! });
        return 1;
      }
      if (sql.startsWith("DELETE FROM event_lease")) {
        if (this.leases.get(bound[0] as string)?.tickId === bound[1]) this.leases.delete(bound[0] as string);
        return 1;
      }
      throw new Error(`SeedD1: unexpected SQL: ${sql.slice(0, 60)}`);
    };
    const statement = {
      bind: (...values: unknown[]) => ((bound = values), statement),
      run: async () => ({ meta: { changes: apply() } }),
      all: async () => ({
        results: (bound as string[]).flatMap((key) => {
          const cursor = this.cursors.get(key);
          return cursor === undefined ? [] : [{ event_key: key, tba_etag: cursor.tbaEtag, last_folded_match_key: cursor.lastFoldedMatchKey, last_polled_at: null, last_advanced_at: null, roster_etag: null }];
        }),
      }),
      apply,
    };
    return statement;
  }

  async batch(statements: { apply: () => number }[]) {
    return statements.map((statement) => ({ meta: { changes: statement.apply() } }));
  }
}

const row = (algorithmId: string, scopeKey: string, generation = GENERATION): StateRow => ({ algorithmId, algorithmVersion: "1.0.0+test", scopeKind: "team", scopeKey, stateJson: `{"team":"${scopeKey}"}`, generation, computedAt: COMPUTED_AT });

const OPR_ROWS = Array.from({ length: 250 }, (_, index) => row("opr", `frc${index + 1}`));
const SPR_ROWS = [row("spr", "frc1"), row("spr", "frc2")];
const ALGORITHMS = [
  { id: "opr", version: "1.0.0+test" },
  { id: "spr", version: "1.0.0+test" },
];

function setup(options: { bundle?: boolean } = {}) {
  const db = new SeedD1();
  const r2 = new FakeR2Bucket();
  r2.seed(ALGORITHMS_MANIFEST_KEY, algorithmsManifest(ALGORITHMS, GENERATION));
  if (options.bundle !== false) {
    const oprChunks = chunkStateRows(OPR_ROWS, 5_000);
    expect(oprChunks.length).toBeGreaterThan(1);
    oprChunks.forEach((chunk, index) => r2.seed(seedChunkKey(GENERATION, "opr", index), JSON.stringify(chunk)));
    r2.seed(seedChunkKey(GENERATION, "spr", 0), JSON.stringify(SPR_ROWS));
    const index: SeedIndex = {
      schemaVersion: 1,
      generation: GENERATION,
      computedAt: COMPUTED_AT,
      algorithms: [
        { id: "opr", chunks: oprChunks.length, rows: OPR_ROWS.length },
        { id: "spr", chunks: 1, rows: SPR_ROWS.length },
      ],
      cursors: [
        { eventKey: "2027casj", lastFoldedMatchKey: "2027casj_qm12" },
        { eventKey: "2027casf", lastFoldedMatchKey: null },
      ],
    };
    r2.seed(seedIndexKey(GENERATION), JSON.stringify(index));
  }
  // What the last generation left behind.
  db.state.set("opr|team|frc9999", row("opr", "frc9999", "gen-old"));
  for (const { id } of ALGORITHMS) db.cursors.set(stateBaselineEventKey(id), { lastFoldedMatchKey: "gen-old", tbaEtag: null });
  db.cursors.set("2027casj", { lastFoldedMatchKey: "2027casj_qm3", tbaEtag: "etag-old" });
  const env = { DB: db, ARTIFACTS: r2 } as unknown as Env;
  return { db, r2, env };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  drainFailures();
});
afterEach(() => vi.restoreAllMocks());

describe("ensureSeeded", () => {
  it("loads a new generation: old rows gone, every row in, cursors reset, markers last, status written", async () => {
    const { db, r2, env } = setup();
    expect(await ensureSeeded(env, NOW)).toBe("loaded");

    expect(db.state.size).toBe(OPR_ROWS.length + SPR_ROWS.length);
    expect(db.state.has("opr|team|frc9999")).toBe(false);
    expect([...db.state.values()].every((stateRow) => stateRow.generation === GENERATION)).toBe(true);
    expect(db.cursors.get("2027casj")).toEqual({ lastFoldedMatchKey: "2027casj_qm12", tbaEtag: null });
    expect(db.cursors.get("2027casf")).toEqual({ lastFoldedMatchKey: null, tbaEtag: null });
    for (const { id } of ALGORITHMS) expect(db.cursors.get(stateBaselineEventKey(id))?.lastFoldedMatchKey).toBe(GENERATION);
    expect(db.writes.slice(-2)).toEqual(["marker:opr", "marker:spr"]);
    expect(db.leases.size).toBe(0);

    const status = JSON.parse(await (await r2.get(SEED_STATUS_KEY))!.text()) as { generation: string; rows: number };
    expect(status).toMatchObject({ generation: GENERATION, rows: OPR_ROWS.length + SPR_ROWS.length });
  });

  it("does nothing once the markers match", async () => {
    const { db, env } = setup();
    await ensureSeeded(env, NOW);
    const writes = db.writes.length;
    expect(await ensureSeeded(env, NOW + 60_000)).toBe("current");
    expect(db.writes.length).toBe(writes);
  });

  it("leaves D1 alone when the publish left no bundle", async () => {
    const { db, env } = setup({ bundle: false });
    expect(await ensureSeeded(env, NOW)).toBe("no-bundle");
    expect(db.writes).toEqual([]);
    expect(db.state.has("opr|team|frc9999")).toBe(true);
  });

  it("stands back while another invocation holds the lease", async () => {
    const { db, env } = setup();
    db.leases.set("#seed", { tickId: "other", expiresAt: new Date(NOW + 60_000).toISOString() });
    expect(await ensureSeeded(env, NOW)).toBe("busy");
    expect(db.writes).toEqual([]);
  });

  it("a load that fails part way writes no marker, logs the failure, and the next minute loads it whole", async () => {
    const { db, r2, env } = setup();
    db.failOn = "WHERE EXISTS";
    expect(await ensureSeeded(env, NOW)).toBe("failed");
    expect(db.cursors.get(stateBaselineEventKey("opr"))?.lastFoldedMatchKey).toBe("gen-old");
    expect(await r2.get(SEED_STATUS_KEY)).toBeNull();
    expect(drainFailures().has("seed-load-failed")).toBe(true);
    expect(db.leases.size).toBe(0);

    db.failOn = undefined;
    expect(await ensureSeeded(env, NOW + 60_000)).toBe("loaded");
    expect(db.state.size).toBe(OPR_ROWS.length + SPR_ROWS.length);
  });

  it("fails when a chunk is missing, before any marker", async () => {
    const { db, r2, env } = setup();
    const index = JSON.parse(await (await r2.get(seedIndexKey(GENERATION)))!.text()) as SeedIndex;
    r2.seed(seedIndexKey(GENERATION), JSON.stringify({ ...index, algorithms: index.algorithms.map((algorithm) => ({ ...algorithm, chunks: algorithm.chunks + 1 })) }));
    expect(await ensureSeeded(env, NOW)).toBe("failed");
    expect(db.writes.some((write) => write.startsWith("marker:"))).toBe(false);
  });
});
