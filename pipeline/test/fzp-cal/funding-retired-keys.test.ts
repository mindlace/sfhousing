// The funding compile writes no lapse, holdYears or roster: the money frame's rounds replace the
// lapse rule, and the file's roster stays a source for the affordable-fit (round-records Task 9).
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
import { fundingFile, MOHCD_DAY } from './mini-cal-input';

const LIVE_PATH = resolve(__dirname, '../../enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;
const live = (): FundingFile => parseFundingFile(raw(LIVE_PATH), LIVE_PATH);
const AS_OF = Date.parse('2026-11-27T00:00:00Z') / 86_400_000;
const liveDates = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
const SMALL = resolve(__dirname, '../../../src/lib/timelapse/fixtures/calibration-small.json');
const compileMini = () =>
  baselineFunding(fundingFile, MOHCD_RAW, AS_OF, FIXTURE_CAL, {}, MOHCD_DAY).baselineFunding;
const compileLive = () =>
  baselineFunding(live(), MOHCD_RAW, AS_OF, LIVE_CAL, liveDates(), MOHCD_DAY).baselineFunding;

describe('the funding compile writes no lapse, holdYears or roster', () => {
  it('the compiled mini calibration has none of them, and parses', () => {
    const bf = compileMini();
    for (const p of bf.pools) {
      expect('lapse' in p).toBe(false);
      expect('holdYears' in p).toBe(false);
    }
    expect('roster' in bf).toBe(false);
    const cal = raw(SMALL) as unknown as Calibration;
    expect(() => parseCalibration(structuredClone({ ...cal, baselineFunding: bf }))).not.toThrow();
  });

  it('the live compile writes none of them either', () => {
    const bf = compileLive();
    expect(bf.pools.length).toBeGreaterThan(0);
    for (const p of bf.pools) {
      expect('lapse' in p).toBe(false);
      expect('holdYears' in p).toBe(false);
    }
    expect(Object.keys(bf)).toEqual(['pools', 'programmes', 'provenance', 'check']);
  });

  it('every programme runs from the dataset date with no end', () => {
    for (const bf of [compileMini(), compileLive()]) {
      expect(bf.programmes.length).toBeGreaterThan(0);
      for (const p of bf.programmes) expect([p.from, p.to]).toEqual([AS_OF, null]);
    }
  });

  it('a round pool keeps its inflows', () => {
    const pool = compileLive().pools.find((p) => p.id === 'federal-tax-credits');
    expect(pool!.inflows.length).toBeGreaterThan(0);
  });

  it('the file keeps its roster as a source', () => {
    expect(live().roster).toBeDefined();
  });

  it('a funding file with a lapse key is refused', () => {
    const withState = raw(LIVE_PATH);
    withState.state.lapse = 'yearly';
    expect(() => parseFundingFile(withState, 'x')).toThrow(/lapse/);
    const withFederal = raw(LIVE_PATH);
    withFederal.federal.lapse = 'yearly';
    expect(() => parseFundingFile(withFederal, 'x')).toThrow(/lapse/);
  });

  it('the method prose states no lapse rule', () => {
    const f = live();
    expect(f.state.method).not.toMatch(/lapses/);
    expect(f.federal.method).not.toMatch(/lapses/);
    expect(f.state.method).toContain('San Francisco holds no state account');
  });

  it('the pools and provenance say nothing of lapsing or holdYears', () => {
    const bf = compileLive();
    const text = JSON.stringify(bf.provenance.map((p) => [p.label, p.method]));
    expect(text).not.toMatch(/holdYears|lapsing yearly|years held/);
  });
});
