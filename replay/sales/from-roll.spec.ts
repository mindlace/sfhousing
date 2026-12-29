import { describe, expect, it } from 'vitest';
import { homeSales, salesOf, yearlyGrowth, type RollSale, type Sale } from './from-roll';

const roll = (
  year: number,
  parcel: string,
  day: string | null,
  value: number,
  use = 'SRES',
  propertyClass = '',
  homes = 0
): RollSale => ({ roll: year, parcel, day, use, propertyClass, homes, value });

const quiet = Array.from({ length: 10 }, (_, i) => [
  roll(2012, `Q${i}`, '1995-01-01', 100_000),
  roll(2013, `Q${i}`, '1995-01-01', 102_000)
]).flat();
/** A, B and C are units of one land lot. */
const lots = new Map([
  ['0114101', '0114053'],
  ['A', 'L'],
  ['B', 'L'],
  ['C', 'L']
]);
const of = (...rows: RollSale[]) =>
  salesOf([...quiet, ...rows], lots).filter((s) => !s.parcel.startsWith('Q'));
/** A land lot of this many parcels. */
const lotOf = (lot: string, parcels: string[]) =>
  new Map(parcels.map((p): [string, string] => [p, lot]));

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
      undercounted: false,
      soldTogether: 1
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
  it('counts an apartment class as a home on a land lot of 5 parcels, not of 4', () => {
    const unit = (parcel: string) => roll(2017, parcel, '2016-01-04', 1_100_000, 'MRES', 'A15', 1);
    const sales = salesOf(
      [unit('U1'), unit('V1'), roll(2017, 'U2', '2016-02-04', 1_100_000, 'MRES', 'F', 1)],
      new Map([
        ...lotOf('L5', ['U1', 'U2', 'U3', 'U4', 'U5']),
        ...lotOf('L4', ['V1', 'V2', 'V3', 'V4'])
      ])
    );
    expect(sales.map((s) => `${s.parcel} ${s.use}`).sort()).toEqual([
      'U1 SRES',
      'U2 MRES',
      'V1 MRES'
    ]);
  });

  // As 0716012: a whole building of 262 homes on a land lot of many parcels.
  it('keeps the use of a parcel of more than one home', () => {
    const rows = [
      roll(2017, 'U1', '2016-11-28', 90_000_000, 'MRES', 'A15', 262),
      roll(2010, 'U2', '2000-01-01', 500_000, 'SRES', 'Z', 1),
      roll(2012, 'U2', '2011-04-15', 72_281_688, 'MRES', 'A', 181)
    ];
    const sales = salesOf(rows, lotOf('L', ['U1', 'U2', 'U3', 'U4', 'U5']));
    expect(sales.filter((s) => s.day > '2007').map((s) => s.use)).toEqual(['MRES', 'MRES']);
  });

  // As 4045003: a condominium first, then ground, alone on its lot.
  it('keeps the use of a parcel alone on its land lot', () => {
    const sales = of(
      roll(2007, 'W', '1990-01-01', 500_000, 'SRES', 'Z'),
      roll(2012, 'W', '2011-03-01', 1_278_240, 'MISC', 'V')
    );
    expect(sales.find((s) => s.day === '2011-03-01')?.use).toBe('MISC');
  });

  // As 0247C060: the roll gives a co-operative apartment the homes of its whole building.
  it('counts a co-operative apartment as a home', () => {
    const sales = of(
      roll(2016, 'A', '2015-03-30', 2_634_572, 'MRES', 'CO', 92),
      roll(2016, 'W', '2015-03-30', 2_000_000, 'MRES', 'CO'),
      roll(2016, 'B', '2015-04-30', 3_000_000, 'MRES', 'TIC', 1)
    );
    expect(sales.map((s) => `${s.parcel} ${s.use}`).sort()).toEqual(['A SRES', 'B MRES', 'W MRES']);
  });

  it('counts the parcels of a land lot sold on one day', () => {
    const sales = of(
      roll(2013, 'A', '2012-03-01', 500_000),
      roll(2013, 'B', '2012-03-01', 600_000, 'COMO'),
      roll(2013, 'C', '2012-04-01', 700_000),
      roll(2013, 'W', '2012-03-01', 800_000)
    );
    expect(sales.map((s) => `${s.parcel} ${s.soldTogether}`).sort()).toEqual([
      'A 2',
      'B 2',
      'C 1',
      'W 1'
    ]);
  });

  it('counts homes only, without transfers that moved nothing, and stops at 2024', () => {
    const sale = (
      day: string,
      value: number | null,
      moved: boolean | null,
      use = 'SRES',
      soldTogether = 1
    ): Sale => ({
      lot: 'L',
      parcel: 'P',
      day,
      use,
      value,
      moved,
      undercounted: day < '2007',
      soldTogether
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

  // As 3747094: 221 units of one land lot on one day.
  it('leaves out 20 or more parcels of a land lot sold on one day, not 19', () => {
    const sale = (day: string, soldTogether: number): Sale => ({
      lot: 'L',
      parcel: 'P',
      day,
      use: 'SRES',
      value: 500_000,
      moved: true,
      undercounted: false,
      soldTogether
    });
    expect(homeSales([sale('2012-01-05', 19), sale('2012-02-05', 20)])).toEqual([
      { year: 2012, sales: 1, valued: 1, middleValue: 500_000 }
    ]);
  });

  it('gives no middle value to a year of sales with no value', () => {
    const unvalued: Sale = {
      lot: 'L',
      parcel: 'P',
      day: '2012-01-05',
      use: 'SRES',
      value: null,
      moved: null,
      undercounted: false,
      soldTogether: 1
    };
    expect(homeSales([unvalued])).toEqual([{ year: 2012, sales: 1, valued: 0, middleValue: null }]);
  });
});
