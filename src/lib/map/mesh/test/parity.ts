// Self-contained (no imports, no closures over module scope): e2e/bench injects this function's
// source into a page.

/**
 * Mean channel difference between two RGBA screenshots over their building pixels. A building
 * pixel is one where `a` or `b` differs from `ground` by more than `threshold` in some RGB channel;
 * `meanPct` is the mean, over building pixels and their RGB channels, of |a − b| / 255 × 100.
 */
export function parityStats(
  a: Uint8Array | Uint8ClampedArray,
  b: Uint8Array | Uint8ClampedArray,
  ground: Uint8Array | Uint8ClampedArray,
  threshold = 8
): { meanPct: number; buildingPx: number } {
  let buildingPx = 0;
  let sum = 0;
  for (let i = 0; i + 3 < a.length; i += 4) {
    let building = false;
    for (let c = 0; c < 3; c++) {
      if (
        Math.abs(a[i + c] - ground[i + c]) > threshold ||
        Math.abs(b[i + c] - ground[i + c]) > threshold
      ) {
        building = true;
        break;
      }
    }
    if (!building) continue;
    buildingPx++;
    for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c] - b[i + c]);
  }
  return {
    meanPct: buildingPx === 0 ? 0 : (sum / 255 / (buildingPx * 3)) * 100,
    buildingPx
  };
}
