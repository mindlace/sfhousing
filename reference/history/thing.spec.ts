import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventKind, Measure, Subject, When } from '../lib/claim';
import { readHistoryRules } from './rules';
import type { HeldClaim, ThingClaims } from './gather';
import { historyKindOf } from './gather';
import { resolveEvents } from './events';
import { resolveFigures, type LeftOut } from './figures';
import { CannotRun } from '../lib/cannot-run';
import { resolveThing } from './resolve';
import { thingEntry, type ThingEntry } from './thing';
import type { LotOf } from './lot-hows';

const rules = readHistoryRules(resolve(import.meta.dirname, '../..'));
const NEWCON = 'datasf-permits-newcon';
const CASES = 'datasf-planning-projects';
const COMPLETIONS = 'datasf-unit-completions';

interface Spec {
  id: string;
  source: string;
  event: EventKind;
  field: string | null;
  day?: string;
  year?: number;
  measure?: Measure;
  values?: Record<string, string>;
  implausible?: string;
  figures?: Record<string, number>;
  link?: Subject;
}
function held(s: Spec): HeldClaim {
  const when: When | null = s.day ? { day: s.day } : s.year ? { year: s.year } : null;
  return {
    id: s.id,
    source: s.source,
    measure: s.measure ?? 'permit-desk',
    event: s.event,
    field: s.field,
    when,
    implausible: s.implausible ?? null,
    figures: s.figures ?? {},
    values: s.values ?? {},
    link: s.link ?? null
  };
}
const thingOf = (type: 'permit' | 'case', id: string, specs: Spec[]): ThingClaims => ({
  key: `${type}:${id}`,
  subject: { type, id },
  claims: specs.map(held).sort((a, b) => (a.id < b.id ? -1 : 1))
});
const status = (id: string, day: string, word: string): Spec => ({
  id,
  source: NEWCON,
  event: 'status',
  field: 'status_date',
  day,
  values: { status: word, permitType: '1' }
});
const filed = (id: string, day: string): Spec => ({
  id,
  source: NEWCON,
  event: 'filed',
  field: 'filed_date',
  day,
  values: { permitType: '1' }
});
const certificate = (id: string, day: string, homes: number): Spec => ({
  id,
  source: COMPLETIONS,
  event: 'certificate',
  field: 'date_issued',
  day,
  measure: 'frozen-report',
  values: { documentType: 'CFC' },
  figures: { homes }
});
const lotLink = (id: string, lot: string): Spec => ({
  id,
  source: NEWCON,
  event: 'link',
  field: 'block_lot',
  link: { type: 'lot', id: lot }
});
const noLots = new Map<string, LotOf>();

function entryOf(
  t: ThingClaims,
  lots: ReadonlyMap<string, LotOf> = noLots,
  leftOut: LeftOut = new Map()
): ThingEntry {
  const kind = historyKindOf(t);
  const eventsResult = resolveEvents(t, kind, rules);
  const figures = resolveFigures(t, kind, rules, eventsResult.events, leftOut);
  return thingEntry({ t, kind, rules, events: eventsResult.events, figures, eventsResult, lots });
}

