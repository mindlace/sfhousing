/** Buildings with homes that hold another use, and the share of their floor that it takes. */

import { FLOOR_USES } from '../../../reference/lib/uses';
import {
  hasHomes,
  homesOf,
  type FamilyModule,
  type Line,
  type MeasureContext,
  type Reading,
  type Thing
} from '../../lib/form';
import { reading } from '../ranges';
import { HOMES } from '../size';
import {
  atMiddle,
  behind,
  holding,
  readAuthorised,
  shareOf,
  shareOfFloor,
  type End
} from './shares';

/** Space of unknown use is another use too. */
const OTHER_USES = FLOOR_USES.filter((use) => use !== 'housing');

const line = (id: string, title: string): Line => ({
  id: `work/${id}`,
  family: 'work',
  title,
  yearly: false,
  manyRecords: true,
  needs: ['floor-area']
});

/**
 * Whether a building is mixed needs no size. The share of floor is over the buildings with a size
 * for each use they hold, and one whose floor another permit holds is neither in it nor unsized.
 * `withUnsized` takes in the others, with the middle size of the group where one lacks a size.
 */
function readMixed(
  things: Thing[],
  end: End,
  context: MeasureContext,
  withUnsized = false
): Reading[] {
  const groups = HOMES.map(([cell], group) => ({
    cell,
    own: things.filter(
      (thing) => hasHomes(thing) && HOMES.findIndex(([, most]) => homesOf(thing)! <= most) === group
    )
  }));
  return [
    ...groups.map(({ cell, own }) => {
      const share = shareOf(holding(own, OTHER_USES).length, own.length);
      return reading('work/mixed-buildings', cell, share, own.length);
    }),
    ...groups.map(({ cell, own }) => {
      const sized = own.filter((thing) => !holding([thing], FLOOR_USES)[0].unsized);
      const [other, housing] = [OTHER_USES, ['housing'] as const].map((uses) =>
        withUnsized ? atMiddle(holding(own, uses), holding(sized, uses)) : holding(sized, uses)
      );
      const share = shareOfFloor(other, housing, end, context);
      return {
        ...reading('work/mixed-floor', cell, share, own.length),
        ...behind(holding(own, FLOOR_USES))
      };
    })
  ];
}

export const mixed: FamilyModule = {
  lines: [
    line('mixed-buildings', 'Share of buildings with homes that hold another use, by homes'),
    line('mixed-floor', 'Share of the floor of buildings with homes in other uses, by homes')
  ],
  read: (history, context) =>
    readAuthorised(history, context, (things, end) => readMixed(things, end, context), [
      (things) => readMixed(things, 'squareFeet', context, true)
    ])
};
