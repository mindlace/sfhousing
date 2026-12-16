import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject, SubjectType } from '../lib/claim';
import { pack, prepare, writeBuckets } from '../lib/store';
import {
  newBuildingSamePairs,
  projectItems,
  projectsWithoutThings,
  readGroupsForHistory,
  type GroupsRead,
  type ThingSummary
} from './projects';
import { traceProject } from './trace';

const subjectOf = (key: string): Subject => {
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as SubjectType, id: key.slice(at + 1) };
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

/**
 * An event is [event, day or year], with a third entry for a certificate's document type: its id
 * is then `event#<key>:certificate:<day>:<document>`, as events.ts makes it. A figure is
 * [event, name, value, '<day>:<document type>' of the certificate event it is at].
 */
interface Spec {
  kind: string;
  state?: string;
  /** More values of the thing item. */
  values?: Record<string, string>;
  events?: ([string, string] | [string, string, string])[];
  /** The fifth entry is the claim the figure picked, where a test needs it. */
  figures?: [string, string, number, string?, string?][];
}
const whenOf = (w: string) => (w.length === 4 ? { year: Number(w) } : { day: w });
function eventId(key: string, event: string, day: string, document?: string): string {
  return `event#${key}:${event}${event === 'certificate' ? `:${day}:${document}` : ''}`;
}
function claimOf(key: string, event: string, day: string, document?: string): string {
  return `claim:${key}:${event === 'final-certificate' ? 'certificate' : event}:${day}${document ? `:${document}` : ''}`;
}
function summary(key: string, spec: Spec): ThingSummary {
  const about = subjectOf(key);
  return {
    thing: item({
      id: `thing#${key}`,
      about,
      event: 'history-thing',
      values: { kind: spec.kind, state: spec.state ?? 'open', ...spec.values }
    }),
    events: (spec.events ?? []).map(([event, w, document]) =>
      item({
        id: eventId(key, event, w, document),
        about,
        event: 'history-event',
        when: whenOf(w),
        // A final certificate picks the claim of the certificate it is a day and document of.
        values: { event, picked: claimOf(key, event, w, document) },
        from: [claimOf(key, event, w, document)]
      })
    ),
    figures: (spec.figures ?? []).map(([event, figure, value, certificate, picked]) =>
      item({
        id: `figure#${key}:${event}:${figure}`,
        about,
        event: 'history-figure',
        figures: { value },
        values: {
          event,
          figure,
          support: 'single',
          ...(picked ? { picked } : {}),
          ...(certificate
            ? {
                eventId: eventId(
                  key,
                  'certificate',
                  ...(certificate.split(':') as [string, string])
                )
              }
            : {})
        }
      })
    )
  };
}
const summaries = (o: Record<string, Spec>): Map<string, ThingSummary> =>
  new Map(Object.entries(o).map(([k, s]) => [k, summary(k, s)]));
