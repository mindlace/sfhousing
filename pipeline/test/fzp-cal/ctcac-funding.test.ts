// F1 data: the federal level, the CTCAC award rows and the lapsing federal pool in funding.json.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, type FundingFile } from '../../enrichment/funding-schema';
import { baselineFunding, fundingReportExtra } from '../../lib/fzp-cal/funding';
import {
  FIXTURE_RECORD,
  awardRowsOf,
  fundingRecord,
  recordTotalsOf
} from '../../lib/fzp-cal/ctcac';
import type { CalInput } from '../../lib/fzp-cal/calibrate';
import { LIVE_CAL } from '../../lib/fzp-cal/config';
import { CTCAC_AWARDS_CSV, parseCtcacCsv, readCtcacHeader } from '../../sources/ctcac';
import { AMI_BANDS, MOHCD_PROGRAM } from '../../lib/fzp-cal/funding';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import type { FundingRecord } from '../../../src/lib/timelapse/types';
import type { RawRow } from '../../project-records/types';

const LIVE = resolve(__dirname, '../../enrichment/funding.json');
const FIXTURE = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
const raw = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const load = (p: string): FundingFile => parseFundingFile(raw(p), p);
const AS_OF = Date.parse('2026-11-10T00:00:00Z') / 86_400_000;
const PER_BAND: RawRow[] = AMI_BANDS.map((b, i) => ({
  ...MOHCD_RAW[0],
  project_id: `B${i}`,
  total_project_units: String(i + 1),
  mohcd_affordable_units: String(i + 1),
  [b]: '1'
}));

const recordOf2023Only: FundingRecord = {
  federalHomesPerYear: 729,
  federalHomesThreeYearRange: [500, 900],
  waitingHomes: [{ homes: 3883, projects: 26, asOf: '2023-09-30' }],
  provenance: [
    {
      tier: 0,
      label: 'Federal tax-credit homes per year, San Francisco, 2018 to 2025',
      sources: [{ label: 'CTCAC', url: 'https://example.invalid/' }],
      method: 'the sum of Low Income Units (5835) over 8 years, rounded half up',
      n: 46
    },
    {
      tier: 0,
      label: 'Affordable homes waiting for funds, 2023-09-30',
      sources: [{ label: 'DataSF', url: 'https://example.invalid/' }],
      method: 'a method',
      n: 26
    }
  ]
};

const outWith = (record: FundingRecord | undefined, profile = 'live'): CalOutput =>
  ({
    profile,
    calibration: {
      baselineFunding: {
        pools: [
          {
            id: 'federal-tax-credits',
            label: 'Federal tax credits',
            lapse: 'yearly',
            holdYears: 1.7289
          },
          { id: 'state-x', label: 'State X', lapse: 'yearly' }
        ],
        check: { impliedHomesPerYear: 729, observedHomesPerYear: 729, record }
      }
    }
  }) as unknown as CalOutput;

