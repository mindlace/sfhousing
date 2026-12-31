/** Buildings with homes that hold another use, and the share of their floor that it takes. */

import { FLOOR_USES, WORK_USES } from '../../../reference/lib/uses';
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
import { middlesOf, type Counted, type Place } from './counted';
import {
  behind,
  holding,
  readAuthorised,
  shareOf,
  shareOfFloor,
  sizeAt,
  withGain,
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

/** The floor of buildings in other uses, and in housing. */
interface Split {
  other: Counted[];
  housing: Counted[];
}

const floorOf = (items: Counted[]): number =>
  items.reduce((sum, i) => sum + sizeAt(i, 'squareFeet'), 0);

/** The buildings with a size for each use they hold. */
function splitOfSized(own: Thing[]): Split {
  const sized = own.filter((thing) => !holding([thing], FLOOR_USES)[0]?.unsized);
  return { other: holding(sized, OTHER_USES), housing: holding(sized, ['housing']) };
}

/**
 * All the buildings, each that lacks a size with what it may gain: the `side` named first, and the
 * other what a known total leaves. Where homes have no size and the building has floor on
 * `unknown`, that floor is all of the side named, so that it counts once.
 */
function splitOfAll(own: Thing[], side: keyof Split, middles: Map<Place, number>): Split {
  const USES_OF = { other: OTHER_USES, housing: ['housing'] } as const;
  const opposite = side === 'other' ? 'housing' : 'other';
  const split: Split = { other: [], housing: [] };
  for (const thing of own) {
    const [homes] = holding([thing], ['housing']);
    const isOpen = homes?.unsized === true && homes.unsaid > 0;
    if (isOpen && side === 'housing') {
      split.housing.push(...withGain([homes], middles));
      split.other.push(...holding([thing], WORK_USES));
      continue;
    }
    const known = holding([thing], USES_OF[side]);
    const grown = withGain(known, middles);
    const gained = floorOf(grown) - floorOf(known);
    const left = isOpen ? 0 : Math.max(0, (known[0]?.left ?? Infinity) - gained);
    split[side].push(...grown);
    split[opposite].push(...withGain(holding([thing], USES_OF[opposite]), middles, left));
  }
  return split;
}

/** The sized buildings it takes for the middle of a group of its own. */
const LEAST_SIZED = 5;

/** The middle size of each use in the group; of too few, that of all buildings with homes. */
function middlesIn(group: Counted[], ofAll: Map<Place, number>): Map<Place, number> {
  const own = [...middlesOf(group)].filter(
    ([place]) => group.filter((i) => i.places.includes(place)).length >= LEAST_SIZED
  );
  return new Map([...ofAll, ...own]);
}

/**
 * Whether a building is mixed needs no size. The share of floor is over the buildings with a size
 * for each use they hold, and one whose floor another permit holds is neither in it nor unsized.
 * `side` takes in the others too, as `splitOfAll` has them.
 */
function readMixed(
  things: Thing[],
  end: End,
  context: MeasureContext,
  side?: keyof Split
): Reading[] {
  const withHomes = things.filter(hasHomes);
  const ofAll = middlesOf(holding(withHomes, FLOOR_USES));
  const groups = HOMES.map(([cell], group) => ({
    cell,
    own: withHomes.filter(
      (thing) => HOMES.findIndex(([, most]) => homesOf(thing)! <= most) === group
    )
  }));
  return [
    ...groups.map(({ cell, own }) => {
      const share = shareOf(holding(own, OTHER_USES).length, own.length);
      return reading('work/mixed-buildings', cell, share, own.length);
    }),
    ...groups.map(({ cell, own }) => {
      const all = holding(own, FLOOR_USES);
      const { other, housing } = side
        ? splitOfAll(own, side, middlesIn(all, ofAll))
        : splitOfSized(own);
      const share = shareOfFloor(other, housing, end, context);
      return { ...reading('work/mixed-floor', cell, share, own.length), ...behind(all) };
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
      (things) => readMixed(things, 'squareFeet', context, 'other'),
      (things) => readMixed(things, 'squareFeet', context, 'housing')
    ])
};
