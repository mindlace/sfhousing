// The roster is no longer compiled into `baselineFunding`: the file's `roster` entry stays a source
// for the affordable-fit, and the compile writes none (round-records Task 9).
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
import { MOHCD_DAY } from './mini-cal-input';

const LIVE_PATH = resolve(__dirname, '../../enrichment/funding.json');
const MINI_PATH = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;
const load = (p: string): FundingFile => parseFundingFile(raw(p), p);
const AS_OF = Date.parse('2026-11-27T00:00:00Z') / 86_400_000;
const liveDates = () => fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
const SMALL = resolve(__dirname, '../../../src/lib/timelapse/fixtures/calibration-small.json');

describe('the roster is not compiled', () => {
  it('the live compile writes no roster', () => {
    const bf = baselineFunding(
      load(LIVE_PATH),
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates(),
      MOHCD_DAY
    ).baselineFunding;
    expect('roster' in bf).toBe(false);
    expect(Object.keys(bf)).toEqual(['pools', 'programmes', 'provenance', 'check']);
  });

  it('a roster table or none, the compile and its provenance are the same', () => {
    const f = load(LIVE_PATH);
    expect(f.roster).toBeDefined();
    const without = { ...f };
    delete without.roster;
    const a = baselineFunding(
      f,
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates(),
      MOHCD_DAY
    ).baselineFunding;
    const b = baselineFunding(
      without,
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates(),
      MOHCD_DAY
    ).baselineFunding;
    expect(b).toEqual(a);
  });

  it('the mini build writes no roster', () => {
    const f = load(MINI_PATH);
    expect(f.roster).toBeDefined();
    const bf = baselineFunding(f, MOHCD_RAW, AS_OF, FIXTURE_CAL, {}, MOHCD_DAY).baselineFunding;
    expect('roster' in bf).toBe(false);
  });

  it('a calibration with the compiled baseline parses and has no roster', () => {
    const bf = baselineFunding(
      load(LIVE_PATH),
      MOHCD_RAW,
      AS_OF,
      LIVE_CAL,
      liveDates(),
      MOHCD_DAY
    ).baselineFunding;
    const cal = raw(SMALL) as unknown as Calibration;
    const parsed = parseCalibration(structuredClone({ ...cal, baselineFunding: bf }));
    expect('roster' in parsed.baselineFunding!).toBe(false);
  });
});
