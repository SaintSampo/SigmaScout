import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/** Shared score axis and row geometry for the team page match tables. Every mark position derives from here. */

type PublishedTeamSeasonEvent = TeamSeasonArtifact["events"][number];
type PublishedTeamSeasonMatch = PublishedTeamSeasonEvent["matches"][number];
type PredictionKey = "predictedWinner" | "pRedWin" | "predictedRedScore" | "predictedBlueScore";

/** The team page's match row. Prediction fields are optional so a row without them shows "No prediction", not `NaN`. */
export type TeamSeasonMatch = Omit<PublishedTeamSeasonMatch, PredictionKey> & Partial<Pick<PublishedTeamSeasonMatch, PredictionKey>>;
/** The team page's event row. */
export type TeamSeasonEvent = Omit<PublishedTeamSeasonEvent, "matches"> & { matches: TeamSeasonMatch[] };

/** All four prediction fields, or `undefined`. Checks presence, since 0 is a valid value. */
export function teamRowPrediction(
  match: Pick<TeamSeasonMatch, PredictionKey>
): { predictedWinner: "red" | "blue"; pRedWin: number; predictedRedScore: number; predictedBlueScore: number } | undefined {
  if (match.predictedWinner === undefined || match.pRedWin === undefined || match.predictedRedScore === undefined || match.predictedBlueScore === undefined) {
    return undefined;
  }
  return { predictedWinner: match.predictedWinner, pRedWin: match.pRedWin, predictedRedScore: match.predictedRedScore, predictedBlueScore: match.predictedBlueScore };
}

/**
 * Row slot heights, also passed to `.match-row-grid` as CSS variables. `LINE_H`
 * is the 21px roster pill plus 1px; `LABEL_H` is the 12px label line rounded up.
 */
export const MATCH_ROW_GRID = {
  LABEL_H: 16,
  LINE_H: 22,
} as const;

/**
 * `Y_RED` and `Y_BLUE` put each band level with that alliance's team numbers.
 * That only reads well with the zebra row tint; without it, rework the geometry.
 */
const PLOT_H: number = MATCH_ROW_GRID.LABEL_H + MATCH_ROW_GRID.LINE_H * 2;
const BAND_H = 8;
const Y_RED: number = MATCH_ROW_GRID.LABEL_H + (MATCH_ROW_GRID.LINE_H - BAND_H) / 2;
const Y_BLUE: number = MATCH_ROW_GRID.LABEL_H + MATCH_ROW_GRID.LINE_H + (MATCH_ROW_GRID.LINE_H - BAND_H) / 2;

export const MATCH_GEOMETRY = {
  BAND_H,
  DOT_H: 12,
  TICK_H: 14,
  PLOT_H,
  Y_RED,
  Y_BLUE,
} as const;

export interface AllianceMarkPositions {
    /** The other positions derive from this. */
  centre: number;
  bandTop: number;
  tickTop: number;
  dotTop: number;
}

/** All tops derive from one `centre` so they cannot drift apart. */
export function allianceMarkPositions(yBand: number): AllianceMarkPositions {
  const centre = yBand + MATCH_GEOMETRY.BAND_H / 2;
  return {
    centre,
    bandTop: centre - MATCH_GEOMETRY.BAND_H / 2,
    tickTop: centre - MATCH_GEOMETRY.TICK_H / 2,
    dotTop: centre - MATCH_GEOMETRY.DOT_H / 2,
  };
}

export interface AxisDomain {
  min: number;
  max: number;
}

/** Plot width in px, wider than a phone, so the table scrolls sideways. */
export const PLOT_W = 470;

/** For a season with no matches, so the function is total. */
const EMPTY_DOMAIN: AxisDomain = { min: 0, max: 1 };

const DEFAULT_TICK_COUNT = 4;

/** Padding so a mark at the edge is not clipped. */
const DOMAIN_PADDING_RATIO = 0.05;
/** Keeps a tight range from getting almost no padding. */
const MIN_DOMAIN_PADDING = 10;

/** Scores cannot be negative, so padding stops at zero. The axis is not otherwise zero anchored. */
const DOMAIN_FLOOR = 0;

/** Padding shared with `eventMatchAxis.ts`, so event and team axes pad alike. */
export function padAxisDomain(min: number, max: number): AxisDomain {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return EMPTY_DOMAIN;
  }

  const range = max - min;
  const padding = Math.max(range * DOMAIN_PADDING_RATIO, MIN_DOMAIN_PADDING);
  return { min: Math.max(DOMAIN_FLOOR, min - padding), max: max + padding };
}

/**
 * One domain for the whole season, scheduled matches included, so rows compare
 * and the axis stays put. Includes the Match Band edges so no band runs off.
 */
export function computeAxisDomain(events: readonly TeamSeasonEvent[]): AxisDomain {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  const consider = (value: number): void => {
    if (value < min) min = value;
    if (value > max) max = value;
  };

  for (const event of events) {
    for (const match of event.matches) {
      const prediction = teamRowPrediction(match);
      if (prediction !== undefined) {
        consider(prediction.predictedRedScore);
        consider(prediction.predictedBlueScore);

        const redSd = match.redMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, match.redMatchBandVariance)) : 0;
        const blueSd = match.blueMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, match.blueMatchBandVariance)) : 0;
        consider(prediction.predictedRedScore - redSd);
        consider(prediction.predictedRedScore + redSd);
        consider(prediction.predictedBlueScore - blueSd);
        consider(prediction.predictedBlueScore + blueSd);
      }

      if (match.actualRedScore !== undefined) consider(match.actualRedScore);
      if (match.actualBlueScore !== undefined) consider(match.actualBlueScore);
    }
  }

  return padAxisDomain(min, max);
}

export function scaleToPlot(value: number, domain: AxisDomain, plotWidth: number): number {
  const range = domain.max - domain.min;
  if (range === 0) return plotWidth / 2;
  return ((value - domain.min) / range) * plotWidth;
}

/** Evenly spaced rounded ticks, both ends included. */
export function axisTicks(domain: AxisDomain, tickCount: number = DEFAULT_TICK_COUNT): number[] {
  if (domain.max === domain.min) return [Math.round(domain.min)];
  const step = (domain.max - domain.min) / (tickCount - 1);
  return Array.from({ length: tickCount }, (_, index) => Math.round(domain.min + step * index));
}
