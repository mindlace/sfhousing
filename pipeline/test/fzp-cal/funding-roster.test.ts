// The roster compiled to `baselineFunding.roster` (money-limited §sec-if-f1, §sec-design-p4;
// ruling conductor-17): the homes and developments of the rows that are not rehabilitation.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, type FundingFile } from '../../enrichment/funding-schema';
import { baselineFunding } from '../../lib/fzp-cal/funding';
import { FUNDING_DATES_PATH, fundingDatesOf } from '../../lib/fzp-cal/funding-dates';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { Calibration } from '../../../src/lib/timelapse/types';

const LIVE_PATH = resolve(__dirname, '../../enrichment/funding.json');
const MINI_PATH = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;
const load = (p: string): FundingFile => parseFundingFile(raw(p), p);
const AS_OF = Date.parse('2026-11-27T00:00:00Z') / 86_400_000;
const liveDates = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
const SMALL = resolve(__dirname, '../../../src/lib/timelapse/fixtures/calibration-small.json');

describe('the roster compiled', () => {
  it('the live roster compiles to 9,421 homes in 38 developments, dated 2025-07-01, tier 1', () => {
    const bf = baselineFunding(
      load(LIVE_PATH),
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates()
    ).baselineFunding;
    expect(bf.roster).toBeDefined();
    const r = bf.roster!;
    expect([r.homes, r.developments, r.asOf]).toEqual([9421, 38, '2025-07-01']);
    expect(r.provenance.tier).toBe(1);
    expect(r.provenance.n).toBe(6);
    expect(r.provenance.label).toBe('City roster: 9,421 homes in 38 developments (July 2025)');
    expect(r.provenance.sources[0].url).toBe(
      'https://sfplanning.org/sites/default/files/documents/citywide/AHSAS-final-report-2025.pdf'
    );
    expect(Object.keys(bf)).toEqual(['pools', 'programmes', 'provenance', 'check', 'roster']);
  });

  it('no roster table, no roster key; the provenance is unchanged', () => {
    const f = load(LIVE_PATH);
    const without = { ...f };
    delete without.roster;
    const a = baselineFunding(f, MOHCD_RAW, AS_OF, LIVE_CAL, liveDates()).baselineFunding;
    const b = baselineFunding(without, MOHCD_RAW, AS_OF, LIVE_CAL, liveDates()).baselineFunding;
    expect('roster' in b).toBe(false);
    expect(b.provenance).toEqual(a.provenance);
  });

  it('the mini build compiles a roster without its rehabilitation rows, marked tier 4', () => {
    const f = load(MINI_PATH);
    const bf = baselineFunding(f, MOHCD_RAW, AS_OF, FIXTURE_CAL).baselineFunding;
    const kept = f.roster!.rows.filter((x) => !x.rehabilitation);
    expect(bf.roster!.homes).toBe(kept.reduce((a, x) => a + x.homes, 0));
    expect(bf.roster!.developments).toBe(kept.reduce((a, x) => a + x.developments, 0));
    expect(bf.roster!.provenance.tier).toBe(4);
    expect(bf.roster!.provenance.label.startsWith('Fixture')).toBe(true);
  });

  it('a calibration with the compiled roster parses; one without parses and has no roster', () => {
    const bf = baselineFunding(
      load(LIVE_PATH),
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates()
    ).baselineFunding;
    const cal = raw(SMALL) as unknown as Calibration;
    const withRoster = parseCalibration(structuredClone({ ...cal, baselineFunding: bf }));
    expect(withRoster.baselineFunding!.roster!.homes).toBe(9421);
    const { roster: _drop, ...rest } = bf;
    void _drop;
    const without = parseCalibration(structuredClone({ ...cal, baselineFunding: rest }));
    expect(without.baselineFunding!.roster).toBeUndefined();
  });
});
