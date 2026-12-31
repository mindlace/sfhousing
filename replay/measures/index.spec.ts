import { describe, expect, it } from 'vitest';
import type { CannotSay } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { allLines, measure } from './index';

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

  it('gives no reading for a line the history cannot say', () => {
    const readings = measure({ ...history, cannotSay: ['event:work-began'] }, CONTEXT);
    expect(readings.filter((r) => r.line.includes('work-began'))).toEqual([]);
    expect(cellOf(readings, 'pace/homes-authorised', '2010')).toBeDefined();
  });

  // Those of the family work are checked beside its lines.
  it('names what each line needs', () => {
    const needing = (need: CannotSay) =>
      allLines()
        .filter((l) => l.family !== 'work' && l.needs.includes(need))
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
    expect(needing('buildings-without-homes')).toEqual([
      'kinds/new-without-homes',
      'kinds/new-homes-unknown'
    ]);
    expect(needing('demolitions-without-homes')).toEqual([
      'kinds/demolition-then-building',
      'kinds/demolition-alone'
    ]);
    expect(needing('kind:demolition')).toEqual([
      'pace/homes-demolished',
      'pace/buildings-demolished',
      'kinds/demolition-then-building',
      'kinds/demolition-alone'
    ]);
    const affordable = allLines().flatMap((l) => (l.family === 'affordable' ? [l.id] : []));
    expect(needing('kind:planning-case')).toEqual(affordable);
    expect(needing('affordable-homes')).toEqual(affordable);
    expect(needing('event:permit-filed')).toEqual([
      'pace/homes-filed',
      'pace/buildings-filed',
      'time/filed-to-issued',
      'endings/filed-finished',
      'endings/filed-ended',
      'endings/filed-open',
      'sites/second-try'
    ]);
    expect(needing('event:issued')).toEqual(['time/filed-to-issued']);
    expect(needing('projects')).toEqual(['kinds/several-buildings', 'sites/combined']);
    expect(needing('building-lives')).toEqual([
      'kinds/building-ended',
      'kinds/stalled',
      'time/filed-to-issued',
      'time/authorised-to-work-began',
      'time/work-began-to-certificate',
      'endings/filed-finished',
      'endings/filed-ended',
      'endings/filed-open',
      'endings/authorised-finished',
      'endings/authorised-ended',
      'endings/authorised-open',
      'sites/second-try'
    ]);
    expect(needing('stories')).toEqual(['size/stories']);
    expect(needing('site:earlier-use')).toEqual(['sites/earlier-use']);
    expect(needing('site:lot-area')).toEqual(['sites/lot-size']);
    expect(needing('lots')).toEqual([
      'kinds/demolition-then-building',
      'kinds/demolition-alone',
      'sites/blocks',
      'sites/second-try'
    ]);
    expect(needing('site:combined')).toEqual(['kinds/lots-combined', 'sites/combined']);
  });

  it('reads nothing after the day the context ends on', () => {
    const readings = measure(history, { ...CONTEXT, until: '2015-12-31' });
    expect(cellOf(readings, 'pace/homes-work-began', '2015')).toMatchObject({ value: 0 });
    expect(cellOf(readings, 'pace/homes-work-began', '2016')).toBeUndefined();
    expect(cellOf(readings, 'pace/homes-authorised', '2016')).toBeUndefined();
  });
});
