import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Bound } from '../../enrichment/funding-schema';
import { parseFundingFile } from '../../enrichment/funding-schema';
import type { SourceDates } from '../../enrichment/funding-dates-schema';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import {
  DISAGREEMENT_FAILS,
  basisOf,
  boundsOf,
  disagreementSentence,
  fundingDatesFindings,
  fundingDatesLines,
  fundingDatesProblems,
  fundingDatesProblemsOf,
  fundingDatesReport,
  missingSentence,
  type FundingDatesView
} from '../../lib/fzp-cal/funding-dates';
import { dayOf } from '../../../src/lib/sim/world/dates';
import type { Pool } from '../../../src/lib/timelapse/types';

const day = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return dayOf(y, m, d);
};
const CITE = {
  label: 'Source',
  url: 'https://example.org/x',
  page: 'p. 3',
  retrieved: '2026-11-01'
};
const BCITE = { ...CITE };
const entry = (basis: SourceDates['ends']['basis'], opening = false): SourceDates => ({
  arrives: { month: 7, day: 1, cite: CITE },
  opening: opening ? { dollars: 1234567, method: 'bond summary', tier: 1, cite: CITE } : null,
  ends: { basis, cite: CITE }
});
const remaining: Bound = {
  kind: 'remaining',
  dollars: 100,
  method: 'm',
  tier: 1,
  cite: BCITE
};
const none: Bound = { kind: 'none', reason: 'r', tier: 1, cite: BCITE };
const pool = (id: string, inflows: Pool['inflows']): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows,
  debt: null,
  leverage: 1
});
const view = (over: Partial<FundingDatesView> = {}): FundingDatesView => ({
  asOf: day('2026-11-27'),
  entries: { a: entry('total'), b: entry('none') },
  bounds: { a: remaining, b: none },
  pools: [],
  ...over
});

describe('funding dates findings', () => {
  it('names a source with no entry', () => {
    const v = view({ entries: { a: entry('total') } });
    expect(fundingDatesFindings(v.entries, v.bounds).missing).toEqual(['b']);
    expect(fundingDatesProblemsOf(v)).toEqual([missingSentence('b')]);
    expect(missingSentence('b')).toBe('funding-dates.json has no entry for source b');
  });
  it('finds an entry saying none for a total', () => {
    const v = view({ entries: { a: entry('none'), b: entry('none') } });
    expect(fundingDatesFindings(v.entries, v.bounds).disagree).toEqual([
      { id: 'a', basis: 'none', kind: 'remaining' }
    ]);
  });
  it('gives a disagreement as a warning line while the sentence is not in force', () => {
    const v = view({ entries: { a: entry('none'), b: entry('none') } });
    const d = { id: 'a', basis: 'none' as const, kind: 'remaining' as const };
    expect(disagreementSentence(d)).toBe(
      'funding-dates.json says a ends by none, but funding.json gives it a bound of kind remaining'
    );
    expect(fundingDatesLines(v)).toContain(`- warning: ${disagreementSentence(d)}.`);
    expect(fundingDatesProblemsOf(v)).toEqual(DISAGREEMENT_FAILS ? [disagreementSentence(d)] : []);
  });
  it('maps each bound kind to its basis', () => {
    expect(basisOf('ends')).toBe('date');
    expect(basisOf('remaining')).toBe('total');
    expect(basisOf('none')).toBe('none');
    const v = view();
    expect(fundingDatesFindings(v.entries, v.bounds).disagree).toEqual([]);
  });
  it('gives no problem without a file', () => {
    expect(fundingDatesProblemsOf(view({ entries: {} }))).toEqual([]);
  });
});

describe('funding dates report', () => {
  it('reports arrivals, openings, ends and two years of inflows', () => {
    const v = view({
      entries: { a: entry('total', true), b: entry('none') },
      pools: [
        pool('a', [
          { kind: 'once', day: day('2026-11-27'), dollars: 5 },
          { kind: 'once', day: day('2027-07-01'), dollars: 7 }
        ]),
        pool('b', [])
      ]
    });
    const lines = fundingDatesLines(v);
    expect(lines).toContain('- a inflows: 2026-11 $5; 2027-07 $7');
    expect(lines).toContain('- b inflows: none in two years');
    expect(lines).toContain(
      '- a: arrives 07-01 (Source, p. 3); opening $1,234,567 tier 1; ends by total (Source, p. 3).'
    );
    expect(lines).toContain(
      '- b: arrives 07-01 (Source, p. 3); opening none; ends by none (Source, p. 3).'
    );
  });
  it('reads a source with no entry', () => {
    const lines = fundingDatesLines(view({ entries: { a: entry('total') } }));
    expect(lines).toContain('- b: no entry (arrives on the dataset date, no opening).');
  });
  it('says the City debt record was not found', () => {
    const line =
      '- city-debt opening: the bond summary gives no issued and unspent amount; record not found.';
    const b = { 'city-debt': none };
    expect(
      fundingDatesLines(view({ entries: { 'city-debt': entry('none') }, bounds: b }))
    ).toContain(line);
    expect(
      fundingDatesLines(view({ entries: { 'city-debt': entry('none', true) }, bounds: b }))
    ).not.toContain(line);
  });
});

describe('funding dates bounds and hooks', () => {
  it('boundsOf lists City, state, federal', () => {
    const p = 'pipeline/enrichment/funding.json';
    const file = parseFundingFile(JSON.parse(readFileSync(p, 'utf8')), p);
    expect(Object.keys(boundsOf(file))).toEqual([
      ...file.city.sources.map((s) => s.id),
      file.state.id,
      file.federal.id
    ]);
  });
  it('the hooks read the calibration output', () => {
    const out = {
      profile: 'live',
      fundingDates: { a: entry('total') },
      fundingBounds: { a: remaining, b: none },
      calibration: { asOf: day('2026-11-27') }
    } as unknown as CalOutput;
    expect(fundingDatesProblems(out)).toEqual([missingSentence('b')]);
    expect(fundingDatesReport(out)).toContain(
      '- a: arrives 07-01 (Source, p. 3); opening none; ends by total (Source, p. 3).'
    );
  });
});
