/** How large the buildings without homes are, and how much work space the largest buildings hold. */

import { WORK_USES } from '../../../reference/lib/uses';
import type { FamilyModule, Line } from '../../lib/form';
import { largest, SHARES } from '../irregularity';
import { reading } from '../ranges';
import { isWithoutHomes } from './counted';
import { behind, holding, readAuthorised, shareOf, sizeAt } from './shares';

/** A group of sizes by its name and the square feet all of its buildings are under. */
const SIZES: [name: string, under: number][] = [
  ['under 1,000', 1000],
  ['1,000-4,999', 5000],
  ['5,000-24,999', 25_000],
  ['25,000-99,999', 100_000],
  ['100,000-499,999', 500_000],
  ['500,000+', Infinity]
];

const line = (id: string, title: string): Line => ({
  id: `work/${id}`,
  family: 'work',
  title,
  yearly: false,
  manyRecords: true,
  needs: ['floor-area', 'buildings-without-homes']
});

export const size: FamilyModule = {
  lines: [
    line('buildings-by-size', 'Share of buildings without homes authorised, by square feet'),
    line('largest-share', 'Share of work space authorised in the largest buildings that hold any')
  ],
  read: (history, context) =>
    readAuthorised(history, context, (things, end) => {
      const own = things.filter(isWithoutHomes);
      const totals = own.flatMap(({ floor }) => floor?.total?.[end] ?? []);
      const groups = totals.map((total) => SIZES.findIndex(([, under]) => total < under));
      const unsized = own.filter(({ floor }) => !floor?.total && !floor?.sameAs).length;
      const working = holding(things, WORK_USES);
      const sizes = working.map((item) => sizeAt(item, end)).filter((sqft) => sqft > 0);
      return [
        ...SIZES.map(([cell], group) => ({
          ...reading(
            'work/buildings-by-size',
            cell,
            shareOf(groups.filter((g) => g === group).length, groups.length),
            own.length
          ),
          unsized
        })),
        ...SHARES.map((percent) => ({
          ...reading('work/largest-share', `${percent}%`, largest(sizes, percent), 0),
          ...behind(working)
        }))
      ];
    })
};
