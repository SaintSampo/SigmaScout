/**
 * Ratings read as whole numbers. A ± of 63 means the second decimal of
 * 400.26 carries no information, and printing it claims precision the model
 * does not have.
 */
export function formatRatingNumber(value: number): string {
  // `+ 0` turns a rounded -0 into 0 so a tiny negative never prints "-0".
  return String(Math.round(value) + 0);
}

/** `400 ± 63`, or just `400` when the algorithm publishes no Sigma. */
export function formatRating(value: number, sigma?: number): string {
  return sigma === undefined ? formatRatingNumber(value) : `${formatRatingNumber(value)} ± ${formatRatingNumber(sigma)}`;
}
