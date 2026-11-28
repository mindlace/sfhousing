import { describe, expect, it } from 'vitest';
import { addMonths, dayOf, firstOfMonth } from '../../src/lib/sim/world/dates';
import type { Day } from '../../src/lib/timelapse/time';
import { VERDICTS } from '../effect-audit-verdicts';
import {
  AuditDefect,
  auditExit,
  auditOf,
  classOf,
  horizonsOf,
  LOT_CLASSES,
  partAt,
  partsSeries,
  seriesMonths,
  type AuditProject,
  type AuditRun,
  type AuditRuns,
  type LotClass
} from './effect-audit';

const AS_OF = dayOf(2026, 1, 15);
const N = 432;
const idx = (y: number, m: number) => (y - 2026) * 12 + (m - 1);
const mid = (y: number, m: number): Day => dayOf(y, m, 1) + 14;

function project(over: Partial<AuditProject> & { id: string }): AuditProject {
  return {
    first: mid(2027, 1),
    homes: 10,
    existing: 0,
    stories: 5,
    type: 'III',
    kind: 'market',
    funded: false,
    construction: mid(2028, 1),
    completed: mid(2029, 6),
    ...over
  };
}

const zeros = () => new Array<number>(N).fill(0);

function runOf(projects: AuditProject[], series: Partial<AuditRun['series']> = {}): AuditRun {
  return {
    projects,
    series: {
      net: partsSeries(projects, AS_OF, N),
      funded: zeros(),
      affordable: zeros(),
      waiting: zeros(),
      ...series
    }
  };
}

function runsOf(comparison: AuditRun, subjects: AuditRuns['subjects']): AuditRuns {
  return {
    dataset: 'test-0',
    asOf: AS_OF,
    comparison,
    subjects,
    allOff: [],
    drops: [],
    keptFalls: []
  };
}

