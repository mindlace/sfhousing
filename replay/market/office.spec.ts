import { describe, expect, it } from 'vitest';
import { checkScorecard, officePoints, readOffice, type OfficeReading } from './office';

const rows = readOffice(process.cwd());
const points = officePoints(rows);
const at = (series: string, year: number) =>
  points.find((p) => p.series === series && p.period === String(year))!;

describe('office vacancy and rent', () => {
  it('was read twice, and the readings agree', () => {
    const allowed = (r: OfficeReading) =>
      r.reading === 'printed' ? 0 : r.measure === 'vacancy' ? 0.5 : 1.5;
    expect(rows.filter((r) => Math.abs(r.value - r.second) > allowed(r))).toEqual([]);
  });
  it('has every year from 1990 to 2025 once in each series, and fills none', () => {
    const years = Array.from({ length: 36 }, (_, i) => String(1990 + i));
    for (const series of ['office-vacancy', 'office-rent']) {
      const held = points.filter((p) => p.series === series);
      expect(held.map((p) => p.period)).toEqual(years);
      expect(held.filter((p) => p.mark === 'filled')).toEqual([]);
    }
  });
  it('leaves the newest series as printed', () => {
    expect(at('office-vacancy', 2024)).toMatchObject({ value: 34.2, mark: 'recorded' });
    expect(at('office-rent', 2015)).toMatchObject({ value: 68.14, mark: 'recorded' });
  });
  it('shifts older vacancy by the mean gap of the shared years', () => {
    expect(at('office-vacancy', 2008).value).toBeCloseTo(14.15, 2);
    expect(at('office-vacancy', 2005).value).toBeCloseTo(15.55, 2);
    expect(at('office-vacancy', 1990).value).toBeCloseTo(13.25, 2);
    expect(at('office-vacancy', 2005).mark).toBe('extended');
  });
  it('scales older rent by the shared years, a factor a join', () => {
    expect(at('office-rent', 2011).value).toBeCloseTo(41.5, 2);
    expect(at('office-rent', 2010).value).toBeCloseTo(35.77, 2);
    expect(at('office-rent', 2005).value).toBeCloseTo(34.54, 2);
    expect(at('office-rent', 1990).value).toBeCloseTo(23.72, 2);
  });
  it('joins rent through the Downtown rents, which vacancy does not have', () => {
    expect(at('office-rent', 2011).note).toBe(
      'cushman-wakefield-downtown; times 0.977, joined on 2012 and 2013'
    );
    expect(at('office-rent', 2012)).toMatchObject({ value: 50.27, mark: 'recorded' });
    expect(at('office-vacancy', 2011)).toMatchObject({ value: 12.05, mark: 'extended' });
  });
  it('says of a moved value which series it is, by how much it moved and on which years', () => {
    expect(at('office-rent', 2005).note).toBe(
      'grubb-ellis, read off a chart; times 0.999, joined on 2002, 2011, 2012 and 2013'
    );
  });
  it('says of a chart in the newest series that it is one', () => {
    expect(at('office-rent', 2014).note).toBe('cushman-wakefield, read off a chart');
  });
  it('stops at a missing year, naming it', () => {
    expect(() => officePoints(rows.filter((r) => r.year !== 2009))).toThrow(
      'office-vacancy: no 2009'
    );
  });
  it('stops at two values of one year in one series', () => {
    expect(() => officePoints([...rows, rows[0]])).toThrow(String(rows[0].year));
  });
  it('stops where the City disagrees by over 5 points', () => {
    const row = { calendar_month: '2024-12-31T00:00:00.000', actual: '0.2' };
    expect(() => checkScorecard(points, [row])).toThrow('2024');
    expect(() => checkScorecard(points, [{ ...row, actual: '0.343' }])).not.toThrow();
  });
  it('compares only the year-end rows of the City', () => {
    const june = { calendar_month: '2024-06-30T00:00:00.000', actual: '0.2' };
    expect(() => checkScorecard(points, [june])).not.toThrow();
  });
});
