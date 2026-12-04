import { describe, expect, it } from 'vitest';
import { MONTH_DAYS } from '../../../src/lib/timelapse/time';
import { rosterSums } from '../../enrichment/funding-schema';
import { isoToDay } from '../../project-records/multiphase';
import type { AffordableRecord } from '../../lib/affordable-records/types';
import { fundingRecordFields } from '../../lib/fzp-cal/funding-record';
import { miniAffordableRecords, miniRoundsFile } from '../fixtures/affordable-mini';
import { fundingFile } from './mini-cal-input';

const ASOF = 20742;
const live = { asOf: ASOF, fixture: false };
const day = isoToDay;

function bare(id: string, patch: Partial<AffordableRecord>): AffordableRecord {
  const base = miniAffordableRecords()[5];
  return {
    ...base,
    id,
    name: id,
    lots: [`${id}/001`],
    applications: [],
    loans: [],
    days: {
      acquired: null,
      entitled: null,
      permitIssued: null,
      constructionStart: null,
      placedInService: null
    },
    ...patch
  };
}

function awarded(round: string, d: number, programme = 'federal-tax-credits') {
  return { programme, round, outcome: 'awarded' as const, dollars: 1, day: d };
}

/** Awards of 60 in 2018, 30 in 2019 and 90 in 2021, and one acquired-and-started pair. */
function fourYears(): AffordableRecord[] {
  const mk = (n: number, homes: number, iso: string) =>
    bare(`AFF:Y-${n}`, {
      homes,
      applications: [awarded(`federal-tax-credits-${iso.slice(0, 4)}-r1`, day(iso))]
    });
  const a = mk(1, 60, '2018-06-01');
  return [
    {
      ...a,
      days: { ...a.days, acquired: day('2017-01-01'), constructionStart: day('2018-12-01') }
    },
    mk(2, 30, '2019-06-01'),
    mk(3, 90, '2021-03-01')
  ];
}

function withAwards(id: string, programmes: string[]): AffordableRecord[] {
  return miniAffordableRecords().map((r) =>
    r.id === id
      ? {
          ...r,
          applications: [
            ...r.applications,
            ...programmes.map((p) => awarded(`${p}-2023-r1`, 19450, p))
          ]
        }
      : r
  );
}

function withEarlyAward(): AffordableRecord[] {
  return [
    ...miniAffordableRecords(),
    bare('AFF:E-1', {
      homes: 60,
      applications: [awarded('federal-tax-credits-2019-r1', day('2019-05-01'))]
    })
  ];
}

function withoutStarts(): AffordableRecord[] {
  return miniAffordableRecords().map((r) => ({
    ...r,
    days: { ...r.days, constructionStart: null }
  }));
}

describe('fundingRecordFields', () => {
  it("K1's fields on the mini records", () => {
    const f = fundingRecordFields(miniAffordableRecords(), miniRoundsFile(), fundingFile, live);
    expect(f.awardedHomesPerYear).toBeCloseTo(120 / 9, 12);
    expect(f.awardedHomesThreeYearRange).toEqual([0, 40]);
    expect(f.firstTryShare).toEqual({ awarded: 2, first: 2 });
    expect(f.ownShare).toEqual({ homes: 120, own: 60 });
    expect(f.stateMoneyShare).toEqual({ awards: 1, withState: 0 });
    expect(f.pipelineHomes).toEqual([
      { homes: rosterSums(fundingFile.roster!).homes, asOf: fundingFile.roster!.asOf }
    ]);
    const [a, b] = [1100 / MONTH_DAYS, 2500 / MONTH_DAYS];
    expect(f.monthsSiteToConstruction.low).toBeCloseTo(a + 0.1 * (b - a), 9);
    expect(f.monthsSiteToConstruction.high).toBeCloseTo(a + 0.9 * (b - a), 9);
    expect(f.provenance).toHaveLength(7);
  });

  it('the three-year range on a window of four years', () => {
    const f = fundingRecordFields(fourYears(), miniRoundsFile(), fundingFile, {
      asOf: day('2021-06-30'),
      fixture: false
    });
    expect(f.awardedHomesPerYear).toBe(45);
    // means of 2018-2020 (90 / 3) and 2019-2021 (120 / 3), in homes a year
    expect(f.awardedHomesThreeYearRange).toEqual([30, 40]);
  });

  it('throws on a window under three years', () => {
    expect(() =>
      fundingRecordFields(fourYears(), miniRoundsFile(), fundingFile, {
        asOf: day('2019-06-30'),
        fixture: false
      })
    ).toThrow(/three years/);
  });

  it('counts an other: award as State money and the State credits not', () => {
    const f = fundingRecordFields(
      withAwards('AFF:F-4', ['other:HUD Section 202']),
      miniRoundsFile(),
      fundingFile,
      live
    );
    expect(f.stateMoneyShare).toEqual({ awards: 1, withState: 1 });
    const g = fundingRecordFields(
      withAwards('AFF:F-4', ['state-tax-credits']),
      miniRoundsFile(),
      fundingFile,
      live
    );
    expect(g.stateMoneyShare).toEqual({ awards: 1, withState: 0 });
  });

  it('counts a lease-backed award, origin not own and no City capital, as City-backed', () => {
    const records = miniAffordableRecords().map((r) =>
      r.id === 'AFF:F-3' ? { ...r, origin: 'call' as const, cityCapital: false } : r
    );
    const f = fundingRecordFields(records, miniRoundsFile(), fundingFile, live);
    expect(f.stateMoneyShare).toEqual({ awards: 2, withState: 0 });
  });

  it('counts a 2019 award before the first round in homes a year', () => {
    const f = fundingRecordFields(withEarlyAward(), miniRoundsFile(), fundingFile, live);
    expect(f.awardedHomesPerYear).toBeCloseTo(180 / 9, 12);
  });

  it('writes no roster count without a roster, and every tier 4 under the fixture flag', () => {
    expect(
      fundingRecordFields(
        miniAffordableRecords(),
        miniRoundsFile(),
        { ...fundingFile, roster: undefined },
        live
      ).pipelineHomes
    ).toEqual([]);
    const f = fundingRecordFields(miniAffordableRecords(), miniRoundsFile(), fundingFile, {
      asOf: ASOF,
      fixture: true
    });
    expect(f.provenance.every((p) => p.tier === 4 && p.label.startsWith('Fixture'))).toBe(true);
  });

  it('gives the live provenances tiers 0 and 1', () => {
    const f = fundingRecordFields(miniAffordableRecords(), miniRoundsFile(), fundingFile, live);
    expect(f.provenance.map((p) => p.tier).sort((a, b) => a - b)).toEqual([0, 0, 0, 0, 0, 0, 1]);
    expect(f.provenance.every((p) => p.n !== undefined && p.window !== undefined)).toBe(true);
  });

  it('throws naming the field with no acquired-and-start pair', () => {
    expect(() => fundingRecordFields(withoutStarts(), miniRoundsFile(), fundingFile, live)).toThrow(
      /monthsSiteToConstruction/
    );
  });
});