describe('effect audit', () => {
  it('keeps the unbuilt step out of the stub contract', () => {
    expect(() => auditExit([], VERDICTS, 'fixture-0')).toThrow('not implemented: auditExit');
    expect(VERDICTS).toEqual([]);
    expect(LOT_CLASSES).toEqual([
      'same',
      'retimed',
      'earlier',
      'later',
      'planOnly',
      'comparisonOnly',
      'resized'
    ]);
  });

  it('names the horizons and skips what the series does not reach', () => {
    expect(horizonsOf(AS_OF, N).map((h) => h.horizon)).toEqual([
      '2030-12',
      '2035-12',
      '2040-12',
      '2050-12',
      '2060-12',
      '2061-12'
    ]);
    expect(horizonsOf(AS_OF, idx(2060, 12) + 1).map((h) => h.horizon)).toEqual([
      '2030-12',
      '2035-12',
      '2040-12',
      '2050-12',
      '2060-12'
    ]);
    expect(horizonsOf(AS_OF, idx(2031, 3) + 1).map((h) => h.horizon)).toEqual([
      '2030-12',
      '2031-03'
    ]);
    expect(seriesMonths(AS_OF, N)[0]).toBe(firstOfMonth(AS_OF));
    expect(horizonsOf(AS_OF, N)[0].index).toBe(idx(2030, 12));
  });

  it('counts a 20-home project replacing 4 as -4 under construction and 16 once complete', () => {
    const p = project({
      id: 'lot:A:1',
      homes: 16,
      existing: 4,
      construction: mid(2030, 3),
      completed: mid(2031, 6)
    });
    expect(partAt(p, mid(2030, 2))).toBe(0);
    expect(partAt(p, mid(2030, 12))).toBe(-4);
    expect(partAt(p, mid(2035, 12))).toBe(16);
    expect(partAt({ ...p, completed: null }, mid(2061, 12))).toBe(-4);
    const { rows } = auditOf(runsOf(runOf([]), [{ subject: 's', run: runOf([p]) }]));
    const at = (h: string) => rows.find((r) => r.subject === 's' && r.horizon === h)!;
    expect(at('2030-12').byClass.planOnly).toEqual({ lots: 1, homes: -4 });
    expect(at('2030-12').net).toBe(-4);
    expect(at('2035-12').byClass.planOnly).toEqual({ lots: 1, homes: 16 });
    expect(at('2035-12').byType).toEqual({ V: 0, III: 16, I: 0 });
  });

  it('classes one project of each of the seven and sums them to the net effect', () => {
    const base = project({ id: 'x' });
    const pairs: [LotClass, AuditProject | undefined, AuditProject | undefined][] = [
      ['same', { ...base, id: 'a' }, { ...base, id: 'a' }],
      ['retimed', { ...base, id: 'b', construction: mid(2028, 4) }, { ...base, id: 'b' }],
      ['earlier', { ...base, id: 'c', first: mid(2026, 6) }, { ...base, id: 'c' }],
      ['later', { ...base, id: 'd', first: mid(2027, 6) }, { ...base, id: 'd' }],
      ['planOnly', { ...base, id: 'e' }, undefined],
      ['comparisonOnly', undefined, { ...base, id: 'f', homes: 30 }],
      ['resized', { ...base, id: 'g', homes: 12 }, { ...base, id: 'g' }]
    ];
    for (const [c, p, q] of pairs) expect(classOf(p, q)).toBe(c);
    const plan = pairs.flatMap(([, p]) => (p ? [p] : []));
    const comparison = pairs.flatMap(([, , q]) => (q ? [q] : []));
    const { rows } = auditOf(runsOf(runOf(comparison), [{ subject: 's', run: runOf(plan) }]));
    expect(rows.length).toBe(6);
    for (const r of rows) {
      const sum = LOT_CLASSES.reduce((a, c) => a + r.byClass[c].homes, 0);
      expect(sum).toBe(r.net);
      expect(r.byClass.same.homes).toBe(0);
    }
    const last = rows[rows.length - 1];
    expect(last.byClass.planOnly.homes).toBe(10);
    expect(last.byClass.comparisonOnly.homes).toBe(-30);
    expect(last.byClass.resized.homes).toBe(2);
    expect(last.byClass.same.lots).toBe(1);
  });

  it('classes a permitting-only change as retimed, never same', () => {
    const q = project({ id: 'p' });
    const p = { ...q, construction: mid(2028, 4), completed: mid(2029, 9) };
    expect(classOf(p, q)).toBe('retimed');
    expect(classOf({ ...q, completed: null }, q)).toBe('retimed');
    expect(classOf(q, { ...q })).toBe('same');
  });

  it('reads funded, affordable and waiting as the plan less the comparison', () => {
    const cmp = runOf([], {
      funded: zeros().map((_, i) => i),
      affordable: zeros().map((_, i) => 2 * i),
      waiting: zeros().map((_, i) => 3 * i)
    });
    const sub = runOf([], {
      funded: zeros().map((_, i) => 10 + 2 * i),
      affordable: zeros().map((_, i) => 5 + 2 * i),
      waiting: zeros().map((_, i) => 1 + i)
    });
    const { rows, flags } = auditOf(runsOf(cmp, [{ subject: 's', run: sub }]));
    const r = rows.find((x) => x.horizon === '2040-12')!;
    const i = idx(2040, 12);
    expect(r.funded).toBe(10 + i);
    expect(r.affordable).toBe(5);
    expect(r.waiting).toBe(1 - 2 * i);
    expect(flags).toEqual([]);
  });

  it('throws an AuditDefect naming the subject and month when net is off its parts', () => {
    const p = project({ id: 'a' });
    const run = runOf([p]);
    const net = [...run.series.net];
    net[idx(2031, 3)] += 1;
    const bad = { ...run, series: { ...run.series, net } };
    const runs = runsOf(runOf([]), [{ subject: 's', run: bad }]);
    expect(() => auditOf(runs)).toThrow(AuditDefect);
    expect(() => auditOf(runs)).toThrow(/s.*2031-03/);
    const cmpBad = runsOf({ ...bad }, []);
    expect(() => auditOf(cmpBad)).toThrow(/comparison.*2031-03/);
  });

  it('builds month first days', () => {
    expect(seriesMonths(AS_OF, 3)).toEqual([
      dayOf(2026, 1, 1),
      addMonths(dayOf(2026, 1, 1), 1),
      dayOf(2026, 3, 1)
    ]);
  });
});