describe('the thing entry', () => {
  it('leaves a thing with no stated ending open, last heard of on its latest resolved day', () => {
    const e = entryOf(
      thingOf('permit', '201001010001', [
        filed('a', '2010-01-05'),
        { ...filed('b', '2010-03-01'), field: 'issued_date', event: 'issued' }
      ])
    );
    expect(e).toMatchObject({
      kind: 'building',
      state: 'open',
      endedHow: null,
      contradicted: null,
      firstHeardOf: { event: 'permit-filed', when: { day: '2010-01-05' } },
      lastHeardOf: { event: 'permit-issued', when: { day: '2010-03-01' } }
    });
  });

  it('ends a permit on its stated ending and names how', () => {
    const e = entryOf(
      thingOf('permit', '201001010002', [
        filed('a', '2010-01-05'),
        status('b', '2011-02-02', 'withdrawn')
      ])
    );
    expect(e).toMatchObject({ state: 'ended', endedHow: 'withdrawn', contradicted: null });
    expect(e.lastHeardOf).toEqual({ event: 'ended', when: { day: '2011-02-02' } });
  });

  it('does not end a suspended permit', () => {
    const e = entryOf(
      thingOf('permit', '201001010003', [
        filed('a', '2010-01-05'),
        status('b', '2011-02-02', 'suspended')
      ])
    );
    expect(e).toMatchObject({ state: 'open', endedHow: null });
  });

  it('settles a permit marked expired that has certificates by the table and counts it contradicted (160 Folsom)', () => {
    const e = entryOf(
      thingOf('permit', '201001010004', [
        filed('a', '2010-01-05'),
        status('b', '2015-02-02', 'expired'),
        certificate('c', '2013-06-01', 40)
      ])
    );
    expect(e).toMatchObject({
      state: 'delivered',
      contradicted: 'permit-ending-delivered',
      endedHow: 'expired'
    });
  });

  it('marks a building with certificates and no ending delivered', () => {
    const e = entryOf(
      thingOf('permit', '201001010005', [
        filed('a', '2010-01-05'),
        certificate('c', '2013-06-01', 40)
      ])
    );
    expect(e).toMatchObject({ state: 'delivered', contradicted: null, endedHow: null });
  });

  it('ends a Planning case on a stated withdrawal', () => {
    const e = entryOf(
      thingOf('case', '2020-000001PRJ', [
        { id: 'a', source: CASES, event: 'filed', field: 'open_date', day: '2020-10-16' },
        {
          id: 'b',
          source: CASES,
          event: 'closed',
          field: 'close_date',
          day: '2020-11-13',
          values: { status: 'Closed - Withdrawn' }
        }
      ])
    );
    expect(e).toMatchObject({ kind: 'planning-case', state: 'ended', endedHow: 'withdrawn' });
  });

  it('does not end a Planning case that is only closed', () => {
    const e = entryOf(
      thingOf('case', '2020-000002PRJ', [
        { id: 'a', source: CASES, event: 'filed', field: 'open_date', day: '2020-10-16' },
        {
          id: 'b',
          source: CASES,
          event: 'closed',
          field: 'close_date',
          day: '2020-11-13',
          values: { status: 'Closed' }
        }
      ])
    );
    expect(e).toMatchObject({ state: 'open', endedHow: null });
    expect(e.lastHeardOf).toEqual({ event: 'closed', when: { day: '2020-11-13' } });
  });

  it("lists unmatched lot ids apart and gives the thing no today's lot from them", () => {
    const e = entryOf(
      thingOf('permit', '201001010006', [filed('a', '2010-01-05'), lotLink('l', '9999999')]),
      new Map([['9999999', { current: '9999999', how: 'unmatched' }]])
    );
    expect(e.lots).toEqual([]);
    expect(e.unmatchedLots).toEqual(['9999999']);
  });

  it("gives today's lots sorted, once each, from the mapping", () => {
    const lots = new Map<string, LotOf>([
      ['3740035', { current: '3740035', how: 'active' }],
      ['3740034A', { current: '3740034', how: 'sub-lot' }],
      ['3740034', { current: '3740034', how: 'active' }]
    ]);
    const e = entryOf(
      thingOf('permit', '201001010007', [
        filed('a', '2010-01-05'),
        lotLink('l1', '3740035'),
        lotLink('l2', '3740034A'),
        lotLink('l3', '3740034')
      ]),
      lots
    );
    expect(e.lots).toEqual(['3740034', '3740035']);
    expect(e.from).toEqual(['l1', 'l2', 'l3']);
  });

  it('carries the values the claims state', () => {
    const e = entryOf(
      thingOf('permit', '201001010008', [
        filed('a', '2010-01-05'),
        {
          id: 'v',
          source: 'hand-outside-permits',
          event: 'authority',
          field: 'quote',
          values: { permittedBy: 'sb35' }
        }
      ])
    );
    expect(e.values).toEqual({ permittedBy: 'sb35' });
    expect(e.from).toEqual(['v']);
  });

  it('lists every claim no item uses with a reason from the closed list', () => {
    const e = entryOf(
      thingOf('permit', '201001010009', [
        filed('a', '2010-01-05'),
        {
          id: 'activity',
          source: NEWCON,
          event: 'activity',
          field: 'last_permit_activity_date',
          day: '2012-01-01'
        },
        { ...filed('placeholder', '1900-01-01'), implausible: 'days/v1/placeholder' },
        { ...filed('impossible', '2090-01-01'), implausible: 'days/v1/future' },
        {
          id: 'proposed',
          source: NEWCON,
          event: 'status',
          field: 'status_date',
          day: '2010-02-02',
          figures: { proposedHomes: 9 },
          values: { status: 'issued' }
        }
      ]),
      noLots,
      new Map([['proposed', new Set(['proposedHomes'])]])
    );
    expect(Object.fromEntries(e.unused)).toEqual({
      'speaks-to-no-event': ['activity'],
      placeholder: ['placeholder'],
      'cannot-be-right': ['impossible'],
      'not-homes': ['proposed']
    });
  });

  it('lists every claim of an unresolved thing as not a thing the history resolves', () => {
    const t = thingOf('permit', '201001010010', [
      {
        id: 'a',
        source: 'datasf-permits-cited',
        event: 'filed',
        field: 'filed_date',
        day: '2010-01-05',
        values: { permitType: '4' }
      },
      { ...lotLink('l', '3740035'), source: 'datasf-permits-cited' }
    ]);
    const e = entryOf(t, new Map([['3740035', { current: '3740035', how: 'active' }]]));
    expect(e.kind).toBe('unresolved');
    expect(e.state).toBe('open');
    expect(e.lots).toEqual([]);
    expect(Object.fromEntries(e.unused)).toEqual({ 'not-a-thing-resolved': ['a', 'l'] });
  });

  it('uses or lists every claim exactly once, for every subset of a mixed pool', () => {
    const lots = new Map<string, LotOf>([['1', { current: '1', how: 'active' }]]);
    const leftOut: LeftOut = new Map([
      ['proposed', new Set(['proposedHomes'])],
      ['c2', new Set(['homes'])]
    ]);
    const pool: Spec[] = [
      filed('a', '2010-01-05'),
      filed('a2', '2010-01-06'),
      status('s', '2011-01-01', 'expired'),
      certificate('c1', '2012-01-01', 5),
      certificate('c2', '2012-01-01', 6),
      lotLink('l', '1'),
      {
        id: 'activity',
        source: NEWCON,
        event: 'activity',
        field: 'last_permit_activity_date',
        day: '2012-01-01'
      },
      { ...filed('ph', '1900-01-01'), implausible: 'days/v1/placeholder' },
      { ...filed('bad', '2090-01-01'), implausible: 'days/v1/future' },
      {
        id: 'proposed',
        source: NEWCON,
        event: 'status',
        field: 'status_date',
        day: '2010-02-02',
        figures: { proposedHomes: 9 },
        values: { status: 'issued' }
      },
      {
        id: 'inspection',
        source: 'datasf-inspections',
        event: 'inspection',
        field: 'scheduled_date',
        day: '2010-06-01',
        measure: 'inspection-schedule',
        values: { code: '101', result: 'PASSED' }
      },
      {
        id: 'tenure',
        source: 'hand-outside-permits',
        event: 'authority',
        field: 'quote',
        values: { tenure: 'rental' }
      },
      {
        id: 'sign',
        source: 'datasf-permits-cited',
        event: 'filed',
        field: 'filed_date',
        day: '2010-01-05',
        values: { permitType: '4' }
      }
    ];
    for (let mask = 1; mask < 1 << pool.length; mask++) {
      const t = thingOf(
        'permit',
        '201001010011',
        pool.filter((_, i) => mask & (1 << i))
      );
      const e = entryOf(t, lots, leftOut);
      const listed = [...e.unused.values()].flat();
      const used = usedByItems(t, leftOut);
      expect(new Set(listed).size).toBe(listed.length);
      const resolved = e.kind !== 'unresolved';
      for (const claim of t.claims) {
        // Independent of `from`: an event or figure uses it, or the thing item states it.
        const isUsed =
          resolved && (used.has(claim.id) || claim.link?.type === 'lot' || !!claim.values.tenure);
        expect(listed.includes(claim.id)).toBe(!isUsed);
      }
    }
  });

  it('ends a Planning case on a stated ending that carries no day, and uses that claim', () => {
    const e = entryOf(
      thingOf('case', '2015-004771PRJ', [
        { id: 'a', source: CASES, event: 'filed', field: 'open_date', day: '2015-05-01' },
        {
          id: 'b',
          source: CASES,
          event: 'status',
          field: 'record_status',
          values: { status: 'Withdrawn' }
        }
      ])
    );
    expect(e).toMatchObject({ state: 'ended', endedHow: 'withdrawn', contradicted: null });
    expect(e.from).toEqual(['b']);
    expect(Object.fromEntries(e.unused)).toEqual({});
  });

  it('writes no ending event for a stated ending with no day', () => {
    const t = thingOf('case', '2015-004772PRJ', [
      {
        id: 'b',
        source: CASES,
        event: 'status',
        field: 'record_status',
        values: { status: 'Cancelled' }
      }
    ]);
    const h = resolveThing(t, rules, noLots, new Map());
    expect(h.entry).toMatchObject({ state: 'ended', endedHow: 'cancelled' });
    expect(h.events.map((x) => x.event)).toEqual([]);
  });

  it('leaves a case open when its undated status is not an ending', () => {
    const e = entryOf(
      thingOf('case', '2015-004773PRJ', [
        { id: 'a', source: CASES, event: 'filed', field: 'open_date', day: '2015-05-01' },
        {
          id: 'b',
          source: CASES,
          event: 'status',
          field: 'record_status',
          values: { status: 'Closed' }
        }
      ])
    );
    expect(e).toMatchObject({ state: 'open', endedHow: null });
    expect(Object.fromEntries(e.unused)).toEqual({ 'speaks-to-no-event': ['b'] });
  });

  it('gives a dated ending its event and ignores an undated one beside it', () => {
    const t = thingOf('case', '2015-004774PRJ', [
      {
        id: 'b',
        source: CASES,
        event: 'closed',
        field: 'close_date',
        day: '2015-08-01',
        values: { status: 'Closed - Withdrawn' }
      },
      {
        id: 'c',
        source: CASES,
        event: 'status',
        field: 'record_status',
        values: { status: 'Disapproved' }
      }
    ]);
    const h = resolveThing(t, rules, noLots, new Map());
    expect(h.events.map((x) => x.event)).toEqual(['withdrawn', 'closed']);
    expect(h.entry).toMatchObject({ state: 'ended', endedHow: 'withdrawn' });
  });

  it('settles an undated permit ending against a delivery by the contradictions table', () => {
    const e = entryOf(
      thingOf('permit', '201001010012', [
        filed('a', '2010-01-05'),
        {
          id: 'u',
          source: NEWCON,
          event: 'status',
          field: 'status',
          values: { status: 'expired', permitType: '1' }
        },
        certificate('c', '2013-06-01', 40)
      ])
    );
    expect(e).toMatchObject({
      state: 'delivered',
      endedHow: 'expired',
      contradicted: 'permit-ending-delivered'
    });
  });

  it('cannot run when a lot id is missing from the lots mapping', () => {
    const t = thingOf('permit', '201001010013', [
      filed('a', '2010-01-05'),
      lotLink('l', '5551212')
    ]);
    expect(() => entryOf(t)).toThrow(CannotRun);
    expect(() => entryOf(t)).toThrow(/5551212.*permit:201001010013/);
  });
});

function usedByItems(t: ThingClaims, leftOut: LeftOut = new Map()): Set<string> {
  const kind = historyKindOf(t);
  const r = resolveEvents(t, kind, rules);
  const f = resolveFigures(t, kind, rules, r.events, leftOut);
  return new Set([...r.used, ...f.used]);
}
