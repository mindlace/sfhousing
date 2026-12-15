import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { measureOf } from '../lib/catalogue';
import type { EventKind, Measure, When } from '../lib/claim';
import { loadInputs } from '../lib/build';
import { readHistoryRules } from './rules';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryEvent, HistoryKind } from './kinds';
import { resolveThing, thingItems } from './resolve';
import { resolveEvents, type EventsResult, type ResolvedEvent } from './events';

const repoRoot = resolve(import.meta.dirname, '../..');
const rules = readHistoryRules(repoRoot);
const catalogue = loadInputs(repoRoot).catalogue;
/** The way of measuring sources.json gives the source for the event; permit-desk for a source it does not hold. */
const measureFor = (source: string, event: EventKind): Measure => {
  const spec = catalogue.sources.find((x) => x.id === source);
  return spec ? measureOf(spec.measure, event) : 'permit-desk';
};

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
}
function held(s: Spec): HeldClaim {
  const when: When | null = s.day ? { day: s.day } : s.year ? { year: s.year } : null;
  return {
    id: s.id,
    source: s.source,
    measure: s.measure ?? measureFor(s.source, s.event),
    event: s.event,
    field: s.field,
    when,
    implausible: s.implausible ?? null,
    figures: s.figures ?? {},
    values: s.values ?? {},
    link: null
  };
}
const thing = (key: string, specs: Spec[]): ThingClaims => ({
  key,
  subject: { type: 'permit', id: key.slice(key.indexOf(':') + 1) },
  claims: specs.map(held).sort((a, b) => (a.id < b.id ? -1 : 1))
});
const NEWCON = 'datasf-permits-newcon';
const NAMED = 'datasf-permits-named';
const CITED = 'datasf-permits-cited';
const desk = (
  id: string,
  source: string,
  event: EventKind,
  field: string,
  day: string,
  values?: Record<string, string>
): Spec => ({ id, source, event, field, day, values });
const filed = (id: string, source: string, day: string) =>
  desk(id, source, 'filed', 'filed_date', day);
const one = (r: EventsResult, event: HistoryEvent): ResolvedEvent => {
  const found = r.events.filter((e) => e.event === event);
  expect(found).toHaveLength(1);
  return found[0];
};
const absent = (r: EventsResult, event: HistoryEvent) =>
  expect(r.events.some((e) => e.event === event)).toBe(false);
const run = (specs: Spec[], kind: HistoryKind = 'building') =>
  resolveEvents(thing('permit:P1', specs), kind, rules);

