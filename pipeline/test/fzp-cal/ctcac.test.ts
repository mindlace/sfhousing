// The federal award record (F1): figures from the committed CTCAC transcription, the 2023 waiting
// stock, the fixture's record and funding.json's awards block.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cacheRoot, sharedCache } from '../../lib/cache-root';
import { rawPath, readLock } from '../../lib/lock';
import {
  FIXTURE_LABEL,
  fixtureRecord,
  RECORD_YEARS,
  WAITING_REPORT,
  awardRowsOf,
  federalFigures,
  fundingRecord,
  waitingSnapshot
} from '../../lib/fzp-cal/ctcac';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import { CalibrationError } from '../../lib/fzp-cal/types';
import type { CalInput } from '../../lib/fzp-cal/calibrate';
import { readRows } from '../../steps/projects';
import { CTCAC_AWARDS_CSV, parseCtcacCsv, readCtcacHeader } from '../../sources/ctcac';
import type { RawRow } from '../../project-records/types';

const FIXTURE_CALIBRATION = join(
  import.meta.dirname,
  '../../../e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json'
);
const text = readFileSync(CTCAC_AWARDS_CSV, 'utf8');
const awards = parseCtcacCsv(text);

const LOCK = join(import.meta.dirname, '../../sources.lock.json');
const MOHCD_ID = 'datasf-mohcd-pipeline';
/** The locked MOHCD rows; [] only when the raw cache lacks the locked file. */
const mohcdRows = (): RawRow[] => {
  const lock = readLock(LOCK);
  const entry = lock.sources.find((s) => s.id === MOHCD_ID);
  if (!entry) throw new Error(`the lock has no ${MOHCD_ID} entry`);
  // The suite's setup points SFH_CACHE_DIR at an empty temp dir; this read-only lookup goes to
  // the developer's own cache, and skips only when the locked file is not there.
  const raw = sharedCache(cacheRoot({}, homedir())).raw;
  if (!entry.files.every((f) => existsSync(rawPath(raw, f)))) return [];
  return readRows(lock, raw, false, MOHCD_ID);
};
const MOHCD_ROWS = mohcdRows();

const liveInput = (o: Partial<CalInput>): CalInput =>
  ({ datasetVersion: 'v-live', mohcd: [], mohcdDay: '2026-10-10', ...o }) as CalInput;

const row = (status: string, type: string, units: string): RawRow => ({
  project_status: status,
  project_type: type,
  general_housing_program: 'MOHCD 100% Affordable (New Development)',
  total_project_units: units
});

describe('the federal record', () => {
  it("the transcription gives the spec's federal record", () => {
    const f = federalFigures(awards, RECORD_YEARS);
    expect(f.awards).toBe(46);
    expect(f.homes).toBe(5835);
    expect(f.homesPerYear).toBe(729);
    expect(f.byYear).toEqual({
      2018: 820,
      2019: 677,
      2020: 976,
      2021: 283,
      2022: 571,
      2023: 566,
      2024: 1261,
      2025: 681
    });
    expect(f.threeYearRange[0]).toBeCloseTo(1420 / 3, 9);
    expect(f.threeYearRange[1]).toBe(836);
  });
  it.skipIf(MOHCD_ROWS.length === 0)(
    'fundingRecord on a live input carries the level, the range and the 2023 stock',
    () => {
      const r = fundingRecord(liveInput({ ctcacAwards: text, mohcd: MOHCD_ROWS }))!;
      expect(r.federalHomesPerYear).toBe(729);
      expect(r.federalHomesThreeYearRange).toEqual(
        federalFigures(awards, RECORD_YEARS).threeYearRange
      );
      expect(r.waitingHomes[0]).toEqual({ homes: 3883, projects: 26, asOf: '2026-10-10' });
      expect(r.waitingHomes).toHaveLength(WAITING_REPORT === null ? 1 : 2);
      expect(r.provenance).toHaveLength(r.waitingHomes.length + 1);
      expect(r.provenance[0]).toMatchObject({
        tier: 0,
        n: 46,
        window: ['2018-01-01', '2025-12-31']
      });
    }
  );
  it('fundingRecord on hand-made rows adds the December 2025 count with its page', () => {
    const r = fundingRecord(
      liveInput({ ctcacAwards: text, mohcd: [row('Pre-Construction', 'New Construction', '40')] })
    )!;
    expect(r.waitingHomes).toEqual([
      { homes: 40, projects: 1, asOf: '2026-10-10' },
      { homes: 12600, projects: 59, asOf: '2025-12-01' }
    ]);
    expect(r.provenance).toHaveLength(3);
    expect(r.provenance[2].tier).toBe(1);
    expect(r.provenance[2].sources[0].label).toMatch(/, p\. 4$/);
  });
  it('fundingRecord without the transcription is undefined', () => {
    expect(fundingRecord(liveInput({ ctcacAwards: undefined, mohcd: MOHCD_ROWS }))).toBeUndefined();
  });
  it("a fixture build gets the fixture's record, labelled", () => {
    const r = fundingRecord(liveInput({ datasetVersion: 'fixture-0', ctcacAwards: text }))!;
    expect(r).toEqual(fixtureRecord('2026-10-10'));
    for (const p of r.provenance) {
      expect(p.tier).toBe(4);
      expect(p.label.startsWith(FIXTURE_LABEL)).toBe(true);
    }
  });
  it('award rows: 2018 to 2025 and the 46 new-construction awards', () => {
    const block = awardRowsOf(awards, readCtcacHeader(text)!);
    expect(block.years).toEqual([2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]);
    expect(block.rows).toHaveLength(46);
    expect(block.rows.reduce((a, r) => a + r.homes, 0)).toBe(5835);
    expect(block.rows.every((r) => r.newConstruction)).toBe(true);
  });
  it('waitingSnapshot counts only pre-construction new developments', () => {
    const s = waitingSnapshot(
      [
        row('Pre-Construction', 'New Construction', '57'),
        row('Construction', 'New Construction', '30'),
        row('Pre-Construction', 'Rehabilitation', '20')
      ],
      '2026-10-10'
    );
    expect(s).toEqual({ homes: 57, projects: 1, asOf: '2026-10-10' });
  });
  it('waitingSnapshot throws when no row qualifies', () => {
    expect(() =>
      waitingSnapshot([row('Construction', 'New Construction', '30')], '2026-10-10')
    ).toThrow(CalibrationError);
  });
  it('a live record, with the December 2025 report, passes parseCalibration, each entry at tier 0 to 2 with its n and window', () => {
    const record = fundingRecord(
      liveInput({ ctcacAwards: text, mohcd: [row('Pre-Construction', 'New Construction', '40')] })
    )!;
    const cal = JSON.parse(readFileSync(FIXTURE_CALIBRATION, 'utf8'));
    cal.baselineFunding.check.record = record;
    expect(() => parseCalibration(cal)).not.toThrow();
    expect(record.provenance).toHaveLength(3);
    for (const p of record.provenance) {
      expect(p.tier).toBeLessThanOrEqual(2);
      expect(p.n).toBeGreaterThan(0);
      expect(p.window).toBeDefined();
    }
    expect(record.provenance[1].window).toEqual(['2026-10-10', '2026-10-10']);
    expect(record.provenance[1].label).toBe('Affordable homes waiting for funds, 2026-10-10');
    expect(record.provenance[2].window).toEqual(['2025-12-01', '2025-12-01']);
    expect(record.provenance[2].n).toBe(59);
  });
});
