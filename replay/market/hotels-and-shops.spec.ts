import { describe, expect, it } from 'vitest';
import { readHotelsAndShops, shortPoints } from './hotels-and-shops';

const rows = readHotelsAndShops(process.cwd());
const points = shortPoints(rows);
const at = (series: string, year: number) =>
  points.find((p) => p.series === series && p.period === String(year))!;

describe('hotels and shops', () => {
  it('was read twice, and the readings agree', () => {
    expect(rows.filter((r) => r.value !== r.second)).toEqual([]);
  });
  it('has every year from 2007 to 2018 once in each series', () => {
    const years = Array.from({ length: 12 }, (_, i) => String(2007 + i));
    for (const series of ['hotel-occupancy', 'hotel-rate', 'shop-vacancy']) {
      expect(points.filter((p) => p.series === series).map((p) => p.period)).toEqual(years);
    }
  });
  it('leaves the main hotel series as printed where the 2012 report differs', () => {
    expect(at('hotel-rate', 2011)).toMatchObject({ value: 187.9, mark: 'recorded' });
    expect(at('hotel-occupancy', 2010)).toMatchObject({ value: 79.5, mark: 'recorded' });
  });
  it('moves the hotels of 2012 to the main level on the two years both series have', () => {
    expect(at('hotel-rate', 2012).value).toBeCloseTo(209.52, 2);
    expect(at('hotel-occupancy', 2012).value).toBeCloseTo(83.7, 9);
    expect(at('hotel-rate', 2012)).toMatchObject({
      mark: 'extended',
      note: 'Cushman & Wakefield; times 1.197, joined on 2010 and 2011'
    });
    expect(at('hotel-occupancy', 2012).note).toBe(
      'Cushman & Wakefield; plus 3.2, joined on 2010 and 2011'
    );
  });
  it('moves the first two years of shops to the level of 2009, where two sources meet', () => {
    expect(at('shop-vacancy', 2009)).toMatchObject({ value: 6.8, mark: 'recorded' });
    expect(at('shop-vacancy', 2008).value).toBeCloseTo(6.4, 9);
    expect(at('shop-vacancy', 2007)).toMatchObject({ mark: 'extended' });
    expect(at('shop-vacancy', 2007).value).toBeCloseTo(5.9, 9);
  });
  it('says of 2007 that the gap of CoStar is given to NAIBT', () => {
    expect(at('shop-vacancy', 2007).note).toBe(
      'NAIBT; plus 3.6, the gap of Terranomics and CoStar in 2009, given to NAIBT too'
    );
  });
  it('says where the source changes and no year is shared', () => {
    expect(at('shop-vacancy', 2013).note).toContain('source changes');
  });
});
