import { describe, expect, it } from 'vitest';
import type { Figure, Site, Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { kinds } from './kinds';

const readings = (...things: Thing[]) => kinds.read(historyOf(things), CONTEXT);
const value = (got: ReturnType<typeof readings>, line: string, cell: string) =>
  cellOf(got, `kinds/${line}`, cell)!.value;
const figures = (named: Record<string, number>): Figure[] =>
  Object.entries(named).map(([name, v]) => ({ name, value: v, when: null }) as Figure);
const demolition = (lots: string[], day: string) =>
  building({ kind: 'demolition', lots, events: { completed: day } });

describe('kinds', () => {
  it('does not read a building with no homes figure as one without homes', () => {
    const got = readings(
      building({ homes: 0, events: { authorised: '2012-01-01' } }),
      building({ events: { authorised: '2012-01-01' } }),
      building({ homes: 8, events: { authorised: '2012-01-01' } })
    );
    expect(value(got, 'new-without-homes', '2012')).toBe(1);
    expect(value(got, 'new-homes-unknown', '2012')).toBe(1);
    expect(value(got, 'new-homes', '2012')).toBe(1);
  });

  it('tells alterations that add homes from those that remove them', () => {
    const alteration = (named: Record<string, number>) =>
      building({
        kind: 'alteration',
        figures: figures(named),
        events: { completed: '2013-01-01' }
      });
    const got = readings(
      alteration({ 'net-homes': 3 }),
      alteration({ 'net-homes': -2 }),
      alteration({ 'net-homes': -1 }),
      alteration({ 'net-homes': 0 }),
      alteration({ 'homes-before': 2, 'homes-after': 5 })
    );
    expect(value(got, 'alteration-adds', '2013')).toBe(1);
    expect(value(got, 'alteration-removes', '2013')).toBe(2);
  });

  it('calls a demolition alone until a building on the lot has begun', () => {
    const before = readings(
      demolition(['a'], '2012-06-01'),
      building({ lots: ['a'], events: { authorised: '2013-01-01', completed: '2012-06-01' } }),
      building({ lots: ['b'], events: { 'work-began': '2016-01-01' } })
    );
    expect(value(before, 'demolition-alone', '2012')).toBe(1);
    expect(value(before, 'demolition-then-building', '2012')).toBe(0);
    for (const name of ['work-began', 'certificate', 'completed'] as const) {
      const after = readings(
        demolition(['a', 'c'], '2012-06-01'),
        building({ lots: ['c'], events: { [name]: '2015-01-01' } })
      );
      expect(value(after, 'demolition-then-building', '2012')).toBe(1);
      expect(value(after, 'demolition-alone', '2012')).toBe(0);
    }
  });

  it('takes a building finished after the demolition was filed, though before it closed', () => {
    const got = readings(
      building({
        kind: 'demolition',
        lots: ['a'],
        events: { 'permit-filed': '2022-03-01', completed: '2025-08-04' }
      }),
      building({ lots: ['a'], events: { certificate: '2025-05-07' } })
    );
    expect(value(got, 'demolition-then-building', '2025')).toBe(1);
    expect(value(got, 'demolition-alone', '2025')).toBe(0);
  });

  it('measures from the first event of a demolition with no permit filed day', () => {
    const got = readings(
      building({
        kind: 'demolition',
        lots: ['a'],
        events: { issued: '2014-01-01', completed: '2016-01-01' }
      }),
      building({ lots: ['a'], events: { completed: '2015-01-01' } })
    );
    expect(value(got, 'demolition-then-building', '2016')).toBe(1);
  });

  it('takes a bare year as after a demolition only when the whole year is', () => {
    const got = readings(
      demolition(['a'], '2012-06-01'),
      demolition(['b'], '2012-06-01'),
      building({ lots: ['a'], events: { completed: '2012' } }),
      building({ lots: ['b'], events: { completed: '2013' } })
    );
    expect(value(got, 'demolition-alone', '2012')).toBe(1);
    expect(value(got, 'demolition-then-building', '2012')).toBe(1);
  });

  it('counts a building with homes ended by either word, and none without', () => {
    const got = readings(
      building({ homes: 1, events: { ended: '2014-01-01' } }),
      building({ homes: 3, events: { withdrawn: '2014-01-01' } }),
      building({ homes: 0, events: { ended: '2014-01-01' } }),
      building({ events: { ended: '2014-01-01' } }),
      building({ homes: 3, kind: 'alteration', events: { ended: '2014-01-01' } })
    );
    expect(value(got, 'building-ended', '2014')).toBe(2);
  });

  it('leaves out a building finished before it ended, or whose order cannot be told', () => {
    const got = readings(
      building({ homes: 1, events: { certificate: '2012-01-01', ended: '2014-01-01' } }),
      building({ homes: 1, events: { ended: '2013-01-01', certificate: '2016-01-01' } }),
      building({ homes: 1, events: { certificate: '2012', ended: '2012-06-01' } })
    );
    expect(value(got, 'building-ended', '2014')).toBe(0);
    expect(value(got, 'building-ended', '2013')).toBe(1);
    expect(value(got, 'building-ended', '2012')).toBe(0);
  });

  it('shares out the buildings neither finished nor ended five years on', () => {
    const got = readings(
      building({ homes: 1, events: { authorised: '2006-01-01' } }),
      building({ homes: 1, events: { authorised: '2006-01-01', completed: '2009-01-01' } }),
      building({ homes: 1, events: { authorised: '2006-01-01', ended: '2009-01-01' } }),
      building({ homes: 1, events: { authorised: '2020-12-31' } })
    );
    expect(cellOf(got, 'kinds/stalled', 'all')).toMatchObject({ value: 0.5, n: 4 });
  });

  it('leaves a building watched for four years out of stalled', () => {
    const got = readings(
      building({ homes: 1, seenUntil: '2014-01-01', events: { authorised: '2010-01-01' } }),
      building({ homes: 1, events: { authorised: '2021-06-01' } })
    );
    expect(cellOf(got, 'kinds/stalled', 'all')).toMatchObject({ value: null, n: 0 });
  });

  it('counts a project once, in the year of its second building', () => {
    const at = (day: string, homes = 4) => building({ homes, events: { authorised: day } });
    const history = historyOf([], {
      projects: [
        {
          id: 'p',
          things: [at('2012-01-01'), at('2008-01-01'), at('2010-01-01'), at('2009-01-01', 0)]
        },
        { id: 'q', things: [at('2011-01-01')] }
      ]
    });
    const got = kinds.read(history, CONTEXT);
    expect(value(got, 'several-buildings', '2010')).toBe(1);
    expect(value(got, 'several-buildings', '2008')).toBe(0);
    expect(value(got, 'several-buildings', '2012')).toBe(0);
    expect(value(got, 'several-buildings', '2011')).toBe(0);
  });

  it('counts buildings with homes authorised on combined lots', () => {
    const site = (combined: boolean | null): Site => ({
      combined,
      earlierUse: null,
      lotAreaSqft: null
    });
    const at = (combined: boolean | null, homes = 4) =>
      building({ homes, site: site(combined), events: { authorised: '2012-01-01' } });
    const got = readings(at(true), at(false), at(null), at(true, 0));
    expect(cellOf(got, 'kinds/lots-combined', '2012')).toMatchObject({ value: 1, n: 1 });
    expect(cellOf(got, 'kinds/lots-combined', '2013')).toMatchObject({ value: 0, n: 0 });
  });

  it('gives no value for combined lots when no site is known', () => {
    const got = readings(building({ homes: 4, events: { authorised: '2012-01-01' } }));
    expect(cellOf(got, 'kinds/lots-combined', '2012')).toMatchObject({
      value: null,
      low: null,
      high: null,
      n: 0
    });
  });
});
