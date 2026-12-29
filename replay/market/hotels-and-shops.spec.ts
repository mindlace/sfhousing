import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOTELS_PATH, readHotelsAndShops, shortPoints } from './hotels-and-shops';

const rows = readHotelsAndShops(process.cwd());
const points = shortPoints(rows);
const at = (series: string, year: number) =>
  points.find((p) => p.series === series && p.period === String(year))!;

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true })));

/** A repository whose hand file holds these rows. */
function repoWith(held: object[]): string {
  const root = mkdtempSync(join(tmpdir(), 'hotels-'));
  folders.push(root);
  mkdirSync(dirname(join(root, HOTELS_PATH)), { recursive: true });
  writeFileSync(join(root, HOTELS_PATH), JSON.stringify(held));
  return root;
}

describe('hotels and shops', () => {
  it.each([
    ['hotel-occupancy', 2007],
    ['hotel-occupancy', 2018],
    ['hotel-rate', 2007],
    ['hotel-rate', 2018],
    ['shop-vacancy', 2007],
    ['shop-vacancy', 2018]
  ])('stops at a missing %s of %i, an end of the years', (measure, year) => {
    const without = rows.filter((r) => !(r.measure === measure && r.year === year));
    expect(() => shortPoints(without)).toThrow(`${measure}: no ${year}`);
  });
  it.each(['series', 'measure'])('stops at an unknown %s, naming the row', (key) => {
    const root = repoWith([rows[0], { ...rows[1], [key]: 'misspelled' }]);
    expect(() => readHotelsAndShops(root)).toThrow(
      `row 2 (${rows[1].year}): unknown ${key} 'misspelled'`
    );
  });
  it('names the Controller for the hotels of 2016 to 2018', () => {
    const later = rows.filter((r) => r.measure !== 'shop-vacancy' && r.year >= 2016);
    expect(later.map((r) => r.series)).toEqual(
      Array(6).fill('San Francisco Office of the Controller')
    );
  });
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
      note:
        'Cushman & Wakefield, of San Francisco and San Mateo together by its level; ' +
        'times 1.197, joined on 2010 and 2011'
    });
    expect(at('hotel-occupancy', 2012).note).toBe(
      'Cushman & Wakefield, of San Francisco and San Mateo together by its level; ' +
        'plus 3.2, joined on 2010 and 2011'
    );
  });
  it('moves the first two years of shops to the level of 2009, where two sources meet', () => {
    expect(at('shop-vacancy', 2009)).toMatchObject({ value: 6.8, mark: 'recorded' });
    expect(at('shop-vacancy', 2008).value).toBeCloseTo(6.4, 9);
    expect(at('shop-vacancy', 2007)).toMatchObject({ mark: 'extended' });
    expect(at('shop-vacancy', 2007).value).toBeCloseTo(5.9, 9);
  });
  it("says of 2007 that it is CoStar's figure and takes CoStar's gap", () => {
    expect(at('shop-vacancy', 2007).note).toBe(
      'CoStar; plus 3.6, the gap of Terranomics and CoStar in 2009'
    );
    const held = rows.find((r) => r.measure === 'shop-vacancy' && r.year === 2007)!;
    expect(held.note).toContain('p. 4 of the 2007 report names no source');
  });
  it('says where the source changes and no year is shared', () => {
    expect(at('shop-vacancy', 2013).note).toContain('source changes');
  });
});
