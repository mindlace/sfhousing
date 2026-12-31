import { yearOf } from '../lib/days';
import {
  eventOf,
  figureOf,
  hasHomes,
  homesOf,
  type CannotSay,
  type FamilyModule,
  type Line,
  type Reading
} from '../lib/form';
import { reading, yearsOf } from './ranges';

/** A group by its name and the largest it holds. */
type Group = [name: string, most: number];
export const HOMES: Group[] = [
  ['1', 1],
  ['2-4', 4],
  ['5-9', 9],
  ['10-49', 49],
  ['50-199', 199],
  ['200+', Infinity]
];
const STORIES: Group[] = [
  ['1-3', 3],
  ['4-6', 6],
  ['7-12', 12],
  ['13-24', 24],
  ['25+', Infinity]
];

const line = (id: string, title: string, needs: CannotSay[] = []): Line => ({
  id: `size/${id}`,
  family: 'size',
  title,
  yearly: false,
  manyRecords: true,
  needs
});

/** The share of the total weight in each group, each thing in the group its size falls in. */
function shares(
  id: string,
  groups: Group[],
  things: { size: number; weight: number }[]
): Reading[] {
  const held = groups.map(() => 0);
  let total = 0;
  for (const { size, weight } of things) {
    held[groups.findIndex(([, most]) => size <= most)] += weight;
    total += weight;
  }
  return groups.map(([name], i) =>
    reading(`size/${id}`, name, total > 0 ? held[i] / total : null, things.length)
  );
}

/** The sizes of buildings with homes authorised in the years measured. */
export const size: FamilyModule = {
  lines: [
    line('buildings', 'Share of buildings authorised, by homes'),
    line('homes', 'Share of homes authorised, by homes in the building'),
    line('stories', 'Share of buildings authorised, by stories', ['stories'])
  ],
  read(history, context) {
    const years = new Set(yearsOf(context));
    const counted = history.projects
      .flatMap((p) => p.things)
      .flatMap((thing) => {
        const authorised = eventOf(thing, 'authorised');
        if (thing.kind !== 'building' || !authorised || !hasHomes(thing)) return [];
        return years.has(yearOf(authorised.when))
          ? [{ homes: homesOf(thing)!, stories: figureOf(thing, 'stories') }]
          : [];
      });
    return [
      ...shares(
        'buildings',
        HOMES,
        counted.map((b) => ({ size: b.homes, weight: 1 }))
      ),
      ...shares(
        'homes',
        HOMES,
        counted.map((b) => ({ size: b.homes, weight: b.homes }))
      ),
      ...shares(
        'stories',
        STORIES,
        counted.flatMap((b) => (b.stories ? [{ size: b.stories, weight: 1 }] : []))
      )
    ];
  }
};
