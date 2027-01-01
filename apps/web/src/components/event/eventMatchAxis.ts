import { padAxisDomain, type AxisDomain } from "../team/matchAxis.js";
import { rowPrediction, type EventMatchRow } from "../../../../../packages/client/eventMatchRows.js";

/** The tab's score range: predictions, band ends (clamped later by padding) and actual scores. */
export function computeEventAxisDomain(rows: readonly EventMatchRow[]): AxisDomain {
  let min: number | undefined;
  let max: number | undefined;

  const consider = (value: number): void => {
    if (min === undefined || value < min) min = value;
    if (max === undefined || value > max) max = value;
  };

  for (const row of rows) {
    // An unpriced row adds no predicted score.
    const prediction = rowPrediction(row);
    if (prediction !== undefined) {
      consider(prediction.predictedRedScore);
      consider(prediction.predictedBlueScore);

      const redSd = row.redMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, row.redMatchBandVariance)) : 0;
      const blueSd = row.blueMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, row.blueMatchBandVariance)) : 0;
      consider(prediction.predictedRedScore - redSd);
      consider(prediction.predictedRedScore + redSd);
      consider(prediction.predictedBlueScore - blueSd);
      consider(prediction.predictedBlueScore + blueSd);
    }

    if (row.actualRedScore !== undefined) consider(row.actualRedScore);
    if (row.actualBlueScore !== undefined) consider(row.actualBlueScore);
  }

  // `undefined` becomes NaN, which `padAxisDomain` treats as no data.
  return padAxisDomain(min as number, max as number);
}
