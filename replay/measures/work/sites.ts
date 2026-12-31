/** What stood where work space was built, and where homes took the place of work space. */

import { WORK_USES } from '../../../reference/lib/uses';
import {
  eventOf,
  hasHomes,
  type CannotSay,
  type EarlierUse,
  type FamilyModule,
  type Line,
  type MeasureContext,
  type Project,
  type Reading,
  type ReplayedHistory,
  type Thing
} from '../../lib/form';
import { reading } from '../ranges';
import { EARLIER_USES } from '../sites';
import { floorItems, flowReadings, isWithoutHomes, middlesOf, type Counted } from './counted';
import {
  behind,
  holding,
  readAuthorised,
  shareOf,
  shareOfFloor,
  withGain,
  type End
} from './shares';

const line = (id: string, title: string, manyRecords: boolean, needs: CannotSay[]): Line => ({
  id: `work/${id}`,
  family: 'work',
  title,
  yearly: false,
  manyRecords,
  needs: ['floor-area', ...needs]
});

/**
 * By what the site held; a building whose site is unknown is in no share. `gains` adds what each
 * that lacks a size may gain: those on the sites a share is of, those on the rest, or both at once.
 */
function stoodBefore(
  things: Thing[],
  end: End,
  context: MeasureContext,
  gains?: 'own' | 'rest' | 'both'
): Reading[] {
  const known = things.filter((thing) => thing.site?.earlierUse);
  const withoutHomes = known.filter(isWithoutHomes);
  const working = holding(known, WORK_USES);
  const middles = middlesOf(working);
  const floorOn = (test: (use: EarlierUse) => boolean, gain: boolean): Counted[] => {
    const items = holding(
      known.filter((thing) => test(thing.site!.earlierUse!)),
      WORK_USES
    );
    return gain ? withGain(items, middles) : items;
  };
  return [
    ...EARLIER_USES.map((use) => {
      const part = withoutHomes.filter((thing) => thing.site!.earlierUse === use).length;
      const share = shareOf(part, withoutHomes.length);
      return reading('work/stood-before', use, share, withoutHomes.length);
    }),
    ...EARLIER_USES.map((use) => {
      const part = floorOn((held) => held === use, gains === 'own' || gains === 'both');
      const rest = floorOn((held) => held !== use, gains === 'rest' || gains === 'both');
      const share = shareOfFloor(part, rest, end, context);
      return { ...reading('work/stood-before-floor', use, share, 0), ...behind(working) };
    })
  ];
}

/** Whether it holds a building with homes that was authorised, on any day of the history. */
const putsUpHomes = ({ things }: Project): boolean =>
  things.some((t) => t.kind === 'building' && hasHomes(t) && eventOf(t, 'authorised') !== null);

/** Of the work space demolished in a group of years, that of the projects that put up homes. */
function replacedByHomes(history: ReplayedHistory, context: MeasureContext): Reading[] {
  const demolished = (test: (project: Project) => boolean): Reading[] =>
    flowReadings({
      line: 'work/replaced-by-homes',
      items: floorItems(
        { ...history, projects: history.projects.filter(test) },
        'demolished',
        WORK_USES
      ),
      context,
      by: 'group'
    });
  const forHomes = demolished(putsUpHomes);
  const forOthers = demolished((project) => !putsUpHomes(project));
  return forHomes.map((homes, i): Reading => {
    const others = forOthers[i];
    const value = shareOf(homes.value!, homes.value! + others.value!);
    // With nothing sure on either side an end is a share of nothing, and the value stands.
    const end = (part: number, rest: number): number | null =>
      value === null ? null : (shareOf(part, part + rest) ?? value);
    return {
      ...homes,
      value,
      low: end(homes.low!, others.high!),
      high: end(homes.high!, others.low!),
      n: homes.n + others.n,
      unsized: homes.unsized! + others.unsized!,
      estimated: homes.estimated! + others.estimated!
    };
  });
}

export const sites: FamilyModule = {
  lines: [
    line('stood-before', 'Share of buildings without homes, by what stood on the site', true, [
      'buildings-without-homes',
      'site:earlier-use'
    ]),
    line('stood-before-floor', 'Share of work space authorised, by what stood on the site', true, [
      'buildings-without-homes',
      'site:earlier-use'
    ]),
    line(
      'replaced-by-homes',
      'Share of the work space demolished that homes took the place of, by group of years',
      false,
      ['kind:demolition', 'projects', 'demolitions-without-homes']
    )
  ],
  read: (history, context) => [
    ...readAuthorised(history, context, (things, end) => stoodBefore(things, end, context), [
      (things) => stoodBefore(things, 'squareFeet', context, 'own'),
      (things) => stoodBefore(things, 'squareFeet', context, 'rest'),
      (things) => stoodBefore(things, 'squareFeet', context, 'both')
    ]),
    ...replacedByHomes(history, context)
  ]
};
