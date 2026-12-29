import { describe, expect, it } from 'vitest';
import type { DatedEvent } from '../lib/form';
import { yearlyFlow, yearsOf } from './ranges';

const on = (when: string, ...also: string[]): DatedEvent => ({ name: 'authorised', when, also });
const values = (items: { event: DatedEvent; amount: number }[]) =>
  yearlyFlow('x', [2010, 2011], items).map((r) => [r.cell, r.value, r.low, r.high, r.n]);

describe('a yearly flow', () => {
  it('gives the years of the window, both ends included', () => {
    expect(yearsOf({ from: '2005-01-01', until: '2007-12-31', blocks: 0 })).toEqual([
      2005, 2006, 2007
    ]);
  });

  it('gives a year with nothing the value 0 and n 0', () => {
    expect(values([])).toEqual([
      ['2010', 0, 0, 0, 0],
      ['2011', 0, 0, 0, 0]
    ]);
  });

  it('moves an amount once, however many claimed days agree on the other year', () => {
    expect(
      values([{ event: on('2010-12-30', '2011-01-05', '2011-02-01', '2010-12-01'), amount: 10 }])
    ).toEqual([
      ['2010', 10, 0, 10, 1],
      ['2011', 0, 0, 10, 0]
    ]);
  });

  it('takes claimed days and events outside the years it reads', () => {
    expect(
      values([
        { event: on('2010-01-02', '2009-12-30', '2030-01-01'), amount: 4 },
        { event: on('2009-12-30', '2010-01-02'), amount: 3 },
        { event: on('2030', '2031'), amount: 7 }
      ])
    ).toEqual([
      ['2010', 4, 0, 7, 1],
      ['2011', 0, 0, 0, 0]
    ]);
  });
});
