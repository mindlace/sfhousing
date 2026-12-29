import { describe, expect, it } from 'vitest';
import { homeSales, salesOf, yearlyGrowth, type RollSale, type Sale } from './from-roll';

const roll = (
  year: number,
  parcel: string,
  day: string | null,
  value: number,
  use = 'SRES',
  propertyClass = ''
): RollSale => ({ roll: year, parcel, day, use, propertyClass, value });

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

  it('takes the use of the next roll when it shows the sale, else of the first that does', () => {
    const sales = of(
      roll(2014, 'A', '2012-03-01', 500_000, 'IND'),
      roll(2013, 'A', '2012-03-01', 500_000, 'COMO'),
      roll(2014, 'B', '2009-03-01', 500_000, 'IND'),
      roll(2013, 'B', '2009-03-01', 500_000, 'COMO'),
      roll(2012, 'C', null, 500_000, 'MRES', 'A15'),
      roll(2013, 'C', '2011-03-01', 500_000, 'SRES', 'Z')
    );
    expect(sales.map((s) => `${s.parcel} ${s.use}`).sort()).toEqual(['A COMO', 'B COMO', 'C SRES']);
  });

  // As lot 3740036: a home on the next roll, then "vacant" on the rolls that show the sale.
  it('counts a condominium as a home where the roll showing the sale calls it vacant', () => {
    const sales = of(
      roll(2021, 'A', null, 1_000_000, 'SRES', 'Z'),
      roll(2022, 'A', '2020-06-08', 1_700_000, 'MISC', 'VA15')
    );
    expect(sales.map((s) => s.use)).toEqual(['SRES']);
  });

  // As lot 3789A001: the next roll has the sale, and still the whole building's class.
  it('counts a condominium as a home where the next roll still calls it apartments', () => {
    const sales = of(
      roll(2016, 'A', '2016-06-07', 264_504, 'MRES', 'A15'),
      roll(2017, 'A', '2016-06-07', 1_264_800, 'MRES', 'A15'),
      roll(2018, 'A', '2016-06-07', 1_060_000, 'SRES', 'Z')
    );
    expect(sales).toMatchObject([{ use: 'SRES', value: 1_264_800 }]);
  });

  it('keeps the use of a condominium for trade', () => {
    const sales = of(
      roll(2007, 'A', '1990-01-01', 500_000, 'SRES', 'Z'),
      roll(2013, 'A', '2012-03-01', 700_000, 'COMR', 'CZ')
    );
    expect(sales.find((s) => s.day === '2012-03-01')?.use).toBe('COMR');
  });

  // As lot 3746008: no roll ever calls the units condominiums.
  it('counts an apartment class as a home where its land lot holds many parcels', () => {
    const units = ['U1', 'U2', 'U3', 'U4', 'U5'];
    const rows = [
      roll(2017, 'U1', '2016-01-04', 1_100_000, 'MRES', 'A15'),
      roll(2017, 'W', '2016-01-04', 9_000_000, 'MRES', 'A15'),
      roll(2017, 'F1', '2016-01-04', 1_100_000, 'MRES', 'F')
    ];
    const lots = new Map([...units, 'F1'].map((p): [string, string] => [p, 'L']));
    expect(salesOf(rows, lots).map((s) => [s.parcel, s.use])).toEqual([
      ['U1', 'SRES'],
      ['W', 'MRES'],
      ['F1', 'MRES']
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
