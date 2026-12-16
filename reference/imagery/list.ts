import { sampleKeys } from '../history/show';
import type { DerivedItem } from '../lib/claim';
import { LIST_GROUPS, type ListGroup, type PartnerCheck } from './files';
import type { ImageryListRules } from './load';

/**
 * The reading list: which sites get their images read, from the committed history and the
 * partner's verdicts, by the committed rules in `reference/rules/imagery-list.json`. Pure: the
 * reading is in load.ts, the command in list-command.ts.
 */

export { readListRules, recordDate, type ImageryListRules } from './load';

/** One listed thing: its key, today's lots, its project and its homes. */
export interface ListBuilding {
  thing: string;
  lots: string[];
  project: string | null;
  homes: number;
}
/**
 * One site: its lots, the permit numbers of its buildings (the site file's), every thing listed
 * on it (a Planning case with no building among them), its groups, its homes, and whether every
 * building on it was delivered.
 */
export interface ListEntry {
  site: string;
  lots: string[];
  buildings: string[];
  things: string[];
  groups: ListGroup[];
  homes: number;
  finished: boolean;
}
export interface GroupCount {
  buildings: number;
  homes: number;
}

interface Listed {
  building: ListBuilding;
  groups: Set<ListGroup>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
const listOf = (text: string | undefined): string[] =>
  (text ?? '').split(',').filter((s) => s !== '');
const permitOf = (key: string): string | null =>
  key.startsWith('permit:') ? key.slice('permit:'.length) : null;

/**
 * Buildings that share a lot or a project are one site, named by its smallest lot (plain string
 * order, as the site file checks). `buildings` here are the things' keys. A thing with no lot
 * makes no site.
 */
export function sitesOf(
  buildings: ListBuilding[]
): { site: string; lots: string[]; buildings: string[] }[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(x, root);
    return root;
  };
  const join = (a: string, b: string): void => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(ra, rb);
  };
  const placed = buildings.filter((b) => b.lots.length > 0);
  for (const b of placed) {
    parent.set(`thing ${b.thing}`, `thing ${b.thing}`);
    for (const lot of b.lots) if (!parent.has(`lot ${lot}`)) parent.set(`lot ${lot}`, `lot ${lot}`);
    if (b.project !== null && !parent.has(`project ${b.project}`))
      parent.set(`project ${b.project}`, `project ${b.project}`);
  }
  for (const b of placed) {
    for (const lot of b.lots) join(`thing ${b.thing}`, `lot ${lot}`);
    if (b.project !== null) join(`thing ${b.thing}`, `project ${b.project}`);
  }
  const groups = new Map<string, { lots: Set<string>; things: Set<string> }>();
  for (const b of placed) {
    const root = find(`thing ${b.thing}`);
    const g = groups.get(root) ?? { lots: new Set(), things: new Set() };
    for (const lot of b.lots) g.lots.add(lot);
    g.things.add(b.thing);
    groups.set(root, g);
  }
  return [...groups.values()]
    .map((g) => {
      const lots = [...g.lots].sort(cmp);
      return { site: lots[0], lots, buildings: [...g.things].sort(cmp) };
    })
    .sort((a, b) => cmp(a.site, b.site));
}

/** The latest day (a year read as its last day) in an event item's claimed list, or null. */
function latestClaimed(event: DerivedItem): string | null {
  let latest: string | null = null;
  let claimed: { day?: string; year?: number }[];
  try {
    claimed = JSON.parse(event.values.claimed ?? '[]');
  } catch {
    return null;
  }
  for (const c of claimed) {
    const d = c.day ?? (c.year !== undefined ? `${c.year}-12-31` : null);
    if (d !== null && (latest === null || d > latest)) latest = d;
  }
  return latest;
}
/** An event's day as text; a year is its first or last day as `end` asks. */
const dayOf = (e: DerivedItem, end: 'first' | 'last'): string | null =>
  e.when === null
    ? null
    : 'day' in e.when
      ? e.when.day
      : `${e.when.year}-${end === 'first' ? '01-01' : '12-31'}`;

/** The same day `years` earlier; 29 February goes back to 28 February in a common year. */
export function yearsBefore(date: string, years: number): string {
  const year = Number(date.slice(0, 4)) - years;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const rest = date.slice(4) === '-02-29' && !leap ? '-02-28' : date.slice(4);
  return `${String(year).padStart(4, '0')}${rest}`;
}

