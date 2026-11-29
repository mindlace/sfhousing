// holdYears from the record (money-limited §sec-design-p3, §sec-design-state, §sec-tests; ruling
// closing-37): the largest year's take over the mean year's, to four places, never under 1.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, type FundingFile } from '../../enrichment/funding-schema';
import type { SourceDates } from '../../enrichment/funding-dates-schema';
import { FUNDING_DATES_PATH, fundingDatesOf } from '../../lib/fzp-cal/funding-dates';
import {
  AMI_BANDS,
  MOHCD_PROGRAM,
  baselineFunding,
  federalYearTakes,
  holdYearsOf,
  streamYearTakes,
  type AmiBand
} from '../../lib/fzp-cal/funding';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import type { RawRow } from '../../project-records/types';

const LIVE_PATH = resolve(__dirname, '../../enrichment/funding.json');
const MINI_PATH = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
const load = (p: string): FundingFile => parseFundingFile(JSON.parse(readFileSync(p, 'utf8')), p);
const live = (): FundingFile => load(LIVE_PATH);
const liveDates = (): Record<string, SourceDates> =>
  fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
const day = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const AS_OF = day('2026-11-27');

function mohcdRow(id: string, units: string, band: AmiBand): RawRow {
  const row: RawRow = {
    project_id: id,
    general_housing_program: MOHCD_PROGRAM,
    project_type: 'New Construction',
    total_project_units: units,
    mohcd_affordable_units: units,
    ami_undeclared: '0'
  };
  for (const b of AMI_BANDS) row[b] = b === band ? '1' : '0';
  return row;
}
const PER_BAND: RawRow[] = AMI_BANDS.map((b, i) => mohcdRow(`B${i}`, String(i + 1), b));

const stream = (f: FundingFile, id: string) => {
  const s = f.state.streams.find((x) => x.id === id);
  if (s === undefined) throw new Error(`no stream ${id}`);
  return s;
};
const compiled = (f: FundingFile, dates = liveDates(), cal = LIVE_CAL) =>
  baselineFunding(f, PER_BAND, AS_OF, cal, dates).baselineFunding;
const entry = (bf: ReturnType<typeof compiled>, id: string) => {
  const i = bf.pools.findIndex((p) => p.id === id);
  if (i < 0) throw new Error(`no pool ${id}`);
  return { pool: bf.pools[i], provenance: bf.provenance[i] };
};

describe('holdYearsOf', () => {
  it('is the largest take over the mean, half up to four places', () => {
    expect(holdYearsOf([820, 677, 976, 283, 571, 566, 1261, 681])).toBe(1.7289);
    expect(holdYearsOf([1, 2])).toBe(1.3333);
    expect(holdYearsOf([1, 1, 1, 5])).toBe(2.5);
  });

  it('a record whose years are all equal gives 1, and never under 1', () => {
    expect(holdYearsOf([5, 5, 5])).toBe(1);
    expect(holdYearsOf([7])).toBe(1);
    expect(holdYearsOf([0, 0])).toBe(1);
    expect(holdYearsOf([])).toBe(1);
  });
});

