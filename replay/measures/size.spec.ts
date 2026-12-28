import { describe, expect, it } from 'vitest';
import type { Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { size } from './size';

const readings = (...things: Thing[]) => size.read(historyOf(things), CONTEXT);
const at = (homes: number | null, stories?: number, day = '2010-01-01') =>
  building({
    homes,
    figures: stories === undefined ? [] : [{ name: 'stories', value: stories, when: null }],
    events: { authorised: day }
  });

describe('size', () => {
  it('shares buildings and homes over the groups of homes', () => {
    const homes = [1, 2, 4, 5, 9, 10, 49, 50, 199, 200];
    const got = readings(...homes.map((h) => at(h)));
    const shares = (line: string) =>
      got.filter((r) => r.line === line).map((r) => [r.cell, r.value]);
    expect(shares('size/buildings')).toEqual([
      ['1', 0.1],
      ['2-4', 0.2],
      ['5-9', 0.2],
      ['10-49', 0.2],
      ['50-199', 0.2],
      ['200+', 0.1]
    ]);
    const total = 529;
    expect(shares('size/homes')).toEqual([
      ['1', 1 / total],
      ['2-4', 6 / total],
      ['5-9', 14 / total],
      ['10-49', 59 / total],
      ['50-199', 249 / total],
      ['200+', 200 / total]
    ]);
    expect(cellOf(got, 'size/buildings', '1')).toMatchObject({ low: 0.1, high: 0.1, n: 10 });
  });

  it('shares buildings over the groups of stories, leaving out those with no figure', () => {
    const got = readings(...[1, 3, 4, 6, 7, 12, 13, 24, 25].map((s) => at(1, s)), at(1));
    expect(got.filter((r) => r.line === 'size/stories').map((r) => [r.cell, r.value])).toEqual([
      ['1-3', 2 / 9],
      ['4-6', 2 / 9],
      ['7-12', 2 / 9],
      ['13-24', 2 / 9],
      ['25+', 1 / 9]
    ]);
  });

  it('reads only buildings with homes authorised in the window', () => {
    const got = readings(at(0, 2), at(null, 2), at(5, 2, '2004-12-31'));
    expect(cellOf(got, 'size/buildings', '1')).toMatchObject({ value: null, n: 0 });
    expect(cellOf(got, 'size/stories', '1-3')).toMatchObject({ value: null, n: 0 });
  });
});
