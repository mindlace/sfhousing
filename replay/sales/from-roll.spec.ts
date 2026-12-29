import { describe, expect, it } from 'vitest';
import { homeSales, salesOf, yearlyGrowth, type RollSale, type Sale } from './from-roll';

const roll = (
  year: number,
  parcel: string,
  day: string | null,
  value: number,
  use = 'SRES'
): RollSale => ({ roll: year, parcel, day, use, value });

const quiet = Array.from({ length: 10 }, (_, i) => [
  roll(2012, `Q${i}`, '1995-01-01', 100_000),
  roll(2013, `Q${i}`, '1995-01-01', 102_000)
]).flat();
const of = (...rows: RollSale[]) =>
  salesOf([...quiet, ...rows], new Map([['0114101', '0114053']])).filter(
    (s) => !s.parcel.startsWith('Q')
  );

describe('sales from the rolls', () => {
  it('finds the growth of quiet parcels', () => {
    expect(yearlyGrowth(quiet)).toEqual(new Map([[2013, 1.02]]));
  });

  it('gives a sale the value of the next roll, on its land lot', () => {
    expect(
      of(
        roll(2012, '0114101', '2003-07-30', 600_000),
        roll(2013, '0114101', '2012-07-25', 1_550_000)
      )
    ).toContainEqual({
      lot: '0114053',
      parcel: '0114101',
      day: '2012-07-25',
      use: 'SRES',
      value: 1_550_000,
      moved: true,
      undercounted: false
    });
  });

  it('marks a transfer that moved only the yearly growth', () => {
    const [sale] = of(
      roll(2012, 'A', '2012-03-01', 500_000),
      roll(2013, 'A', '2012-03-01', 510_000)
    );
    expect(sale).toMatchObject({ value: 510_000, moved: false });
  });

  it('knows no value where the next roll shows another sale', () => {
    const sales = of(
      roll(2012, 'A', '2012-03-01', 500_000),
      roll(2013, 'A', '2013-01-10', 900_000)
    );
    expect(sales.find((s) => s.day === '2012-03-01')).toMatchObject({ value: null, moved: null });
  });

  it('marks a sale before 2007 and gives it no value', () => {
    expect(of(roll(2012, 'A', '1999-05-05', 500_000))[0]).toMatchObject({
      undercounted: true,
      value: null
    });
  });

  it('takes the use of the next roll, else of the first roll that shows the sale', () => {
    const sales = of(
      roll(2014, 'A', '2012-03-01', 500_000, 'IND'),
      roll(2013, 'A', '2012-03-01', 500_000, 'COMO'),
      roll(2014, 'B', '2009-03-01', 500_000, 'IND'),
      roll(2013, 'B', '2009-03-01', 500_000, 'COMO')
    );
    expect(sales.map((s) => [s.parcel, s.use])).toEqual([
      ['A', 'COMO'],
      ['B', 'COMO']
    ]);
  });

  it("takes the next roll's use also where it no longer shows the sale", () => {
    const sales = of(
      roll(2012, 'A', null, 500_000, 'MRES'),
      roll(2013, 'A', '2011-03-01', 500_000),
      roll(2013, 'B', '2011-03-01', 500_000)
    );
    expect(sales.map((s) => [s.parcel, s.use, s.value])).toEqual([
      ['A', 'MRES', null],
      ['B', 'SRES', null]
    ]);
  });

  it('counts homes only, without transfers that moved nothing, and stops at 2024', () => {
    const sale = (
      day: string,
      value: number | null,
      moved: boolean | null,
      use = 'SRES'
    ): Sale => ({
      lot: 'L',
      parcel: 'P',
      day,
      use,
      value,
      moved,
      undercounted: day < '2007'
    });
    expect(
      homeSales([
        sale('2012-01-05', 700_000, true),
        sale('2012-02-05', 900_000, true),
        sale('2012-03-05', null, null),
        sale('2012-04-05', 510_000, false),
        sale('2012-05-05', 5_000_000, true, 'COMO'),
        sale('2006-05-05', null, null),
        sale('2025-02-01', null, null)
      ])
    ).toEqual([{ year: 2012, sales: 3, valued: 2, middleValue: 800_000 }]);
  });
});
