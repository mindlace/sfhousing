// What every bridge's table of sizes shares.
import type { Pair } from './parts';

export interface Sized {
  source: 'scan' | 'drawing' | 'decks' | 'fit' | 'guess';
  from: string;
}

/** Names of the groups that are guesses. */
export function guessesOf(sizes: Readonly<Record<string, Sized>>): string[] {
  return Object.entries(sizes)
    .filter(([, group]) => group.source === 'guess')
    .map(([name]) => name);
}

export const between = (a: number, b: number, share: number): number => a + (b - a) * share;

/** The height at x on a line through rows of (x, z), level past its ends. */
export function heightOn(rows: readonly Pair[], x: number): number {
  const next = rows.findIndex(([at]) => at >= x);
  if (next === 0) return rows[0][1];
  if (next < 0) return rows[rows.length - 1][1];
  const [x0, z0] = rows[next - 1];
  const [x1, z1] = rows[next];
  return z0 + ((z1 - z0) * (x - x0)) / (x1 - x0);
}
