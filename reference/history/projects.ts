import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject, When } from '../lib/claim';
import { readBuckets } from '../lib/store';
import type { Mark } from '../group/assemble';
import { readGroupsManifest } from '../group/run';
import { thingKey } from '../group/things';
import type { ThingSummary } from './summary';

export type ProjectState = 'open' | 'ended' | 'delivered' | 'delivered-in-part';
export type { ThingSummary };
export interface GroupsRead {
  /** Project id -> thing keys. */
  members: Map<string, string[]>;
  marks: Map<string, Mark>;
  /** Links in effect whose relation is replaced, as [thing key, thing key]; the direction is not read. */
  replaced: [string, string][];
  /** The replaced links the grouping marks as resumed and replaced not told apart: no direction. */
  replacedNotTold: [string, string][];
  /**
   * Links in effect whose relation is same between two permits, as [thing key, thing key]. The
   * pairs of two new-building permits are counted by `newBuildingSamePairs`, which has the kinds.
   */
  samePermitPairs: [string, string][];
}

const PROJECT_RULE = { id: 'history/project', version: 1 } as const;
const MEMBER_RULE = { id: 'history/member', version: 1 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The groups as committed under `<dataDir>/groups`: members, marks, replaced links, same-permit links. */
export function readGroupsForHistory(dataDir: string): GroupsRead {
  const manifest = readGroupsManifest(dataDir);
  const dir = (kind: 'links' | 'members' | 'projects') => join(dataDir, 'groups', kind);
  const linkOf = (item: DerivedItem): Subject => {
    if (!item.link) throw new CannotRun(`${item.id}: a link item with no link`);
    return item.link;
  };
  const members = new Map<string, string[]>();
  for (const e of readBuckets(dir('members'), manifest.files.members)) {
    const item = e as DerivedItem;
    const project = linkOf(item).id;
    const list = members.get(project);
    const key = item.id.slice('member#'.length);
    if (list) list.push(key);
    else members.set(project, [key]);
  }
  for (const list of members.values()) list.sort(cmp);
  const marks = new Map<string, Mark>();
  for (const e of readBuckets(dir('projects'), manifest.files.projects)) {
    const item = e as DerivedItem;
    marks.set(item.about.id, item.values.mark as Mark);
  }
  const replaced: [string, string][] = [];
  const replacedNotTold: [string, string][] = [];
  const samePermitPairs: [string, string][] = [];
  for (const e of readBuckets(dir('links'), manifest.files.links)) {
    const item = e as DerivedItem;
    const { relation, verdict } = item.values;
    const other = linkOf(item);
    const pair: [string, string] = [thingKey(item.about), thingKey(other)];
    if (relation === 'replaced' && verdict === 'tied')
      (item.values.mark === 'not-told-apart' ? replacedNotTold : replaced).push(pair);
    if (
      relation === 'same' &&
      verdict === 'joined' &&
      item.about.type === 'permit' &&
      other.type === 'permit'
    )
      samePermitPairs.push(pair);
  }
  const byPair = (x: [string, string], y: [string, string]) => cmp(x[0], y[0]) || cmp(x[1], y[1]);
  replaced.sort(byPair);
  replacedNotTold.sort(byPair);
  samePermitPairs.sort(byPair);
  return { members, marks, replaced, replacedNotTold, samePermitPairs };
}

/** The same-and-joined pairs of two new-building permits (kind building), by the kinds the things have. */
export function newBuildingSamePairs(
  g: GroupsRead,
  things: ReadonlyMap<string, ThingSummary>
): number {
  const isBuilding = (k: string) => things.get(k)?.thing.values.kind === 'building';
  return g.samePermitPairs.filter(([a, b]) => isBuilding(a) && isBuilding(b)).length;
}

/** The projects none of whose members the things hold: they get no item. */
export function projectsWithoutThings(
  g: GroupsRead,
  things: ReadonlyMap<string, ThingSummary>
): string[] {
  return [...g.members]
    .filter(([, keys]) => !keys.some((k) => things.has(k)))
    .map(([project]) => project)
    .sort(cmp);
}

/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));

interface Heard {
  text: string;
  by: string;
  order: string;
  /** The event is dated to a day, not only a year. */
  day: boolean;
}

