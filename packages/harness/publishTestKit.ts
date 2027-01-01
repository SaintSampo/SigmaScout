/**
 * Fixtures shared by the publisher's test files. Only tests import this, and each importing file
 * mocks `./r2Client.js`, so `putObject` here is that file's mock.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { openCorpus, type Corpus } from "../corpus/db.js";
import type { CorpusEvent, CorpusMatch } from "../ingest/normalize.js";
import { putObject } from "./r2Client.js";

/** A 2026 regional starting 2026-03-01, named after its key. */
export function seasonEvent(overrides: Partial<CorpusEvent> = {}): CorpusEvent {
  return {
    eventKey: "2026casj",
    year: 2026,
    eventType: 0,
    isOffseason: false,
    startDate: "2026-03-01",
    name: "2026casj",
    week: null,
    country: null,
    stateProv: null,
    districtKey: null,
    ...overrides,
  };
}

/** A played qualification match: frc1..frc3 beat frc4..frc6 100 to 80, with no score breakdown. */
export function seasonMatch(overrides: Partial<CorpusMatch> = {}): CorpusMatch {
  return {
    matchKey: "2026casj_qm1",
    eventKey: "2026casj",
    compLevel: "qm",
    matchNumber: 1,
    setNumber: 1,
    sortTime: 1_000,
    redTeams: ["frc1", "frc2", "frc3"],
    blueTeams: ["frc4", "frc5", "frc6"],
    redSurrogates: [],
    blueSurrogates: [],
    redDqs: [],
    blueDqs: [],
    winner: "red",
    winnerImputed: false,
    redScore: 100,
    blueScore: 80,
    redRpEarned: 2,
    blueRpEarned: 0,
    hasScoreBreakdown: false,
    scoreBreakdownRaw: null,
    videoKey: null,
    ...overrides,
  };
}

/** `seasonMatch` with no result yet. */
export function unplayedMatch(overrides: Partial<CorpusMatch> = {}): CorpusMatch {
  return seasonMatch({ winner: null, redScore: null, blueScore: null, redRpEarned: null, blueRpEarned: null, ...overrides });
}

/** A fresh corpus in its own temp folder. `close` also removes the folder. */
export function openTempCorpus(): { db: Corpus; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-test-"));
  const db = openCorpus(join(dir, "corpus.sqlite"));
  return {
    db,
    close: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Gives every test of the enclosing describe its own temp corpus, handed to `assign` before the test. */
export function useTempCorpus(assign: (db: Corpus) => void): void {
  let corpus: ReturnType<typeof openTempCorpus>;
  beforeEach(() => {
    corpus = openTempCorpus();
    assign(corpus.db);
  });
  afterEach(() => corpus.close());
}

/** Every upload through the mocked `putObject` whose key starts with `prefix`, in upload order. */
export function puts(prefix = ""): { key: string; body: string }[] {
  return vi
    .mocked(putObject)
    .mock.calls.map(([, key, body]) => ({ key: key as string, body: String(body) }))
    .filter((put) => put.key.startsWith(prefix));
}

export function putKeys(): string[] {
  return puts().map((put) => put.key);
}
