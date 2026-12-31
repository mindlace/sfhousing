import { firstDayOf, isWholeDay, monthsBetween, yearOf } from '../lib/days';
import {
  blockOf,
  eventOf,
  hasHomes,
  homesOf,
  type CannotSay,
  type DatedEvent,
  type EarlierUse,
  type FamilyModule,
  type IsoDay,
  type Line,
  type MeasureContext,
  type Reading,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { failureOf, shareReached, type Spell } from './incidence';
import {
  claimedEnd,
  claimedStart,
  ranged,
  reading,
  watchedUntil,
  yearsOf,
  type Claim
} from './ranges';

export const EARLIER_USES: readonly EarlierUse[] = [
  'vacant-or-parking',
  'housing',
  'commercial',
  'industrial',
  'government',
  'other'
];
/** A group of lot sizes by its name and the area all of its lots are under. */
const LOT_SIZES: [name: string, under: number][] = [
  ['under 2,500', 2500],
  ['2,500-4,999', 5000],
  ['5,000-9,999', 10_000],
  ['10,000-19,999', 20_000],
  ['20,000+', Infinity]
];
/** A group of projects by its name and the most homes it holds. */
const PROJECT_SIZES: [name: string, most: number][] = [
  ['1-9', 9],
  ['10-49', 49],
  ['50-199', 199],
  ['200+', Infinity]
];
const TOP_PERCENTS = [1, 5, 10];
const TRY_YEARS = [1, 2, 5];

const line = (id: string, title: string, needs: CannotSay[] = []): Line => ({
  id: `sites/${id}`,
  family: 'sites',
  title,
  yearly: false,
  manyRecords: true,
  needs
});

const LINES: Line[] = [
  line('combined', 'Share of projects on combined lots, by homes in the project', [
    'projects',
    'site:combined'
  ]),
  line('earlier-use', 'Share of buildings authorised, by what stood on the site before', [
    'site:earlier-use'
  ]),
  line('lot-size', 'Share of buildings authorised, by lot area in square feet', ['site:lot-area']),
  line('blocks', 'Share of homes authorised in the blocks with the most, by share of all blocks', [
    'lots'
  ]),
  line('second-try', 'Share of ended buildings whose lot saw another try, by years since', [
    'event:permit-filed',
    'building-lives',
    'lots'
  ])
];

const share = (id: string, cell: string, part: number, whole: number, n: number): Reading =>
  reading(`sites/${id}`, cell, whole > 0 ? part / whole : null, n);

/**
 * Whether an authorisation is in the years measured: by the record's day, or when any claimed day
 * is, or only when all are.
 */
type Window = 'recorded' | 'any' | 'all';

function isIn({ when, also }: DatedEvent, years: Set<number>, window: Window): boolean {
  const inside = (day: string) => years.has(yearOf(day));
  if (window === 'recorded') return inside(when);
  const days = [when, ...also];
  return window === 'any' ? days.some(inside) : days.every(inside);
}

/** The lines on buildings with homes authorised in the window. */
function readBuildings(history: ReplayedHistory, context: MeasureContext, window: Window) {
  const years = new Set(yearsOf(context));
  const projects = history.projects.map((project) =>
    project.things.filter((thing) => {
      const authorised = eventOf(thing, 'authorised');
      return (
        thing.kind === 'building' &&
        hasHomes(thing) &&
        authorised !== null &&
        isIn(authorised, years, window)
      );
    })
  );
  const buildings = projects.flat();
  return [
    ...combined(projects),
    ...earlierUse(buildings),
    ...lotSize(buildings),
    ...blocks(buildings, context.blocks)
  ];
}

/** `projects`: each project's buildings read. One with no known site is left out. */
function combined(projects: Thing[][]): Reading[] {
  const held = PROJECT_SIZES.map(() => ({ combined: 0, known: 0 }));
  for (const buildings of projects) {
    const any = buildings.some((b) => b.site?.combined === true);
    if (!any && !buildings.some((b) => b.site?.combined === false)) continue;
    const homes = buildings.reduce((sum, b) => sum + homesOf(b)!, 0);
    const group = held[PROJECT_SIZES.findIndex(([, most]) => homes <= most)];
    group.known += 1;
    if (any) group.combined += 1;
  }
  return PROJECT_SIZES.map(([name], i) =>
    share('combined', name, held[i].combined, held[i].known, held[i].known)
  );
}

function earlierUse(buildings: Thing[]): Reading[] {
  const uses = buildings.flatMap((b) => b.site?.earlierUse ?? []);
  return EARLIER_USES.map((use) =>
    share('earlier-use', use, uses.filter((u) => u === use).length, uses.length, uses.length)
  );
}

function lotSize(buildings: Thing[]): Reading[] {
  const areas = buildings.flatMap((b) => b.site?.lotAreaSqft ?? []);
  const held = LOT_SIZES.map(() => 0);
  for (const area of areas) held[LOT_SIZES.findIndex(([, under]) => area < under)] += 1;
  return LOT_SIZES.map(([name], i) => share('lot-size', name, held[i], areas.length, areas.length));
}

/** A building's homes go to its first lot's block; one with no block is left out. */
function blocks(buildings: Thing[], count: number): Reading[] {
  const byBlock = new Map<string, number>();
  let total = 0;
  let n = 0;
  for (const thing of buildings) {
    const block = blockOf(thing.lots[0] ?? '');
    if (!block) continue;
    byBlock.set(block, (byBlock.get(block) ?? 0) + homesOf(thing)!);
    total += homesOf(thing)!;
    n += 1;
  }
  const most = [...byBlock.values()].sort((a, b) => b - a);
  return TOP_PERCENTS.map((percent) => {
    const top = most.slice(0, Math.ceil((count * percent) / 100));
    const homes = top.reduce((sum, h) => sum + h, 0);
    return share('blocks', `${percent}%`, homes, count > 0 ? total : 0, n);
  });
}

/**
 * The wait from the day a try ended to the next filing of another building with homes on one of its
 * lots. A filing known only to a later year, not past the last watched, is not placed within it:
 * the wait is watched to the start of that year. One known only to the year of the ending cannot be
 * ordered against it, and the wait is null. (A building whose ending is known only to its year has
 * no day to wait from, and is left out before this.)
 */
function waitAfter(
  thing: Thing,
  ended: IsoDay,
  others: Thing[],
  watched: IsoDay,
  claim: Claim
): Spell | null {
  let next: IsoDay | null = null;
  let until = watched;
  for (const other of others) {
    const filed = eventOf(other, 'permit-filed');
    if (other === thing || !filed) continue;
    const day = claimedEnd(filed, claim);
    if (!isWholeDay(day)) {
      const year = yearOf(day);
      if (year === yearOf(ended)) return null;
      if (year > yearOf(ended) && year <= yearOf(watched) && firstDayOf(day) < until)
        until = firstDayOf(day);
    } else if (day > ended && day <= watched && (next === null || day < next)) next = day;
  }
  const reached = next !== null && (until === watched || next < until);
  return {
    months: monthsBetween(ended, reached ? next! : until),
    how: reached ? 'reached' : 'unfinished'
  };
}

/** Buildings with homes that failed in the window, on a day and on lots that are known. */
function readTries(history: ReplayedHistory, context: MeasureContext, claim: Claim): Reading[] {
  const years = new Set(yearsOf(context));
  const buildings = history.projects
    .flatMap((p) => p.things)
    .filter((t) => t.kind === 'building' && hasHomes(t));
  const byLot = new Map<string, Thing[]>();
  for (const thing of buildings)
    for (const lot of thing.lots) {
      const held = byLot.get(lot);
      if (held) held.push(thing);
      else byLot.set(lot, [thing]);
    }
  const spells = buildings.flatMap((thing) => {
    const ending = failureOf(thing);
    if (!ending || thing.lots.length === 0) return [];
    const ended = claimedStart(ending, claim);
    if (!isWholeDay(ended) || !years.has(yearOf(ended))) return [];
    const others = thing.lots.flatMap((lot) => byLot.get(lot)!);
    return waitAfter(thing, ended, others, watchedUntil(thing, history), claim) ?? [];
  });
  const reached = shareReached(
    spells,
    TRY_YEARS.map((years) => years * 12)
  );
  return TRY_YEARS.map((years, i) =>
    reading('sites/second-try', `after ${years}`, reached[i], spells.length)
  );
}

/** What the sites of buildings with homes were, and whether a lot was tried again. */
export const sites: FamilyModule = {
  lines: LINES,
  read(history, context) {
    return [
      ...ranged(readBuildings(history, context, 'recorded'), [
        readBuildings(history, context, 'any'),
        readBuildings(history, context, 'all')
      ]),
      ...ranged(readTries(history, context, 'recorded'), [
        readTries(history, context, 'longest'),
        readTries(history, context, 'shortest')
      ])
    ];
  }
};
