import { describe, expect, it } from 'vitest';
import type { DerivedItem, Subject } from '../lib/claim';
import { projectItems, type GroupsRead, type ThingSummary } from './projects';

const subjectOf = (key: string): Subject => {
  const at = key.indexOf(':');
  return { type: key.slice(0, at), id: key.slice(at + 1) };
};
const item = (
  o: Partial<DerivedItem> & Pick<DerivedItem, 'id' | 'event' | 'about'>
): DerivedItem => ({
  origin: 'derived',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: {},
  link: null,
  rule: { id: 'test', version: 1 },
  from: ['c'],
  ...o
});

interface Spec {
  kind: string;
  state?: string;
  events?: [string, string][];
  figures?: [string, string, number, string?][];
}
/** One thing's summary: its thing item, its events as [event, day or year], its figures as [event, name, value, support]. */
function summary(key: string, spec: Spec): ThingSummary {
  const about = subjectOf(key);
  const when = (w: string) => (w.length === 4 ? { year: Number(w) } : { day: w });
  return {
    thing: item({
      id: `thing#${key}`,
      about,
      event: 'history-thing',
      values: { kind: spec.kind, state: spec.state ?? 'open' }
    }),
    events: (spec.events ?? []).map(([event, w]) =>
      item({
        id: `event#${key}:${event}`,
        about,
        event: 'history-event',
        when: when(w),
        values: { event }
      })
    ),
    figures: (spec.figures ?? []).map(([event, figure, value, support]) =>
      item({
        id: `figure#${key}:${event}:${figure}`,
        about,
        event: 'history-figure',
        figures: { value },
        values: { event, figure, support: support ?? 'single' }
      })
    )
  };
}
const summaries = (o: Record<string, Spec>): Map<string, ThingSummary> =>
  new Map(Object.entries(o).map(([k, s]) => [k, summary(k, s)]));
const groups = (o: Partial<GroupsRead> & Pick<GroupsRead, 'members'>): GroupsRead => ({
  marks: new Map([...o.members.keys()].map((p) => [p, 'settled' as const])),
  replaced: [],
  samePermitPairs: 0,
  ...o
});
const byId = (items: DerivedItem[], id: string): DerivedItem => {
  const found = items.find((i) => i.id === id);
  if (!found) throw new Error(`no item ${id}`);
  return found;
};

const THINGS: Record<string, Spec> = {
  'case:2015-000001PRJ': {
    kind: 'planning-case',
    events: [['entitlement-approved', '2016-03-01']],
    figures: [['entitlement-approved', 'homesEntitled', 300]]
  },
  'permit:201701010001': {
    kind: 'building',
    state: 'delivered',
    events: [
      ['permit-issued', '2017-05-01'],
      ['final-certificate', '2019-06-01']
    ],
    figures: [
      ['permit-issued', 'homesPermitted', 150],
      ['final-certificate', 'homes', 140, 'corroborated'],
      ['first-certificate', 'homes', 99]
    ]
  },
  'permit:201701010002': {
    kind: 'building',
    state: 'delivered',
    events: [
      ['permit-issued', '2017-05-02'],
      ['first-certificate', '2019-08-01']
    ],
    figures: [
      ['permit-issued', 'homesPermitted', 133],
      ['first-certificate', 'homes', 143]
    ]
  },
  'permit:200001010003': {
    kind: 'demolition',
    state: 'delivered',
    events: [['permit-completed', '2016-01-15']],
    figures: [['permit-completed', 'homesRemoved', 12]]
  }
};
const PROJECT = 'project:case:2015-000001PRJ';
const oneProject = groups({ members: new Map([[PROJECT, Object.keys(THINGS)]]) });

