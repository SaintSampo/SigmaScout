/** The winner prediction stream digest that baselines and replay gates compare against. */

import { createHash } from "node:crypto";
import type { PredictionRecord } from "./replay.js";

/**
 * SHA-256 over one `[matchKey, pRedWin, redScore, blueScore]` JSON line per
 * prediction. Never round the numbers: the digest proves exact reproduction.
 */
export function computePredictionStreamDigest(records: readonly PredictionRecord[]): string {
  const lines = records.map((r) =>
    JSON.stringify([r.match.matchKey, r.prediction.pRedWin, r.prediction.redScore, r.prediction.blueScore])
  );
  const serialized = lines.join("\n");
  return createHash("sha256").update(serialized).digest("hex");
}
