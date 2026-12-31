import { describe, expect, it } from 'vitest';
import {
  figureOf,
  hasHomes,
  type CannotSay,
  type EventName,
  type Figure,
  type FigureName,
  type ReplayedHistory,
  type Site,
  type Thing,
  type ThingKind
} from '../lib/form';
import { building, historyOf } from '../test/make';
import { shopMadeHomes, workThings } from '../test/work';
import { allLines, measure } from './index';

const figure = (name: FigureName, value: number): Figure => ({ name, value, when: null });
const site = (combined: boolean): Site => ({ combined, earlierUse: 'housing', lotAreaSqft: 5000 });

/** A building of 2015 that took every step, on one lot. */
const whole = (lot: string, homes: number, more: Figure[] = []): Thing =>
  building({
    homes,
    lots: [lot],
    site: site(true),
    figures: [figure('stories', 4), ...more],
    events: {
      'permit-filed': '2015-02-01',
      issued: '2015-04-01',
      authorised: '2015-05-01',
      'work-began': '2015-09-01',
      certificate: '2016-02-01',
      completed: '2016-03-01'
    }
  });
const demolition = (lot: string, removed: number): Thing =>
  building({
    kind: 'demolition',
    lots: [lot],
    figures: [figure('homes-removed', removed)],
    events: { 'permit-filed': '2014-01-01', completed: '2014-03-01' }
  });
const alteration = (net: number): Thing =>
  building({
    kind: 'alteration',
    figures: [figure('net-homes', net)],
    events: { completed: '2014-03-01' }
  });

/** A record with something in each line. */
const things: Thing[] = [
  whole('0001001', 3),
  whole('0002001', 40, [figure('affordable-homes', 40)]),
  // Ended, and its lot tried again; one that stands still; one that got no further than its permit.
  building({
    homes: 5,
    lots: ['0001001'],
    events: { 'permit-filed': '2012-01-01', authorised: '2012-02-01', ended: '2013-06-01' }
  }),
  building({ homes: 2, events: { 'permit-filed': '2009-01-01', authorised: '2010-01-01' } }),
  building({ homes: 4, events: { 'permit-filed': '2015-01-01', issued: '2015-03-01' } }),
  building({ homes: 0, events: { authorised: '2014-01-01' } }),
  building({ events: { authorised: '2014-01-01' } }),
  demolition('0001001', 1),
  demolition('0009001', 0),
  alteration(2),
  alteration(-1)
];
const pair: Thing[] = [whole('0003001', 6), whole('0004001', 7)];
const plannedAs: Thing = building({
  kind: 'planning-case',
  homes: 13,
  events: { filed: '2013-01-01' }
});
const { things: withFloor, ...lists } = workThings();
const alone = historyOf([...things, ...withFloor], lists);
const record: ReplayedHistory = {
  ...alone,
  projects: [...alone.projects, shopMadeHomes(), { id: 'pair', things: [...pair, plannedAs] }]
};

type Without = (history: ReplayedHistory) => ReplayedHistory;
const each =
  (change: (thing: Thing) => Thing | null): Without =>
  (history) => ({
    ...history,
    projects: history.projects.map((p) => ({
      ...p,
      things: p.things.flatMap((t) => change(t) ?? [])
    }))
  });
const withoutEvent = (...names: EventName[]) =>
  each((t) => ({ ...t, events: t.events.filter((e) => !names.includes(e.name)) }));
const withoutKind = (kind: ThingKind) => each((t) => (t.kind === kind ? null : t));
const withoutFigure = (name: FigureName) =>
  each((t) => ({ ...t, figures: t.figures.filter((f) => f.name !== name) }));
const withoutSite = (of: keyof Site) =>
  each((t) => ({ ...t, site: t.site && { ...t.site, [of]: null } }));

/** The record as an engine would give it that cannot say the thing named. */
const WITHOUT: Record<CannotSay, Without> = {
  'event:permit-filed': withoutEvent('permit-filed'),
  'event:issued': withoutEvent('issued'),
  'event:work-began': withoutEvent('work-began'),
  'kind:alteration': withoutKind('alteration'),
  'kind:demolition': withoutKind('demolition'),
  'kind:planning-case': withoutKind('planning-case'),
  projects: (history) => ({
    ...history,
    projects: history.projects.flatMap((p) => p.things.map((t) => ({ id: t.id, things: [t] })))
  }),
  // Each step of a building as a building of its own.
  'building-lives': (history) => ({
    ...history,
    projects: history.projects.map((p) => ({
      ...p,
      things: p.things.flatMap((t) =>
        t.kind === 'building'
          ? t.events.map((e) => ({ ...t, id: `${t.id}/${e.name}`, events: [e] }))
          : [t]
      )
    }))
  }),
  'buildings-without-homes': each((t) => (t.kind === 'building' && !hasHomes(t) ? null : t)),
  'demolitions-without-homes': each((t) =>
    t.kind === 'demolition' && !figureOf(t, 'homes-removed') ? null : t
  ),
  'affordable-homes': withoutFigure('affordable-homes'),
  stories: withoutFigure('stories'),
  lots: each((t) => ({ ...t, lots: [] })),
  'site:combined': withoutSite('combined'),
  'site:earlier-use': withoutSite('earlierUse'),
  'site:lot-area': withoutSite('lotAreaSqft'),
  'floor-area': each(({ floor: _floor, ...t }) => t),
  'floor-jobs': ({ jobs: _jobs, unsure: _unsure, ...history }) => history,
  'office-approvals': ({ officeApprovals: _approvals, ...history }) => history
};

const context = { from: '2005-01-01', until: '2025-12-31', blocks: 100 };
const valuesOf = (history: ReplayedHistory) =>
  new Map(measure(history, context).map((r) => [`${r.line} ${r.cell}`, r.value]));

describe('what a history cannot say', () => {
  const full = valuesOf(record);

  it('is tried on a record with something in every line', () => {
    const held = new Set([...full].flatMap(([key, v]) => (v ? [key.split(' ')[0]] : [])));
    expect(allLines().filter((l) => !held.has(l.id))).toEqual([]);
  });

  it('has names a slip of the pen does not compile as', () => {
    // @ts-expect-error: no line knows this name, so it would leave out nothing
    const misspelled: CannotSay = 'affordable-home';
    expect(Object.keys(WITHOUT)).not.toContain(misspelled);
  });

  it.each(Object.keys(WITHOUT) as CannotSay[])('%s: no line reads 0 for want of it', (name) => {
    const got = valuesOf({ ...WITHOUT[name](record), cannotSay: [name] });
    expect([...got].filter(([key, v]) => v === 0 && full.get(key))).toEqual([]);
  });
});