/**
 * The list. Groups: `stall-rule`, open buildings of at least `minHomes` homes permitted,
 * authorised on or after `authorisedFrom` and more than `quietYears` before the record's date,
 * with no work began or with every claimed inspection behind it more than `quietYears` before
 * that date; `named`, the rules' permits; `partner`, each verdict's thing on the verdict's lots
 * (a case's own lots, with its project's buildings not ended that stand on them);
 * `finished-sample`,
 * delivered buildings of at least `minHomes` homes with a first certificate on or after
 * `finishedFrom`, `finishedEach` with work began and as many without, drawn by `finishedSeed`.
 * A thing in two groups is listed once with both. A thing with no today's lot is unplaced:
 * counted in its groups, on no site.
 * Unfinished sites first, then finished ones, each by site.
 */
export function readingList(o: {
  thingItems: DerivedItem[];
  eventItems: DerivedItem[];
  figureItems: DerivedItem[];
  memberItems: DerivedItem[];
  partner: PartnerCheck[];
  rules: ImageryListRules;
  recordDate: string;
}): {
  entries: ListEntry[];
  byGroup: Record<ListGroup, GroupCount>;
  stall: { noWorkBegan: GroupCount; quiet: GroupCount };
  unplaced: { thing: string; why: string }[];
} {
  const { rules } = o;
  const things = new Map(o.thingItems.map((i) => [keyOf(i), i]));
  const events = new Map<string, Map<string, DerivedItem>>();
  for (const e of o.eventItems) {
    const of = events.get(keyOf(e)) ?? new Map<string, DerivedItem>();
    // The first item of each event name; a thing's reported years are not read here.
    if (!of.has(e.values.event)) of.set(e.values.event, e);
    events.set(keyOf(e), of);
  }
  const figures = new Map<string, Map<string, number>>();
  for (const f of o.figureItems) {
    const of = figures.get(keyOf(f)) ?? new Map<string, number>();
    if (!of.has(f.values.figure)) of.set(f.values.figure, f.figures.value);
    figures.set(keyOf(f), of);
  }
  const projectOf = new Map<string, string>();
  const membersOf = new Map<string, string[]>();
  for (const m of o.memberItems)
    if (m.link) {
      projectOf.set(keyOf(m), m.link.id);
      membersOf.set(m.link.id, [...(membersOf.get(m.link.id) ?? []), keyOf(m)]);
    }
  const eventOf = (key: string, name: string) => events.get(key)?.get(name);
  const figureOf = (key: string, name: string) => figures.get(key)?.get(name);
  /** Homes permitted; else an alteration's after less before; else entitled; else certified. */
  const homesOf = (key: string): number => {
    const permitted = figureOf(key, 'homesPermitted');
    if (permitted !== undefined) return permitted;
    const after = figureOf(key, 'homesAfter');
    if (after !== undefined) return after - (figureOf(key, 'homesBefore') ?? 0);
    return figureOf(key, 'homesEntitled') ?? figureOf(key, 'homes') ?? 0;
  };
  const lotsOf = (key: string) => listOf(things.get(key)?.values.lots);

  const listed = new Map<string, Listed>();
  const unplaced = new Map<string, string>();
  const add = (building: ListBuilding, group: ListGroup, why?: string): void => {
    if (building.lots.length === 0 && !unplaced.has(building.thing))
      unplaced.set(building.thing, why ?? 'no lots');
    const was = listed.get(building.thing);
    if (was) was.groups.add(group);
    else listed.set(building.thing, { building, groups: new Set([group]) });
  };
  const building = (key: string, lots = lotsOf(key)): ListBuilding => ({
    thing: key,
    lots,
    project: projectOf.get(key) ?? null,
    homes: homesOf(key)
  });
  const unmatchedWhy = (key: string): string => {
    const unmatched = listOf(things.get(key)?.values.unmatchedLots);
    return unmatched.length > 0 ? `only unmatched lots ${unmatched.join(',')}` : 'no lots';
  };

  // Stall rule.
  const quietBefore = yearsBefore(o.recordDate, rules.quietYears);
  const stall = { noWorkBegan: { buildings: 0, homes: 0 }, quiet: { buildings: 0, homes: 0 } };
  const stallWhy = new Map<string, 'noWorkBegan' | 'quiet'>();
  for (const [key, t] of things) {
    if (t.values.kind !== 'building' || t.values.state !== 'open') continue;
    const permitted = figureOf(key, 'homesPermitted');
    if (permitted === undefined || permitted < rules.minHomes) continue;
    const authorised = eventOf(key, 'authorised');
    const from = authorised ? dayOf(authorised, 'last') : null;
    if (from === null || from < rules.authorisedFrom || from >= quietBefore) continue;
    const began = eventOf(key, 'work-began');
    if (began) {
      const latest = latestClaimed(began);
      if (latest === null || latest >= quietBefore) continue;
    }
    stallWhy.set(key, began ? 'quiet' : 'noWorkBegan');
    add(building(key), 'stall-rule', unmatchedWhy(key));
  }

  // Named permits.
  for (const n of rules.named) {
    const key = `permit:${n.permit}`;
    if (!things.has(key)) unplaced.set(key, 'not in the history');
    add(building(key), 'named', unmatchedWhy(key));
  }

  // The partner's verdicts: each thing on the verdict's own lots.
  for (const c of o.partner) {
    if (c.lots.length === 0) {
      add({ thing: c.thing, lots: [], project: null, homes: 0 }, 'partner', unmatched(c));
      continue;
    }
    if (c.thing.startsWith('case:')) {
      // A case joins its site by its lots only; its project's buildings on other lots stay out.
      add({ thing: c.thing, lots: c.lots, project: null, homes: homesOf(c.thing) }, 'partner');
      const project = projectOf.get(c.thing);
      for (const member of project ? (membersOf.get(project) ?? []) : [])
        if (
          things.get(member)?.values.kind === 'building' &&
          things.get(member)?.values.state !== 'ended' &&
          lotsOf(member).some((lot) => c.lots.includes(lot))
        )
          add(building(member), 'partner');
    } else add(building(c.thing, c.lots), 'partner');
  }

  // The finished sample.
  const withWork: string[] = [];
  const without: string[] = [];
  for (const [key, t] of things) {
    if (t.about.type !== 'permit' || t.values.kind !== 'building') continue;
    if (t.values.state !== 'delivered') continue;
    if (lotsOf(key).length === 0 || homesOf(key) < rules.minHomes) continue;
    const first = eventOf(key, 'first-certificate');
    const at = first ? dayOf(first, 'first') : null;
    if (at === null || at < rules.finishedFrom) continue;
    (eventOf(key, 'work-began') ? withWork : without).push(key);
  }
  for (const pool of [withWork, without])
    for (const key of sampleKeys(pool.sort(cmp), rules.finishedEach, rules.finishedSeed))
      add(building(key), 'finished-sample');

  const byGroup = Object.fromEntries(
    LIST_GROUPS.map((g) => [g, { buildings: 0, homes: 0 }])
  ) as Record<ListGroup, GroupCount>;
  for (const { building: b, groups } of listed.values()) {
    for (const g of groups) {
      byGroup[g].buildings++;
      byGroup[g].homes += b.homes;
    }
    const why = stallWhy.get(b.thing);
    if (why && groups.has('stall-rule')) {
      stall[why].buildings++;
      stall[why].homes += b.homes;
    }
  }

  // Every thing counts in its groups; only a thing with a lot today is on a site.
  const placed = [...listed.values()].filter((l) => l.building.lots.length > 0);
  const entries: ListEntry[] = sitesOf(placed.map((l) => l.building)).map((s) => {
    const members = s.buildings.map((k) => listed.get(k) as Listed);
    const permits = members.filter((m) => permitOf(m.building.thing) !== null);
    const counted = permits.length > 0 ? permits : members;
    const groups = new Set(members.flatMap((m) => [...m.groups]));
    return {
      site: s.site,
      lots: s.lots,
      buildings: permits.map((m) => permitOf(m.building.thing) as string).sort(cmp),
      things: s.buildings,
      groups: LIST_GROUPS.filter((g) => groups.has(g)),
      homes: counted.reduce((n, m) => n + m.building.homes, 0),
      finished:
        permits.length > 0 &&
        permits.every((m) => things.get(m.building.thing)?.values.state === 'delivered')
    };
  });
  entries.sort((a, b) => Number(a.finished) - Number(b.finished) || cmp(a.site, b.site));
  return {
    entries,
    byGroup,
    stall,
    unplaced: [...unplaced]
      .map(([thing, why]) => ({ thing, why }))
      .sort((a, b) => cmp(a.thing, b.thing))
  };
}

const unmatched = (c: PartnerCheck): string =>
  c.unmatchedLots.length > 0 ? `only unmatched lots ${c.unmatchedLots.join(',')}` : 'no lots';
