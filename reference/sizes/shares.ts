/** A figure for several buildings, shared out over them by use. */
import type { Use } from '../lib/uses';

export type UseFloor = Partial<Record<Use, number>>;

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);

/** Parts of a whole by their weights, in whole square feet, that add up to it. */
export function partsOf(whole: number, weights: number[]): number[] {
  const all = sum(weights);
  let [weight, given] = [0, 0];
  return weights.map((w, i) => {
    weight += w;
    const upTo = i === weights.length - 1 ? whole : Math.round((whole * weight) / all);
    const part = upTo - given;
    given = upTo;
    return part;
  });
}

/**
 * Each use goes to the buildings whose permits name it, or to all where none does: whole to one,
 * else by `weightOf`, which is null where it is not known. `unshared` are the buildings of a use that
 * not all of them have a weight for, or that none has any of; they get none of the figure.
 */
export function shareByUse<B extends { uses: Use[] }>(
  byUse: UseFloor,
  buildings: B[],
  weightOf: (b: B, use: Use) => number | null
): { shares: Map<B, UseFloor>; unshared: Set<B> } {
  const shares = new Map<B, UseFloor>();
  const unshared = new Set<B>();
  for (const [use, floor] of Object.entries(byUse) as [Use, number][]) {
    const naming = buildings.filter((b) => b.uses.includes(use));
    const to = naming.length > 0 ? naming : buildings;
    const weights = to.length > 1 ? to.map((b) => weightOf(b, use)) : [1];
    if (weights.includes(null) || weights.every((w) => w === 0)) {
      for (const b of to) unshared.add(b);
      continue;
    }
    partsOf(floor, weights.map(Number)).forEach((part, i) =>
      shares.set(to[i], { ...shares.get(to[i]), [use]: part })
    );
  }
  for (const b of unshared) shares.delete(b);
  return { shares, unshared };
}
