import { fnv1a32 } from '../../src/lib/generator/seed';

/** A stream of numbers in [0, 1). */
export type Rng = () => number;

/** mulberry32. */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The stream every random choice draws from: the same keys give the same numbers. */
export function rngFor(...keys: (string | number)[]): Rng {
  return seededRng(fnv1a32(keys.join(':')));
}
