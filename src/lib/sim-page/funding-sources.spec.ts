import { describe, expect, it } from 'vitest';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { dayOf, isoOf } from '$lib/sim/world/dates';
import { monthOfDay } from '$lib/sim/world/months';
import { fundingPresets, presetStartMonth } from './funding-presets';
import {
  ELECTION_DAYS,
  EARLIEST,
  calendarMonthsOn,
  earliestDay,
  earliestStartDay,
  REGIONAL_BOND_ALLOTMENT,
  REGIONAL_BOND_PRODUCTION,
  REGIONAL_BOND_SERIES
} from './funding-sources';
import { fundingCalibration } from './test/funding';

const ASOF = dayOf(2026, 11, 27);
const preset = (id: string) => fundingPresets(fundingCalibration()).find((p) => p.id === id)!;
const startOf = (id: string) => presetStartMonth(preset(id), ASOF, WINDOW_MONTHS);

const GOB_SUMMARY =
  'https://media.api.sf.gov/documents/08c._GOB_Project_Summary_2027_September_2026.pdf';
const MFC_PLAN = 'https://lafco.archive.sf.gov/sites/default/files/rwg051823_MFC-Final.pdf';
const SOS_2018 =
  'https://www.sos.ca.gov/elections/prior-elections/statewide-election-results/general-election-november-6-2018/statement-vote';
const HCD_MHP_2019 =
  'https://www.hcd.ca.gov/about-hcd/newsroom/california-department-of-housing-and-community-development-announces-262-million-awards-affordable-multifamily-housing-developments';
// A preset still offered that has no EARLIEST entry: Proposition C's dates are set in law.
const NO_ENTRY = 'htf-2026';

