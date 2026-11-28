import { describe, expect, it } from 'vitest';
import { BuildError } from '../../lib/build-error';
import {
  dayExistsEveryYear,
  parseFundingDatesFile,
  type FundingDatesFile
} from '../../enrichment/funding-dates-schema';
import { fundingDatesOf } from '../../lib/fzp-cal/funding-dates';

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
