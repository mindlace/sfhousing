import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseOutlooksFile } from '../../enrichment/outlooks-schema';
import { CalibrationError } from '../../lib/fzp-cal/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const good = () =>
  JSON.parse(
    readFileSync(new URL('../../enrichment/outlooks.json', import.meta.url), 'utf8')
  ) as Loose;

const chartYears = () => Object.fromEntries(Array.from({ length: 19 }, (_, i) => [2025 + i, 100]));
const chartValue = () => ({
  kind: 'chart',
  years: chartYears(),
  lastYear: 2043,
  method: 'read from the chart',
  cite: { source: 'controller', locator: 'slide 16' }
});

const edits: [string, (f: Loose) => void][] = [
  ['a line of 121 characters', (f) => (f.outlooks[1].line = 'x'.repeat(121))],
  ['id custom', (f) => (f.outlooks[1].id = 'custom')],
  ['a duplicate id', (f) => (f.outlooks[3].id = 'controller-low')],
  ['no today-holds', (f) => (f.outlooks = f.outlooks.slice(1))],
  ['part what labour', (f) => (f.outlooks[3].parts[0].what = 'labour')],
  ['rise 0', (f) => (f.outlooks[3].parts[0].rise = 0)],
  ['rise below 0', (f) => (f.outlooks[3].parts[0].rise = -0.1)],
  ['cite source not in sources', (f) => (f.outlooks[1].value.cite.source = 'nowhere')],
  [
    'chart missing a year',
    (f) => {
      const v: Loose = chartValue();
      delete v.years['2031'];
      f.outlooks[1].value = v;
    }
  ],
  [
    'chart with a 2044 key and lastYear 2043',
    (f) => {
      const v: Loose = chartValue();
      v.years['2044'] = 101;
      f.outlooks[1].value = v;
    }
  ],
  [
    'chart lastYear 2029',
    (f) => {
      const v: Loose = chartValue();
      v.lastYear = 2029;
      f.outlooks[1].value = v;
    }
  ],
  [
    'chart lastYear 2046',
    (f) => {
      const v: Loose = chartValue();
      v.lastYear = 2046;
      f.outlooks[1].value = v;
    }
  ],
  [
    'chart without lastYear',
    (f) => {
      const v: Loose = chartValue();
      delete v.lastYear;
      f.outlooks[1].value = v;
    }
  ],
  ['no pastChartLabel', (f) => delete f.pastChartLabel],
  [
    'chart value with two decimals',
    (f) => {
      const v: Loose = chartValue();
      v.years['2030'] = 101.25;
      f.outlooks[1].value = v;
    }
  ],
  ['as naming an absent outlook', (f) => (f.outlooks[3].value.outlook = 'missing')],
  ['as naming itself', (f) => (f.outlooks[3].value.outlook = 'tariffs-end')],
  ['unknown top-level key', (f) => (f.extra = 1)],
  ['unknown outlook key', (f) => (f.outlooks[0].extra = 1)],
  ['unknown cite key', (f) => (f.outlooks[1].value.cite.extra = 1)],
  ['unknown source key', (f) => (f.sources.cushman.extra = 1)],
  ['unknown part key', (f) => (f.outlooks[3].parts[0].extra = 1)]
];

describe('outlooks schema', () => {
  it('parses the committed file', () => {
    const f = parseOutlooksFile(good());
    expect(f.outlooks.map((o) => o.id)).toEqual([
      'today-holds',
      'controller-low',
      'controller-high',
      'tariffs-end'
    ]);
  });

  it('accepts a chart value with years 2025 to 2043 and lastYear 2043, one decimal', () => {
    const f = good();
    const v: Loose = chartValue();
    v.years['2030'] = 124.8;
    f.outlooks[1].value = v;
    const parsed = parseOutlooksFile(f).outlooks[1].value;
    expect(parsed?.kind).toBe('chart');
    expect(parsed?.kind === 'chart' && parsed.lastYear).toBe(2043);
  });

  it.each(edits)('rejects %s', (_name, edit) => {
    const f = good();
    edit(f);
    expect(() => parseOutlooksFile(f)).toThrow(CalibrationError);
  });
});
