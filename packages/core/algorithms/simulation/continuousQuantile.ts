/**
 * R type 7 style quantile over binned counts: rank `r`'s mass is spread evenly over
 * `[r-0.5, r+0.5)`, so the result is continuous, within `[0.5, dist.length + 0.5]`.
 *
 * Do not reimplement it: snapping to integer ranks drew locked teams as zero width and made
 * different teams look identical. The result is a percentile edge, never a standard deviation, so
 * never label it with `±`.
 *
 * @param dist  Draw counts (not probabilities); index `i` is rank `i + 1`.
 * @param p     Target percentile in `[0, 1]`.
 * @param draws Total number of draws.
 */
export function continuousQuantile(dist: ArrayLike<number>, p: number, draws: number): number {
  const target = p * draws;
  let cum = 0;
  for (let i = 0; i < dist.length; i++) {
    const m = dist[i];
    if (m === undefined || m === 0) continue;
    if (cum + m >= target) {
      const frac = (target - cum) / m;
      return i + 1 - 0.5 + frac;
    }
    cum += m;
  }
  return dist.length + 0.5;
}