describe('the federal level, the award rows and the lapse', () => {
  it("funding.json's award rows are the transcription's", () => {
    const text = readFileSync(CTCAC_AWARDS_CSV, 'utf8');
    expect(load(LIVE).awards).toEqual(awardRowsOf(parseCtcacCsv(text), readCtcacHeader(text)!));
  });
  it('the live federal level is the mean: 729 homes times 443,108', () => {
    const f = load(LIVE);
    expect(f.federal.dollarsPerYear).toBe(323_025_732);
    expect(f.federal.lapse).toBe('yearly');
  });
  it('the fixture federal level is its mean: 25 homes times 443,108', () => {
    const f = load(FIXTURE);
    expect(f.federal.dollarsPerYear).toBe(11_077_700);
    expect(f.federal.lapse).toBe('yearly');
  });
  it('the schema checks the level against the mean, not the best year', () => {
    const f = raw(LIVE);
    f.federal.dollarsPerYear = 1261 * 443_108; // the best year
    expect(() => parseFundingFile(f, 'funding.json')).toThrow(
      '$.federal.dollarsPerYear: federal.dollarsPerYear must be the mean new-construction homes ' +
        'awarded a year, rounded half up, times perHome.federal'
    );
  });
  it('the live state group: perHome.state kept, streams at tier 2, lapsing yearly', () => {
    const f = load(LIVE);
    expect(f.perHome.state).toBe(118_390);
    expect(f.state.streams[0].dollarsPerYear).toBe(65_964_133);
    for (const s of f.state.streams) expect(s.tier).toBe(2);
    expect(f.state.lapse).toBe('yearly');
    expect(f.state.method).toContain('more than $1.2 billion');
  });
  it('the fixture state group: state-ahsc 3,000,000 a year, lapsing yearly', () => {
    const f = load(FIXTURE);
    expect(f.state.streams[0].dollarsPerYear).toBe(3_000_000);
    expect(f.state.lapse).toBe('yearly');
  });
  it('the schema refuses a state stream level that differs', () => {
    const f = raw(LIVE);
    f.state.streams[0].dollarsPerYear = 150_000_000;
    expect(() => parseFundingFile(f, 'funding.json')).toThrow(
      "$.state.streams[0].dollarsPerYear: a yearly stream's dollarsPerYear is its money " +
        'recomputed from its rows: 65964133'
    );
  });
  it('a lapse on a City source is refused', () => {
    const f = raw(LIVE);
    f.city.sources[0].lapse = 'yearly';
    expect(() => parseFundingFile(f, 'funding.json')).toThrow(/\$\.city\.sources\[0\]/);
  });
  it('the baseline state and federal pools lapse yearly, and only they', () => {
    const bf = baselineFunding(load(LIVE), PER_BAND, AS_OF, LIVE_CAL).baselineFunding;
    expect(bf.pools.filter((p) => p.lapse === 'yearly').map((p) => p.id)).toEqual([
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits',
      'federal-tax-credits'
    ]);
  });
  it('a funding file without lapse gives pools with no lapse key', () => {
    const f = load(LIVE);
    delete f.federal.lapse;
    delete (f.state as { lapse?: 'yearly' }).lapse;
    const bf = baselineFunding(f, PER_BAND, AS_OF, LIVE_CAL).baselineFunding;
    for (const p of bf.pools) expect('lapse' in p).toBe(false);
  });
  it('fundingReportExtra prints the record, both waiting stocks or the left-out line, and the lapse', () => {
    const lines = fundingReportExtra(outWith(recordOf2023Only)).join('\n');
    expect(lines).toContain('46 awards, 5,835 low-income homes, 729 a year');
    expect(lines).toContain('3,883 homes in 26 developments on 2023-09-30');
    expect(lines).toMatch(/December 2025 count: left out/);
    expect(lines).toContain(
      'Federal tax credits lapses: at a yearly arrival it keeps unspent money up to 0.7289 ' +
        'times that arrival (holdYears 1.7289); the rest is lost.'
    );
    expect(lines).toContain(
      'State X lapses: at a yearly arrival its unspent money is lost (holdYears 1).'
    );
    expect(lines).not.toContain('at a yearly arrival is lost');
    expect(fundingReportExtra(outWith(undefined))).toEqual([
      'Funding record: absent (no transcription).'
    ]);
  });
  it('fundingReportExtra prints the December 2025 count when the record has it', () => {
    const rec: FundingRecord = {
      ...recordOf2023Only,
      waitingHomes: [
        ...recordOf2023Only.waitingHomes,
        { homes: 12600, projects: 59, asOf: '2025-12-01' }
      ]
    };
    const lines = fundingReportExtra(outWith(rec)).join('\n');
    expect(lines).toContain('12,600 homes in 59 developments on 2025-12-01');
    expect(lines).not.toMatch(/left out/);
  });
  it('prints the live record built by fundingRecord with its figures and no placeholder', () => {
    const input = {
      datasetVersion: 'live-1',
      ctcacAwards: readFileSync(CTCAC_AWARDS_CSV, 'utf8'),
      mohcd: [
        {
          project_status: 'Pre-Construction',
          project_type: 'New Construction',
          general_housing_program: MOHCD_PROGRAM,
          total_project_units: '100'
        }
      ]
    } as unknown as CalInput;
    const lines = fundingReportExtra(outWith(fundingRecord(input))).join('\n');
    expect(lines).toContain('46 awards, 5,835 low-income homes, 729 a year');
    expect(lines).toContain('12,600 homes in 59 developments on 2025-12-01');
    expect(lines).not.toContain('?');
  });
  it('the live line does not read the transcription from disk', () => {
    const lines = fundingReportExtra(outWith(recordOf2023Only, 'live')).join('\n');
    expect(lines).toContain('46 awards, 5,835 low-income homes, 729 a year');
    expect(recordTotalsOf(FIXTURE_RECORD)).toBeNull();
  });
  it('prints the fixture record without the award clause and with no placeholder', () => {
    const lines = fundingReportExtra(outWith(FIXTURE_RECORD, 'fixture')).join('\n');
    expect(lines).toContain('Funding record: 25 a year');
    expect(lines).not.toContain('awards');
    expect(lines).not.toContain('December 2025');
    expect(lines).not.toContain('?');
  });
});