const groups = (o: Partial<GroupsRead> & Pick<GroupsRead, 'members'>): GroupsRead => ({
  marks: new Map([...o.members.keys()].map((p) => [p, 'settled' as const])),
  replaced: [],
  replacedNotTold: [],
  samePermitPairs: [],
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
      ['certificate', '2018-01-10', 'TCO'],
      ['certificate', '2019-06-01', 'CFC'],
      ['first-certificate', '2018-01-10'],
      ['final-certificate', '2019-06-01', 'CFC']
    ],
    figures: [
      ['permit-issued', 'homesPermitted', 150],
      ['certificate', 'homes', 99, '2018-01-10:TCO'],
      ['certificate', 'homes', 140, '2019-06-01:CFC'],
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
      homesDelivered: 99 + 140,
      homesRemoved: 12,
      entitledLessPermitted: 17
    });
    expect(p.figures.homes).toBeUndefined();
    expect(p.values.homesDelivered).toBeUndefined();
  });

  it('delivers the sum of the homes on every certificate of a building, each once', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(p.figures.homesDelivered).toBe(99 + 140);
    // 160 Folsom: five certificates of 35, 12, 8, 10 and 1 homes on a building of 74. The first
    // certificate's view of the 35 is a figure of its own and is not added again.
    const folsom: Record<string, Spec> = {
      'permit:201305015894': {
        kind: 'building',
        state: 'delivered',
        events: [
          ['certificate', '2018-05-08', 'A'],
          ['certificate', '2018-05-29', 'B'],
          ['certificate', '2018-05-30', 'C'],
          ['certificate', '2018-06-27', 'D'],
          ['certificate', '2018-08-16', 'E'],
          ['first-certificate', '2018-05-08']
        ],
        figures: [
          ['permit-issued', 'homesPermitted', 74],
          ['certificate', 'homes', 35, '2018-05-08:A'],
          ['certificate', 'homes', 12, '2018-05-29:B'],
          ['certificate', 'homes', 8, '2018-05-30:C'],
          ['certificate', 'homes', 10, '2018-06-27:D'],
          ['certificate', 'homes', 1, '2018-08-16:E'],
          ['first-certificate', 'homes', 35]
        ]
      }
    };
    const g = groups({ members: new Map([['project:f', Object.keys(folsom)]]) });
    expect(byId(projectItems(g, summaries(folsom)), 'history#project:f').figures).toEqual({
      homesPermitted: 74,
      homesDelivered: 66
    });
  });

  it('leaves a line with no member figure behind it absent, never 0', () => {
    const only = { 'permit:201701010002': THINGS['permit:201701010002'] };
    const g = groups({ members: new Map([['project:p', Object.keys(only)]]) });
    const p = byId(projectItems(g, summaries(only)), 'history#project:p');
    // Its only homes figure is the first certificate's view: no certificate carries one.
    expect(p.figures).toEqual({ homesPermitted: 133 });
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

  it('puts three permits of one project on one lot with the same homes in one building', () => {
    const tower = (lots: string, after: number, newStructure = 'yes'): Spec => ({
      kind: 'alteration',
      values: { lots, newStructure, newStructureChance: '0.9' },
      figures: [
        ['permit-issued', 'homesBefore', 0],
        ['permit-issued', 'homesAfter', after]
      ]
    });
    const things = summaries({
      'permit:201901010001': tower('0001001', 348),
      'permit:201901010002': tower('0001001', 348),
      'permit:201901010003': tower('0001001', 348),
      'permit:201901010004': tower('0001001', 12),
      'permit:201901010005': tower('0001001', 348, 'no'),
      'permit:201901010006': { kind: 'alteration', values: { lots: '0001001' } },
      'permit:201901010007': tower('0001002', 20)
    });
    const items = projectItems(groups({ members: new Map([['p1', [...things.keys()]]]) }), things);
    const project = byId(items, 'history#p1');
    expect(JSON.parse(project.values.oneBuilding)).toEqual([
      { lot: '0001001', homes: 12, permits: ['201901010004'] },
      {
        lot: '0001001',
        homes: 348,
        permits: ['201901010001', '201901010002', '201901010003']
      },
      { lot: '0001002', homes: 20, permits: ['201901010007'] }
    ]);
    expect(traceProject(project, things)).toEqual([]);
    expect(
      traceProject({ ...project, values: { ...project.values, oneBuilding: '[]' } }, things)
    ).toHaveLength(1);
    // A project with no new structure has no oneBuilding.
    const none = projectItems(
      groups({ members: new Map([['p2', ['permit:201901010005']]]) }),
      things
    );
    expect(byId(none, 'history#p2').values.oneBuilding).toBeUndefined();
  });

  it('joins permits drawn new sharing any lot with the same homes, through each other', () => {
    const tower = (lots: string, after: number): Spec => ({
      kind: 'alteration',
      values: { lots, newStructure: 'yes', newStructureChance: '0.9' },
      figures: [
        ['permit-issued', 'homesBefore', 0],
        ['permit-issued', 'homesAfter', after]
      ]
    });
    const things = summaries({
      // A on 1 and 2, B on 2 and 3, C on 3: one building, the smallest lot two of them share.
      'permit:201901010001': tower('0001001,0001002', 348),
      'permit:201901010002': tower('0001002,0001003', 348),
      'permit:201901010003': tower('0001003', 348),
      // Both on 4 and 5: the smallest lot all share.
      'permit:201901010004': tower('0001004,0001005', 60),
      'permit:201901010005': tower('0001005,0001004', 60),
      // A lot shared with the first three, other homes: its own building.
      'permit:201901010006': tower('0001002', 20)
    });
    const items = projectItems(groups({ members: new Map([['p1', [...things.keys()]]]) }), things);
    const project = byId(items, 'history#p1');
    expect(JSON.parse(project.values.oneBuilding)).toEqual([
      { lot: '0001002', homes: 20, permits: ['201901010006'] },
      {
        lot: '0001002',
        homes: 348,
        permits: ['201901010001', '201901010002', '201901010003']
      },
      { lot: '0001004', homes: 60, permits: ['201901010004', '201901010005'] }
    ]);
    expect(traceProject(project, things)).toEqual([]);
  });

  it('names the member of the first and last heard of', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(p.values.firstHeardOf).toBe('permit-completed 2016-01-15');
    expect(p.values.firstHeardOfBy).toBe('permit:200001010003');
    expect(p.values.lastHeardOf).toBe('first-certificate 2019-08-01');
    expect(p.values.lastHeardOfBy).toBe('permit:201701010002');
  });

  it('keeps the permit side running ahead of the Planning side with both sets of days', () => {
    // The permit is filed and issued before the case is filed: no order of stages puts the
    // Planning side first, and neither side's days move.
    const things: Record<string, Spec> = {
      'case:2020-000001PRJ': {
        kind: 'planning-case',
        events: [
          ['application-filed', '2020-01-15'],
          ['entitlement-approved', '2020-06-01']
        ]
      },
      'permit:201901100001': {
        kind: 'building',
        events: [
          ['permit-filed', '2019-01-10'],
          ['permit-issued', '2019-06-01'],
          ['first-certificate', '2022-03-01']
        ]
      }
    };
    const held = summaries(things);
    const before = structuredClone([...held.values()]);
    const g = groups({ members: new Map([['project:ahead', Object.keys(things)]]) });
    const items = projectItems(g, held);
    const p = byId(items, 'history#project:ahead');
    expect(p.values.firstHeardOf).toBe('permit-filed 2019-01-10');
    expect(p.values.firstHeardOfBy).toBe('permit:201901100001');
    expect(p.values.lastHeardOf).toBe('first-certificate 2022-03-01');
    expect(p.from).toEqual(['thing#case:2020-000001PRJ', 'thing#permit:201901100001']);
    expect(items.map((i) => i.id)).toEqual([
      'history#project:ahead',
      'history-member#case:2020-000001PRJ',
      'history-member#permit:201901100001'
    ]);
    // Both sets of days stay as the things resolved them.
    expect([...held.values()]).toEqual(before);
  });

  it('sorts a day before a year of the same year and leaves both absent with no event', () => {
    const things: Record<string, Spec> = {
      'case:A': { kind: 'planning-case', events: [['reported', '2012']] },
      'case:B': { kind: 'planning-case', events: [['application-filed', '2012-12-30']] }
    };
    const g = groups({ members: new Map([['project:q', Object.keys(things)]]) });
    const q = byId(projectItems(g, summaries(things)), 'history#project:q');
    expect(q.values.firstHeardOf).toBe('application-filed 2012-12-30');
    expect(q.values.lastHeardOf).toBe('reported 2012');
    const bare: Record<string, Spec> = { 'case:C': { kind: 'planning-case' } };
    const h = groups({ members: new Map([['project:r', Object.keys(bare)]]) });
    const r = byId(projectItems(h, summaries(bare)), 'history#project:r');
    expect(r.values.firstHeardOf).toBeUndefined();
    expect(r.values.lastHeardOfBy).toBeUndefined();
  });

  it('falls back to the State certificate row only where no certificate carries homes, and adds the two buildings', () => {
    const state = 'hcd-apr-table-a2#2019:permit:2:certificate';
    const things: Record<string, Spec> = {
      'permit:1': {
        kind: 'building',
        state: 'delivered',
        events: [['certificate', '2018-01-10', 'CFC']],
        figures: [['certificate', 'homes', 30, '2018-01-10:CFC']]
      },
      'permit:2': {
        kind: 'building',
        state: 'delivered',
        events: [['first-certificate', '2019-03-01']],
        figures: [['first-certificate', 'homes', 7, undefined, state]]
      },
      // The first certificate's figure picked a City claim and no certificate has homes: none.
      'permit:3': {
        kind: 'building',
        state: 'delivered',
        events: [['first-certificate', '2019-03-01']],
        figures: [
          ['first-certificate', 'homes', 9, undefined, 'datasf-unit-completions#3:certificate']
        ]
      },
      // A City certificate with homes wins: the State row is not added to it.
      'permit:4': {
        kind: 'building',
        state: 'delivered',
        events: [['certificate', '2018-01-10', 'CFC']],
        figures: [
          ['certificate', 'homes', 5, '2018-01-10:CFC'],
          ['first-certificate', 'homes', 99, undefined, state]
        ]
      }
    };
    const line = (keys: string[]) =>
      byId(
        projectItems(groups({ members: new Map([['project:s', keys]]) }), summaries(things)),
        'history#project:s'
      ).figures.homesDelivered;
    expect(line(['permit:1', 'permit:2'])).toBe(37);
    expect(line(['permit:2'])).toBe(7);
    expect(line(['permit:3'])).toBeUndefined();
    expect(line(['permit:4'])).toBe(5);
  });

  it('counts an undated certificate homes figure toward delivered, and it keeps the State row out', () => {
    const things: Record<string, Spec> = {
      'permit:201801010009': {
        kind: 'building',
        events: [['certificate', '2019-06-01', 'CFC']],
        figures: [
          ['certificate', 'homes', 12, '2019-06-01:CFC'],
          ['first-certificate', 'homes', 9, undefined, 'hcd-apr-table-a2#2019:x']
        ]
      },
      'permit:201801010010': {
        kind: 'building',
        figures: [
          ['certificate', 'homes', 5],
          ['first-certificate', 'homes', 7, undefined, 'hcd-apr-table-a2#2020:y']
        ]
      }
    };
    const undated = summaries(things);
    // The first building's undated certificate figure, beside its dated one.
    const first = undated.get('permit:201801010009')!;
    first.figures.push({
      ...first.figures[0],
      id: 'figure#permit:201801010009:certificate:homes#undated',
      values: { event: 'certificate', figure: 'homes', support: 'single' },
      figures: { value: 3 }
    });
    const g = groups({ members: new Map([['project:u', Object.keys(things)]]) });
    expect(byId(projectItems(g, undated), 'history#project:u').figures.homesDelivered).toBe(
      12 + 3 + 5
    );
  });

  it('adds every certificate whatever its document type, and nothing for a building none of whose certificates has homes', () => {
    const things: Record<string, Spec> = {
      'permit:1': {
        kind: 'building',
        state: 'delivered',
        events: [
          ['certificate', '2018-01-10', 'CFC'],
          ['certificate', '2019-01-10', 'TCO'],
          ['first-certificate', '2018-01-10'],
          ['final-certificate', '2018-01-10', 'CFC']
        ],
        figures: [
          ['certificate', 'homes', 30, '2018-01-10:CFC'],
          ['certificate', 'homes', 45, '2019-01-10:TCO'],
          ['first-certificate', 'homes', 30]
        ]
      },
      'permit:2': {
        kind: 'building',
        state: 'delivered',
        events: [['certificate', '2018-01-10', 'CFC']]
      }
    };
    const g = groups({ members: new Map([['project:d', ['permit:1']]]) });
    expect(byId(projectItems(g, summaries(things)), 'history#project:d').figures).toEqual({
      homesDelivered: 75
    });
    const none = groups({ members: new Map([['project:e', ['permit:2']]]) });
    expect(
      byId(projectItems(none, summaries(things)), 'history#project:e').figures.homesDelivered
    ).toBeUndefined();
  });

  it('lists the homes Housing Production counts as completed apart from delivered, never folded in', () => {
    const things: Record<string, Spec> = {
      'permit:1': {
        kind: 'building',
        state: 'delivered',
        figures: [['first-certificate', 'netHomesHousingProduction', 40]]
      },
      'permit:2': {
        kind: 'alteration',
        state: 'delivered',
        figures: [['first-certificate', 'netHomesHousingProduction', -3]]
      },
      'permit:3': {
        kind: 'building',
        state: 'delivered',
        figures: [['certificate', 'homes', 7, '2018-01-10:CFC']]
      }
    };
    const g = groups({ members: new Map([['project:h', Object.keys(things)]]) });
    expect(byId(projectItems(g, summaries(things)), 'history#project:h').figures).toEqual({
      homesDelivered: 7,
      netHomesCompletedHousingProduction: 37
    });
    const none = { 'permit:3': things['permit:3'] };
    const h = groups({ members: new Map([['project:n', Object.keys(none)]]) });
    expect(
      byId(projectItems(h, summaries(none)), 'history#project:n').figures
        .netHomesCompletedHousingProduction
    ).toBeUndefined();
  });

  it('writes no support value on a homes line', () => {
    const p = byId(projectItems(oneProject, summaries(THINGS)), `history#${PROJECT}`);
    expect(Object.keys(p.values).filter((k) => k.endsWith('Support'))).toEqual([]);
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
    it('delivers a project of completed demolitions only', () => {
      expect(
        stateOf({
          'permit:1': { kind: 'demolition', state: 'delivered' },
          'case:A': { kind: 'planning-case', state: 'open' }
        })
      ).toBe('delivered');
      expect(
        stateOf({
          'permit:1': { kind: 'demolition', state: 'delivered' },
          'permit:2': { kind: 'demolition', state: 'open' }
        })
      ).toBe('delivered-in-part');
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

  describe('replaced links', () => {
    const filed = (day: string): Spec => ({
      kind: 'planning-case',
      events: [['application-filed', day]]
    });
    const three = (g: Partial<GroupsRead>, things: Record<string, Spec>) =>
      projectItems(
        groups({
          members: new Map([
            ['project:old', ['case:OLD']],
            ['project:new', ['case:NEW']],
            ['project:other', ['case:OTHER']]
          ]),
          ...g
        }),
        summaries(things)
      );
    it('orients by the two linked things own first heard days, the earlier being replaced', () => {
      const items = three(
        {
          replaced: [
            ['case:NEW', 'case:OLD'],
            ['case:OTHER', 'case:NEW']
          ]
        },
        {
          'case:OLD': filed('2010-01-01'),
          'case:NEW': filed('2014-01-01'),
          'case:OTHER': filed('2015-01-01')
        }
      );
      const old = byId(items, 'history#project:old');
      const mid = byId(items, 'history#project:new');
      expect(old.values.replacedBy).toBe(JSON.stringify(['project:new']));
      expect(old.values.replaces).toBeUndefined();
      expect(mid.values.replaces).toBe(JSON.stringify(['project:old']));
      expect(mid.values.replacedBy).toBe(JSON.stringify(['project:other']));
      expect(mid.values.tiedTo).toBeUndefined();
    });
    it('keeps a link unoriented when a side is first heard of only by a year', () => {
      const items = three(
        { replaced: [['case:NEW', 'case:OLD']] },
        {
          'case:OLD': { kind: 'planning-case', events: [['reported', '2009']] },
          'case:NEW': filed('2014-01-01'),
          'case:OTHER': filed('2015-01-01')
        }
      );
      expect(byId(items, 'history#project:old').values.tiedTo).toBe(
        JSON.stringify(['project:new'])
      );
      expect(byId(items, 'history#project:old').values.replacedBy).toBeUndefined();
      expect(byId(items, 'history#project:new').values.replaces).toBeUndefined();
    });
    it('does not take the direction from the other members of a project', () => {
      const things: Record<string, Spec> = {
        'case:OLD': filed('2008-01-01'),
        'case:NEW': filed('2012-01-01'),
        'case:EARLY': filed('2005-01-01')
      };
      const g = groups({
        members: new Map([
          ['project:old', ['case:OLD']],
          ['project:new', ['case:NEW', 'case:EARLY']]
        ]),
        replaced: [['case:NEW', 'case:OLD']]
      });
      const items = projectItems(g, summaries(things));
      expect(byId(items, 'history#project:old').values.replacedBy).toBe(
        JSON.stringify(['project:new'])
      );
    });
    it('keeps a link unoriented when a thing is undated, the days are equal or it is not told apart', () => {
      const items = three(
        {
          replaced: [
            ['case:NEW', 'case:OLD'],
            ['case:OLD', 'case:OTHER']
          ],
          replacedNotTold: [['case:NEW', 'case:OTHER']]
        },
        {
          'case:OLD': { kind: 'planning-case' },
          'case:NEW': filed('2014-01-01'),
          'case:OTHER': filed('2014-01-01')
        }
      );
      for (const id of ['old', 'new', 'other']) {
        const p = byId(items, `history#project:${id}`);
        expect(p.values.replaces).toBeUndefined();
        expect(p.values.replacedBy).toBeUndefined();
      }
      expect(byId(items, 'history#project:old').values.tiedTo).toBe(
        JSON.stringify(['project:new', 'project:other'])
      );
      expect(byId(items, 'history#project:new').values.tiedTo).toBe(
        JSON.stringify(['project:old', 'project:other'])
      );
      expect(byId(items, 'history#project:other').values.tiedTo).toBe(
        JSON.stringify(['project:new', 'project:old'])
      );
    });
    it('keeps a link between two things of one project on that project, as a sorted pair list', () => {
      const things: Record<string, Spec> = {
        'permit:2': { kind: 'building' },
        'permit:1': { kind: 'building' },
        'permit:3': { kind: 'building' }
      };
      const g = groups({
        members: new Map([['project:a', ['permit:1', 'permit:2', 'permit:3']]]),
        replaced: [['permit:3', 'permit:2']],
        replacedNotTold: [['permit:2', 'permit:1']]
      });
      const a = byId(projectItems(g, summaries(things)), 'history#project:a');
      expect(a.values.replacedWithin).toBe(
        JSON.stringify([
          ['permit:1', 'permit:2'],
          ['permit:2', 'permit:3']
        ])
      );
      expect(a.values.tiedTo).toBeUndefined();
      expect(a.values.replaces).toBeUndefined();
    });
  });

  it('counts the same pairs between two new-building permits, by the kinds the things have', () => {
    const things = summaries({
      'permit:1': { kind: 'building' },
      'permit:2': { kind: 'building' },
      'permit:3': { kind: 'alteration' },
      'permit:4': { kind: 'unresolved' }
    });
    const g = groups({
      members: new Map([['project:a', ['permit:1']]]),
      samePermitPairs: [
        ['permit:1', 'permit:2'],
        ['permit:1', 'permit:3'],
        ['permit:2', 'permit:4'],
        ['permit:9', 'permit:1']
      ]
    });
    expect(newBuildingSamePairs(g, things)).toBe(1);
  });

  it('makes no item for a project none of whose members the things hold, and names it', () => {
    const g = groups({
      members: new Map([
        ['project:gone', ['case:GONE']],
        ['project:here', ['case:2015-000001PRJ']]
      ])
    });
    const things = summaries(THINGS);
    expect(projectItems(g, things).map((i) => i.id)).toEqual([
      'history#project:here',
      'history-member#case:2015-000001PRJ'
    ]);
    expect(projectsWithoutThings(g, things)).toEqual(['project:gone']);
  });

  it('cannot run a project with no mark', () => {
    const g = groups({
      members: new Map([['project:a', ['case:2015-000001PRJ']]]),
      marks: new Map()
    });
    expect(() => projectItems(g, summaries(THINGS))).toThrow(CannotRun);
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

describe('readGroupsForHistory', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const base = {
    origin: 'derived' as const,
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {}
  };
  const member = (key: string, project: string): DerivedItem => ({
    ...base,
    id: `member#${key}`,
    about: subjectOf(key),
    event: 'link',
    values: {},
    link: { type: 'project', id: project },
    rule: { id: 'group/member', version: 1 },
    from: ['c']
  });
  const projectItem = (id: string, mark: string): DerivedItem => ({
    ...base,
    id: `project#${id}`,
    about: { type: 'project', id },
    event: 'project',
    values: { mark },
    link: null,
    rule: { id: 'group/project', version: 1 },
    from: ['c']
  });
  const link = (a: string, b: string, values: Record<string, string>): DerivedItem => ({
    ...base,
    id: `link#${a}|${b}#policy`,
    about: subjectOf(a),
    event: 'link',
    values,
    link: subjectOf(b),
    rule: { id: 'policy', version: 1 },
    from: ['c']
  });
  function write(o: { members: DerivedItem[]; projects: DerivedItem[]; links: DerivedItem[] }) {
    const dir = mkdtempSync(join(tmpdir(), 'projects-spec-'));
    dirs.push(dir);
    const files: Record<string, unknown> = {};
    for (const kind of ['links', 'members', 'projects'] as const) {
      const sub = join(dir, 'groups', kind);
      mkdirSync(sub, { recursive: true });
      files[kind] = writeBuckets(sub, new Map([['all', o[kind]]]), []);
    }
    writeFileSync(join(dir, 'groups', 'manifest.json'), JSON.stringify({ files }));
    return dir;
  }

  it('reads members, marks, replaced links in effect and the same pairs of permits', () => {
    const dir = write({
      members: [member('permit:1', 'p1'), member('permit:2', 'p1'), member('case:A', 'p2')],
      projects: [projectItem('p1', 'unsettled'), projectItem('p2', 'settled')],
      links: [
        link('permit:1', 'permit:2', { relation: 'same', verdict: 'joined' }),
        link('permit:1', 'case:A', { relation: 'same', verdict: 'joined' }),
        link('permit:2', 'permit:3', { relation: 'same', verdict: 'unsettled' }),
        link('case:A', 'permit:1', { relation: 'replaced', verdict: 'tied' }),
        link('case:A', 'permit:2', {
          relation: 'replaced',
          verdict: 'tied',
          mark: 'not-told-apart'
        }),
        link('case:A', 'permit:3', { relation: 'replaced', verdict: 'unsettled' }),
        link('case:A', 'permit:4', { relation: 'unrelated', verdict: 'turned-down' })
      ]
    });
    const g = readGroupsForHistory(dir);
    expect(g.members).toEqual(
      new Map([
        ['p1', ['permit:1', 'permit:2']],
        ['p2', ['case:A']]
      ])
    );
    expect(g.marks).toEqual(
      new Map([
        ['p1', 'unsettled'],
        ['p2', 'settled']
      ])
    );
    expect(g.replaced).toEqual([['case:A', 'permit:1']]);
    expect(g.replacedNotTold).toEqual([['case:A', 'permit:2']]);
    expect(g.samePermitPairs).toEqual([['permit:1', 'permit:2']]);
  });

  it('cannot run a link item with no link', () => {
    const dir = write({
      members: [member('permit:1', 'p1')],
      projects: [projectItem('p1', 'settled')],
      links: []
    });
    const links = join(dir, 'groups', 'links');
    // The store form refuses a link event with no link, so the line is written as it would be by hand.
    const prepared = prepare(new Map([['all', [link('permit:1', 'permit:2', {})]]]))[0];
    const text = prepared.lines.toString('utf8').replace(/"link":\{[^}]*\}/, '"link":null');
    writeFileSync(join(links, 'all.ndjson.br'), pack(Buffer.from(text, 'utf8')));
    const manifestPath = join(dir, 'groups', 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files.links = [
      { bucket: 'all', items: 1, sha256: createHash('sha256').update(text).digest('hex') }
    ];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(() => readGroupsForHistory(dir)).toThrow(CannotRun);
  });
});
