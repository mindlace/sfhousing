import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildError } from '../../lib/build-error';
import {
  dayExistsEveryYear,
  parseFundingDatesFile,
  type FundingDatesFile,
  type SourceCite
} from '../../enrichment/funding-dates-schema';
import { parseFundingFile } from '../../enrichment/funding-schema';
import { FUNDING_DATES_PATH, boundsOf, fundingDatesOf } from '../../lib/fzp-cal/funding-dates';

const cite = () => ({
  label: 'A law',
  url: 'https://example.org/law',
  page: 'p. 1',
  retrieved: '2026-01-15'
});

function good(): FundingDatesFile {
  return {
    sources: {
      a: {
        arrives: { month: 7, day: 1, cite: cite() },
        opening: { dollars: 1000, method: 'Bond summary', tier: 1, cite: cite() },
        ends: { basis: 'date', cite: cite() }
      },
      b: {
        arrives: { month: 10, day: 1, cite: cite() },
        opening: null,
        ends: { basis: 'none', cite: cite() }
      }
    }
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mutate = (f: any) => unknown;

describe('parseFundingDatesFile', () => {
  it('accepts a good file unchanged', () => {
    expect(parseFundingDatesFile(good(), 'fd.json')).toEqual(good());
  });

  it.each<[string, Mutate, string]>([
    ['a month of 13', (f) => (f.sources.a.arrives.month = 13), '$.sources.a.arrives.month'],
    ['a month of 0', (f) => (f.sources.a.arrives.month = 0), '$.sources.a.arrives.month'],
    [
      '31 April',
      (f) => Object.assign(f.sources.a.arrives, { month: 4, day: 31 }),
      '$.sources.a.arrives'
    ],
    [
      '29 February',
      (f) => Object.assign(f.sources.a.arrives, { month: 2, day: 29 }),
      '$.sources.a.arrives'
    ],
    [
      'a negative opening',
      (f) => (f.sources.a.opening.dollars = -1),
      '$.sources.a.opening.dollars'
    ],
    ['an opening of 0', (f) => (f.sources.a.opening.dollars = 0), '$.sources.a.opening.dollars'],
    [
      'an opening without a cite',
      (f) => delete f.sources.a.opening.cite,
      '$.sources.a.opening.cite'
    ],
    ['an opening tier of 3', (f) => (f.sources.a.opening.tier = 3), '$.sources.a.opening.tier'],
    ['a basis of later', (f) => (f.sources.a.ends.basis = 'later'), '$.sources.a.ends.basis'],
    [
      'an http url',
      (f) => (f.sources.a.ends.cite.url = 'http://x.org'),
      '$.sources.a.ends.cite.url'
    ],
    [
      'a retrieved of 2026-02-30',
      (f) => (f.sources.a.arrives.cite.retrieved = '2026-02-30'),
      '$.sources.a.arrives.cite.retrieved'
    ],
    ['an extra key', (f) => (f.sources.a.extra = 1), '$.sources.a']
  ])('%s fails', (_name, mutate, path) => {
    const f = good();
    mutate(f);
    expect(() => parseFundingDatesFile(f, 'fd.json')).toThrow(BuildError);
    expect(() => parseFundingDatesFile(f, 'fd.json')).toThrow(`fd.json: ${path}`);
  });
});

describe('fundingDatesOf', () => {
  it('gives no entry for no file', () => {
    expect(fundingDatesOf(undefined)).toEqual({});
  });

  it('gives the sources of a good file', () => {
    expect(fundingDatesOf(good())).toEqual(good().sources);
  });

  it('names the file path for a bad file', () => {
    const f = good();
    f.sources.a.arrives.month = 13;
    expect(() => fundingDatesOf(f)).toThrow('pipeline/enrichment/funding-dates.json');
  });
});

describe('dayExistsEveryYear', () => {
  it('holds for days every year has', () => {
    expect(dayExistsEveryYear(2, 28)).toBe(true);
    expect(dayExistsEveryYear(4, 30)).toBe(true);
  });

  it('fails for days some years lack', () => {
    expect(dayExistsEveryYear(2, 29)).toBe(false);
    expect(dayExistsEveryYear(4, 31)).toBe(false);
  });
});

const LIVE_FUNDING = 'pipeline/enrichment/funding.json';
const liveBounds = () =>
  boundsOf(parseFundingFile(JSON.parse(readFileSync(LIVE_FUNDING, 'utf8')), LIVE_FUNDING));
const liveDates = () =>
  parseFundingDatesFile(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')), FUNDING_DATES_PATH)
    .sources;
const CITY = [
  'city-debt',
  'city-ocoh',
  'city-general-fund',
  'city-housing-stability-fund',
  'city-impact-fees',
  'city-housing-trust-fund',
  'city-redevelopment'
];

describe('the live funding-dates file', () => {
  it('has an entry for every source of the live funding data and no other', () => {
    expect(Object.keys(liveDates()).sort()).toEqual(Object.keys(liveBounds()).sort());
  });

  it('opens only City debt, from the bond summary', () => {
    const dates = liveDates();
    for (const [id, e] of Object.entries(dates)) {
      if (id !== 'city-debt') expect(e.opening, id).toBeNull();
    }
    const opening = dates['city-debt'].opening;
    if (opening) expect(opening.cite.url).toBe(liveBounds()['city-debt'].cite.url);
    else expect(opening).toBeNull();
  });

  it('arrives on the first day of the fiscal year', () => {
    const dates = liveDates();
    for (const id of [
      ...CITY,
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits'
    ]) {
      expect({ id, month: dates[id].arrives.month, day: dates[id].arrives.day }).toEqual({
        id,
        month: 7,
        day: 1
      });
    }
    const federal = dates['federal-tax-credits'].arrives;
    expect({ month: federal.month, day: federal.day }).toEqual({ month: 1, day: 1 });
  });

  it('keeps balance bounds as totals', () => {
    const dates = liveDates();
    const bounds = liveBounds();
    for (const id of ['city-impact-fees', 'city-housing-stability-fund']) {
      expect(dates[id].ends.basis).toBe('total');
      expect(dates[id].ends.cite).toEqual(bounds[id].cite);
    }
  });

  it('cites a page on every cite', () => {
    const cites: SourceCite[] = Object.values(liveDates()).flatMap((e) => [
      e.arrives.cite,
      e.ends.cite,
      ...(e.opening ? [e.opening.cite] : [])
    ]);
    expect(cites.length).toBeGreaterThan(0);
    for (const c of cites) expect(c.page.trim()).not.toBe('');
  });
});