describe('EARLIEST', () => {
  it('holds the eight presets with their events', () => {
    expect(Object.keys(EARLIEST).sort()).toEqual([
      'federal-support',
      'general-revenue',
      'housing-bond',
      'public-bank',
      'regional-bond',
      'revolving-fund',
      'state-bond-next',
      'state-double'
    ]);
    expect(EARLIEST['state-bond-next']).toMatchObject({ after: 'election', lagMonths: 13 });
    expect('state-off' in EARLIEST).toBe(false);
    expect(EARLIEST['housing-bond'].after).toBe('election');
    expect(EARLIEST['general-revenue']).toMatchObject({ after: 'city-budget', lagMonths: 0 });
    expect(EARLIEST['revolving-fund']).toMatchObject({ after: 'city-budget', lagMonths: 0 });
    expect(EARLIEST['federal-support']).toMatchObject({ after: 'federal-year', lagMonths: 0 });
    expect(EARLIEST['state-double']).toMatchObject({ after: 'state-budget', lagMonths: 0 });
    expect(EARLIEST['public-bank'].after).toBe('city-budget');
  });
  it('every lag is a whole number of months with a sourced or invented provenance', () => {
    for (const e of Object.values(EARLIEST)) {
      expect(Number.isInteger(e.lagMonths) && e.lagMonths >= 0).toBe(true);
      if (e.provenance.tier === 4) expect(e.provenance.label).toMatch(/\(invented\)$/);
      else expect(e.provenance.sources.length).toBeGreaterThan(0);
    }
  });
  it('folds the invented six-month rule into each entry: tier 4, both named', () => {
    for (const e of Object.values(EARLIEST)) {
      expect(e.provenance.tier).toBe(4);
      expect(e.provenance.label).toMatch(/six months/);
      expect(e.provenance.label).toMatch(/\(invented\)$/);
    }
  });
  it("each label names its lag's source and the six-month rule's", () => {
    const named: Record<string, RegExp> = {
      'housing-bond': /General Obligation Bonds Project Summary/,
      'general-revenue': /Charter section 9\.100\(a\)/,
      'revolving-fund': /Charter section 9\.100\(a\)/,
      'federal-support': /31 U\.S\.C\. section 1102/,
      'state-double': /Government Code section 13290/,
      'state-bond-next': /2018 state housing bond/,
      'public-bank': /Municipal Finance Corporation plan/,
      'regional-bond': /General Obligation Bonds Project Summary/
    };
    for (const [id, source] of Object.entries(named)) {
      expect(EARLIEST[id].provenance.label).toMatch(source);
      expect(EARLIEST[id].provenance.label).toMatch(/budget timeline/);
    }
  });
  it('each lag is the one its source gives', () => {
    // The fold makes every entry tier 4, so the spec's fallbacks (12 and 36) are told apart
    // from a sourced lag by the lag's source, not by the entry's tier.
    expect(EARLIEST['housing-bond'].lagMonths).toBe(11);
    expect(EARLIEST['housing-bond'].provenance.sources.map((s) => s.url)).toContain(GOB_SUMMARY);
    expect(EARLIEST['public-bank'].lagMonths).toBe(2);
    expect(EARLIEST['public-bank'].provenance.sources.map((s) => s.url)).toContain(MFC_PLAN);
    // The 2018 state housing bond: voted 2018-11-06, first Multifamily Housing Program awards
    // 2019-12-20, 13 whole calendar months.
    expect(EARLIEST['state-bond-next'].lagMonths).toBe(13);
    const urls = EARLIEST['state-bond-next'].provenance.sources.map((s) => s.url);
    expect(urls).toContain(SOS_2018);
    expect(urls).toContain(HCD_MHP_2019);
    expect(EARLIEST['state-bond-next'].provenance.method).toMatch(/November 6, 2018/);
    expect(EARLIEST['state-bond-next'].provenance.method).toMatch(/December 20, 2019/);
  });
  it("the regional bond's earliest start is the housing bond's lag after an election", () => {
    const e = EARLIEST['regional-bond'];
    expect(e.after).toBe('election');
    expect(e.lagMonths).toBe(EARLIEST['housing-bond'].lagMonths);
    const urls = e.provenance.sources.map((x) => x.url);
    for (const s of EARLIEST['housing-bond'].provenance.sources) expect(urls).toContain(s.url);
    expect(e.provenance.method).toMatch(/Oregon Metro/);
    expect(e.provenance.method).toMatch(/as soon as 2025/);
    expect(REGIONAL_BOND_PRODUCTION.value).toBe(0.52 * REGIONAL_BOND_ALLOTMENT.value);
    expect(REGIONAL_BOND_SERIES.value.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
});

describe('ELECTION_DAYS', () => {
  it('is ascending, 2026 through 2040, cited', () => {
    const d = ELECTION_DAYS.value;
    expect(d.length).toBeGreaterThan(0);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThan(d[i - 1]);
    expect(d[0]).toBeGreaterThanOrEqual(dayOf(2026, 1, 1));
    expect(d.at(-1)!).toBeLessThanOrEqual(dayOf(2040, 12, 31));
    expect(d.some((x) => x >= dayOf(2040, 1, 1))).toBe(true);
    expect(ELECTION_DAYS.provenance.sources.some((s) => s.url.includes('lawCode=ELEC'))).toBe(true);
  });
  it('holds a November general election in each even year', () => {
    for (let y = 2026; y <= 2040; y += 2)
      expect(ELECTION_DAYS.value.some((x) => isoOf(x).startsWith(`${y}-11-`))).toBe(true);
  });
  it('holds the days the Elections Code sets, 2026 through 2040', () => {
    expect(ELECTION_DAYS.value.map(isoOf)).toEqual([
      '2026-06-02',
      '2026-11-03',
      '2028-03-07',
      '2028-11-07',
      '2030-06-04',
      '2030-11-05',
      '2032-03-02',
      '2032-11-02',
      '2034-06-06',
      '2034-11-07',
      '2036-03-04',
      '2036-11-04',
      '2038-06-08',
      '2038-11-02',
      '2040-03-06',
      '2040-11-06'
    ]);
  });
});

describe('shipped start months from 2026-11-27', () => {
  it('general revenue starts in the month holding 2027-07-01', () => {
    expect(startOf('general-revenue')).toBe(monthOfDay(ASOF, dayOf(2027, 7, 1)));
    expect(startOf('general-revenue')).toBe(8);
    expect(startOf('revolving-fund')).toBe(8);
    expect(startOf('state-double')).toBe(8);
  });
  it('federal support starts in the month holding 2027-10-01', () => {
    expect(startOf('federal-support')).toBe(monthOfDay(ASOF, dayOf(2027, 10, 1)));
    expect(startOf('federal-support')).toBe(11);
  });
  it('the housing bond starts in the month holding its election day plus its lag', () => {
    const election = ELECTION_DAYS.value.find((d) => d >= dayOf(2027, 5, 27))!;
    // The first statewide election day the code sets on or after 2027-05-27: the March 2028
    // consolidated presidential primary (Elections Code sections 1001(b), 1201, 1202).
    expect(isoOf(election)).toBe('2028-03-07');
    // The lag counts calendar months with the day kept: 2028-03-07 plus 11 is 2029-02-07.
    expect(startOf('housing-bond')).toBe(monthOfDay(ASOF, dayOf(2029, 2, 7)));
  });
  it('the public bank starts its lag after the City budget of 2027-07-01', () => {
    expect(startOf('public-bank')).toBe(monthOfDay(ASOF, dayOf(2027, 9, 1)));
  });
  it('a preset with no entry starts at once', () => {
    expect(NO_ENTRY in EARLIEST).toBe(false);
    expect(startOf(NO_ENTRY)).toBe(1);
  });
});

describe('earliestDay', () => {
  it('is null for a preset that starts at once', () => {
    expect(earliestDay(preset(NO_ENTRY).earliest, ASOF)).toBeNull();
  });
  it('reads 1 July 2027 for a City budget preset from 2026-11-27', () => {
    expect(isoOf(earliestDay(EARLIEST['general-revenue'], ASOF)!)).toBe('2027-07-01');
    expect(isoOf(earliestDay(EARLIEST['public-bank'], ASOF)!)).toBe('2027-09-01');
    expect(isoOf(earliestDay(EARLIEST['federal-support'], ASOF)!)).toBe('2027-10-01');
  });
  it('reads the second state housing bond from the March 2028 election plus 13 months', () => {
    // The first election day at least six months after 2026-11-27 is 2028-03-07; plus 13
    // calendar months, the day kept, is 2029-04-07.
    expect(isoOf(earliestDay(EARLIEST['state-bond-next'], ASOF)!)).toBe('2029-04-07');
  });
  it('agrees with presetStartMonth on every day of 2026 and 2027, for every entry', () => {
    // An entry whose preset another unit adds (state-bond-next) is skipped while that preset is
    // not in fundingPresets; the check covers it once it is.
    const base = fundingCalibration();
    for (let asOf = dayOf(2026, 1, 1); asOf <= dayOf(2027, 12, 31); asOf++) {
      const ps = fundingPresets({ ...base, asOf });
      for (const id of Object.keys(EARLIEST)) {
        const p = ps.find((x) => x.id === id);
        if (!p) continue;
        const day = earliestDay(EARLIEST[id], asOf)!;
        const month = Math.min(WINDOW_MONTHS, Math.max(1, monthOfDay(asOf, day)));
        expect(presetStartMonth(p, asOf, WINDOW_MONTHS)).toBe(month);
      }
    }
  });
  it('holds a month-end event to the last day of the later month', () => {
    const jan = { ...EARLIEST['housing-bond'], lagMonths: 1 };
    // An election on 2027-12-31 plus one calendar month is 2028-01-31; on 2028-01-31, Feb 29.
    expect(isoOf(earliestStartDay(jan, dayOf(2026, 11, 30), [dayOf(2027, 12, 31)])!)).toBe(
      '2028-01-31'
    );
    expect(isoOf(calendarMonthsOn(dayOf(2027, 1, 31), 1))).toBe('2027-02-28');
    expect(isoOf(calendarMonthsOn(dayOf(2028, 1, 31), 1))).toBe('2028-02-29');
  });
});