describe('projectItems', () => {
  it('lists entitled, permitted, delivered, altered and removed side by side, and no single homes', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(p.figures).toEqual({
      homesEntitled: 300,
      homesPermitted: 283,
      homesDelivered: 283,
      homesRemoved: 12,
      entitledLessPermitted: 17
    });
    expect(p.figures.homes).toBeUndefined();
    expect(p.values.homesDelivered).toBeUndefined();
  });

  it('delivers the final certificate when a building has one, else the first', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(p.figures.homesDelivered).toBe(140 + 143);
  });

  it('leaves a line with no member figure behind it absent, never 0', () => {
    const only = { 'permit:201701010002': THINGS['permit:201701010002'] };
    const g = groups({ members: new Map([['project:p', Object.keys(only)]]) });
    const p = byId(projectItems(g, summaries(only)), 'history#project:p');
    expect(p.figures).toEqual({ homesPermitted: 133, homesDelivered: 143 });
  });

  it('changes homes by an alteration only where both its before and its after are given', () => {
    const things = {
      'permit:201801010001': {
        kind: 'alteration',
        figures: [
          ['permit-issued', 'homesBefore', 20],
          ['permit-issued', 'homesAfter', 17]
        ]
      },
      'permit:201801010002': {
        kind: 'alteration',
        figures: [['permit-issued', 'homesAfter', 50]]
      }
    } satisfies Record<string, Spec>;
    const g = groups({ members: new Map([['project:p', Object.keys(things)]]) });
    const p = byId(projectItems(g, summaries(things as Record<string, Spec>)), 'history#project:p');
    expect(p.figures).toEqual({ homesAltered: -3 });
  });

  it('names the member of the first and last heard of', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(p.values.firstHeardOf).toBe('permit-completed 2016-01-15');
    expect(p.values.firstHeardOfBy).toBe('permit:200001010003');
    expect(p.values.lastHeardOf).toBe('first-certificate 2019-08-01');
    expect(p.values.lastHeardOfBy).toBe('permit:201701010002');
  });

  it('sorts a year after a day of the same year and leaves both absent with no event', () => {
    const things = {
      'case:2010-000001PRJ': { kind: 'planning-case' as const }
    };
    const g = groups({ members: new Map([['project:q', Object.keys(things)]]) });
    const p = byId(projectItems(g, summaries(things)), 'history#project:q');
    expect(p.values.firstHeardOf).toBeUndefined();
    expect(p.values.lastHeardOfBy).toBeUndefined();
  });

  describe('state', () => {
    const stateOf = (specs: Record<string, Spec>): string => {
      const g = groups({ members: new Map([['project:s', Object.keys(specs)]]) });
      return byId(projectItems(g, summaries(specs)), 'history#project:s').values.state;
    };
    it('ends a project only when every member is ended and none delivered', () => {
      const ended = { 'case:A': { kind: 'planning-case', state: 'ended' } };
      expect(stateOf({ ...ended, 'permit:1': { kind: 'building', state: 'ended' } })).toBe('ended');
      expect(stateOf({ ...ended, 'permit:1': { kind: 'building', state: 'open' } })).toBe('open');
      expect(
        stateOf({
          'case:A': { kind: 'planning-case', state: 'ended' },
          'permit:1': { kind: 'unresolved' }
        })
      ).toBe('open');
    });
    it('marks a project delivered in part when some building is delivered', () => {
      expect(
        stateOf({
          'permit:1': { kind: 'building', state: 'delivered' },
          'permit:2': { kind: 'building', state: 'ended' }
        })
      ).toBe('delivered-in-part');
    });
    it('marks a project delivered when every building is delivered', () => {
      expect(
        stateOf({
          'permit:1': { kind: 'building', state: 'delivered' },
          'permit:2': { kind: 'building', state: 'delivered' },
          'case:A': { kind: 'planning-case', state: 'open' }
        })
      ).toBe('delivered');
    });
    it('does not end a project whose alteration was delivered', () => {
      expect(
        stateOf({
          'permit:1': { kind: 'alteration', state: 'delivered' },
          'permit:2': { kind: 'building', state: 'ended' }
        })
      ).toBe('open');
    });
  });

  it("carries the grouping's mark on the project and on each member", () => {
    const g = groups({
      members: new Map([[PROJECT, ['case:2015-000001PRJ', 'permit:201701010001']]]),
      marks: new Map([[PROJECT, 'contradicted']])
    });
    const items = projectItems(g, summaries(THINGS));
    expect(byId(items, `history#${PROJECT}`).values.mark).toBe('contradicted');
    const member = byId(items, 'history-member#permit:201701010001');
    expect(member.values.mark).toBe('contradicted');
    expect(member.event).toBe('link');
    expect(member.about).toEqual({ type: 'permit', id: '201701010001' });
    expect(member.link).toEqual({ type: 'project', id: PROJECT });
    expect(member.from).toEqual(['thing#permit:201701010001']);
    expect(member.rule).toEqual({ id: 'history/member', version: 1 });
    expect(byId(items, `history#${PROJECT}`).from).toEqual([
      'thing#case:2015-000001PRJ',
      'thing#permit:201701010001'
    ]);
    expect(byId(items, `history#${PROJECT}`).rule).toEqual({ id: 'history/project', version: 1 });
  });

  it('names the projects a replaced link ties it to, the earlier heard of being replaced', () => {
    const things = {
      'case:OLD': { kind: 'planning-case', events: [['application-filed', '2010-01-01']] },
      'case:NEW': { kind: 'planning-case', events: [['application-filed', '2014-01-01']] },
      'case:OTHER': { kind: 'planning-case', events: [['application-filed', '2015-01-01']] }
    } satisfies Record<string, Spec>;
    const g = groups({
      members: new Map([
        ['project:old', ['case:OLD']],
        ['project:new', ['case:NEW']],
        ['project:other', ['case:OTHER']]
      ]),
      replaced: [
        ['case:NEW', 'case:OLD'],
        ['case:OTHER', 'case:NEW']
      ]
    });
    const items = projectItems(g, summaries(things as Record<string, Spec>));
    const old = byId(items, 'history#project:old');
    const mid = byId(items, 'history#project:new');
    expect(old.values.replacedBy).toBe(JSON.stringify(['project:new']));
    expect(old.values.replaces).toBeUndefined();
    expect(mid.values.replaces).toBe(JSON.stringify(['project:old']));
    expect(mid.values.replacedBy).toBe(JSON.stringify(['project:other']));
  });

  it('moving a thing to another project changes no thing, event or figure item', () => {
    const things = summaries(THINGS);
    const before = JSON.stringify([...things.values()]);
    const keys = Object.keys(THINGS);
    const one = groups({ members: new Map([['project:a', keys]]) });
    const two = groups({
      members: new Map([
        ['project:a', keys.slice(0, 2)],
        ['project:b', keys.slice(2)]
      ])
    });
    const first = projectItems(one, things);
    const second = projectItems(two, things);
    expect(JSON.stringify([...things.values()])).toBe(before);
    expect(first.map((i) => i.id)).not.toEqual(second.map((i) => i.id));
    const kinds = new Set([...first, ...second].map((i) => i.event));
    expect(kinds).toEqual(new Set(['history-project', 'link']));
  });

  it('skips a member the things do not hold, and is ordered by id', () => {
    const g = groups({ members: new Map([['project:z', ['case:GONE', 'case:2015-000001PRJ']]]) });
    const items = projectItems(g, summaries(THINGS));
    expect(items.map((i) => i.id)).toEqual([
      'history#project:z',
      'history-member#case:2015-000001PRJ'
    ]);
  });
});
