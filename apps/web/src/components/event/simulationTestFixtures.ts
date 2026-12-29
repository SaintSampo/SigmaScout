import type { EventArtifact, PublishedPreScheduleArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * `EventArtifact` fixtures shared by the Simulation tab tests. Not a test file:
 * importing one test file from another would run its `describe` and stubs again.
 * The shapes are adversarial and exist in no single real artifact.
 */

const BASE_PREAMBLE = {
  schemaVersion: 1,
  generation: "gen-1",
  computedAt: "2026-08-31T00:00:00.000Z",
  algorithmId: "spr",
  algorithmVersion: "2.1.0+tuned-2026-08",
};

export function baseArtifact(overrides: Partial<EventArtifact> = {}): EventArtifact {
  return {
    ...BASE_PREAMBLE,
    eventKey: "2024test",
    season: 2024,
    matches: [],
    upcoming: [],
    teams: [],
    ...overrides,
  } as EventArtifact;
}

export function playedQualRow(overrides: Record<string, unknown> = {}) {
  return {
    matchKey: "2024test_qm1",
    compLevel: "qm" as const,
    setNumber: 1,
    matchNumber: 1,
    redTeams: ["frc1"],
    blueTeams: ["frc2"],
    predictedWinner: "red" as const,
    pRedWin: 0.6,
    predictedRedScore: 100,
    predictedBlueScore: 90,
    actualWinner: "red" as const,
    actualRedScore: 105,
    actualBlueScore: 88,
    ...overrides,
  };
}

export function upcomingQualRow(overrides: Record<string, unknown> = {}) {
  return {
    matchKey: "2024test_qm2",
    compLevel: "qm" as const,
    setNumber: 1,
    matchNumber: 2,
    redTeams: ["frc1"],
    blueTeams: ["frc2"],
    predictedWinner: "red" as const,
    pRedWin: 0.6,
    predictedRedScore: 100,
    predictedBlueScore: 90,
    ...overrides,
  };
}

export const BOTH_PMFS = { redRpPmf: [0.2, 0.3, 0.5], blueRpPmf: [0.4, 0.3, 0.3] };

/**
 * A small schema valid presim sidecar: two teams, baked histograms that each
 * have `roster.length` entries and sum to `baked.draws`. `scheduleCount: 17`
 * is unlike `draws`, so a test on the rendered count cannot pass by chance.
 */
export function preScheduleArtifact(overrides: Record<string, unknown> = {}): PublishedPreScheduleArtifact {
  return {
    ...BASE_PREAMBLE,
    eventKey: "2024test",
    season: 2024,
    pricedFrom: "current-state" as const,
    matchesPerTeam: 12,
    roster: ["frc1", "frc2"],
    scheduleCount: 17,
    baked: {
      draws: 100,
      // Uneven on purpose, so a decoded result differs from a placeholder.
      histograms: [
        [70, 30],
        [30, 70],
      ],
    },
    ...overrides,
  } as PublishedPreScheduleArtifact;
}
