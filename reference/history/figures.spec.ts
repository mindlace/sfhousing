import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventKind, Measure, When } from '../lib/claim';
import { readHistoryRules } from './rules';
import type { HeldClaim, ThingClaims } from './gather';
import type { HistoryKind } from './kinds';
import { resolveEvents } from './events';
import { resolveFigures, type FiguresResult, type LeftOut, type ResolvedFigure } from './figures';

const rules = readHistoryRules(resolve(import.meta.dirname, '../..'));

interface Spec {
  id: string;
  source: string;
  event: EventKind;
  field: string | null;
  day?: string;
  year?: number;
  measure?: Measure;
  figures?: Record<string, number>;
  values?: Record<string, string>;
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
    implausible: null,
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
const A2 = 'hcd-apr-table-a2';
const issued = (day: string): Spec => ({
  id: `issued-${day}`,
  source: NEWCON,
  event: 'issued',
  field: 'issued_date',
  day
});
const run = (
  specs: Spec[],
  kind: HistoryKind = 'building',
  leftOut: LeftOut = new Map()
): FiguresResult => {
  const t = thing('permit:P1', specs);
  return resolveFigures(t, kind, rules, resolveEvents(t, kind, rules).events, leftOut);
};
const out = (claim: string, ...figures: string[]): LeftOut => new Map([[claim, new Set(figures)]]);
const fig = (r: FiguresResult, event: string, figure: string): ResolvedFigure => {
  const found = r.figures.filter((f) => f.event === event && f.figure === figure);
  expect(found).toHaveLength(1);
  return found[0];
};
const desk = (id: string, day: string, figures: Record<string, number>): Spec => ({
  id,
  source: NEWCON,
  event: 'status',
  field: 'status_date',
  day,
  figures
});

describe('resolveFigures', () => {
  it("keeps the State's 148 against the desk's 4 on one figure as a conflict, the desk picked (201603162239)", () => {
    const r = run([
      issued('2016-03-16'),
      desk('a-desk', '2016-03-16', { proposedHomes: 4 }),
      {
        id: 'b-state',
        source: A2,
        event: 'issued',
        field: 'BP_ISSUE_DT1',
        day: '2016-03-20',
        figures: { homes: 148 }
      }
    ]);
    const f = fig(r, 'permit-issued', 'homesPermitted');
    expect(f).toMatchObject({ value: 4, support: 'conflicting', picked: 'a-desk' });
    expect(f.from).toEqual(['a-desk', 'b-state']);
    expect(f.id).toBe('figure#permit:P1:permit-issued:homesPermitted');
    expect(f.rule).toEqual({
      id: 'history/figures/building/permit-issued/homesPermitted',
      version: 1
    });
    expect(f.eventId).toBe('event#permit:P1:permit-issued');
    expect(f.when).toEqual({ day: '2016-03-16' });
    expect(r.used).toEqual(new Set(['a-desk', 'b-state']));
  });

  it('corroborates equal numbers from two ways of measuring', () => {
    const r = run([
      issued('2016-03-16'),
      desk('a-desk', '2016-03-16', { proposedHomes: 12 }),
      {
        id: 'b-state',
        source: A2,
        event: 'issued',
        field: 'BP_ISSUE_DT1',
        day: '2016-03-16',
        measure: 'planning-cases',
        figures: { homes: 12 }
      }
    ]);
    const f = fig(r, 'permit-issued', 'homesPermitted');
    expect(f).toMatchObject({ value: 12, support: 'corroborated', picked: 'a-desk' });
    expect(f.measures).toEqual(['permit-desk', 'planning-cases']);
  });

  it('calls one way of measuring single, and takes the smallest id within a source', () => {
    const r = run([
      desk('b-row', '2016-03-16', { proposedHomes: 7 }),
      desk('a-row', '2016-03-16', { proposedHomes: 7 })
    ]);
    const f = fig(r, 'permit-issued', 'homesPermitted');
    expect(f).toMatchObject({ value: 7, support: 'single', picked: 'a-row' });
    expect(f.from).toEqual(['a-row', 'b-row']);
  });

  it('gives an alteration its homes before and after, a loss included, and no change figure', () => {
    const r = run(
      [issued('2019-05-01'), desk('a', '2019-05-01', { existingHomes: 2, proposedHomes: 0 })],
      'alteration'
    );
    expect(fig(r, 'permit-issued', 'homesBefore').value).toBe(2);
    expect(fig(r, 'permit-issued', 'homesAfter').value).toBe(0);
    expect(r.figures.some((f) => f.figure === 'homesChange')).toBe(false);
  });

  it("gives a demolition the desk's existing homes as homes removed at permit completed", () => {
    const r = run(
      [
        desk('a', '2019-05-01', { existingHomes: 3 }),
        {
          id: 'b',
          source: NEWCON,
          event: 'completed',
          field: 'completed_date',
          day: '2020-01-01'
        }
      ],
      'demolition'
    );
    const f = fig(r, 'permit-completed', 'homesRemoved');
    expect(f.value).toBe(3);
    expect(f.eventId).toBe('event#permit:P1:permit-completed');
    expect(f.when).toEqual({ day: '2020-01-01' });
  });

  it("gives a demolition Housing Production's net homes beside, not instead of, the homes removed", () => {
    const r = run(
      [
        desk('a', '2019-05-01', { existingHomes: 3 }),
        {
          id: 'b',
          source: NEWCON,
          event: 'completed',
          field: 'completed_date',
          day: '2020-01-01'
        },
        {
          id: 'hp',
          source: 'datasf-housing-production',
          event: 'completed',
          field: 'first_completion_date',
          day: '2020-01-01',
          figures: { netHomes: -1 }
        }
      ],
      'demolition'
    );
    expect(fig(r, 'permit-completed', 'homesRemoved').value).toBe(3);
    const net = fig(r, 'permit-completed', 'netHomesHousingProduction');
    expect(net).toMatchObject({ value: -1, support: 'single', from: ['hp'] });
    expect(net.eventId).toBe('event#permit:P1:permit-completed');
  });

  it('gives each certificate its homes, and the first certificate the homes and the net homes of Housing Production', () => {
    const cert = (id: string, day: string, homes: number): Spec => ({
      id,
      source: 'datasf-unit-completions',
      event: 'certificate',
      field: 'date_issued',
      day,
      figures: { homes }
    });
    const r = run([
      cert('c1', '2020-01-01', 5),
      cert('c2', '2020-06-01', 9),
      {
        id: 'hp',
        source: 'datasf-housing-production',
        event: 'completed',
        field: 'first_completion_date',
        day: '2020-01-01',
        figures: { netHomes: 4, affordableHomes: 1 }
      }
    ]);
    const certificates = r.figures.filter((f) => f.event === 'certificate');
    expect(certificates.map((f) => [f.eventId, f.value])).toEqual([
      ['event#permit:P1:certificate:2020-01-01', 5],
      ['event#permit:P1:certificate:2020-06-01', 9]
    ]);
    expect(fig(r, 'first-certificate', 'homes')).toMatchObject({
      value: 5,
      support: 'single',
      from: ['c1']
    });
    expect(fig(r, 'first-certificate', 'netHomesHousingProduction').value).toBe(4);
    expect(fig(r, 'first-certificate', 'affordableHomes').value).toBe(1);
  });

  it('gives the first certificate only the homes of its own day, each certificate its own', () => {
    const cert = (id: string, day: string, homes: number): Spec => ({
      id,
      source: 'datasf-unit-completions',
      event: 'certificate',
      field: 'date_issued',
      day,
      figures: { homes }
    });
    const r = run([
      cert('c1', '2020-01-01', 35),
      cert('c2', '2020-03-01', 12),
      cert('c3', '2020-09-01', 8)
    ]);
    const first = fig(r, 'first-certificate', 'homes');
    expect(first).toMatchObject({ value: 35, support: 'single', from: ['c1'] });
    expect(
      r.figures.filter((f) => f.event === 'certificate').map((f) => [f.eventId, f.value, f.from])
    ).toEqual([
      ['event#permit:P1:certificate:2020-01-01', 35, ['c1']],
      ['event#permit:P1:certificate:2020-03-01', 12, ['c2']],
      ['event#permit:P1:certificate:2020-09-01', 8, ['c3']]
    ]);
  });

  it("keeps the State's 148 against the City's 4 on one certificate day as a conflict, both in from", () => {
    const r = run([
      {
        id: 'a-city',
        source: 'datasf-unit-completions',
        event: 'certificate',
        field: 'date_issued',
        day: '2016-09-01',
        figures: { homes: 4 }
      },
      {
        id: 'b-state',
        source: A2,
        event: 'certificate',
        field: 'CO_ISSUE_DT1',
        day: '2016-09-01',
        figures: { homes: 148 }
      }
    ]);
    expect(fig(r, 'first-certificate', 'homes')).toMatchObject({
      value: 4,
      support: 'conflicting',
      from: ['a-city', 'b-state']
    });
  });

  it('calls an equal number from two permit-desk sources single', () => {
    const r = run([
      issued('2016-03-16'),
      desk('a-newcon', '2016-03-16', { proposedHomes: 9 }),
      {
        id: 'b-cited',
        source: 'datasf-permits-cited',
        event: 'status',
        field: 'status_date',
        day: '2016-03-16',
        figures: { proposedHomes: 9 }
      }
    ]);
    expect(fig(r, 'permit-issued', 'homesPermitted')).toMatchObject({
      value: 9,
      support: 'single',
      measures: ['permit-desk']
    });
  });

  it('gives homes by income level at a certificate, stories at the permit and the State income levels at entitlement', () => {
    const r = run([
      issued('2019-05-01'),
      desk('a', '2019-05-01', { stories: 6 }),
      {
        id: 'b',
        source: A2,
        event: 'certificate',
        field: 'CO_ISSUE_DT1',
        day: '2020-02-02',
        figures: { homes: 10, lowIncomeDr: 4, aboveModIncome: 6 }
      }
    ]);
    expect(fig(r, 'permit-issued', 'stories').value).toBe(6);
    expect(fig(r, 'first-certificate', 'lowIncomeDr').value).toBe(4);
    expect(fig(r, 'first-certificate', 'aboveModIncome').value).toBe(6);
    const caseR = run(
      [
        {
          id: 'c',
          source: A2,
          event: 'entitled',
          field: 'ENT_APPROVE_DT1',
          day: '2018-01-01',
          figures: { homes: 20, vlowIncomeNdr: 5 }
        },
        {
          id: 'd',
          source: 'hcd-apr-table-a',
          event: 'status',
          field: 'YEAR',
          year: 2017,
          figures: { proposedHomes: 20, lowIncomeDr: 3 }
        }
      ],
      'planning-case'
    );
    expect(fig(caseR, 'entitlement-approved', 'vlowIncomeNdr').value).toBe(5);
    expect(fig(caseR, 'application-filed', 'lowIncomeDr').value).toBe(3);
    expect(fig(caseR, 'application-filed', 'homesAppliedFor').value).toBe(20);
  });

  it("keeps the State's demolished figure on the thing it is about, by year", () => {
    const specs: Spec[] = [
      {
        id: 'y21',
        source: A2,
        event: 'status',
        field: 'YEAR',
        year: 2021,
        figures: { demolished: 3, densityBonus: 2 }
      },
      desk('a', '2019-05-01', { proposedHomes: 8 })
    ];
    const events = resolveEvents(thing('permit:P1', specs), 'building', rules).events;
    const r = run(specs);
    const reportedEvent = events.find((e) => e.event === 'reported')!;
    expect(reportedEvent.id).toBe('event#permit:P1:reported:2021');
    const f = fig(r, 'reported', 'homesDemolishedReported');
    expect(f).toMatchObject({ value: 3, when: { year: 2021 }, eventId: reportedEvent.id });
    expect(f.id).toBe('figure#permit:P1:reported:2021:homesDemolishedReported');
    const bonus = fig(r, 'reported', 'densityBonusReported');
    expect(bonus).toMatchObject({ value: 2, eventId: reportedEvent.id, support: 'single' });
    expect(bonus.from).toEqual(['y21']);
    expect(f.from).toEqual(['y21']);
    expect(r.figures.filter((x) => x.event === 'reported')).toHaveLength(2);
    expect(r.figures.some((x) => x.event === 'permit-completed')).toBe(false);
  });

  it('writes a figure whose event is absent with no when', () => {
    const r = run([
      {
        id: 'u',
        source: 'datasf-housing-production',
        event: 'completed',
        field: 'first_completion_date',
        figures: { netHomes: 4 }
      }
    ]);
    const f = fig(r, 'first-certificate', 'netHomesHousingProduction');
    expect(f).toMatchObject({ eventId: null, when: null, value: 4 });
    expect(f.id).toBe('figure#permit:P1:first-certificate:netHomesHousingProduction');
  });

  it('leaves out a figure the not-homes answers mark, and keeps it reachable', () => {
    const HOTEL_CLAIM = 'a-hotel';
    const r = run(
      [desk(HOTEL_CLAIM, '2019-05-01', { proposedHomes: 90 })],
      'building',
      out(HOTEL_CLAIM, 'proposedHomes')
    );
    expect(r.figures.find((f) => f.figure === 'homesPermitted')).toBeUndefined();
    expect([...r.notHomes]).toEqual([HOTEL_CLAIM]);
    expect(r.used.has(HOTEL_CLAIM)).toBe(false);
  });

  it('keeps a left-out claim that gives another figure as used, not as not-homes', () => {
    const r = run(
      [desk('a', '2019-05-01', { proposedHomes: 90, stories: 12 })],
      'building',
      out('a', 'proposedHomes')
    );
    expect(fig(r, 'permit-issued', 'stories').value).toBe(12);
    expect(r.figures.some((f) => f.figure === 'homesPermitted')).toBe(false);
    expect(r.notHomes.size).toBe(0);
    expect(r.used.has('a')).toBe(true);
  });

  it('takes the tier, affordable and bonus homes with a left-out headline figure; stories and events stay', () => {
    const state = {
      id: 'state-row',
      source: A2,
      event: 'issued' as const,
      field: 'BP_ISSUE_DT1',
      day: '2019-05-01',
      figures: { homes: 90, lowIncomeDr: 20, aboveModIncome: 70 }
    };
    const production = {
      id: 'production-row',
      source: 'datasf-housing-production',
      event: 'completed' as const,
      field: 'first_completion_date',
      day: '2021-06-01',
      figures: { netHomes: 90, affordableHomes: 20, low: 20, moderate: 70, extremelyLow: 0 }
    };
    const stories = desk('a-desk', '2019-05-01', { stories: 12 });
    const r = run(
      [issued('2019-05-01'), stories, state, production],
      'building',
      new Map([
        ['state-row', new Set(['homes'])],
        ['production-row', new Set(['netHomes'])]
      ])
    );
    const names = r.figures.map((f) => f.figure);
    for (const gone of [
      'homesPermitted',
      'lowIncomeDr',
      'aboveModIncome',
      'netHomesHousingProduction',
      'affordableHomes',
      'low',
      'moderate',
      'extremelyLow'
    ])
      expect(names).not.toContain(gone);
    expect(fig(r, 'permit-issued', 'stories').value).toBe(12);
    expect(r.notHomes).toEqual(new Set(['state-row', 'production-row']));
    const t = thing('permit:P1', [issued('2019-05-01'), state]);
    const events = resolveEvents(t, 'building', rules).events;
    expect(events.some((e) => e.event === 'permit-issued')).toBe(true);
  });

  it('leaves out only the figure judged not homes: the sibling existing homes are still given', () => {
    const r = run(
      [issued('2019-05-01'), desk('a', '2019-05-01', { proposedHomes: 5540, existingHomes: 2540 })],
      'alteration',
      out('a', 'proposedHomes')
    );
    expect(r.figures.some((f) => f.value === 5540)).toBe(false);
    expect(r.figures.filter((f) => f.value === 2540).map((f) => f.figure)).toEqual(['homesBefore']);
    const alteration = run(
      [issued('2019-05-01'), desk('a', '2019-05-01', { proposedHomes: 900, existingHomes: 2 })],
      'alteration',
      out('a', 'proposedHomes')
    );
    const before = alteration.figures.filter((f) => f.value === 2);
    expect(before.map((f) => f.figure)).toEqual(['homesBefore']);
    expect(alteration.figures.some((f) => f.value === 900)).toBe(false);
    expect(alteration.used.has('a')).toBe(true);
    expect(alteration.notHomes.size).toBe(0);
    expect(alteration.leftOutFigures).toEqual([{ claim: 'a', figure: 'proposedHomes' }]);
  });

  it('keeps the tiers of a State claim whose only left-out figure is existingHomes, loses them with its homes', () => {
    const state = {
      id: 'state-row',
      source: A2,
      event: 'issued' as const,
      field: 'BP_ISSUE_DT1',
      day: '2019-05-01',
      figures: { homes: 90, lowIncomeDr: 20, aboveModIncome: 70, existingHomes: 4 }
    };
    const keep = run([issued('2019-05-01'), state], 'building', out('state-row', 'existingHomes'));
    expect(fig(keep, 'permit-issued', 'homesPermitted').value).toBe(90);
    expect(fig(keep, 'permit-issued', 'lowIncomeDr').value).toBe(20);
    expect(keep.leftOutFigures).toEqual([{ claim: 'state-row', figure: 'existingHomes' }]);
    const lose = run([issued('2019-05-01'), state], 'building', out('state-row', 'homes'));
    expect(lose.figures.map((f) => f.figure)).toEqual([]);
    expect(lose.leftOutFigures).toEqual([
      { claim: 'state-row', figure: 'aboveModIncome' },
      { claim: 'state-row', figure: 'homes' },
      { claim: 'state-row', figure: 'lowIncomeDr' }
    ]);
    expect(lose.notHomes).toEqual(new Set(['state-row']));
  });

  describe('a State claim with two headline figures', () => {
    const tableA = {
      id: 'table-a',
      source: 'hcd-apr-table-a',
      event: 'status' as const,
      field: 'YEAR',
      year: 2019,
      figures: { proposedHomes: 5, homes: 3, lowIncomeDr: 2, aboveModIncome: 1, vlowIncomeDr: 0 }
    };
    const names = (r: FiguresResult): string[] => r.figures.map((f) => f.figure);

    it('keeps the tiers and homes when only proposedHomes is left out', () => {
      const r = run([tableA], 'planning-case', out('table-a', 'proposedHomes'));
      expect(names(r)).not.toContain('homesAppliedFor');
      expect(names(r)).toEqual(expect.arrayContaining(['lowIncomeDr', 'aboveModIncome']));
      expect(r.leftOutFigures).toEqual([{ claim: 'table-a', figure: 'proposedHomes' }]);
    });

    it('takes the tiers when homes is left out, and keeps proposedHomes', () => {
      const r = run([tableA], 'planning-case', out('table-a', 'homes'));
      expect(names(r)).toContain('homesAppliedFor');
      expect(names(r)).not.toContain('lowIncomeDr');
      expect(names(r)).not.toContain('aboveModIncome');
      expect(names(r)).not.toContain('vlowIncomeDr');
      // A carried tier of 0 is dropped with the rest but never listed as left out.
      expect(r.leftOutFigures).toEqual([
        { claim: 'table-a', figure: 'aboveModIncome' },
        { claim: 'table-a', figure: 'homes' },
        { claim: 'table-a', figure: 'lowIncomeDr' }
      ]);
    });
  });

  it('gives an unresolved thing no figures', () => {
    const r = run([desk('a', '2019-05-01', { proposedHomes: 4 })], 'unresolved');
    expect(r.figures).toEqual([]);
  });
});
