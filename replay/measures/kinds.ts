import { firstDayOf, isEarlier, lastDayOf, shiftYears, yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  figureOf,
  finishedOf,
  type DatedEvent,
  type FamilyModule,
  type IsoDay,
  type Line,
  type Reading,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { reading, yearlyFlow, yearsOf, type Item } from './ranges';

const YEARS_TO_STALL = 5;

const line = (id: string, title: string, needs: string[] = [], yearly = true): Line => ({
  id: `kinds/${id}`,
  family: 'kinds',
  title,
  yearly,
  manyRecords: true,
  needs
});

const LINES: Line[] = [
  line('new-homes', 'New buildings with homes authorised, by year'),
  line('new-without-homes', 'New buildings without homes authorised, by year', [
    'buildings-without-homes'
  ]),
  line('new-homes-unknown', 'New buildings authorised with no homes figure, by year'),
  line('alteration-adds', 'Alterations that add homes, by year completed', ['kind:alteration']),
  line('alteration-removes', 'Alterations that remove homes, by year completed', [
    'kind:alteration'
  ]),
  line('demolition-then-building', 'Demolitions with a building after, by year'),
  line('demolition-alone', 'Demolitions with no building after, by year'),
  line('building-ended', 'Buildings ended, by year'),
  line('stalled', 'Buildings neither finished nor ended five years on', [], false),
  line('lots-combined', 'Buildings with homes authorised on combined lots, by year', [
    'site:combined'
  ]),
  line('several-buildings', 'Projects that came to hold several buildings, by year')
];

const homesOf = (thing: Thing): number | null => figureOf(thing, 'homes');
const hasHomes = (thing: Thing): boolean => (homesOf(thing) ?? 0) > 0;

/** One for each thing that has the event. */
const once = (things: Thing[], event: (t: Thing) => DatedEvent | null): Item[] =>
  things.flatMap((thing) => {
    const found = event(thing);
    return found ? [{ event: found, amount: 1 }] : [];
  });

/** Whether an alteration leaves more homes than it found, fewer, or neither is known. */
function change(thing: Thing): number {
  const before = figureOf(thing, 'homes-before');
  const after = figureOf(thing, 'homes-after');
  return before === null || after === null ? 0 : Math.sign(after - before);
}

/**
 * Parts the demolitions completed into those with a building on a shared lot that has work begun, a
 * certificate or a completion after that day, and the rest. A bare year is after a day only when the
 * whole of it is.
 */
function demolitions(all: Thing[], buildings: Thing[]): { then: Item[]; alone: Item[] } {
  const latest = new Map<string, IsoDay>();
  for (const building of buildings)
    for (const name of ['work-began', 'certificate', 'completed'] as const) {
      const event = eventOf(building, name);
      if (!event) continue;
      const day = firstDayOf(event.when);
      for (const lot of building.lots) if (day > (latest.get(lot) ?? '')) latest.set(lot, day);
    }
  const then: Item[] = [];
  const alone: Item[] = [];
  for (const demolition of all) {
    const done = finishedOf(demolition);
    if (!done) continue;
    const day = lastDayOf(done.when);
    const followed = demolition.lots.some((lot) => (latest.get(lot) ?? '') > day);
    (followed ? then : alone).push({ event: done, amount: 1 });
  }
  return { then, alone };
}

/** Of buildings authorised long enough before the last day watched, the share still under way. */
function stalled(buildings: Thing[], until: IsoDay, years: Set<number>): Reading {
  let watched = 0;
  let still = 0;
  for (const thing of buildings) {
    const authorised = eventOf(thing, 'authorised');
    if (!authorised || !hasHomes(thing) || !years.has(yearOf(authorised.when))) continue;
    const last = thing.seenUntil && thing.seenUntil < until ? thing.seenUntil : until;
    if (lastDayOf(shiftYears(authorised.when, YEARS_TO_STALL)) > last) continue;
    watched += 1;
    if (!finishedOf(thing) && !endingOf(thing)) still += 1;
  }
  return reading('kinds/stalled', 'all', watched > 0 ? still / watched : null, watched);
}

/** The second authorisation of a building with homes in each project that has two. */
function secondBuildings(history: ReplayedHistory): Item[] {
  return history.projects.flatMap((project) => {
    const authorised = project.things
      .filter((t) => t.kind === 'building' && hasHomes(t))
      .flatMap((t) => eventOf(t, 'authorised') ?? [])
      .sort((a, b) => (isEarlier(a.when, b.when) ? -1 : isEarlier(b.when, a.when) ? 1 : 0));
    return authorised.length > 1 ? [{ event: authorised[1], amount: 1 }] : [];
  });
}

/** Buildings authorised on combined lots; no value when the history knows no site. */
function combined(buildings: Thing[], years: number[]): Reading[] {
  const within = new Set(years);
  const authorised = buildings.filter((t) => hasHomes(t) && eventOf(t, 'authorised'));
  const known = authorised.some(
    (t) => t.site?.combined != null && within.has(yearOf(eventOf(t, 'authorised')!.when))
  );
  const items = once(
    authorised.filter((t) => t.site?.combined === true),
    (t) => eventOf(t, 'authorised')
  );
  const flow = yearlyFlow('kinds/lots-combined', years, items);
  return known ? flow : flow.map((r) => reading(r.line, r.cell, null, 0));
}

export const kinds: FamilyModule = {
  lines: LINES,
  read(history, context) {
    const years = yearsOf(context);
    const things = history.projects.flatMap((p) => p.things);
    const of = (kind: Thing['kind']) => things.filter((t) => t.kind === kind);
    const buildings = of('building');
    const alterations = of('alteration');
    const flow = (id: string, items: Item[]) => yearlyFlow(`kinds/${id}`, years, items);
    const authorised = (keep: (homes: number | null) => boolean) =>
      once(
        buildings.filter((t) => keep(homesOf(t))),
        (t) => eventOf(t, 'authorised')
      );
    const altered = (sign: number) =>
      once(
        alterations.filter((t) => change(t) === sign),
        finishedOf
      );
    const { then, alone } = demolitions(of('demolition'), buildings);
    return [
      ...flow(
        'new-homes',
        authorised((homes) => homes !== null && homes > 0)
      ),
      ...flow(
        'new-without-homes',
        authorised((homes) => homes === 0)
      ),
      ...flow(
        'new-homes-unknown',
        authorised((homes) => homes === null)
      ),
      ...flow('alteration-adds', altered(1)),
      ...flow('alteration-removes', altered(-1)),
      ...flow('demolition-then-building', then),
      ...flow('demolition-alone', alone),
      ...flow('building-ended', once(buildings, endingOf)),
      stalled(buildings, history.until, new Set(years)),
      ...combined(buildings, years),
      ...flow('several-buildings', secondBuildings(history))
    ];
  }
};
