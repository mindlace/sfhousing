/** mulberry32: the same seed gives the same draws, each in [0, 1). */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Above this, exp(-mean) nears the smallest number there is, so a mean is drawn in parts. */
const PART = 500;

export function poisson(mean: number, draw: () => number): number {
  let count = 0;
  for (let left = mean; left > 0; left -= PART) {
    const floor = Math.exp(-Math.min(left, PART));
    for (let product = draw(); product > floor; product *= draw()) count += 1;
  }
  return count;
}

export function pick<T>(items: readonly T[], draw: () => number): T {
  if (items.length === 0) throw new Error('nothing to pick from');
  return items[Math.floor(draw() * items.length)];
}
