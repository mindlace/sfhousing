import { describe, expect, it } from 'vitest';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { allLines, FAMILIES, measure } from './index';

const history = historyOf([
  building({ homes: 10, events: { authorised: '2010-01-01', 'work-began': '2016-01-01' } })
]);

describe('the measures', () => {
  it('has a unique id for every line, and every reading names a line and a cell once', () => {
    const lines = allLines();
    const ids = new Set(lines.map((l) => l.id));
    expect(ids.size).toBe(lines.length);
    expect(lines.every((l) => l.id.startsWith(`${l.family}/`))).toBe(true);
    const readings = measure(history, CONTEXT);
    expect(new Set(readings.map((r) => r.line))).toEqual(ids);
    expect(new Set(readings.map((r) => `${r.line} ${r.cell}`)).size).toBe(readings.length);
  });

  it('has a cell a year on every yearly line, and only on those', () => {
    const readings = measure(history, CONTEXT);
    for (const line of allLines()) {
      const cells = readings.filter((r) => r.line === line.id).map((r) => r.cell);
      expect(cells.every((c) => /^\d{4}$/.test(c))).toBe(line.yearly);
    }
  });

  it('has a module for every family', () => {
    expect(Object.values(FAMILIES)).not.toContain(null);
  });

  it('gives no reading for a line the history cannot say', () => {
    const readings = measure({ ...history, cannotSay: ['event:work-began'] }, CONTEXT);
    expect(readings.filter((r) => r.line.includes('work-began'))).toEqual([]);
    expect(cellOf(readings, 'pace/homes-authorised', '2010')).toBeDefined();
  });

  it('names what each line needs', () => {
    const needing = (need: string) =>
      allLines()
        .filter((l) => l.needs.includes(need))
        .map((l) => l.id);
    expect(needing('event:work-began')).toEqual([
      'pace/homes-work-began',
      'pace/buildings-work-began',
      'time/authorised-to-work-began',
      'time/work-began-to-certificate'
    ]);
    expect(needing('kind:alteration')).toEqual([
      'pace/homes-added',
      'pace/buildings-added',
      'kinds/alteration-adds',
      'kinds/alteration-removes'
    ]);
    expect(needing('buildings-without-homes')).toEqual(['kinds/new-without-homes']);
    expect(needing('site:combined')).toEqual(['kinds/lots-combined', 'sites/combined']);
  });

  it('reads nothing after the day the context ends on', () => {
    const readings = measure(history, { ...CONTEXT, until: '2015-12-31' });
    expect(cellOf(readings, 'pace/homes-work-began', '2015')).toMatchObject({ value: 0 });
    expect(cellOf(readings, 'pace/homes-work-began', '2016')).toBeUndefined();
    expect(cellOf(readings, 'pace/homes-authorised', '2016')).toBeUndefined();
  });
});
