/**
 * The offline publisher, for tests that compare a live merge with what `publish.ts` builds.
 *
 * It is loaded by a runtime `import()` with a non-literal specifier and typed here by hand.
 * A static or type-only import of `packages/harness/publish.ts` would add it to the Worker's
 * tsc program, where `packages/harness/r2Client.ts` fails under workers-types (node `Buffer`
 * against the Workers body types). vitest still loads and runs it.
 */
import { fileURLToPath } from "node:url";
import type { MatchResult } from "../../../../packages/core/algorithms/types.js";
import type { EventArtifact, TeamSeasonArtifact } from "../../../../packages/harness/pageArtifacts.js";

interface OfflinePublisher {
  buildEventArtifact(params: unknown): EventArtifact;
  buildTeamSeasonArtifact(params: unknown): TeamSeasonArtifact;
  actualBonusFlagsForSeason(stream: readonly MatchResult[], season: number): Map<string, unknown>;
}

// `.href`, not the `URL` object: workers-types' `URL` is not node's `URL`.
export const publisher = (await import(fileURLToPath(new URL("../../../../packages/harness/publish.ts", import.meta.url).href))) as OfflinePublisher;
