/**
 * What homes, and a garage made into homes, take where no source gives their size: the middle of
 * those of about as many homes that have one. Each says that it is an estimate, and its low and
 * high are what one in ten of those were under and over.
 */

import type { FloorSize } from '../lib/form';
import { quantile } from '../score/crps';

/** The most homes of each group. */
const HOMES_GROUPS = [1, 4, 19, 49, 99, Infinity];
const GARAGE_GROUPS = [1, 2, Infinity];
/** Fewer than this give no middle. */
const LEAST_SIZED = 15;

interface Middle {
  low: number;
  middle: number;
  high: number;
}

/** The middle and the ends of the group that `homes` is in, worked out when one is asked for. */
function middles(
  what: string,
  groups: readonly number[],
  sized: { homes: number; value: number }[]
): (homes: number) => Middle {
  const groupOf = (homes: number): number => groups.findIndex((most) => homes <= most);
  const found = new Map<number, Middle>();
  return (homes) => {
    const group = groupOf(homes);
    const held = found.get(group);
    if (held) return held;
    const values = sized.filter((s) => groupOf(s.homes) === group).map((s) => s.value);
    if (values.length < LEAST_SIZED)
      throw new Error(
        `${what} of ${homes}: ${values.length} of about as many homes have a size, and an ` +
          `estimate takes ${LEAST_SIZED}`
      );
    values.sort((a, b) => a - b);
    const made = {
      low: quantile(values, 0.1),
      middle: quantile(values, 0.5),
      high: quantile(values, 0.9)
    };
    found.set(group, made);
    return made;
  };
}

/** Whether a size is one of the estimates here, and no source gives it. */
export const isEstimate = ({ from }: FloorSize): boolean =>
  from.some((id) => id.startsWith('estimate:'));

/** `times` the middle in whole square feet, with a low and a high on either side of it. */
function estimated({ low, middle, high }: Middle, times: number, from: string): FloorSize {
  const squareFeet = Math.max(1, Math.round(times * middle));
  return {
    squareFeet,
    low: Math.min(Math.round(times * low), squareFeet - 1),
    high: Math.max(Math.round(times * high), squareFeet + 1),
    mark: 'estimated',
    source: 'roll-change',
    from: [from]
  };
}

/**
 * Housing of a building whose homes are counted and whose floor is not. It knows no years: made from
 * buildings of 2005 to 2025, as floor.ts has it, it reads high for one of before 2005.
 */
export function homesEstimate(
  sized: { homes: number; housing: number }[]
): (homes: number) => FloorSize {
  const perHome = middles(
    'a building',
    HOMES_GROUPS,
    sized.map(({ homes, housing }) => ({ homes, value: housing / homes }))
  );
  return (homes) => estimated(perHome(homes), homes, 'estimate:homes');
}

/** Homes made from a garage or storage, by the job: most state no homes, and still take floor. */
export function garageEstimate(
  sized: { homes: number; squareFeet: number }[]
): (homes: number) => FloorSize {
  const perJob = middles(
    'a garage made into homes',
    GARAGE_GROUPS,
    sized.map(({ homes, squareFeet }) => ({ homes, value: squareFeet }))
  );
  return (homes) => estimated(perJob(homes), 1, 'estimate:garage');
}
