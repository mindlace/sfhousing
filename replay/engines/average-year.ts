/** Every year the same: the record's mean number of buildings, each of the mean size. */

import { FLOOR_USES, type FloorUse } from '../../reference/lib/uses';
import { WINDOW, yearOf } from '../lib/days';
import { floorOf } from '../lib/floor';
import {
  eventOf,
  finishedOf,
  homesOf,
  type CannotSay,
  type EventName,
  type Figure,
  type FloorIn,
  type Project,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { stepItems, type Step } from '../measures/pace';
import { yearsOf } from '../measures/ranges';
import { floorItems, isWithoutHomes } from '../measures/work/counted';
import type { ListedEngine } from './listed';
import { madeByRun } from './moved-years';

/** The steps of a new building that the record dates, and the first year it does. */
const STEPS: { step: Step; event: EventName; since?: number }[] = [
  { step: 'filed', event: 'permit-filed' },
  { step: 'authorised', event: 'authorised' },
  { step: 'work-began', event: 'work-began', since: 2015 },
  { step: 'completed', event: 'completed' }
];

/**
 * What a history of average years does not hold. Each building has one step only, so nothing is
 * said of what becomes of one.
 */
const LEFT_OUT: CannotSay[] = [
  'kind:alteration',
  'kind:demolition',
  'kind:planning-case',
  'projects',
  'building-lives',
  'stories',
  'lots',
  'site:combined',
  'site:earlier-use',
  'site:lot-area',
  'floor-jobs',
  'office-approvals'
];

/** The steps whose floor is measured, and what dates each. */
const FLOOR_STEPS = {
  authorised: (thing: Thing) => eventOf(thing, 'authorised'),
  completed: finishedOf
};

type FloorStep = keyof typeof FLOOR_STEPS;
type FloorByUse = Partial<Record<FloorUse, number>>;

/** What a year of a step holds: the floor of each building with homes, and those without. */
interface YearOfFloor {
  withHomes: FloorIn[];
  without: { homes: number | null; floor: FloorIn }[];
}

/**
 * The mean year of floor at a step, `homed` of its buildings having homes. These share the housing,
 * and as many of them as hold another use in the mean year share what is in those uses. Those
 * without homes share theirs. All floor is in whole square feet, so that no year differs from the
 * next by a rounding.
 */
function yearOfFloor(
  things: Thing[],
  step: FloorStep,
  years: ReadonlySet<number>,
  homed: number
): YearOfFloor {
  const took = things.filter((thing) => {
    const event = thing.kind === 'building' ? FLOOR_STEPS[step](thing) : null;
    return event !== null && years.has(yearOf(event.when));
  });
  const held = (of: Thing[], uses: readonly FloorUse[]) =>
    floorItems({ ...WINDOW, projects: [{ id: '', things: of }], cannotSay: [] }, step, uses);
  const aYear = (count: number): number => Math.round(count / years.size);
  /** The mean year's floor of these buildings in these uses, shared by so many. */
  const shared = (of: Thing[], uses: readonly FloorUse[], among: number): FloorByUse => {
    const sums: FloorByUse = {};
    for (const { places, sizes } of held(of, uses))
      places.forEach((place, i) => {
        const use = place as FloorUse;
        sums[use] = (sums[use] ?? 0) + sizes[i].squareFeet;
      });
    for (const use of uses) sums[use] = Math.round((sums[use] ?? 0) / years.size / among);
    return sums;
  };

  const besides = FLOOR_USES.filter((use) => use !== 'housing');
  const housed = took.filter((thing) => !isWithoutHomes(thing));
  const mixed = Math.min(homed, aYear(held(housed, besides).length));
  const housing = shared(housed, ['housing'], homed);
  const other = shared(housed, besides, mixed);

  const without = took.filter(isWithoutHomes);
  const count = aYear(without.length);
  const unsaid = aYear(without.filter((thing) => homesOf(thing) === null).length);
  const theirs = shared(without, besides, count);
  return {
    withHomes: Array.from({ length: homed }, (_, i) =>
      floorOf({ ...housing, ...(i < mixed && other) })
    ),
    without: Array.from({ length: count }, (_, i) => ({
      homes: i < unsaid ? null : 0,
      floor: floorOf(theirs)
    }))
  };
}

/** A building of one step only, dated the middle of the year. */
function building(
  id: string,
  event: EventName,
  year: number,
  homes: number | null,
  floor?: FloorIn
): Project {
  const when = `${year}-07-01`;
  const figures: Figure[] = homes === null ? [] : [{ name: 'homes', value: homes, when }];
  const events = [{ name: event, when, also: [] }];
  const rest = { kind: 'building' as const, lots: [], site: null, ...(floor && { floor }) };
  return { id, things: [{ id, ...rest, events, figures }] };
}

/**
 * For each step a year holds the record's mean number of buildings with homes that took it, and
 * their mean homes, the homes shared out as evenly as whole numbers allow; and of those authorised
 * and completed the mean floor by use, and the mean number without homes with theirs. Every
 * building is dated the middle of its year. Nothing is drawn. The means are the record's; the years
 * that hold them are those from the start's day.
 */
export function averageYear(record: ReplayedHistory): ListedEngine {
  const years = yearsOf({ ...WINDOW, blocks: 0 });
  const things = record.projects.flatMap((p) => p.things);
  const steps = STEPS.map(({ step, event, since = 0 }) => {
    const held = new Set(years.filter((year) => year >= since));
    const items = stepItems(things, step).homes.filter((i) => held.has(yearOf(i.event.when)));
    const count = Math.round(items.length / held.size);
    const total = Math.round(items.reduce((sum, i) => sum + i.amount, 0) / held.size);
    const floor = step in FLOOR_STEPS ? yearOfFloor(things, step as FloorStep, held, count) : null;
    const year = [
      ...Array.from({ length: count }, (_, i) => ({
        homes: Math.floor(total / count) + (i < total % count ? 1 : 0),
        floor: floor?.withHomes[i]
      })),
      ...(floor?.without ?? [])
    ];
    return { step, event, since, year };
  });
  const projectsOf = (run: number[], shift: number): Project[] =>
    steps.flatMap(({ step, event, since, year: buildings }) =>
      run
        .filter((year) => year - shift >= since)
        .flatMap((year) =>
          buildings.map(({ homes, floor }, i) =>
            building(`${step}-${year}-${i}`, event, year, homes, floor)
          )
        )
    );
  const cannotSay = [...record.cannotSay, ...LEFT_OUT];
  return {
    id: 'average-year',
    sameEveryRun: true,
    reads: { start: 'day', market: null },
    run: madeByRun((run) => ({
      from: run.from,
      until: run.until,
      projects: projectsOf(run.years, run.shift),
      cannotSay
    })),
    notes: {
      concessions: ["is given the record's own means"],
      setToMatchPace: ['the mean number, size and floor of buildings a year, at each step'],
      eventsGiven: []
    }
  };
}