/** The first and last event across the members, ties by thing key, then event id. */
function heardOf(members: { key: string; s: ThingSummary }[]): { first?: Heard; last?: Heard } {
  const all: (Heard & { id: string })[] = [];
  for (const { key, s } of members)
    for (const e of s.events)
      if (e.when)
        all.push({
          text: `${e.values.event} ${whenText(e.when)}`,
          by: key,
          order: orderKey(e.when),
          day: 'day' in e.when,
          id: e.id
        });
  if (all.length === 0) return {};
  all.sort((a, b) => cmp(a.order, b.order) || cmp(a.by, b.by) || cmp(a.id, b.id));
  return { first: all[0], last: all[all.length - 1] };
}

const anyFigure = (s: ThingSummary, name: string): DerivedItem | undefined =>
  s.figures.find((f) => f.values.figure === name);
const valueOf = (f: DerivedItem | undefined): number[] => (f ? [f.figures.value] : []);
const sum = (parts: number[]): number | null =>
  parts.length === 0 ? null : parts.reduce((a, b) => a + b, 0);

/** The State's certificate row (`hcd-apr-table-a2`) is the speaker of a claim id with this prefix. */
const STATE_ROW = 'hcd-apr-table-a2#';

/**
 * The homes a building's certificates state: the sum of the `homes` figures at its `certificate`
 * events, each certificate once (a figure per certificate event, told by its `eventId`), and the
 * homes figure of certificates no event dates (no `eventId`, told by its id): real units, in no
 * year of the yearly table. A certificate's homes are that certificate's own units, not a running
 * total: a building of 74 homes has certificates of 35, 12, 8, 10 and 1. The `first-certificate`
 * and `final-certificate` events are views of these certificates, so neither is added. Where no
 * certificate carries homes, the building's `first-certificate` homes figure when it picked the
 * State's certificate row: the State's report is another way of measuring (`state-report` in
 * sources.json), used for delivered homes only where the City's certificates give none, so a
 * building's homes come from one or the other, never both added. The homes Housing Production
 * counts as completed stay their own line. None otherwise.
 */
function deliveredHomes(s: ThingSummary): number[] {
  const certificates = new Map<string, number>();
  for (const f of s.figures)
    if (f.values.figure === 'homes' && f.values.event === 'certificate')
      certificates.set(f.values.eventId ?? f.id, f.figures.value);
  if (certificates.size > 0) return [...certificates.values()];
  const state = s.figures.find(
    (f) =>
      f.values.figure === 'homes' &&
      f.values.event === 'first-certificate' &&
      (f.values.picked ?? '').startsWith(STATE_ROW)
  );
  return valueOf(state);
}

/**
 * The homes lines of one project, each only when a member figure is behind it. They are side by
 * side and never summed into one. `homesEntitled` sums every case of the project. The homes
 * Housing Production counts as completed are their own line, not part of `homesDelivered`.
 */
function homesLines(members: ThingSummary[]): Record<string, number> {
  const of = (...kinds: string[]) => members.filter((s) => kinds.includes(s.thing.values.kind));
  const lines: Record<string, number | null> = {
    homesEntitled: sum(of('planning-case').flatMap((s) => valueOf(anyFigure(s, 'homesEntitled')))),
    homesPermitted: sum(of('building').flatMap((s) => valueOf(anyFigure(s, 'homesPermitted')))),
    homesDelivered: sum(of('building').flatMap(deliveredHomes)),
    homesAltered: sum(
      of('alteration').flatMap((s) => {
        const before = anyFigure(s, 'homesBefore');
        const after = anyFigure(s, 'homesAfter');
        return before && after ? [after.figures.value - before.figures.value] : [];
      })
    ),
    homesRemoved: sum(of('demolition').flatMap((s) => valueOf(anyFigure(s, 'homesRemoved')))),
    netHomesCompletedHousingProduction: sum(
      of('building', 'alteration').flatMap((s) =>
        valueOf(anyFigure(s, 'netHomesHousingProduction'))
      )
    )
  };
  return Object.fromEntries(
    Object.entries(lines).filter((e): e is [string, number] => e[1] !== null)
  );
}

/**
 * The buildings a project's alterations put up: the members drawn as a new structure
 * (`newStructure` yes), each with its lots today and its homes after less before. Permits that
 * give the same homes and share any lot are one building, joined through each other (A and B
 * share a lot, B and C another: one), so the building is counted once. An entry's lot is the
 * smallest every member holds, else the smallest two of them share; a single permit's, its
 * smallest. Entries by lot, then homes, permits sorted; none when no member is drawn as new.
 */
