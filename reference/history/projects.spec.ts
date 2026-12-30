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
import { addWork, noWork } from './space-jobs';
import { readTracedWork, tracedWork, traceSpaceJobs } from './space-trace';
import { traceProject, WHY } from './trace';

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
  work: noWork(),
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

/** A link item of the grouping between two things. */
const link = (
  a: string,
  b: string,
  values: Record<string, string>,
  rule = 'policy'
): DerivedItem => ({
  ...item({ id: `link#${a}|${b}#${rule}`, about: subjectOf(a), event: 'link', values }),
  link: subjectOf(b),
  rule: { id: rule, version: 1 }
});

describe('the jobs of a project', () => {
  const adds = { addsFloorArea: 'yes' };
  const [MAIN, REVISION, THIRD, FOURTH] = ['permit:3', 'permit:1', 'permit:2', 'permit:4'];
  type Answer = 'same' | 'resumed' | 'unrelated';
  /** What was judged of pairs of permits; a pair left out was never asked. */
  const judged = (...pairs: [string, string, Answer?][]): DerivedItem[] =>
    pairs.map(([x, y, relation = 'same']) => {
      const [a, b] = x < y ? [x, y] : [y, x];
      const verdict = relation === 'unrelated' ? 'turned-down' : 'joined';
      return link(a, b, { relation, verdict, reason: 'judged' });
    });
  /**
   * The jobs of a project of every thing given, once the trace has found the same: `others` are
   * things of another project.
   */
  function jobsOf(
    things: Record<string, Spec>,
    links: DerivedItem[],
    others: Record<string, Spec> = {}
  ) {
    const held = summaries({ ...things, ...others });
    const work = noWork();
    for (const l of links) addWork(work, l);
    const members = new Map([
      ['p', Object.keys(things)],
      ['q', Object.keys(others)]
    ]);
    const project = byId(projectItems(groups({ members, work }), held), 'history#p');
    expect(traceSpaceJobs(project, held, tracedWork(links))).toEqual([]);
    const text = project.values.spaceJobs;
    return text === undefined ? undefined : JSON.parse(text);
  }
  const change = (o: Partial<Spec> & { area?: number; stories?: string } = {}): Spec => ({
    kind: 'space-alteration',
    ...o,
    values: { ...adds, ...(o.stories ? { storiesAdded: o.stories } : {}), ...o.values },
    figures: o.area
      ? [['permit-issued', 'floorAreaAdded:office', o.area], ...(o.figures ?? [])]
      : o.figures
  });

  it('counts a job once, by its largest stated change', () => {
    const things: Record<string, Spec> = {
      [MAIN]: {
        kind: 'alteration',
        state: 'delivered',
        values: { ...adds, storiesAdded: '2' },
        figures: [
          ['permit-issued', 'floorAreaAdded:office', 12000],
          ['permit-issued', 'floorAreaAdded:retail', 8000],
          ['permit-issued', 'floorAreaAdded:parking', 90000]
        ]
      },
      [REVISION]: change({ stories: '2', area: 15000 }),
      // Its sprinklers, which were judged to add nothing.
      'permit:0': { kind: 'unresolved', values: { addsFloorArea: 'no' } }
    };
    expect(jobsOf(things, judged([MAIN, REVISION], [MAIN, 'permit:0']))).toEqual([
      { permits: ['1', '3'], counted: '3', state: 'delivered' }
    ]);
  });

  it('measures a change by the whole sizes before and after where both are stated', () => {
    const figures = (before: number, after: number): Spec['figures'] => [
      ['permit-issued', 'floorAreaBefore:institutional', before],
      ['permit-issued', 'floorAreaAfter:institutional', after]
    ];
    const things: Record<string, Spec> = {
      [MAIN]: { kind: 'alteration', values: adds, figures: figures(1_200_000, 1_500_000) },
      [REVISION]: {
        kind: 'alteration',
        values: adds,
        figures: [['permit-issued', 'floorAreaAfter:institutional', 1_500_000]]
      }
    };
    expect(jobsOf(things, judged([MAIN, REVISION]))).toMatchObject([{ counted: '3' }]);
  });

  it("takes the larger of the list's size and the sum of the words', never both", () => {
    const claimed: Record<string, string> = {
      list: JSON.stringify([{ claim: 'c', value: 0 }]),
      words: JSON.stringify([{ claim: 'c', answer: 'area-words#x', value: 0 }]),
      both: JSON.stringify([
        { claim: 'c', value: 0 },
        { claim: 'd', answer: 'area-words#x', value: 0 }
      ])
    };
    /** Whether a change of these sizes counts before one of `other` square feet. */
    const beats = (sizes: [string, number][], other: number): boolean => {
      const held = summaries({ [MAIN]: change(), [REVISION]: change({ area: other }) });
      held.get(MAIN)!.figures = sizes.map(([by, value], i) =>
        item({
          id: `figure#${MAIN}:permit-issued:floorAreaConverted:office#${i + 1}`,
          about: subjectOf(MAIN),
          event: 'history-figure',
          figures: { value },
          values: { figure: 'floorAreaConverted:office', claimed: claimed[by] }
        })
      );
      const links = judged([MAIN, REVISION]);
      const work = noWork();
      addWork(work, links[0]);
      const g = groups({ members: new Map([['p', [MAIN, REVISION]]]), work });
      const project = byId(projectItems(g, held), 'history#p');
      expect(traceSpaceJobs(project, held, tracedWork(links))).toEqual([]);
      return JSON.parse(project.values.spaceJobs)[0].counted === '3';
    };
    // The list's 8,000 and the words' 5,000 and 3,000 are one area.
    expect(
      beats(
        [
          ['list', 8000],
          ['words', 5000],
          ['words', 3000]
        ],
        8001
      )
    ).toBe(false);
    expect(
      beats(
        [
          ['list', 8000],
          ['words', 5000],
          ['words', 3000]
        ],
        7999
      )
    ).toBe(true);
    // A figure both speak to counts in each sum.
    expect(
      beats(
        [
          ['both', 5000],
          ['words', 3000]
        ],
        7999
      )
    ).toBe(true);
    expect(
      beats(
        [
          ['list', 2000],
          ['words', 5000]
        ],
        5001
      )
    ).toBe(false);
  });

  it('counts a floor given by its use before and by its use after once', () => {
    const counted = (from: number, to: number, other: number): string => {
      const things: Record<string, Spec> = {
        [MAIN]: change({
          figures: [
            ['permit-completed', 'floorAreaConvertedFrom:office', from],
            ['permit-issued', 'floorAreaConverted:housing', to]
          ]
        }),
        [REVISION]: change({ area: other })
      };
      return jobsOf(things, judged([MAIN, REVISION]))[0].counted;
    };
    // 6,000 square feet of offices made homes change 6,000, not 12,000: 6,001 is more.
    expect(counted(6000, 6000, 6001)).toBe('1');
    expect(counted(6000, 6000, 5999)).toBe('3');
    // Either side can be the larger, and counts.
    expect(counted(6000, 500, 5999)).toBe('3');
    expect(counted(500, 6000, 5999)).toBe('3');
  });

  it('counts by the most stories, then the last completed, then the smallest id', () => {
    const of = (stories?: string, completed?: string): Spec =>
      change({ stories, events: completed ? [['permit-completed', completed]] : [] });
    const counted = (main: Spec, revision: Spec): string =>
      jobsOf({ [MAIN]: main, [REVISION]: revision }, judged([MAIN, REVISION]))[0].counted;
    expect(counted(of('2'), of(undefined, '2020-01-01'))).toBe('3');
    expect(counted(of(undefined, '2021-01-01'), of(undefined, '2020-01-01'))).toBe('3');
    expect(counted(of(), of())).toBe('1');
  });

  it('counts by more stories with no area before a stated area, never against a larger one', () => {
    const counted = (...specs: Spec[]): string => {
      const keys = [REVISION, THIRD, MAIN].slice(0, specs.length);
      const links = judged([REVISION, THIRD], [REVISION, MAIN], [THIRD, MAIN]);
      return jobsOf(Object.fromEntries(keys.map((k, i) => [k, specs[i]])), links)[0].counted;
    };
    expect(counted(change({ area: 697 }), change({ stories: '6' }))).toBe('2');
    expect(counted(change({ area: 697, stories: '6' }), change({ stories: '6' }))).toBe('1');
    // The other states an area of its own, the smaller one.
    expect(counted(change({ area: 697 }), change({ area: 600, stories: '6' }))).toBe('1');
    expect(counted(change({ area: 697 }), change({ stories: '1' }), change({ stories: '2' }))).toBe(
      '3'
    );
  });

  it('gathers those linked to the counted permit, then the same of those left', () => {
    const things = {
      [MAIN]: change({ area: 900 }),
      [REVISION]: change({ area: 500 }),
      [THIRD]: change({ area: 700 }),
      [FOURTH]: change({ area: 100 })
    };
    // 3 = 1 = 2 = 4, and the pairs two apart were asked and are not the same.
    const chain = judged(
      [MAIN, REVISION],
      [REVISION, THIRD],
      [THIRD, FOURTH, 'resumed'],
      [MAIN, THIRD, 'unrelated'],
      [REVISION, FOURTH, 'unrelated'],
      [MAIN, FOURTH, 'unrelated']
    );
    expect(jobsOf(things, chain)).toEqual([
      { permits: ['1', '3'], counted: '3', state: 'open' },
      { permits: ['2', '4'], counted: '2', state: 'open' }
    ]);
  });

  it('bridges two permits never asked of by one linked to both, and says so', () => {
    const things = {
      [MAIN]: change({ area: 900 }),
      [REVISION]: change({ area: 500 }),
      [THIRD]: change({ area: 700 }),
      [FOURTH]: change({ area: 100 })
    };
    const links = judged([MAIN, REVISION], [REVISION, THIRD], [THIRD, FOURTH]);
    const one = [
      { permits: ['1', '2', '3'], counted: '3', state: 'open', bridged: ['2'] },
      { permits: ['4'], counted: '4', state: 'open' }
    ];
    expect(jobsOf(things, links)).toEqual(one);
    const notAsked = link(THIRD, MAIN, { verdict: 'unsettled', reason: 'not asked' });
    expect(jobsOf(things, [...links, notAsked])).toEqual(one);
  });

  it('leaves an ended permit out of a job, though it ties two never asked of', () => {
    const things = {
      [MAIN]: change({ area: 100 }),
      [THIRD]: change({ state: 'ended', area: 900 }),
      [REVISION]: change({ state: 'delivered', area: 200 })
    };
    const links = judged([MAIN, THIRD], [THIRD, REVISION]);
    expect(jobsOf(things, links)).toEqual([
      { permits: ['1', '3'], counted: '1', state: 'delivered', bridged: ['3'] }
    ]);
    expect(jobsOf(things, [...links, ...judged([MAIN, REVISION, 'unrelated'])])).toHaveLength(2);
    expect(jobsOf({ [THIRD]: things[THIRD] }, links)).toBeUndefined();
  });

  it('is as far as the furthest of its permits', () => {
    const things = {
      [MAIN]: change({ area: 900 }),
      [REVISION]: change({ state: 'delivered' }),
      [THIRD]: change({ state: 'ended' })
    };
    const links = judged([MAIN, REVISION], [MAIN, THIRD]);
    expect(jobsOf(things, links)).toEqual([
      { permits: ['1', '3'], counted: '3', state: 'delivered' }
    ]);
    const { [REVISION]: _, ...left } = things;
    expect(jobsOf(left, links)).toEqual([{ permits: ['3'], counted: '3', state: 'open' }]);
  });

  it('names the permits of another project that are the same work', () => {
    const others = {
      [FOURTH]: change(),
      'permit:5': change({ state: 'ended' }),
      'permit:6': { kind: 'unresolved' }
    };
    const links = judged(
      [MAIN, REVISION],
      [REVISION, FOURTH],
      [MAIN, FOURTH],
      [MAIN, 'permit:5'],
      [MAIN, 'permit:6']
    );
    expect(jobsOf({ [MAIN]: change({ area: 5 }), [REVISION]: change() }, links, others)).toEqual([
      { permits: ['1', '3'], counted: '3', state: 'open', elsewhere: ['4'] }
    ]);
  });

  it('keeps two additions on one lot apart when they are judged unrelated', () => {
    const things: Record<string, Spec> = {
      [MAIN]: { kind: 'alteration', values: { changesUse: 'yes' } },
      [REVISION]: { kind: 'space-alteration', values: { homesFromGarage: 'yes' } },
      [THIRD]: { kind: 'demolition', values: { removesFloorArea: 'yes' } }
    };
    expect(jobsOf(things, judged([REVISION, MAIN, 'unrelated']))).toEqual([
      { permits: ['1'], counted: '1', state: 'open' },
      { permits: ['3'], counted: '3', state: 'open' }
    ]);
  });

  it('is traced: a job split, joined, left out, miscounted or missing a mark is named', () => {
    const things = {
      [MAIN]: change({ area: 300 }),
      [REVISION]: change({ area: 200 }),
      [THIRD]: change({ area: 100 }),
      [FOURTH]: change({ area: 50 })
    };
    const held = summaries({ ...things, 'permit:9': change() });
    const links = judged(
      [MAIN, REVISION],
      [REVISION, FOURTH],
      [MAIN, THIRD, 'unrelated'],
      [MAIN, 'permit:9']
    );
    const work = noWork();
    for (const l of links) addWork(work, l);
    const g = groups({ members: new Map([['p', Object.keys(things)]]), work });
    const project = byId(projectItems(g, held), 'history#p');
    const why = (jobs: object[] | undefined, by = links): string[] => {
      const { spaceJobs: _, ...values } = project.values;
      const changed = {
        ...project,
        values: jobs ? { ...values, spaceJobs: JSON.stringify(jobs) } : values
      };
      return traceSpaceJobs(changed, held, tracedWork(by)).map((u) => u.why);
    };
    const [job, other] = [
      { permits: ['1', '3', '4'], counted: '3', state: 'open', bridged: ['4'], elsewhere: ['9'] },
      { permits: ['2'], counted: '2', state: 'open' }
    ];
    expect(why([job, other])).toEqual([]);
    for (const wrong of [
      undefined,
      [job],
      [{ ...job, permits: ['1', '2', '3', '4'] }],
      [{ ...job, permits: ['3', '4'] }, { permits: ['1'], counted: '1', state: 'open' }, other],
      [{ ...job, counted: '1' }, other],
      [{ ...job, state: 'delivered' }, other],
      [{ ...job, bridged: undefined }, other],
      [{ ...job, elsewhere: undefined }, other]
    ])
      expect(why(wrong)).toEqual([WHY.spaceJobsDiffer]);
    // The links as the trace reads them, one of the same work left out.
    expect(why([job, other], links.slice(1))).toEqual([WHY.spaceJobsDiffer]);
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

  it('reads which permits are the same work, resumed ones too, by the links in effect', () => {
    const dir = write({
      members: [member('permit:1', 'p1')],
      projects: [projectItem('p1', 'settled')],
      links: [
        link('permit:1', 'permit:2', { relation: 'same', verdict: 'joined' }),
        link('permit:1', 'permit:3', { relation: 'resumed', verdict: 'joined' }),
        link('permit:2', 'permit:3', { relation: 'part', verdict: 'joined' }),
        link('permit:2', 'permit:4', {
          relation: 'same',
          verdict: 'joined',
          overruledBy: 'finding#f'
        }),
        link('permit:3', 'permit:4', { verdict: 'unsettled' }),
        link('case:A', 'permit:2', { relation: 'same', verdict: 'joined' })
      ]
    });
    const { same, asked } = readGroupsForHistory(dir).work;
    expect(same).toEqual(
      new Map([
        ['permit:1', new Set(['permit:2', 'permit:3'])],
        ['permit:2', new Set(['permit:1'])],
        ['permit:3', new Set(['permit:1'])]
      ])
    );
    expect(asked.size).toBe(5);
    // The trace reads the same of them, by its own code.
    expect(readTracedWork(dir)).toEqual({ same, asked });
  });

  it('hears of two permits held before on one lot only whether they are the same work', () => {
    const candidates = 'site/space-held';
    const dir = write({
      members: [member('permit:1', 'p1'), member('permit:2', 'p2')],
      projects: [projectItem('p1', 'settled'), projectItem('p2', 'settled')],
      links: [
        link('permit:1', 'permit:2', { relation: 'replaced', verdict: 'tied', candidates }),
        link('permit:1', 'permit:3', { relation: 'same', verdict: 'joined', candidates })
      ]
    });
    const g = readGroupsForHistory(dir);
    expect([g.replaced, g.replacedNotTold, g.samePermitPairs]).toEqual([[], [], []]);
    expect(g.work.same.get('permit:1')).toEqual(new Set(['permit:3']));
    expect(g.work.asked.size).toBe(2);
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
