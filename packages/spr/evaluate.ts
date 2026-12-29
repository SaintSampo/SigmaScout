/**
 * Walk forward evaluation: predict, then update, over every match in time order.
 * Only `scoreYears` are scored; earlier seasons warm the state. Accuracy and Brier use
 * the shared rules in `packages/core/scoring/brier.ts`.
 */
import { accuracyCall, outcomeTarget } from "../core/scoring/brier.js";
import { isSurrogateAffected, type BprMatch } from "./data.js";
import { BprModel, type BprParams } from "./model.js";

export interface Stats {
  n: number;
  ties: number;
  /** Correct calls. Ties are in neither count. */
  correct: number;
  decided: number;
  /** Predictions of exactly 0.5: a miss for accuracy, counted here too. */
  noCall: number;
  brier: number;
  logLoss: number;
}

export interface EvalResult {
  perYear: Map<number, Stats>;
  overall: Stats;
  /** Accuracy over decided (non-tie) matches. */
  accuracy: number;
  brier: number;
  logLoss: number;
}

const empty = (): Stats => ({
  n: 0,
  ties: 0,
  correct: 0,
  decided: 0,
  noCall: 0,
  brier: 0,
  logLoss: 0,
});

function accumulate(s: Stats, pRed: number, winner: BprMatch["winner"]): void {
  s.n += 1;
  const target = outcomeTarget(winner);
  if (winner === "tie") s.ties += 1;
  if (pRed === 0.5) s.noCall += 1;

  // `null` means a tie (excluded). A 0.5 prediction is a miss.
  const call = accuracyCall({ pRedWin: pRed, actualWinner: winner });
  if (call !== null) {
    s.decided += 1;
    if (call) s.correct += 1;
  }

  s.brier += (pRed - target) ** 2;
  s.logLoss += -(target * Math.log(pRed) + (1 - target) * Math.log(1 - pRed));
}

export interface RunOptions {
  /** Only score matches in these years. State is built from all matches. */
  scoreYears: ReadonlySet<number>;
  /** Restrict scoring to qualification matches only. */
  qualsOnly?: boolean;
  /** Stop stepping entirely once past this year (no later-season match is read). */
  stopAfterYear?: number;
  /** Feed the model unadjusted alliance scores instead of foul-adjusted ones. */
  useRawScore?: boolean;
  /** Called for every scored match, after the prediction and before the update. */
  onScored?: (m: BprMatch, pRed: number) => void;
}

export function runEval(
  matches: readonly BprMatch[],
  params: BprParams,
  opts: RunOptions,
): EvalResult {
  const model = new BprModel(params);
  const perYear = new Map<number, Stats>();
  const overall = empty();

  for (const m of matches) {
    if (opts.stopAfterYear !== undefined && m.year > opts.stopAfterYear) break;

    const isElim = m.compLevel !== "qm";
    const pred = model.predict(m.redTeams, m.blueTeams, m.year, isElim);
    const outcome = m.winner === "red" ? 1 : m.winner === "blue" ? 0 : 0.5;

    // A surrogate match is not scored, but is still predicted and updated on.
    const scored =
      opts.scoreYears.has(m.year) &&
      (opts.qualsOnly !== true || m.compLevel === "qm") &&
      !isSurrogateAffected(m);
    if (scored) {
      let y = perYear.get(m.year);
      if (y === undefined) {
        y = empty();
        perYear.set(m.year, y);
      }
      accumulate(y, pred.pRed, m.winner);
      accumulate(overall, pred.pRed, m.winner);
      opts.onScored?.(m, pred.pRed);
    }

    model.update(
      m.redTeams,
      m.blueTeams,
      m.year,
      opts.useRawScore === true ? m.redRaw : m.redOut,
      opts.useRawScore === true ? m.blueRaw : m.blueOut,
      m.redFoul,
      m.blueFoul,
      outcome,
      isElim,
      pred,
    );
  }

  return {
    perYear,
    overall,
    accuracy: overall.decided > 0 ? overall.correct / overall.decided : 0,
    brier: overall.n > 0 ? overall.brier / overall.n : 0,
    logLoss: overall.n > 0 ? overall.logLoss / overall.n : 0,
  };
}

export function formatResult(r: EvalResult, label: string): string {
  const lines: string[] = [`${label}`];
  lines.push("  year      n  accDen   ties  noCall   acc%    brier   logloss");
  for (const y of [...r.perYear.keys()].sort((a, b) => a - b)) {
    const s = r.perYear.get(y);
    if (s === undefined) continue;
    const acc = s.decided > 0 ? (100 * s.correct) / s.decided : 0;
    lines.push(
      `  ${y}  ${String(s.n).padStart(6)}  ${String(s.decided).padStart(6)}  ` +
        `${String(s.ties).padStart(5)}  ${String(s.noCall).padStart(6)}  ` +
        `${acc.toFixed(2).padStart(6)}  ${(s.brier / s.n).toFixed(4)}  ` +
        `${(s.logLoss / s.n).toFixed(4)}`,
    );
  }
  lines.push(
    `  TOTAL ${String(r.overall.n).padStart(6)}  ${String(r.overall.decided).padStart(6)}  ` +
      `${String(r.overall.ties).padStart(5)}  ${String(r.overall.noCall).padStart(6)}  ` +
      `${(100 * r.accuracy).toFixed(2).padStart(6)}  ${r.brier.toFixed(4)}  ` +
      `${r.logLoss.toFixed(4)}`,
  );
  return lines.join("\n");
}
