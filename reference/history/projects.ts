import { join } from 'node:path';
import type { DerivedItem, When } from '../lib/claim';
import { readBuckets } from '../lib/store';
import type { Mark } from '../group/assemble';
import { readGroupsManifest } from '../group/run';
import { thingKey } from '../group/things';
import type { Support } from './support';

export type ProjectState = 'open' | 'ended' | 'delivered' | 'delivered-in-part';
/** What the projects step reads of one thing: its thing item and its event and figure items. */
export interface ThingSummary {
  thing: DerivedItem;
  events: DerivedItem[];
  figures: DerivedItem[];
}
export interface GroupsRead {
  /** Project id -> thing keys. */
  members: Map<string, string[]>;
  marks: Map<string, Mark>;
  /** Links in effect whose relation is replaced, as [thing key, thing key]; the direction is not read. */
  replaced: [string, string][];
  /** Links in effect whose relation is same between two permits. */
  samePermitPairs: number;
}

const PROJECT_RULE = { id: 'history/project', version: 1 } as const;
const MEMBER_RULE = { id: 'history/member', version: 1 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The groups as committed under `<dataDir>/groups`: members, marks, replaced links, same-permit links. */
export function readGroupsForHistory(dataDir: string): GroupsRead {
  const manifest = readGroupsManifest(dataDir);
  const dir = (kind: 'links' | 'members' | 'projects') => join(dataDir, 'groups', kind);
  const members = new Map<string, string[]>();
  for (const e of readBuckets(dir('members'), manifest.files.members)) {
    const item = e as DerivedItem;
    const project = item.link!.id;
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
  let samePermitPairs = 0;
  for (const e of readBuckets(dir('links'), manifest.files.links)) {
    const item = e as DerivedItem;
    const { relation, verdict } = item.values;
    if (relation === 'replaced' && verdict === 'tied')
      replaced.push([thingKey(item.about), thingKey(item.link!)]);
    if (
      relation === 'same' &&
      verdict === 'joined' &&
      item.about.type === 'permit' &&
      item.link!.type === 'permit'
    )
      samePermitPairs++;
  }
  replaced.sort((x, y) => cmp(x[0], y[0]) || cmp(x[1], y[1]));
  return { members, marks, replaced, samePermitPairs };
}

/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));

interface Heard {
  text: string;
  by: string;
  order: string;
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
          id: e.id
        });
  if (all.length === 0) return {};
  all.sort((a, b) => cmp(a.order, b.order) || cmp(a.by, b.by) || cmp(a.id, b.id));
  return { first: all[0], last: all[all.length - 1] };
}

/** Any conflicting is conflicting; all corroborated is corroborated; else single. */
function combine(supports: string[]): Support {
  if (supports.includes('conflicting')) return 'conflicting';
  return supports.every((s) => s === 'corroborated') ? 'corroborated' : 'single';
}

interface Line {
  value: number;
  support: Support;
}
const figureOf = (s: ThingSummary, event: string, name: string): DerivedItem | undefined =>
  s.figures.find((f) => f.values.figure === name && f.values.event === event);
const anyFigure = (s: ThingSummary, name: string): DerivedItem | undefined =>
  s.figures.find((f) => f.values.figure === name);

function total(parts: { value: number; support: string }[]): Line | null {
  if (parts.length === 0) return null;
  return {
    value: parts.reduce((sum, p) => sum + p.value, 0),
    support: combine(parts.map((p) => p.support))
  };
}
const partOf = (f: DerivedItem | undefined) =>
  f ? [{ value: f.figures.value, support: f.values.support }] : [];

/** The homes lines of one project, each only when a member figure is behind it. */
function homesLines(members: ThingSummary[]): Record<string, Line> {
  const of = (kind: string) => members.filter((s) => s.thing.values.kind === kind);
  const lines: Record<string, Line | null> = {
    homesEntitled: total(of('planning-case').flatMap((s) => partOf(anyFigure(s, 'homesEntitled')))),
    homesPermitted: total(of('building').flatMap((s) => partOf(anyFigure(s, 'homesPermitted')))),
    homesDelivered: total(
      of('building').flatMap((s) =>
        partOf(
          figureOf(s, 'final-certificate', 'homes') ?? figureOf(s, 'first-certificate', 'homes')
        )
      )
    ),
    homesAltered: total(
      of('alteration').flatMap((s) => {
        const before = anyFigure(s, 'homesBefore');
        const after = anyFigure(s, 'homesAfter');
        return before && after
          ? [
              {
                value: after.figures.value - before.figures.value,
                support: combine([before.values.support, after.values.support])
              }
            ]
          : [];
      })
    ),
    homesRemoved: total(of('demolition').flatMap((s) => partOf(anyFigure(s, 'homesRemoved'))))
  };
  return Object.fromEntries(
    Object.entries(lines).filter((e): e is [string, Line] => e[1] !== null)
  );
}

/**
 * Ended: every member ended, none delivered. Delivered: every building (else every alteration)
 * delivered. Delivered in part: some of them. Otherwise open. A member that is not held, or whose
 * kind is unresolved, is open.
 */
function stateOf(members: ThingSummary[]): ProjectState {
  const deliverers = members.filter((s) => s.thing.values.kind === 'building');
  const pool =
    deliverers.length > 0
      ? deliverers
      : members.filter((s) => s.thing.values.kind === 'alteration');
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
 * firstHeardOf, firstHeardOfBy, lastHeardOf, lastHeardOfBy, replaces?, replacedBy? (JSON lists of
 * project ids), a `<line>Support` for each homes line }, figures { homesEntitled?, homesPermitted?,
 * homesDelivered?, homesAltered?, homesRemoved?, entitledLessPermitted? }, from the members' thing
 * item ids. history-member#<thing key>: event 'link', about the thing, link the project, values
 * { mark }, from [thing item id]. A member the things do not hold is left out. A replaced link
 * is read as the project first heard of earlier being replaced by the other.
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
    held.set(project, list);
    for (const m of list) projectOfThing.set(m.key, project);
  }
  const heard = new Map([...held].map(([p, list]) => [p, heardOf(list)]));
  const replaces = new Map<string, Set<string>>();
  const replacedBy = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, k: string, v: string) =>
    map.set(k, (map.get(k) ?? new Set()).add(v));
  for (const [x, y] of g.replaced) {
    const px = projectOfThing.get(x);
    const py = projectOfThing.get(y);
    if (px === undefined || py === undefined || px === py) continue;
    const hx = heard.get(px)?.first?.order ?? '';
    const hy = heard.get(py)?.first?.order ?? '';
    const [earlier, later] =
      cmp(hx, hy) < 0 || (hx === hy && cmp(px, py) < 0) ? [px, py] : [py, px];
    add(replacedBy, earlier, later);
    add(replaces, later, earlier);
  }

  const items: DerivedItem[] = [];
  for (const [project, list] of held) {
    const mark = g.marks.get(project) ?? 'settled';
    const lines = homesLines(list.map((m) => m.s));
    const figures: Record<string, number> = {};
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
    for (const [name, line] of Object.entries(lines)) {
      figures[name] = line.value;
      values[`${name}Support`] = line.support;
    }
    if (lines.homesEntitled && lines.homesPermitted)
      figures.entitledLessPermitted = lines.homesEntitled.value - lines.homesPermitted.value;
    if (replaces.has(project))
      values.replaces = JSON.stringify([...replaces.get(project)!].sort(cmp));
    if (replacedBy.has(project))
      values.replacedBy = JSON.stringify([...replacedBy.get(project)!].sort(cmp));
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
