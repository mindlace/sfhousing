/** How close a spread of runs comes to one number: the continuous ranked probability score. */

/** `sorted` from least to greatest, not empty; `share` of 0 to 1. Linear between ranks. */
export function quantile(sorted: number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.ceil(at);
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below);
}

/** mean |x - y| less half the mean |x - x'| over all pairs of runs; 0 is exact, lower is better. */
export function crps(runs: number[], truth: number): number {
  const sorted = [...runs].sort((a, b) => a - b);
  const n = sorted.length;
  let miss = 0;
  // Over sorted runs, the sum of |x - x'| over all pairs is twice the sum of x by its rank, with
  // weights that add to 0; taking the least run off each x keeps equal runs exactly apart by 0.
  let spread = 0;
  for (let i = 0; i < n; i++) {
    miss += Math.abs(sorted[i] - truth);
    spread += (2 * i - n + 1) * (sorted[i] - sorted[0]);
  }
  return miss / n - spread / (n * n);
}
