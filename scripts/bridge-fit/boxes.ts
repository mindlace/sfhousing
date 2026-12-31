// What the bridges' lists of checks share: boxes and places, and how a check is typed.
import type { Pair } from '../../src/lib/map/bridges/parts';
import type { Box, PartCheck } from './fit';

/** A check as it is typed; its least `seen` comes from what was measured. */
export type Look = Omit<PartCheck, 'leastSeen'>;

export const SOLID_M = 0.3;
export const STEELWORK_M = 0.5;

/** What a check may fall short of the share of cells that was seen, per cent. */
const SEEN_LESS = 1;

/** The checks with the least each must see, `seen` in per cent by their names. */
export const checksOf = (
  looks: readonly Look[],
  seen: Readonly<Record<string, number>>
): PartCheck[] =>
  looks.map((look) => ({ ...look, leastSeen: (seen[look.name] - SEEN_LESS) / 100 }));

/** From `from` to `to` in steps of at most `step`. */
export function steps([from, to]: Pair, step: number): Pair[] {
  const count = Math.ceil((to - from) / step - 1e-9);
  return Array.from({ length: count }, (_, i): Pair => [
    from + ((to - from) * i) / count,
    from + ((to - from) * (i + 1)) / count
  ]);
}

export const both = (u: Pair, v: Pair, z: Pair): Box => ({ u, v, z, eachSide: true });