describe('holdYears from the record', () => {
  it('the federal rows of 2018 to 2025 give 1.7289', () => {
    const f = live();
    expect(federalYearTakes(f.awards)).toEqual([
      { year: 2018, take: 820 },
      { year: 2019, take: 677 },
      { year: 2020, take: 976 },
      { year: 2021, take: 283 },
      { year: 2022, take: 571 },
      { year: 2023, take: 566 },
      { year: 2024, take: 1261 },
      { year: 2025, take: 681 }
    ]);
    const { pool, provenance } = entry(compiled(f), 'federal-tax-credits');
    expect(pool.holdYears).toBe(1.7289);
    expect(provenance.label).toBe(
      'Federal: low-income housing tax credits: $323.0 million a year, at most 1.7 years held ' +
        '(no end)'
    );
    expect(provenance.method).toContain('1,261');
    expect(provenance.method).toContain('729.375');
    expect(provenance.method).toContain('1.7289');
    expect(provenance.method).toContain("The mechanism is the model's own, tier 4");
    expect(provenance.method).toContain('San Francisco has no pool of federal or state money.');
    expect(provenance.method).toContain(
      'A pool that fills at the mean year and holds at most the best one is the ' +
        "model's stand-in for statewide rounds, which it does not yet model."
    );
    expect(provenance.method).not.toContain('package');
    expect(provenance.tier).toBe(2);
  });

  it("state-ahsc's four rounds give 1.3309", () => {
    const f = live();
    expect(streamYearTakes(stream(f, 'state-ahsc')).map((t) => t.take)).toEqual([
      50_460_404, 83_000_000, 47_500_000, 68_500_000
    ]);
    const { pool, provenance } = entry(compiled(f), 'state-ahsc');
    expect(pool.holdYears).toBe(1.3309);
    expect(provenance.label).toBe(
      `${stream(f, 'state-ahsc').label}: $66.0 million a year, at most 1.3 years held (no end)`
    );
    expect(provenance.method).toContain('$83,000,000');
    expect(provenance.method).toContain('$62,365,101');
    expect(provenance.method).toContain('1.3309');
    expect(provenance.method).toContain("The mechanism is the model's own, tier 4");
  });

  it("state-tax-credits' eight yearly rows give 3.0257", () => {
    const f = live();
    expect(streamYearTakes(stream(f, 'state-tax-credits')).map((t) => t.year)).toEqual([
      2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025
    ]);
    const { pool, provenance } = entry(compiled(f), 'state-tax-credits');
    expect(pool.holdYears).toBe(3.0257);
    expect(provenance.label).toContain('at most 3.0 years held');
    expect(provenance.method).toContain('$25,393,178');
    expect(provenance.method).toContain('$8,392,421');
  });

  it('the Proposition 1 and General Fund streams read the MHP and Super NOFA rows by year', () => {
    const f = live();
    const takes = streamYearTakes(stream(f, 'state-prop-1-2026'));
    expect(takes).toEqual([
      { year: 2019, take: 43_236_497 },
      { year: 2020, take: 21_013_262 },
      { year: 2021, take: 20_000_000 },
      { year: 2022, take: 42_276_922 },
      { year: 2023, take: 0 },
      { year: 2024, take: 37_930_397 },
      { year: 2025, take: 33_514_730 },
      { year: 2026, take: 0 }
    ]);
    expect(streamYearTakes(stream(f, 'state-mhp-general-fund-2026'))).toEqual(takes);
    const bf = compiled(f);
    for (const id of ['state-prop-1-2026', 'state-mhp-general-fund-2026']) {
      const { pool, provenance } = entry(bf, id);
      expect(pool.holdYears).toBe(1.7472);
      expect(provenance.label).toContain('at most 1.7 years held');
      expect(provenance.method).toContain('$43,236,497');
      expect(provenance.method).toContain('$24,746,476');
    }
  });

  it('a row changed changes the ratio', () => {
    const f = live();
    f.awards.rows.find((r) => r.year === 2024 && r.newConstruction)!.homes += 100;
    stream(f, 'state-tax-credits').awards.find((r) => r.year === 2025)!.dollars = 30_000_000;
    const bf = compiled(f);
    expect(entry(bf, 'federal-tax-credits').pool.holdYears).toBe(
      holdYearsOf([820, 677, 976, 283, 571, 566, 1361, 681])
    );
    expect(entry(bf, 'federal-tax-credits').pool.holdYears).not.toBe(1.7289);
    expect(entry(bf, 'state-tax-credits').pool.holdYears).not.toBe(3.0257);
  });

  it('a pool whose record years are all equal holds 1 and keeps "lapsing yearly"', () => {
    const f = live();
    for (const r of stream(f, 'state-tax-credits').awards) r.dollars = 1_000_000;
    const { pool, provenance } = entry(compiled(f), 'state-tax-credits');
    expect(pool.holdYears).toBe(1);
    expect(provenance.label).toContain('lapsing yearly');
    expect(provenance.label).not.toContain('years held');
  });

  it('a pool that does not lapse has no holdYears', () => {
    const bf = compiled(live());
    for (const p of bf.pools) {
      if (p.lapse === undefined) expect(p.holdYears).toBeUndefined();
      else expect(p.holdYears).toBeGreaterThanOrEqual(1);
    }
  });

  it('the mini build compiles a holdYears for each lapsing pool', () => {
    const bf = compiled(load(MINI_PATH), {}, FIXTURE_CAL);
    expect(entry(bf, 'federal-tax-credits').pool.holdYears).toBe(1.2);
    expect(entry(bf, 'state-ahsc').pool.holdYears).toBe(1.3333);
    expect(entry(bf, 'state-prop-1-2026').pool.holdYears).toBe(1);
  });
});
