/** How large the buildings without homes are, and how much work space the largest buildings hold. */

import { WORK_USES } from '../../../reference/lib/uses';
import { REACH } from '../../../reference/sizes/range';
import type { FamilyModule, Line, Reading, Thing } from '../../lib/form';
import { largest, SHARES } from '../irregularity';
import { reading } from '../ranges';
import { isWithoutHomes, middlesOf } from './counted';
import { behind, holding, readAuthorised, shareOf, sizeAt, withGain, type End } from './shares';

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

/**
 * The buildings without homes, each with a total in the group its size falls in. One of no floor, as
 * a garage, is none of them. `chance` puts those with no total in the groups too, as the others
 * fall: as many in each as are expected there, and so many standard errors more or less.
 */
function bySize(things: Thing[], end: End, chance: number | null = null): Reading[] {
  const own = things.filter((t) => isWithoutHomes(t) && t.floor?.total?.squareFeet !== 0);
  const totals = own.flatMap(({ floor }) => floor?.total?.[end] ?? []);
  const groups = totals.map((total) => SIZES.findIndex(([, under]) => total < under));
  const unsized = own.filter(({ floor }) => !floor?.total && !floor?.sameAs).length;
  return SIZES.map(([cell], group) => {
    const held = groups.filter((g) => g === group).length;
    let share = shareOf(held, groups.length);
    if (chance !== null && share !== null) {
      const more = unsized * share + chance * Math.sqrt(unsized * share * (1 - share));
      share = (held + Math.min(unsized, Math.max(0, more))) / (groups.length + unsized);
    }
    return { ...reading('work/buildings-by-size', cell, share, own.length), unsized };
  });
}

/** `most` adds what each building that lacks a size may gain, held to so many square feet. */
function largestShare(things: Thing[], end: End, most = 0): Reading[] {
  const working = holding(things, WORK_USES);
  const items = most > 0 ? withGain(working, middlesOf(working), most) : working;
  const sizes = items.map((item) => sizeAt(item, end)).filter((sqft) => sqft > 0);
  return SHARES.map((percent) => ({
    ...reading('work/largest-share', `${percent}%`, largest(sizes, percent), 0),
    ...behind(working)
  }));
}

export const size: FamilyModule = {
  lines: [
    line('buildings-by-size', 'Share of buildings without homes authorised, by square feet'),
    line('largest-share', 'Share of work space authorised in the largest buildings that hold any')
  ],
  read: (history, context) => [
    ...readAuthorised(history, context, bySize, [
      (things) => bySize(things, 'squareFeet', -REACH),
      (things) => bySize(things, 'squareFeet', REACH)
    ]),
    ...readAuthorised(history, context, largestShare, [
      (things) => largestShare(things, 'squareFeet', Infinity),
      // At next to no floor they raise the share: more buildings are among the largest.
      (things) => largestShare(things, 'squareFeet', 1)
    ])
  ]
};
