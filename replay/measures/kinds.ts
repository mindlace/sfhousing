import { firstDayOf, isEarlier, lastDayOf, shiftYears, yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  finishedOf,
  hasHomes,
  homesOf,
  type CannotSay,
  type DatedEvent,
  type FamilyModule,
  type IsoDay,
  type Line,
  type Reading,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { failureOf } from './incidence';
import { netHomesOf } from './pace';
import { reading, watchedUntil, yearlyFlow, yearsOf, type Item } from './ranges';

const YEARS_TO_STALL = 5;

const line = (id: string, title: string, needs: CannotSay[] = [], yearly = true): Line => ({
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
  line('new-homes-unknown', 'New buildings authorised with no homes figure, by year', [
    'buildings-without-homes'
  ]),
  line('alteration-adds', 'Alterations that add homes, by year completed', ['kind:alteration']),
  line('alteration-removes', 'Alterations that remove homes, by year completed', [
    'kind:alteration'
  ]),
  line('demolition-then-building', 'Demolitions with a building after, by year', [
    'kind:demolition',
    'demolitions-without-homes',
    'lots'
  ]),
  line('demolition-alone', 'Demolitions with no building after, by year', [
    'kind:demolition',
    'demolitions-without-homes',
    'lots'
  ]),
  line('building-ended', 'Buildings with homes ended, by year', ['building-lives']),
  line(
    'stalled',
    'Share neither finished nor ended, of buildings with homes authorised 5 years ago or more',
    ['building-lives'],
    false
  ),
  line('lots-combined', 'Buildings with homes authorised on combined lots, by year', [
    'site:combined'
  ]),
  line('several-buildings', 'Projects that came to hold several buildings, by year', ['projects'])
];

/** One for each thing that has the event. */
const once = (things: Thing[], event: (t: Thing) => DatedEvent | null): Item[] =>
  things.flatMap((thing) => {
    const found = event(thing);
    return found ? [{ event: found, amount: 1 }] : [];
  });

/**
 * Parts the demolitions completed into those with a building on a shared lot that has work begun, a
 * certificate or a completion after the demolition's permit was filed (its first event when no
 * filing is known), and the rest. Demolition permits are often closed after the new building is up.
 * A bare year is after a day only when the whole of it is.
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
    const day = lastDayOf((eventOf(demolition, 'permit-filed') ?? demolition.events[0]).when);
    const followed = demolition.lots.some((lot) => (latest.get(lot) ?? '') > day);
    (followed ? then : alone).push({ event: done, amount: 1 });
  }
  return { then, alone };
}

/**
 * Of the buildings with homes authorised five years or more before the last day they were watched,
 * the share neither finished nor ended by that last day.
 */
function stalled(buildings: Thing[], history: ReplayedHistory, years: Set<number>): Reading {
  let watched = 0;
  let still = 0;
  for (const thing of buildings) {
    const authorised = eventOf(thing, 'authorised');
    if (!authorised || !hasHomes(thing) || !years.has(yearOf(authorised.when))) continue;
    const last = watchedUntil(thing, history);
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
      once(alterations, (t) => {
        const net = netHomesOf(t);
        return net && Math.sign(net.homes) === sign ? net.event : null;
      });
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
      ...flow('building-ended', once(buildings.filter(hasHomes), failureOf)),
      stalled(buildings, history, new Set(years)),
      ...combined(buildings, years),
      ...flow('several-buildings', secondBuildings(history))
    ];
  }
};
