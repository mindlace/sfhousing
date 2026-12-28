import { describe, expect, it } from 'vitest';
import type { Figure, Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { pace } from './pace';

const readings = (...things: Thing[]) => pace.read(historyOf(things), CONTEXT);
const figures = (named: Record<string, number>): Figure[] =>
  Object.entries(named).map(([name, value]) => ({ name, value, when: null }) as Figure);

describe('pace', () => {
  it('moves homes between years by the other claimed day', () => {
    const got = readings(
      building({ homes: 10, events: { authorised: ['2010-12-30', '2011-01-05'] } })
    );
    expect(cellOf(got, 'pace/homes-authorised', '2010')).toMatchObject({
      value: 10,
      low: 0,
      high: 10
    });
    expect(cellOf(got, 'pace/homes-authorised', '2011')).toMatchObject({
      value: 0,
      low: 0,
      high: 10
    });
  });

  it('counts an event known only to its year', () => {
    const got = readings(building({ homes: 6, events: { authorised: '2010' } }));
    expect(cellOf(got, 'pace/homes-authorised', '2010')).toMatchObject({ value: 6, n: 1 });
    expect(cellOf(got, 'pace/buildings-authorised', '2010')).toMatchObject({ value: 1, n: 1 });
  });

  it('gives a year with nothing the value 0 and n 0', () => {
    expect(cellOf(readings(), 'pace/homes-authorised', '2005')).toMatchObject({
      value: 0,
      low: 0,
      high: 0,
      n: 0
    });
  });

  it('starts work begun in 2015', () => {
    const got = readings(building({ homes: 2, events: { 'work-began': '2014-11-01' } }));
    expect(cellOf(got, 'pace/homes-work-began', '2014')).toBeUndefined();
    expect(cellOf(got, 'pace/homes-work-began', '2015')).toMatchObject({ value: 0 });
    expect(cellOf(got, 'pace/homes-authorised', '2014')).toBeDefined();
  });

  it('counts permits filed and the first certificate, else the completion, as completed', () => {
    const got = readings(
      building({
        homes: 3,
        events: { 'permit-filed': '2006-01-01', certificate: '2008-01-01', completed: '2009-01-01' }
      }),
      building({ homes: 5, events: { completed: '2009-02-01' } })
    );
    expect(cellOf(got, 'pace/homes-filed', '2006')).toMatchObject({ value: 3 });
    expect(cellOf(got, 'pace/homes-completed', '2008')).toMatchObject({ value: 3 });
    expect(cellOf(got, 'pace/homes-completed', '2009')).toMatchObject({ value: 5 });
  });

  it('counts no building that has no homes or no homes figure', () => {
    const got = readings(
      building({ homes: 0, events: { authorised: '2010-01-01' } }),
      building({ events: { authorised: '2010-01-01' } })
    );
    expect(cellOf(got, 'pace/buildings-authorised', '2010')).toMatchObject({ value: 0, n: 0 });
  });

  it('reads completed demolitions and the homes they remove', () => {
    const got = readings(
      building({
        kind: 'demolition',
        figures: figures({ 'homes-removed': 4 }),
        events: { completed: '2012-03-01' }
      }),
      building({
        kind: 'demolition',
        figures: figures({ 'homes-removed': 9 }),
        events: { 'permit-filed': '2012-03-01' }
      })
    );
    expect(cellOf(got, 'pace/homes-demolished', '2012')).toMatchObject({ value: 4 });
    expect(cellOf(got, 'pace/buildings-demolished', '2012')).toMatchObject({ value: 1 });
  });

  it('counts the net homes of alterations that add, and nothing by before and after', () => {
    const alteration = (named: Record<string, number>) =>
      building({
        kind: 'alteration',
        figures: figures(named),
        events: { completed: '2013-01-01' }
      });
    const got = readings(
      alteration({ 'net-homes': 3, 'homes-before': 0, 'homes-after': 169 }),
      alteration({ 'net-homes': -2 }),
      alteration({ 'net-homes': 0 }),
      alteration({ 'homes-before': 2, 'homes-after': 5 })
    );
    expect(cellOf(got, 'pace/homes-added', '2013')).toMatchObject({ value: 3, n: 1 });
    expect(cellOf(got, 'pace/buildings-added', '2013')).toMatchObject({ value: 1, n: 1 });
  });

  it("dates an alteration by its finish, never by its figure's day", () => {
    const dated: Figure[] = [{ name: 'net-homes', value: 4, when: '2016-03-01' }];
    const got = readings(
      building({ kind: 'alteration', figures: dated, events: { completed: '2018-01-01' } }),
      building({ kind: 'alteration', figures: dated, events: { issued: '2016-01-01' } })
    );
    expect(cellOf(got, 'pace/homes-added', '2016')).toMatchObject({ value: 0, high: 0, n: 0 });
    expect(cellOf(got, 'pace/homes-added', '2018')).toMatchObject({ value: 4, n: 1 });
    expect(cellOf(got, 'pace/buildings-added', '2018')).toMatchObject({ value: 1, n: 1 });
  });

  it('ranges an alteration over the claimed days of its finish', () => {
    const got = readings(
      building({
        kind: 'alteration',
        figures: [{ name: 'net-homes', value: 2, when: '2018-01-01' }],
        events: { completed: ['2018-01-01', '2019-01-01'] }
      })
    );
    expect(cellOf(got, 'pace/homes-added', '2018')).toMatchObject({ value: 2, low: 0, high: 2 });
    expect(cellOf(got, 'pace/homes-added', '2019')).toMatchObject({ value: 0, low: 0, high: 2 });
  });

  it('knows no home added before 2005', () => {
    const history = historyOf([
      building({
        kind: 'alteration',
        figures: [{ name: 'net-homes', value: 2, when: '2004-06-01' }],
        events: { completed: '2004-06-01' }
      })
    ]);
    const got = pace.read(history, { ...CONTEXT, from: '2004-01-01' });
    for (const line of ['pace/homes-added', 'pace/buildings-added']) {
      expect(cellOf(got, line, '2004')).toBeUndefined();
      expect(cellOf(got, line, '2005')).toMatchObject({ value: 0 });
    }
  });

  it('has a yearly line with many records nowhere', () => {
    expect(pace.lines.every((l) => l.yearly && !l.manyRecords && l.family === 'pace')).toBe(true);
  });
});