function oneBuilding(members: ThingSummary[]): { lot: string; homes: number; permits: string[] }[] {
  const drawn = members
    .filter((s) => s.thing.values.newStructure === 'yes')
    .map((s) => ({
      permit: s.thing.about.id,
      lots: (s.thing.values.lots ?? '').split(',').filter((l) => l !== ''),
      homes:
        (anyFigure(s, 'homesAfter')?.figures.value ?? 0) -
        (anyFigure(s, 'homesBefore')?.figures.value ?? 0)
    }));
  // Union-find over the drawn permits: same homes and a lot in common.
  const parent = drawn.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++)
      if (drawn[i].homes === drawn[j].homes && drawn[i].lots.some((l) => drawn[j].lots.includes(l)))
        parent[root(j)] = root(i);
  const groups = new Map<number, typeof drawn>();
  drawn.forEach((d, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), d]));
  return [...groups.values()]
    .map((g) => ({
      lot: buildingLot(g.map((d) => d.lots)),
      homes: g[0].homes,
      permits: g.map((d) => d.permit).sort(cmp)
    }))
    .sort((a, b) => cmp(a.lot, b.lot) || a.homes - b.homes);
}

/** The smallest lot every list holds, else the smallest two lists share, else the smallest. */
function buildingLot(lists: string[][]): string {
  const all = [...new Set(lists.flat())].sort(cmp);
  const holders = (lot: string) => lists.filter((l) => l.includes(lot)).length;
  return (
    all.find((lot) => holders(lot) === lists.length) ??
    all.find((lot) => holders(lot) >= 2) ??
    all[0] ??
    ''
  );
}

/**
 * Ended: every member ended, none delivered. Delivered: every building delivered (a project with
 * no building: every alteration, and with none of those, every demolition). Delivered in part:
 * some of them. Otherwise open. A member that is not held, or whose kind is unresolved, is open.
 */
function stateOf(members: ThingSummary[]): ProjectState {
  const kindOf = (kind: string) => members.filter((s) => s.thing.values.kind === kind);
  const pool =
    [kindOf('building'), kindOf('alteration'), kindOf('demolition')].find(
      (list) => list.length > 0
    ) ?? [];
  const delivered = pool.filter((s) => s.thing.values.state === 'delivered').length;
  if (pool.length > 0 && delivered === pool.length) return 'delivered';
  if (delivered > 0) return 'delivered-in-part';
  if (members.some((s) => s.thing.values.state === 'delivered')) return 'open';
  return members.length > 0 && members.every((s) => s.thing.values.state === 'ended')
    ? 'ended'
    : 'open';
}

const derived = (
  o: Pick<DerivedItem, 'id' | 'about' | 'event' | 'figures' | 'values' | 'link' | 'rule' | 'from'>
): DerivedItem => ({ ...o, origin: 'derived', when: null, rawWhen: null, implausible: null });

/**
 * history#<project>: event 'history-project', about the project, values { mark, state,
 * firstHeardOf, firstHeardOfBy, lastHeardOf, lastHeardOfBy, replaces?, replacedBy?, tiedTo?,
 * replacedWithin?, oneBuilding? }, figures { homesEntitled?, homesPermitted?, homesDelivered?,
 * homesAltered?, homesRemoved?, netHomesCompletedHousingProduction?, entitledLessPermitted? },
 * from the members' thing item ids. history-member#<thing key>: event 'link', about the thing,
 * link the project, values { mark }, from [thing item id]. A member the things do not hold is
 * left out, and a project with none held gets no item (`projectsWithoutThings`). A project with
 * no mark cannot run. `oneBuilding` is a JSON list of { lot, homes, permits }, one per building
 * the project's alterations put up (`oneBuilding`).
 *
 * `replaces`, `replacedBy`, `tiedTo` are JSON lists of project ids. A replaced link between two
 * projects is oriented only by the first heard of day of the two linked things (the earlier is
 * replaced); when either has no dated event, the days are equal, or the grouping marks the link
 * as not told apart, it is kept in `tiedTo` of both. A replaced link between two things of one
 * project is kept in `replacedWithin`, a JSON list of sorted [thing key, thing key] pairs, so the
 * homes can be counted once later. `homesEntitled` sums every case of the project.
 */
