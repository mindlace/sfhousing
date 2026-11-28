import { describe, expect, it } from 'vitest';
import miniCalibration from '../../../src/lib/sim/world/fixtures/mini-calibration.json';
import { NEUTRAL_COST_PARTS } from '../../../src/lib/sim/choice/types';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { Calibration } from '../../../src/lib/timelapse/types';
import {
  overLimitTargets,
  recordTargets,
  type ParcelsForRecords
} from '../../lib/building-records';
import { fitBonus, bonusProblems, bonusReport } from '../../lib/fzp-cal/bonus';
import type { CalInput, CalOutput } from '../../lib/fzp-cal/calibrate';
import { fundingRecord } from '../../lib/fzp-cal/ctcac';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { costPartsProblems, costPartsReport, fitCostParts } from '../../lib/fzp-cal/cost-parts';
import {
  fundingDatesOf,
  fundingDatesProblems,
  fundingDatesReport
} from '../../lib/fzp-cal/funding-dates';
import { fundingReportExtra } from '../../lib/fzp-cal/funding';
import { heightTimeReportExtra } from '../../lib/fzp-cal/height-time';
import { initiationProblems, initiationReportExtra } from '../../lib/fzp-cal/initiation';
import { marketReportExtra } from '../../lib/fzp-cal/market';
import { buildOutlooks, outlooksProblems, outlooksReport } from '../../lib/fzp-cal/outlooks';
import { revisionReportExtra } from '../../lib/fzp-cal/revision';
import { isoToDay } from '../../project-records/multiphase';

const cal = miniCalibration as unknown as Calibration;
const ASOF = cal.asOf;
const input = {} as CalInput;
const OUT = { profile: 'fixture' } as CalOutput;
const NO_PARCELS = { get: () => undefined } as unknown as ParcelsForRecords;

const HOOKS: [string, (out: CalOutput) => string[]][] = [
  ['costPartsReport', costPartsReport],
  ['outlooksReport', outlooksReport],
  ['initiationReportExtra', initiationReportExtra],
  ['marketReportExtra', marketReportExtra],
  ['revisionReportExtra', revisionReportExtra],
  ['bonusReport', bonusReport],
  ['fundingReportExtra', fundingReportExtra],
  ['fundingDatesReport', fundingDatesReport],
  ['initiationProblems', (out) => initiationProblems({ ...out, calibration: cal })],
  ['costPartsProblems', costPartsProblems],
  ['outlooksProblems', outlooksProblems],
  ['bonusProblems', bonusProblems],
  ['fundingDatesProblems', fundingDatesProblems]
];

describe('contract stubs', () => {
  it('fitCostParts reads an absent file as one soft-costs part', () => {
    expect(fitCostParts(undefined)).toBe(NEUTRAL_COST_PARTS);
  });
  it('buildOutlooks gives only today-holds, the default, with one residual change to 1 in month 1', () => {
    const s = buildOutlooks(undefined, { asOf: ASOF, parts: NEUTRAL_COST_PARTS, fixture: true });
    expect(s.default).toBe('today-holds');
    expect(s.outlooks.map((o) => o.id)).toEqual(['today-holds']);
    expect(s.outlooks[0].changes).toEqual([
      expect.objectContaining({ what: 'residual', from: ASOF + 1, to: 1 })
    ]);
    expect(parseCalibration({ ...cal, outlooks: s }).outlooks).toEqual(s);
  });
  it('fitBonus, fundingRecord and fundingDatesOf give nothing', () => {
    expect(fitBonus(undefined, input, FIXTURE_CAL, [])).toBeUndefined();
    const empty = overLimitTargets([], ASOF);
    expect(empty).toHaveLength(5);
    expect(empty.every((b) => b.share.n === 0 && !b.share.checked && !b.ratio.checked)).toBe(true);
    expect(fundingRecord(input)).toBeUndefined();
    expect(fundingDatesOf(undefined)).toEqual({});
  });
  it.each(HOOKS)('%s returns no line', (_, hook) => expect(hook(OUT)).toEqual([]));
  it('heightTimeReportExtra on an output with no model prints only the unavailable and outside lines', () => {
    const lines = heightTimeReportExtra(OUT);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/not available/);
    expect(lines[1]).toContain('Terner Labs');
  });
  it('record targets carry an empty overLimit list', () =>
    expect(recordTargets([], [], NO_PARCELS, isoToDay('2026-09-30')).overLimit).toEqual([]));
});
