// The calibration report's state group lines, read from the calibration alone (state-streams-2).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, type FundingFile } from '../../enrichment/funding-schema';
import {
  AMI_BANDS,
  SIM_WINDOW_MONTHS,
  baselineFunding,
  fundingReportExtra
} from '../../lib/fzp-cal/funding';
import { LIVE_CAL } from '../../lib/fzp-cal/config';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import type { FundingRecord } from '../../../src/lib/timelapse/types';
import { WINDOW_MONTHS } from '../../../src/lib/sim/timeline-client';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import type { RawRow } from '../../project-records/types';
import { MOHCD_DAY } from './mini-cal-input';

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

const ctcacRecordForTest: FundingRecord = {
  federalHomesPerYear: 729,
  federalHomesThreeYearRange: [500, 900],
  waitingHomes: [],
  provenance: []
};

const outOf = (file: FundingFile): CalOutput => {
  const bf = baselineFunding(file, PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY).baselineFunding;
  return {
    profile: 'live',
    calibration: {
      asOf: AS_OF,
      baselineFunding: { ...bf, check: { ...bf.check, record: ctcacRecordForTest } }
    }
  } as unknown as CalOutput;
};
const live = () => fundingReportExtra(outOf(load(LIVE)));
const mini = () => fundingReportExtra(outOf(load(FIXTURE)));
const lineOf = (lines: string[], start: string) => lines.find((l) => l.startsWith(start)) ?? '';

describe('the state group in the calibration report', () => {
  it("reads the years over the simulation's window", () => {
    expect(SIM_WINDOW_MONTHS).toBe(WINDOW_MONTHS);
  });

  it('lists each stream with its money, rows, bound, award per home and homes a year', () => {
    const lines = live();
    const streams = lines.filter((l) => l.startsWith('State stream '));
    expect(streams.map((l) => l.split(':')[0])).toEqual([
      'State stream state-ahsc',
      'State stream state-prop-1-2026',
      'State stream state-mhp-general-fund-2026',
      'State stream state-tax-credits'
    ]);
    expect(streams[0]).toContain('State stream state-ahsc: $65,964,133 a year');
    expect(streams[0]).toContain('no end');
    expect(streams[0]).toContain('award per home $');
    expect(streams[0]).toMatch(/\d[\d,]* homes a year at its award per home/);
    expect(streams[1]).toContain(
      '5 runs of $80,773,858 from 2028-07-01 to 2032-07-01, $0 on 2033-07-01'
    );
    expect(streams[1]).toContain('preliminary until 2026-12-11');
    expect(streams[2]).toContain('1 run of $12,401,263 on 2028-07-01, $0 on 2029-07-01');
    expect(streams[3]).toContain('$8,392,421 a year');
    expect(streams[3]).toContain('no end');
  });
  it('lists each ended programme with its total and last award', () => {
    const lines = live();
    expect(lines).toContain('Ended: state-2018-bonds, $255,761,707, last award 2024-04-15');
  });
  it('prints the state pools total in each year of the window', () => {
    const line = lineOf(live(), 'State pools by year:');
    expect(line).toContain('2026: ');
    expect(line).toContain('2066: ');
    expect(line).not.toContain('2067: ');
    // 2029: AHSC, the Proposition 1 run and the credits; 2028: the General Fund run as well
    expect(line).toContain('2029: $155,130,412');
    expect(line).toContain('2028: $167,531,675');
  });
  it('prints the Analyst cross-check beside the rows total', () => {
    const line = lineOf(live(), 'Analyst cross-check:');
    expect(line).toContain('more than $1.2 billion');
    expect(line).toMatch(/award rows 2018 to 2025: \$[\d,]+/);
  });
  it('prints the acquisitions beside the cross-check and names the rounds unread', () => {
    const line = lineOf(live(), 'Acquisitions (Homekey):');
    expect(line).toMatch(/^Acquisitions \(Homekey\): 5 awards, \$[\d,]+/);
    expect(line).toContain('Homekey Rounds 1 and 2: not read, left out');
    expect(lineOf(mini(), 'Acquisitions (Homekey):')).toBe('Acquisitions (Homekey): left out');
  });
  it('states the stream order as tier 4', () => {
    expect(live()).toContain(
      'State order (tier 4): state-ahsc, state-prop-1-2026, ' +
        'state-mhp-general-fund-2026, state-tax-credits'
    );
  });
  it('names each figure left out', () => {
    const lines = mini();
    expect(lineOf(lines, 'Analyst cross-check:')).toContain('Analyst total: left out');
    const out = outOf(load(LIVE));
    const bf = out.calibration!.baselineFunding!;
    const group = bf.provenance[bf.provenance.length - 1];
    group.method = group.method.replace(/award rows 2018 to 2025[^.]*\./, '');
    expect(lineOf(fundingReportExtra(out), 'Analyst cross-check:')).toContain(
      'award rows 2018 to 2025: left out'
    );
  });
  it('a calibration with no state pool prints no state line', () => {
    const out = outOf(load(LIVE));
    const bf = out.calibration!.baselineFunding!;
    bf.pools = bf.pools.filter((p) => p.kind !== 'state');
    const lines = fundingReportExtra(out);
    expect(lines.filter((l) => /^(State|Ended|Acquisitions|Analyst)/.test(l))).toEqual([]);
  });
  it('names an ended programme it cannot read', () => {
    const out = outOf(load(LIVE));
    const bf = out.calibration!.baselineFunding!;
    const group = bf.provenance[bf.provenance.length - 1];
    group.method = group.method.replace(', last award 2024-04-15', ', last award unknown');
    expect(fundingReportExtra(out)).toContain('Ended: left out (not read)');
  });
  it('names a preliminary stream whose certification date cannot be read', () => {
    const out = outOf(load(LIVE));
    const bf = out.calibration!.baselineFunding!;
    const i = bf.pools.findIndex((p) => p.id === 'state-prop-1-2026');
    bf.provenance[i].method = bf.provenance[i].method.replace(/certification is due by/, 'due');
    const line = lineOf(fundingReportExtra(out), 'State stream state-prop-1-2026');
    expect(line).toContain('preliminary (date left out)');
  });
  it('round trip: what baselineFunding writes is what the lines read', () => {
    for (const lines of [live(), mini()]) {
      expect(lines.filter((l) => l.startsWith('Ended: ') && !l.includes('left out'))).not.toEqual(
        []
      );
      expect(lines.some((l) => l.includes('left out (not read)'))).toBe(false);
      expect(lineOf(lines, 'State order (tier 4): ')).not.toBe('');
      expect(lineOf(lines, 'Analyst cross-check:')).toMatch(/award rows 2018 to 2025: \$[\d,]+/);
      expect(lineOf(lines, 'Acquisitions (Homekey):')).not.toBe('');
    }
    expect(lineOf(live(), 'Acquisitions (Homekey):')).toMatch(/5 awards, \$[\d,]+/);
    expect(lineOf(live(), 'State stream state-prop-1-2026')).toContain(
      'preliminary until 2026-12-11'
    );
  });
});