export function projectItems(
  g: GroupsRead,
  things: ReadonlyMap<string, ThingSummary>
): DerivedItem[] {
  const held = new Map<string, { key: string; s: ThingSummary }[]>();
  const projectOfThing = new Map<string, string>();
  for (const [project, keys] of g.members) {
    const list = [...keys]
      .sort(cmp)
      .filter((k) => things.has(k))
      .map((k) => ({ key: k, s: things.get(k)! }));
    if (list.length === 0) continue;
    held.set(project, list);
    for (const m of list) projectOfThing.set(m.key, project);
  }
  const heard = new Map([...held].map(([p, list]) => [p, heardOf(list)]));
  /** A thing's first heard of day; null when it has none, or its first is only a year. */
  const firstOf = (key: string): string | null => {
    const first = heardOf([{ key, s: things.get(key)! }]).first;
    return first?.day ? first.order : null;
  };

  const replaces = new Map<string, Set<string>>();
  const replacedBy = new Map<string, Set<string>>();
  const tiedTo = new Map<string, Set<string>>();
  const within = new Map<string, Map<string, [string, string]>>();
  const add = (map: Map<string, Set<string>>, k: string, v: string) =>
    map.set(k, (map.get(k) ?? new Set()).add(v));
  const place = ([x, y]: [string, string], notTold: boolean) => {
    const px = projectOfThing.get(x);
    const py = projectOfThing.get(y);
    if (px === undefined || py === undefined) return;
    if (px === py) {
      const pair: [string, string] = cmp(x, y) <= 0 ? [x, y] : [y, x];
      const list = within.get(px) ?? new Map<string, [string, string]>();
      list.set(JSON.stringify(pair), pair);
      within.set(px, list);
      return;
    }
    const dx = firstOf(x);
    const dy = firstOf(y);
    if (notTold || dx === null || dy === null || dx === dy) {
      add(tiedTo, px, py);
      add(tiedTo, py, px);
      return;
    }
    const [earlier, later] = cmp(dx, dy) < 0 ? [px, py] : [py, px];
    add(replacedBy, earlier, later);
    add(replaces, later, earlier);
  };
  for (const pair of g.replaced) place(pair, false);
  for (const pair of g.replacedNotTold) place(pair, true);
  const listOf = (set: Set<string>) => JSON.stringify([...set].sort(cmp));

  const items: DerivedItem[] = [];
  for (const [project, list] of held) {
    const mark = g.marks.get(project);
    if (mark === undefined) throw new CannotRun(`${project}: a project with no mark`);
    const lines = homesLines(list.map((m) => m.s));
    const figures: Record<string, number> = { ...lines };
    const values: Record<string, string> = { mark, state: stateOf(list.map((m) => m.s)) };
    const { first, last } = heard.get(project)!;
    if (first) {
      values.firstHeardOf = first.text;
      values.firstHeardOfBy = first.by;
    }
    if (last) {
      values.lastHeardOf = last.text;
      values.lastHeardOfBy = last.by;
    }
    if (lines.homesEntitled !== undefined && lines.homesPermitted !== undefined)
      figures.entitledLessPermitted = lines.homesEntitled - lines.homesPermitted;
    if (replaces.has(project)) values.replaces = listOf(replaces.get(project)!);
    if (replacedBy.has(project)) values.replacedBy = listOf(replacedBy.get(project)!);
    if (tiedTo.has(project)) values.tiedTo = listOf(tiedTo.get(project)!);
    const buildings = oneBuilding(list.map((m) => m.s));
    if (buildings.length > 0) values.oneBuilding = JSON.stringify(buildings);
    if (within.has(project))
      values.replacedWithin = JSON.stringify(
        [...within.get(project)!.values()].sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]))
      );
    items.push(
      derived({
        id: `history#${project}`,
        about: { type: 'project', id: project },
        event: 'history-project',
        figures,
        values,
        link: null,
        rule: PROJECT_RULE,
        from: list.map((m) => m.s.thing.id)
      })
    );
    for (const m of list)
      items.push(
        derived({
          id: `history-member#${m.key}`,
          about: m.s.thing.about,
          event: 'link',
          figures: {},
          values: { mark },
          link: { type: 'project', id: project },
          rule: MEMBER_RULE,
          from: [m.s.thing.id]
        })
      );
  }
  return items.sort((x, y) => cmp(x.id, y.id));
}
