/** How irregular the years of office space and of all work space are. */

import { WORK_USES } from '../../../reference/lib/uses';
import { yearOf } from '../../lib/days';
import type { FamilyModule, Reading } from '../../lib/form';
import { between, IRREGULARITY_CELLS, irregularityOf } from '../irregularity';
import { yearsOf } from '../ranges';
import { floorItems, flowReadings } from './counted';
import { sizeAt } from './shares';

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/**
 * The three measures of a flow by year, ranged by those of its lows and of its highs. All three are
 * over the value's own squares: `squaresPerYear` is the sum of the squared square feet of what the
 * flow counts, a year.
 */
export function irregularFlow(
  line: string,
  readings: Reading[],
  squaresPerYear: number
): Reading[] {
  const read = (end: 'value' | 'low' | 'high') =>
    irregularityOf(
      readings.map((r) => r[end]!),
      squaresPerYear
    );
  const [value, low, high] = [read('value'), read('low'), read('high')];
  const total = (of: 'n' | 'unsized' | 'estimated') => sum(readings.map((r) => r[of] ?? 0));
  return IRREGULARITY_CELLS.map(([cell, key]) => ({
    ...between(line, cell, value[key], [low[key], high[key]], total('n')),
    unsized: total('unsized'),
    estimated: total('estimated')
  }));
}

const FLOWS = [
  { id: 'office', name: 'office space', uses: ['office'] },
  { id: 'all', name: 'all work space', uses: WORK_USES }
] as const;
const LINES = FLOWS.flatMap(({ id, name, uses }) =>
  (['authorised', 'completed'] as const).map((step) => ({
    id: `work/irregular-${id}-${step}`,
    title: `Irregularity of ${name} ${step}`,
    step,
    uses
  }))
);

export const irregularity: FamilyModule = {
  lines: LINES.map(({ id, title }) => ({
    id,
    family: 'work',
    title,
    yearly: false,
    manyRecords: false,
    needs: ['floor-area', 'buildings-without-homes']
  })),
  read(history, context) {
    const years = yearsOf(context);
    const within = new Set(years);
    return LINES.flatMap(({ id, step, uses }) => {
      const items = floorItems(history, step, uses);
      const squares = items
        .filter((i) => within.has(yearOf(i.event.when)))
        .map((i) => sizeAt(i, 'squareFeet') ** 2);
      const flow = flowReadings({ line: id, items, context, by: 'year' });
      return irregularFlow(id, flow, sum(squares) / years.length);
    });
  }
};