describe('resolveEvents', () => {
  it('picks the first claim by the table and keeps every claimed day when they conflict', () => {
    const r = run([filed('b-cited', CITED, '2019-01-01'), filed('a-newcon', NEWCON, '2019-06-01')]);
    const e = one(r, 'permit-filed');
    expect(e.when).toEqual({ day: '2019-06-01' });
    expect(e.picked).toBe('a-newcon');
    expect(e.support).toBe('conflicting');
    expect(e.from).toEqual(['a-newcon', 'b-cited']);
    expect(e.id).toBe('event#permit:P1:permit-filed');
    expect(e.thing).toBe('permit:P1');
    expect(e.rule).toEqual({ id: 'history/events/building/permit-filed', version: 3 });
    expect(e.how).toBeNull();
  });

  it("counts one permit's rows from three permit-desk sources as one way of measuring", () => {
    const r = run([
      filed('1', NEWCON, '2019-03-04'),
      filed('2', NAMED, '2019-03-04'),
      filed('3', CITED, '2019-03-04')
    ]);
    const e = one(r, 'permit-filed');
    expect(e.support).toBe('single');
    expect(e.measures).toEqual(['permit-desk']);
    expect(e.from).toHaveLength(3);
    expect(e.picked).toBe('1');
  });

  it('marks two desk snapshots 40 days apart conflicting and keeps both', () => {
    const e = one(
      run([filed('1', NEWCON, '2019-01-01'), filed('2', CITED, '2019-02-10')]),
      'permit-filed'
    );
    expect(e.support).toBe('conflicting');
    expect(e.from).toEqual(['1', '2']);
    expect(e.when).toEqual({ day: '2019-01-01' });
  });

  it('leaves an event no claim dates absent', () => {
    const r = run([filed('1', NEWCON, '2019-01-01')]);
    absent(r, 'permit-issued');
    absent(r, 'authorised');
    const undated = run([
      { id: 'u', source: NEWCON, event: 'issued', field: 'issued_date' },
      filed('1', NEWCON, '2019-01-01')
    ]);
    absent(undated, 'permit-issued');
    expect(undated.used.has('u')).toBe(false);
  });

  it('puts an undated speaking claim in from, and no candidate', () => {
    const r = run([
      { id: 'u', source: NEWCON, event: 'filed', field: 'filed_date' },
      filed('1', CITED, '2019-01-01')
    ]);
    const e = one(r, 'permit-filed');
    expect(e.picked).toBe('1');
    expect(e.from).toEqual(['1', 'u']);
    expect(e.support).toBe('single');
  });

  it('never picks a placeholder or a day that cannot be right, and lists it with its reason', () => {
    const r = run([
      {
        id: 'state',
        source: 'hcd-apr-table-a2',
        event: 'issued',
        field: 'BP_ISSUE_DT1',
        day: '2023-02-01',
        implausible: 'days/v1/placeholder'
      },
      {
        id: 'old',
        source: NEWCON,
        event: 'filed',
        field: 'filed_date',
        day: '1850-01-01',
        implausible: 'days/v1/earliest'
      },
      filed('ok', CITED, '2019-01-01')
    ]);
    absent(r, 'authorised');
    expect(r.unused.get('state')).toBe('placeholder');
    expect(r.unused.get('old')).toBe('cannot-be-right');
    expect(r.used.has('state')).toBe(false);
    const e = one(r, 'permit-filed');
    expect(e.picked).toBe('ok');
    expect(e.from).toEqual(['ok']);
  });

  it("dates authorised by the City's first construction document, corroborated by the State's permit day", () => {
    const r = run([
      desk('desk-issued', NEWCON, 'issued', 'issued_date', '2018-05-29'),
      desk(
        'desk-first',
        NEWCON,
        'first-construction-document',
        'first_construction_document_date',
        '2019-03-14'
      ),
      desk('state', 'hcd-apr-table-a2', 'issued', 'BP_ISSUE_DT1', '2019-03-14')
    ]);
    expect(one(r, 'permit-issued').when).toEqual({ day: '2018-05-29' });
    const e = one(r, 'authorised');
    expect(e.when).toEqual({ day: '2019-03-14' });
    expect(e.support).toBe('corroborated');
    expect(e.from).toEqual(['desk-first', 'state']);
    expect(e.measures).toEqual(['permit-desk', 'state-report']);
  });

  describe("the City's issued day standing in at authorised", () => {
    const issued = (id: string, day: string, source = NEWCON) =>
      desk(id, source, 'issued', 'issued_date', day);
    const firstDocument = (id: string, day: string, source = NEWCON) =>
      desk(id, source, 'first-construction-document', 'first_construction_document_date', day);
    const state = (day: string) => desk('state', 'hcd-apr-table-a2', 'issued', 'BP_ISSUE_DT1', day);

    it('dates authorised by the first construction document, never the issued day 200 days before', () => {
      const r = run([
        issued('desk-issued', '2018-08-26'),
        firstDocument('desk-first', '2019-03-14')
      ]);
      const e = one(r, 'authorised');
      expect(e.when).toEqual({ day: '2019-03-14' });
      expect(e.support).toBe('single');
      expect(e.from).toEqual(['desk-first']);
      expect(e.how).toBeNull();
      expect(e.rule).toEqual({ id: 'history/events/building/authorised', version: 3 });
      // The issued day still speaks to its own event, so it is used. The events result marks it
      // fallback-not-needed for authorised; the thing drops that, since a used claim is never
      // listed unused.
      expect(one(r, 'permit-issued').from).toEqual(['desk-issued']);
      expect(r.used.has('desk-issued')).toBe(true);
      expect(r.unused.get('desk-issued')).toBe('fallback-not-needed');
      const items = thingItems(
        resolveThing(
          thing('permit:P1', [
            issued('desk-issued', '2018-08-26'),
            firstDocument('desk-first', '2019-03-14')
          ]),
          rules,
          new Map(),
          new Map()
        ),
        rules
      );
      const entry = items.find((i) => i.event === 'history-thing')!;
      expect(entry.values['unused.fallback-not-needed']).toBeUndefined();
    });

    it('dates authorised by the issued day where no first construction document is given, and says so', () => {
      for (const kind of ['building', 'alteration'] as const) {
        const r = run([issued('desk-issued', '2018-08-26')], kind);
        const e = one(r, 'authorised');
        expect(e.when).toEqual({ day: '2018-08-26' });
        expect(e.picked).toBe('desk-issued');
        expect(e.from).toEqual(['desk-issued']);
        expect(e.support).toBe('single');
        expect(e.how).toBe('issued day standing in');
        // One claim, two events: it is in both froms and used once.
        expect(one(r, 'permit-issued').from).toEqual(['desk-issued']);
        expect(r.used.has('desk-issued')).toBe(true);
        expect(r.unused.has('desk-issued')).toBe(false);
      }
      absent(run([issued('desk-issued', '2018-08-26')], 'demolition'), 'authorised');
    });

    it("is corroborated where the issued day stands in and the State's day agrees within 31 days", () => {
      const r = run([issued('desk-issued', '2018-08-26'), state('2018-09-20')]);
      const e = one(r, 'authorised');
      expect(e.when).toEqual({ day: '2018-08-26' });
      expect(e.support).toBe('corroborated');
      expect(e.measures).toEqual(['permit-desk', 'state-report']);
      expect(e.from).toEqual(['desk-issued', 'state']);
      expect(e.how).toBe('issued day standing in');
      const far = one(
        run([issued('desk-issued', '2018-08-26'), state('2018-10-01')]),
        'authorised'
      );
      expect(far.support).toBe('conflicting');
    });

    it('stands every desk issued day in together, and none once any first construction document is dated', () => {
      const both = one(
        run([issued('a-issued', '2018-08-26'), issued('b-issued', '2018-08-27', CITED)]),
        'authorised'
      );
      expect(both.from).toEqual(['a-issued', 'b-issued']);
      const cited = one(
        run([issued('a-issued', '2018-08-26'), firstDocument('c-first', '2019-03-14', CITED)]),
        'authorised'
      );
      expect(cited.from).toEqual(['c-first']);
    });

    it('lets the issued day stand in when the only first construction document is a placeholder or a year', () => {
      const placeholder = run([
        issued('desk-issued', '2018-08-26'),
        { ...firstDocument('desk-first', '2023-02-01'), implausible: 'days/v1/placeholder' }
      ]);
      expect(one(placeholder, 'authorised').from).toEqual(['desk-issued']);
      expect(placeholder.unused.get('desk-first')).toBe('placeholder');
      // A year is dated: the issued day stands aside, and authorised is that year.
      const year = run([
        issued('desk-issued', '2018-08-26'),
        {
          id: 'desk-first',
          source: NEWCON,
          event: 'first-construction-document',
          field: 'first_construction_document_date',
          year: 2019
        }
      ]);
      expect(one(year, 'authorised')).toMatchObject({ when: { year: 2019 }, from: ['desk-first'] });
    });

    it("dates authorised by the State's day alone, as before", () => {
      const e = one(run([state('2018-09-20')]), 'authorised');
      expect(e).toMatchObject({ when: { day: '2018-09-20' }, from: ['state'], support: 'single' });
      expect(e.how).toBeNull();
    });
  });

  describe("an approved Planning record's close day standing in at entitlement-approved", () => {
    const RECORDS = 'datasf-planning-records';
    const PROJECTS = 'datasf-planning-projects';
    const closed = (id: string, status: string, day: string, source = RECORDS) =>
      desk(id, source, 'closed', 'close_date', day, { status });
    const decided = (day: string) =>
      desk('decided', PROJECTS, 'decided', 'project_decision_date', day, {
        decision: 'Approved'
      });
    const planning = (specs: Spec[]) => run(specs, 'planning-case');

    it("dates entitlement-approved by a record closed 'Closed - Approved' with no decision day, and says so", () => {
      const r = planning([closed('close', 'Closed - Approved', '2006-06-15')]);
      const e = one(r, 'entitlement-approved');
      expect(e.when).toEqual({ day: '2006-06-15' });
      expect(e.picked).toBe('close');
      expect(e.from).toEqual(['close']);
      expect(e.support).toBe('single');
      expect(e.how).toBe('closed day standing in');
      expect(e.rule).toEqual({
        id: 'history/events/planning-case/entitlement-approved',
        version: 3
      });
    });

    it('reads every approval close status of either Planning source', () => {
      for (const [status, source] of [
        ['Closed - DR taken-Approved', RECORDS],
        ['Closed - DR not taken-Approved', RECORDS],
        ['Closed - No DR action-Approved', RECORDS],
        ['Closed - Approval Ltr Issued', RECORDS],
        ['Approved', RECORDS],
        ['Closed - Approved', PROJECTS],
        ['Closed - Approval Ltr Issued', PROJECTS],
        ['Approved', PROJECTS]
      ])
        expect(
          one(planning([closed('close', status, '2010-07-01', source)]), 'entitlement-approved').how
        ).toBe('closed day standing in');
    });

    it('never reads a close of another status as an approval', () => {
      for (const status of [
        'Closed',
        'Closed - Withdrawn',
        'Closed - Disapproved',
        'Closed - DR taken-Disapproved',
        'Closed - Cancelled',
        'Closed - CEQA Clearance Issued',
        'Closed - Informational'
      ])
        absent(planning([closed('close', status, '2010-07-01')]), 'entitlement-approved');
    });

    it('lets a decision day win and never conflicts with the close day 11 months after it', () => {
      const r = planning([
        decided('2019-10-24'),
        closed('close', 'Closed - Approved', '2020-09-29')
      ]);
      const e = one(r, 'entitlement-approved');
      expect(e.when).toEqual({ day: '2019-10-24' });
      expect(e.from).toEqual(['decided']);
      expect(e.support).toBe('single');
      expect(e.how).toBeNull();
      expect(r.unused.get('close')).toBe('fallback-not-needed');
    });

    it("lets the State's entitled day and the review milestone stand the close day aside too", () => {
      const state = desk('state', 'hcd-apr-table-a2', 'entitled', 'ENT_APPROVE_DT1', '2019-02-01');
      const milestone = desk(
        'milestone',
        'datasf-planning-review',
        'milestone',
        'end_event_date',
        '2018-09-26',
        { milestone: 'approval' }
      );
      for (const speaker of [state, milestone]) {
        const r = planning([speaker, closed('close', 'Closed - Approved', '2003-09-04')]);
        expect(one(r, 'entitlement-approved').from).toEqual([speaker.id]);
        expect(r.unused.get('close')).toBe('fallback-not-needed');
      }
    });
  });

  const inspection = (id: string, code: string, result: string, day: string): Spec => ({
    id,
    source: 'datasf-inspections',
    event: 'inspection',
    field: 'scheduled_date',
    day,
    measure: 'inspection-schedule',
    values: { code, result }
  });

  it('dates work began from the first inspection on site with a result', () => {
    const r = run([
      inspection('i1', '111', 'PASSED', '2016-01-05'),
      inspection('i2', '122', 'FAILED', '2016-02-10'),
      inspection('i3', '126', 'PASSED', '2016-03-01'),
      inspection('i4', '126', '', '2016-01-20'),
      desk('issued', NEWCON, 'issued', 'issued_date', '2015-12-01')
    ]);
    const e = one(r, 'work-began');
    expect(e.when).toEqual({ day: '2016-02-10' });
    expect(e.picked).toBe('i2');
    expect(e.from).toEqual(['i2', 'i3']);
  });

  it("leaves work began absent for a permit issued before the inspections' record begins", () => {
    const r = run([
      desk('issued', NEWCON, 'issued', 'issued_date', '2010-04-01'),
      inspection('i1', '122', 'PASSED', '2015-01-10')
    ]);
    absent(r, 'work-began');
    expect(r.unused.get('i1')).toBe('before-coverage');
    expect(r.used.has('i1')).toBe(false);
  });

  it('reads the authorised day, then the filed day, when no issued day is given', () => {
    const early = run([
      filed('f', NEWCON, '2012-01-01'),
      inspection('i1', '122', 'PASSED', '2015-01-10')
    ]);
    absent(early, 'work-began');
    const later = run([
      desk(
        'a',
        NEWCON,
        'first-construction-document',
        'first_construction_document_date',
        '2016-01-01'
      ),
      filed('f', NEWCON, '2012-01-01'),
      inspection('i1', '122', 'PASSED', '2016-05-10')
    ]);
    expect(one(later, 'work-began').when).toEqual({ day: '2016-05-10' });
  });

  it('is single for work began from one source whose inspections run over a year', () => {
    const r = run([
      desk('issued', NEWCON, 'issued', 'issued_date', '2015-12-01'),
      inspection('i1', '122', 'PASSED', '2016-01-10'),
      inspection('i2', '126', 'PASSED', '2016-06-10'),
      inspection('i3', '126', 'PASSED', '2017-03-10')
    ]);
    const e = one(r, 'work-began');
    expect(e.support).toBe('single');
    expect(e.from).toEqual(['i1', 'i2', 'i3']);
  });

  it("compares each source's earliest day for the first certificate", () => {
    const certificate = (id: string, source: string, field: string, day: string, m: Measure) =>
      ({ id, source, event: 'certificate', field, day, measure: m }) as Spec;
    const base = [
      certificate('u1', 'datasf-unit-completions', 'date_issued', '2020-01-10', 'permit-desk'),
      certificate('u2', 'datasf-unit-completions', 'date_issued', '2021-09-10', 'permit-desk')
    ];
    const near = run([
      ...base,
      certificate('s1', 'hcd-apr-table-a2', 'CO_ISSUE_DT1', '2020-02-01', 'frozen-report')
    ]);
    expect(one(near, 'first-certificate').support).toBe('corroborated');
    const far = run([
      ...base,
      certificate('s1', 'hcd-apr-table-a2', 'CO_ISSUE_DT1', '2020-04-01', 'frozen-report')
    ]);
    expect(one(far, 'first-certificate').support).toBe('conflicting');
    expect(one(far, 'first-certificate').from).toEqual(['u1', 's1', 'u2']);
  });

  it('sorts a day before a year of the same year on an earliest row', () => {
    const r = run([
      {
        id: 'a-year',
        source: 'hcd-apr-table-a2',
        event: 'certificate',
        field: 'CO_ISSUE_DT1',
        year: 2020,
        measure: 'frozen-report'
      },
      desk('b-day', 'datasf-unit-completions', 'certificate', 'date_issued', '2020-12-31')
    ]);
    const e = one(r, 'first-certificate');
    expect(e.when).toEqual({ day: '2020-12-31' });
    expect(e.support).toBe('corroborated');
  });

  it('resolves work began when the thing has no issued, authorised or filed day', () => {
    const r = run([inspection('i1', '122', 'PASSED', '2012-01-10')]);
    expect(one(r, 'work-began').when).toEqual({ day: '2012-01-10' });
  });

  it('keeps two different certificates of one day and type apart, and counts an identical repeat once', () => {
    const cert = (id: string, homes: number): Spec => ({
      id,
      source: 'datasf-unit-completions',
      event: 'certificate',
      field: 'date_issued',
      day: '2018-05-29',
      values: { documentType: 'Amended TCO' },
      figures: { homes }
    });
    const apart = run([cert('c1', 12), cert('c2', 8)]);
    const events = apart.events.filter((e) => e.event === 'certificate');
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.id)).size).toBe(2);
    const swapped = run([cert('c2', 8), cert('c1', 12)]).events.filter(
      (e) => e.event === 'certificate'
    );
    expect(swapped.map((e) => [e.id, e.picked])).toEqual(events.map((e) => [e.id, e.picked]));
    const same = run([cert('c1', 12), cert('c2', 12)]).events.filter(
      (e) => e.event === 'certificate'
    );
    expect(same).toHaveLength(1);
    expect(same[0].from).toEqual(['c1', 'c2']);
  });

  it('keeps each certificate apart, and the first and final certificates as their own events', () => {
    const cert = (id: string, documentType: string, day: string): Spec => ({
      id,
      source: 'datasf-unit-completions',
      event: 'certificate',
      field: 'date_issued',
      day,
      values: { documentType }
    });
    const r = run([
      cert('c1', 'Initial TCO', '2020-01-10'),
      cert('c2', 'Amended TCO', '2020-06-01'),
      cert('c3', 'CFC', '2021-02-01'),
      desk('state', 'hcd-apr-table-a2', 'certificate', 'CO_ISSUE_DT1', '2020-01-15'),
      desk('done', NEWCON, 'completed', 'completed_date', '2021-03-01')
    ]);
    const certificates = r.events.filter((e) => e.event === 'certificate');
    expect(certificates.map((e) => e.when)).toEqual([
      { day: '2020-01-10' },
      { day: '2020-06-01' },
      { day: '2021-02-01' }
    ]);
    expect(new Set(certificates.map((e) => e.id)).size).toBe(3);
    const first = one(r, 'first-certificate');
    expect(first.when).toEqual({ day: '2020-01-10' });
    expect(first.from).toEqual(['c1', 'c2', 'c3', 'state']);
    expect(one(r, 'final-certificate').when).toEqual({ day: '2021-02-01' });
    const completed = one(r, 'permit-completed');
    expect(completed.when).toEqual({ day: '2021-03-01' });
    expect(completed.from).toEqual(['done']);
  });

  it("reads Housing Production's first completion beside the desk's completed day on a demolition", () => {
    const hp = (day: string): Spec => ({
      id: 'hp',
      source: 'datasf-housing-production',
      event: 'completed',
      field: 'first_completion_date',
      day
    });
    const done = desk('done', NEWCON, 'completed', 'completed_date', '2021-03-01');
    const near = one(run([done, hp('2021-03-11')], 'demolition'), 'permit-completed');
    // Housing Production is a way of measuring of its own: the desk and it agreeing corroborate.
    expect(near.support).toBe('corroborated');
    expect(near.measures).toEqual(['housing-production', 'permit-desk']);
    expect(near.from).toEqual(['done', 'hp']);
    expect(near.picked).toBe('done');
    const far = one(run([done, hp('2021-05-01')], 'demolition'), 'permit-completed');
    expect(far.support).toBe('conflicting');
    expect(far.from).toEqual(['done', 'hp']);
    const alone = one(run([hp('2021-05-01')], 'demolition'), 'permit-completed');
    expect(alone.support).toBe('single');
    expect(alone.when).toEqual({ day: '2021-05-01' });
    expect(alone.from).toEqual(['hp']);
  });

  it('carries three ways of measuring on a first certificate the unit completions, Housing Production and the State agree on', () => {
    const r = run([
      desk('u1', 'datasf-unit-completions', 'certificate', 'date_issued', '2020-01-10'),
      desk('hp', 'datasf-housing-production', 'completed', 'first_completion_date', '2020-01-20'),
      desk('s1', 'hcd-apr-table-a2', 'certificate', 'CO_ISSUE_DT1', '2020-02-01')
    ]);
    const e = one(r, 'first-certificate');
    expect(e.support).toBe('corroborated');
    expect(e.measures).toEqual(['housing-production', 'permit-desk', 'state-report']);
    expect(e.when).toEqual({ day: '2020-01-10' });
  });

  it("calls the City's first construction document and the State's permit day 40 days apart conflicting", () => {
    const e = one(
      run([
        desk(
          'desk-first',
          NEWCON,
          'first-construction-document',
          'first_construction_document_date',
          '2019-03-14'
        ),
        desk('state', 'hcd-apr-table-a2', 'issued', 'BP_ISSUE_DT1', '2019-04-23')
      ]),
      'authorised'
    );
    expect(e.support).toBe('conflicting');
    expect(e.measures).toEqual(['permit-desk', 'state-report']);
    expect(e.when).toEqual({ day: '2019-03-14' });
  });

  it("counts the State's two tables as one report: a case reported in both is single", () => {
    const status = (id: string, source: string): Spec => ({
      id,
      source,
      event: 'status',
      field: 'YEAR',
      year: 2019
    });
    const r = resolveEvents(
      thing('case:C1', [status('a', 'hcd-apr-table-a'), status('a2', 'hcd-apr-table-a2')]),
      'planning-case',
      rules
    );
    const e = one(r, 'reported');
    expect(e.from).toEqual(['a', 'a2']);
    expect(e.measures).toEqual(['state-report']);
    expect(e.support).toBe('single');
  });

  it('dates a stated ending on the status day, and reads suspend and reinstated as no ending', () => {
    const status = (id: string, value: string, day: string): Spec =>
      desk(id, NEWCON, 'status', 'status_date', day, { status: value });
    const r = run([status('s1', 'expired', '2021-05-05')]);
    const e = one(r, 'ended');
    expect(e.when).toEqual({ day: '2021-05-05' });
    expect(e.how).toBe('expired');
    const none = run([
      status('s2', 'suspend', '2021-05-05'),
      status('s3', 'reinstated', '2021-06-05')
    ]);
    absent(none, 'ended');
  });

  it('resolves one reported event per thing and year, with every claim of that year', () => {
    const reported = (id: string, field: string, source: string, year: number): Spec => ({
      id,
      source,
      event: 'status',
      field,
      year,
      measure: 'frozen-report'
    });
    const r = run([
      reported('a', 'YEAR', 'hcd-apr-table-a2', 2019),
      reported('b', 'YEAR', 'hcd-apr-table-a2', 2019),
      reported('c', 'YEAR', 'hcd-apr-table-a2', 2021)
    ]);
    const events = r.events.filter((e) => e.event === 'reported');
    expect(events.map((e) => e.id)).toEqual([
      'event#permit:P1:reported:2019',
      'event#permit:P1:reported:2021'
    ]);
    expect(events[0].when).toEqual({ year: 2019 });
    expect(events[0].from).toEqual(['a', 'b']);
  });

  it('lets an event row use a claim before noEvent describes it', () => {
    const r = resolveEvents(
      thing('case:C1', [
        {
          id: 'closed-withdrawn',
          source: 'datasf-planning-projects',
          event: 'decided',
          field: 'project_decision_date',
          day: '2020-02-02',
          measure: 'planning-cases',
          values: { decision: 'Withdrawn' }
        },
        {
          id: 'packet',
          source: 'datasf-planning-projects',
          event: 'decided',
          field: 'project_decision_date',
          day: '2020-03-03',
          measure: 'planning-cases',
          values: { decision: 'Packet' }
        }
      ]),
      'planning-case',
      rules
    );
    expect(one(r, 'withdrawn').from).toEqual(['closed-withdrawn']);
    expect(r.used.has('packet')).toBe(false);
  });

  it('resolves nothing for an unresolved thing', () => {
    expect(run([filed('1', NEWCON, '2019-01-01')], 'unresolved').events).toEqual([]);
  });
});
