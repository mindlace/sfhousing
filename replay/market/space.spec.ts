import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { jobsBySpace } from './space';

/** A row of a county's year: owner, industry, disclosure, jobs. */
type Row = [string, string, string, string];

const COLUMNS = ['own_code', 'industry_code', 'disclosure_code', 'annual_avg_emplvl'];

function zipOf(rows: Row[], head = COLUMNS): Buffer {
  const csv = [head, ...rows].map((row) => row.map((field) => `"${field}"`).join(',')).join('\r\n');
  const name = '1995.annual 06075 San Francisco County, California.csv';
  return Buffer.from(zipSync({ [`1995.annual.by_area/${name}`]: strToU8(csv) }));
}

const privateJobs = (code: string, jobs = '10'): Row => ['5', code, '', jobs];

const codes = '51 52 53 54 55 56 44-45 722 812 721 1013 621 622 623 61 71 813'.split(' ');

const whole: Row[] = [
  ['0', '10', '', '210'],
  ['1', '10', '', '5'],
  ['2', '10', '', '5'],
  ['3', '10', '', '5'],
  ...codes.map((code) => privateJobs(code)),
  privateJobs('1021', '30')
];

describe('jobsBySpace', () => {
  it('adds up to the total', () => {
    expect(jobsBySpace(zipOf(whole), '06075')).toEqual({
      office: 60,
      retail: 30,
      hotel: 10,
      industrial: 30,
      medical: 30,
      institutional: 30,
      government: 15,
      unplaced: 5
    });
  });

  it('has no value for a group with an industry the file leaves out', () => {
    const without = whole.filter(([own, code]) => !(own === '5' && code === '622'));
    expect(jobsBySpace(zipOf(without), '06075')).toMatchObject({
      medical: null,
      unplaced: null,
      office: 60
    });
  });

  it('reads a hidden industry as unknown, not as the 0 beside it', () => {
    const hidden = whole.map((r): Row => (r[1] === '721' ? ['5', '721', 'N', '0'] : r));
    expect(jobsBySpace(zipOf(hidden), '06075')).toMatchObject({ hotel: null, retail: 30 });
  });

  it('stops when the groups hold more than the total', () => {
    const less = whole.map((r): Row => (r[0] === '0' ? ['0', '10', '', '200'] : r));
    expect(() => jobsBySpace(zipOf(less), '06075')).toThrow('more jobs than the total');
  });

  it('stops when the county has no file or no total', () => {
    expect(() => jobsBySpace(zipOf(whole), '06001')).toThrow('06001');
    expect(() => jobsBySpace(zipOf(whole.filter((r) => r[0] !== '0')), '06075')).toThrow('06075');
  });

  it('stops on a disclosed row with no number of jobs', () => {
    const empty = whole.map((r): Row => (r[1] === '721' ? ['5', '721', '', ''] : r));
    expect(() => jobsBySpace(zipOf(empty), '06075')).toThrow('721');
  });

  it.each(COLUMNS)('stops when the file has no column %s, naming it', (column) => {
    const head = COLUMNS.map((name) => (name === column ? 'renamed' : name));
    expect(() => jobsBySpace(zipOf(whole, head), '06075')).toThrow(`no column ${column}`);
  });
});
