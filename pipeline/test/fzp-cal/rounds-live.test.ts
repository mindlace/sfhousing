// The live rounds file against its sources: the transcription's header, the census of the held
// lists (funding-rounds surveys/evidence-held.md §3b), the bond figures and the cross-check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile } from '../../enrichment/funding-schema';
import { parseRoundsFile, type RoundsFile } from '../../enrichment/rounds-schema';
import { LIVE_CAL } from '../../lib/fzp-cal/config';
import { AMI_BANDS, MOHCD_PROGRAM, baselineFunding } from '../../lib/fzp-cal/funding';
import { FUNDING_DATES_PATH, fundingDatesOf } from '../../lib/fzp-cal/funding-dates';
import type { RawRow } from '../../project-records/types';
import {
  CITY_CALLS_LEFT_OUT,
  DESIGN_BOND_FIGURES,
  ROUNDS_JSON,
  compileRounds,
  crunchMultiple,
  ctcacCheck,
  roundsFrom,
  roundsReport,
  sfCounts
} from '../../lib/fzp-cal/rounds';
import { ACCEPTED_CASES } from '../../lib/fzp-cal/rounds-accepted';
import { CTCAC_AWARDS_CSV, parseCtcacCsv, readCtcacHeader } from '../../sources/ctcac';
import { capOn } from '../../../src/lib/sim/world/policy/round-days';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import { miniCalibrationWith } from './rounds-mini';
import { MOHCD_DAY } from './mini-cal-input';

/** The 2022 round 1 final list's rows marked "N/A - Supplemental" (pp.1-2), none San Francisco's. */
const SUPPLEMENTALS_2022_R1 = [
  'CA-22-490',
  'CA-22-491',
  'CA-22-493',
  'CA-22-509',
  'CA-22-514',
  'CA-22-521',
  'CA-22-522',
  'CA-22-523',
  'CA-22-524',
  'CA-22-526',
  'CA-22-528',
  'CA-22-529',
  'CA-22-530',
  'CA-22-531',
  'CA-22-532'
];

const live = (): RoundsFile =>
  parseRoundsFile(JSON.parse(readFileSync(ROUNDS_JSON.live, 'utf8')), ROUNDS_JSON.live);
const bond = () => live().programmes.find((p) => p.id === 'federal-tax-credits')!;

/** The census's San Francisco rows of the bond lists as first held: round, number, name, homes, outcome. */
const CENSUS: [string, string, string, number, boolean | null][] = [
  ['2021-r1', 'CA-21-514', '78 Haight Street', 63, false],
  ['2021-r1', 'CA-21-515', '180 Jones Street', 70, false],
  ['2021-r1', 'CA-21-516', 'Hunters View Phase 3', 118, false],
  ['2021-r1', 'CA-21-517', 'Potrero Block B', 157, false],
  ['2021-r1', 'CA-21-518', 'Shirley Chisholm Village', 135, false],
  ['2021-r2', 'CA-21-583', 'Shirley Chisholm Village', 135, false],
  ['2021-r2', 'CA-21-584', '180 Jones Street', 70, false],
  ['2021-r2', 'CA-21-585', 'Hunters View Phase 3', 118, false],
  ['2021-r2', 'CA-21-586', 'Potrero Block B', 157, false],
  ['2021-r2', 'CA-21-587', 'Treasure Island Parcel C3.1', 138, false],
  ['2021-r2', 'CA-21-588', 'SFHA Scattered Sites', 69, true],
  ['2021-r2', 'CA-21-589', 'San Cristina', 58, false],
  ['2021-r3', 'CA-21-722', 'Shirley Chisholm Village', 135, false],
  ['2021-r3', 'CA-21-758', 'Hunters Point Shipyard Block 52 and 54', 112, false],
  ['2021-r3', 'CA-21-760', '600 7th Street', 221, false],
  ['2021-r3', 'CA-21-764', 'Sunnydale HOPE SF Block 3B', 90, false],
  ['2022-r1', 'CA-22-468', 'The Kelsey Civic Center', 112, false],
  ['2022-r1', 'CA-22-483', 'Hunters View Phase 3', 118, false],
  ['2022-r1', 'CA-22-499', 'Hunters Point Shipyard Block 52 and 54', 112, false],
  ['2022-r1', 'CA-22-501', 'Sunnydale HOPE SF Block 3B', 90, false],
  ['2022-r1', 'CA-22-503', '4200 Geary', 98, false],
  ['2022-r2', 'CA-22-540', 'Hunters Point Shipyard Block 52 and 54', 112, true],
  ['2022-r2', 'CA-22-570', '98 Franklin', 72, true],
  ['2022-r2', 'CA-22-574', '730 Stanyan', 160, true],
  ['2022-r2', 'CA-22-588', 'The Kelsey Civic Center', 112, false],
  ['2022-r2', 'CA-22-590', 'Hunters Point Shipyard Block 56', 73, true],
  ['2022-r2', 'CA-22-610', 'Balboa Reservoir Building E', 128, false],
  ['2022-r2', 'CA-22-624', 'Sunnydale HOPE SF Block 3A', 80, true],
  ['2022-r2', 'CA-22-627', 'Hunters View Phase 3', 118, true],
  ['2023-r2', 'CA-23-565', 'All Hallows Apartments', 157, null],
  ['2023-r2', 'CA-23-567', 'Transbay Block 2 West', 151, null],
  ['2023-r2', 'CA-23-569', 'La Salle Apartments', 145, null],
  ['2023-r2', 'CA-23-570', 'Shoreview Apartments', 156, null],
  ['2023-r2', 'CA-23-571', 'Bayview Apartments', 146, null],
  ['2023-r3', 'CA-23-624', '2550 Irving', 90, true],
  ['2023-r3', 'CA-23-629', 'Sierra Madre Apartments', 47, false],
  ['2023-r3', 'CA-23-630', '1633 Valencia', 146, true],
  ['2023-r3', 'CA-23-638', 'Transbay Block 2 Family', 184, true],
  ['2023-r3', 'CA-23-655', 'Lassen Apartments', 81, false],
  ['2023-r3', 'CA-23-660', 'All Hallows Apartments', 157, true],
  ['2023-r3', 'CA-23-661', 'Bayview Apartments', 146, true],
  ['2023-r3', 'CA-23-662', 'La Salle Apartments', 145, true],
  ['2023-r3', 'CA-23-664', 'Shoreview Apartments', 156, true],
  ['2024-r1', 'CA-24-463', '850 Turk Street', 92, null],
  ['2024-r1', 'CA-24-490', 'Golden Gate Avenue Phase 1 LIHTC', 55, null],
  ['2024-r1', 'CA-24-494', 'Sutter Street', 102, null],
  ['2024-r1', 'CA-24-535', 'Casa Adelante', 168, null],
  ['2024-r2', 'CA-24-653', '850 Turk Street', 92, true],
  ['2024-r2', 'CA-24-670', 'Balboa Reservoir - Building E', 128, true],
  ['2024-r2', 'CA-24-686', 'Sunnydale HOPE SF Block 9', 95, true],
  ['2024-r2', 'CA-24-719', 'Sunnydale HOPE SF Block 7', 89, true],
  ['2024-r2', 'CA-24-734', 'Mendelsohn House', 190, false],
  ['2024-r2', 'CA-24-737', 'Larkin Pine Senior Housing', 63, true],
  ['2024-r2', 'CA-24-745', '300 De Haro', 425, true],
  ['2024-r2', 'CA-24-767', '160 Freelon', 85, true],
  ['2025-r1', 'CA-25-446', '967 Mission', 95, true],
  ['2025-r2', 'CA-25-600', 'Balboa Reservoir - Building A', 159, true],
  ['2025-r2', 'CA-25-622', 'Bayshore Apartments', 119, false],
  ['2025-r2', 'CA-25-634', '2970 16th Street', 136, true],
  ['2025-r2', 'CA-25-639', 'Golden Gate Apartments', 72, false],
  ['2025-r2', 'CA-25-646', '960 Howard Street', 202, true],
  ['2025-r2', 'CA-25-648', '399 5th Street', 207, false],
  ['2025-r3', 'CA-25-786', 'Bayshore Apartments', 119, false],
  ['2025-r3', 'CA-25-796', 'Golden Gate Apartments', 72, true],
  ['2025-r3', 'CA-25-809', '1687 Market Residences', 94, true],
  ['2025-r3', 'CA-25-830', '321 Florida', 176, false],
  ['2026-r1', 'CA-26-526', 'Ocean Beach Apartments II', 91, false],
  ['2026-r2', 'CA-26-598', '506 China Basin', 165, true],
  ['2026-r2', 'CA-26-636', '1939 Market Street', 187, true],
  ['2026-r2', 'CA-26-637', 'Treasure Island E1.2 Senior', 100, true],
  ['2026-r2', 'CA-26-639', 'Ocean Beach Apartments II', 103, true],
  ['2026-r2', 'CA-26-642', 'Freedom West Senior', 115, true],
  ['2026-r2', 'CA-26-658', '772+758 Pacific Ave', 175, true],
  ['2026-r3', 'CA-26-741', 'Treasure Island IC4.3', 150, null],
  ['2026-r3', 'CA-26-748', 'Alexis Apartments', 206, null],
  ['2026-r3', 'CA-26-757', 'Martin Luther Tower', 121, null],
  ['2026-r3', 'CA-26-768', 'Rich Sorro Commons', 100, null]
];

/**
 * The rows whose outcome the lists read since the census move: 600 7th Street from the 2021
 * round 3 final list's waiting list (p.4), and the 2023 round 2 and 2024 round 1 final lists
 * Task 5 fetched.
 */
const MOVED: Record<string, boolean> = {
  'CA-21-760': true,
  'CA-23-565': false,
  'CA-23-567': true,
  'CA-23-569': false,
  'CA-23-570': false,
  'CA-23-571': false,
  'CA-24-463': false,
  'CA-24-490': true,
  'CA-24-494': true,
  'CA-24-535': true
};

/**
 * The census's AHSC rows (funding-rounds surveys/evidence-state.md §C, "San Francisco projects in
 * the downloaded lists"): awarded and not awarded per round. 1051 Mission is South San Francisco's.
 */
const AHSC_CENSUS: [string, string[], string[]][] = [
  [
    'state-ahsc-2022-r6',
    ['Balboa Reservoir', 'Sunnydale HOPE SF Block 3A', 'The Kelsey Civic Center'],
    ['Sunnydale HOPE SF Block 3B']
  ],
  [
    'state-ahsc-2023-r7',
    ['Balboa Building A (Balboa Gateway)', 'Transbay 2', '850 Turk Street'],
    // India Basin failed threshold (Appendix A Table 3, p.2): an application, not awarded.
    ['160 Freelon', 'India Basin']
  ],
  ['state-ahsc-2024-r8', ['160 Freelon', 'Sunnydale Block 7'], ['1939 Market Street']],
  ['state-ahsc-2025-r9', ['1939 Market', 'Treasure Island IC 4.3'], []]
];

const dayOf = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/**
 * The dataset date the live rounds compile at. The repo exposes no as-of constant: the live
 * calibration's asOf is computed from the build's inputs, so the tests share this one.
 */
const LIVE_AS_OF = dayOf('2026-11-27');

/** The live file compiled with the live pools (funding.json) and the live transcription rows. */
function liveModel() {
  const asOf = LIVE_AS_OF;
  const fundingPath = resolve(__dirname, '../../enrichment/funding.json');
  const funding = parseFundingFile(JSON.parse(readFileSync(fundingPath, 'utf8')), fundingPath);
  // One MOHCD row per income band: the pools do not depend on the rows' homes.
  const rows: RawRow[] = AMI_BANDS.map((b, i) => {
    const row: RawRow = {
      project_id: `B${i}`,
      general_housing_program: MOHCD_PROGRAM,
      project_type: 'New Construction',
      total_project_units: '1',
      mohcd_affordable_units: '1',
      ami_undeclared: '0'
    };
    for (const other of AMI_BANDS) row[other] = other === b ? '1' : '0';
    return row;
  });
  const dates = fundingDatesOf(JSON.parse(readFileSync(FUNDING_DATES_PATH, 'utf8')));
  const pools = baselineFunding(funding, rows, asOf, LIVE_CAL, dates, MOHCD_DAY).baselineFunding
    .pools;
  const awards = parseCtcacCsv(readFileSync(CTCAC_AWARDS_CSV, 'utf8'));
  return compileRounds(live(), pools, awards, { asOf, fixture: false }, ACCEPTED_CASES);
}

describe('the live rounds file', () => {
  it("the transcription's header names the stateAward column and its sha256", () => {
    const csv = readFileSync(CTCAC_AWARDS_CSV, 'utf8');
    expect(csv.split('\n')[1].endsWith(',stateAward,placedInService,parcel,address')).toBe(true);
    expect(readCtcacHeader(csv)?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses whole: the bond programme and its rider, AHSC, the housing programme and its rider', () => {
    const f = live();
    expect(f.programmes.map((p) => [p.id, p.rides, p.rulesFrom])).toEqual([
      ['federal-tax-credits', null, 'federal-tax-credits-2022-r2'],
      [
        'state-tax-credits',
        { on: 'federal-tax-credits', how: 'with' },
        'federal-tax-credits-2022-r2'
      ],
      ['state-ahsc', null, 'state-ahsc-2022-r6'],
      ['state-prop-1-2026', null, 'state-prop-1-2026-2019-r1'],
      [
        'state-mhp-general-fund-2026',
        { on: 'state-prop-1-2026', how: 'behind' },
        'state-prop-1-2026-2019-r1'
      ]
    ]);
    const rider = f.programmes.find((p) => p.id === 'state-mhp-general-fund-2026')!;
    expect([rider.rounds, rider.caps, rider.startWithin]).toEqual([[], [], null]);
    // A setting's words carry no count: the counts are the compile's. Years only.
    for (const s of f.settings) {
      expect(`${s.label} ${s.line}`.replace(/\b(?:19|20)\d{2}\b/g, '')).not.toMatch(/\d/);
    }
    expect(f.settings.map((s) => [s.id, s.label])).toEqual([
      ['today-holds', "Today's rules hold"],
      ['crunch-2021', 'The 2021 crunch returns']
    ]);
  });

  it("the bond rounds' San Francisco rows are the census's, but for the rows the final lists move", () => {
    const rows = bond().rounds.flatMap((r) =>
      r.sanFrancisco.map((x) => [r.id.slice('federal-tax-credits-'.length), x])
    );
    expect(rows.map(([round, x]) => [round, (x as { application: string }).application])).toEqual(
      CENSUS.map(([round, application]) => [round, application])
    );
    for (const [round, application, name, homes, outcome] of CENSUS) {
      const row = rows.find(
        ([r, x]) => r === round && (x as { application: string }).application === application
      )![1];
      expect(row).toEqual({
        application,
        name,
        homes,
        awarded: application in MOVED ? MOVED[application] : outcome
      });
    }
  });

  it("the statewide counts are the applicant lists' rows and the final lists' rows", () => {
    expect(bond().rounds.map((r) => [r.id, r.statewide])).toEqual([
      ['federal-tax-credits-2021-r1', { applications: 122, awards: 47 }],
      ['federal-tax-credits-2021-r2', { applications: 129, awards: 59 }],
      ['federal-tax-credits-2021-r3', { applications: 103, awards: 71 }],
      // 15 supplemental allocations left out of both (final list pp.1-2, "N/A - Supplemental")
      ['federal-tax-credits-2022-r1', { applications: 96, awards: 53 }],
      ['federal-tax-credits-2022-r2', { applications: 100, awards: 53 }],
      ['federal-tax-credits-2023-r1', { applications: 85, awards: 36 }],
      ['federal-tax-credits-2023-r2', { applications: 60, awards: 34 }],
      ['federal-tax-credits-2023-r3', { applications: 79, awards: 66 }],
      ['federal-tax-credits-2024-r1', { applications: 161, awards: 61 }],
      ['federal-tax-credits-2024-r2', { applications: 193, awards: 79 }],
      ['federal-tax-credits-2025-r1', { applications: 91, awards: 38 }],
      ['federal-tax-credits-2025-r2', { applications: 129, awards: 50 }],
      ['federal-tax-credits-2025-r3', { applications: 165, awards: 108 }],
      ['federal-tax-credits-2026-r1', { applications: 122, awards: 74 }],
      ['federal-tax-credits-2026-r2', { applications: 123, awards: 83 }],
      ['federal-tax-credits-2026-r3', null]
    ]);
  });

  it('no round holds a supplemental allocation of 2022 round 1 among its San Francisco rows', () => {
    const supplementals = new Set(SUPPLEMENTALS_2022_R1);
    const rows = bond().rounds.flatMap((r) => r.sanFrancisco.map((x) => x.application));
    expect(rows.filter((a) => supplementals.has(a))).toEqual([]);
    expect(SUPPLEMENTALS_2022_R1).toHaveLength(15);
  });

  it("the bond figures are the build's own, from the final lists", () => {
    const b = bond();
    const all = sfCounts(b.rounds);
    expect(all).toEqual({ applications: 77, decided: 73, awarded: 38 });
    expect(all.decided - all.awarded).toBe(35); // not awarded
    expect(all.applications - all.decided).toBe(4); // undecided: 2026 round 3
    const from = roundsFrom(b.rounds, b.rulesFrom);
    const fromIds = new Set(from.map((r) => r.id));
    const before = b.rounds.filter((r) => !fromIds.has(r.id));
    expect(sfCounts(before)).toEqual({ applications: 21, decided: 21, awarded: 2 });
    expect(
      before.flatMap((r) => r.sanFrancisco.filter((x) => x.awarded).map((x) => x.application))
    ).toEqual(['CA-21-588', 'CA-21-760']);
    expect(sfCounts(from)).toEqual({ applications: 56, decided: 52, awarded: 36 });
    expect(crunchMultiple(b)).toBe(DESIGN_BOND_FIGURES.crunch); // 0.137566
  });

  it('the cross-check with the transcription and the accepted cases has no mismatch', () => {
    const awards = parseCtcacCsv(readFileSync(CTCAC_AWARDS_CSV, 'utf8'));
    const check = ctcacCheck(live(), awards, ACCEPTED_CASES);
    expect(check.mismatches).toEqual([]);
    expect(check.accepted).toHaveLength(1);
    expect(check.accepted[0]).toMatch(/^accepted: CA-22-570 in federal-tax-credits-2022-r2/);
  });
  it("AHSC's San Francisco rows are the census's, from the score files' outcomes", () => {
    const ahsc = live().programmes.find((p) => p.id === 'state-ahsc')!;
    expect(
      ahsc.rounds.map((r) => [
        r.id,
        r.sanFrancisco.filter((x) => x.awarded).map((x) => x.name),
        r.sanFrancisco.filter((x) => x.awarded === false).map((x) => x.name)
      ])
    ).toEqual(AHSC_CENSUS);
    expect(ahsc.rounds.map((r) => [r.id, r.statewide])).toEqual([
      // 2111 Firestone withdrew (Attachment A p.3): in no count.
      ['state-ahsc-2022-r6', { applications: 53, awards: 37 }],
      // 36 scored, and Table 3's four failed threshold and one ineligible.
      ['state-ahsc-2023-r7', { applications: 41, awards: 21 }],
      // 37 scored and Table 3's four failed threshold; the staff report says 21 awards.
      ['state-ahsc-2024-r8', { applications: 41, awards: 24 }],
      // The score file's blank-workbook row, Moody Ridge, left out.
      ['state-ahsc-2025-r9', { applications: 46, awards: 21 }]
    ]);
    expect(ahsc.rounds.flatMap((r) => r.sanFrancisco.map((x) => x.name))).not.toContain(
      '1051 Mission Affordable'
    );
  });

  it('the method states tier 2 for the housing programme\u2019s last cap and tier 1 for the others', () => {
    const m = liveModel();
    const prop1 = m.programmes.find((p) => p.pool === 'state-prop-1-2026')!.provenance.method;
    expect(prop1).toMatch(/caps and the deadline are tier 1/);
    expect(prop1).toMatch(/cap from 2026-08-12 is tier 2, an inference/);
    const bond = m.programmes.find((p) => p.closes)!.provenance.method;
    expect(bond).not.toMatch(/is tier 2, an inference/);
  });

  it("the housing programme's rounds, the 2026 gap round among them, every list held", () => {
    const prop1 = live().programmes.find((p) => p.id === 'state-prop-1-2026')!;
    expect(prop1.rounds.map((r) => [r.id, r.statewide])).toEqual([
      ['state-prop-1-2026-2019-r1', { applications: 97, awards: 24 }],
      ['state-prop-1-2026-2020-r2', { applications: 62, awards: 24 }],
      ['state-prop-1-2026-2021-r3', { applications: 79, awards: 17 }],
      ['state-prop-1-2026-2022-r4', { applications: 88, awards: 20 }],
      ['state-prop-1-2026-2023-r1', { applications: 231, awards: 72 }],
      ['state-prop-1-2026-2024-r2', { applications: 241, awards: 52 }],
      ['state-prop-1-2026-2025-r3', { applications: 165, awards: 30 }],
      ['state-prop-1-2026-2026-r4', { applications: 23, awards: 20 }]
    ]);
    const r2 = prop1.rounds.find((r) => r.id === 'state-prop-1-2026-2024-r2')!;
    expect(r2.source.label).toMatch(
      /"INELIGIBLE OR WITHDREW" that asked for an amount are counted, as the list cannot tell an ineligible application from a withdrawn one/
    );
    const gap = prop1.rounds.find((r) => r.id === 'state-prop-1-2026-2026-r4')!;
    expect(gap.sanFrancisco).toEqual([]);
    expect(gap.source.label).toMatch(/release of 2026-08-11/);
    expect(sfCounts(prop1.rounds)).toEqual({ applications: 24, decided: 24, awarded: 10 });
  });
  it('compiled with the live pools and transcription, the rider behind is empty at 0 of 0', () => {
    const model = liveModel();
    expect(model.programmes.map((p) => p.pool)).toEqual([
      'federal-tax-credits',
      'state-tax-credits',
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026'
    ]);
    const rider = model.programmes.find((p) => p.pool === 'state-mhp-general-fund-2026')!;
    expect(rider).toMatchObject({
      rides: { on: 'state-prop-1-2026', how: 'behind' },
      recorded: [],
      yearly: [],
      leadDays: 0,
      odds: { awarded: 0, decided: 0 },
      caps: [],
      startWithin: null
    });
  });
  it("MHP round 2's award day is its list file's saved date, with the page captures", () => {
    const prop1 = live().programmes.find((p) => p.id === 'state-prop-1-2026')!;
    const r2 = prop1.rounds.find((r) => r.id === 'state-prop-1-2026-2020-r2')!;
    expect(r2.awarded).toBe(Date.parse('2020-06-26T00:00:00Z') / 86_400_000);
    expect(r2.source.label).toMatch(/the list file's own saved date/);
    expect(r2.source.label).toMatch(/did not show the list on 2 July 2020/);
    expect(r2.source.label).toMatch(/showed it by 28 August 2020/);
  });

  it("AHSC round 8 counts the 24 awards of the score file and the Council's table", () => {
    const ahsc = live().programmes.find((p) => p.id === 'state-ahsc')!;
    expect(ahsc.rounds.find((r) => r.id === 'state-ahsc-2024-r8')!.statewide).toEqual({
      applications: 41,
      awards: 24
    });
  });

  it('AHSC round 7: 41 applications, India Basin a fifth San Francisco row, not awarded', () => {
    const r7 = live()
      .programmes.find((p) => p.id === 'state-ahsc')!
      .rounds.find((r) => r.id === 'state-ahsc-2023-r7')!;
    expect(r7.statewide).toEqual({ applications: 41, awards: 21 });
    expect(r7.sanFrancisco).toHaveLength(5);
    expect(r7.sanFrancisco.filter((x) => x.awarded)).toHaveLength(3);
    expect(r7.sanFrancisco.find((x) => x.name === 'India Basin')).toMatchObject({
      awarded: false
    });
    const ahsc = liveModel().programmes.find((p) => p.pool === 'state-ahsc')!;
    expect(ahsc.odds).toEqual({ awarded: 10, decided: 14 });
  });

  it("capOn: the gap notice's limit on its own round, the combined notice's again after", () => {
    const file = live().programmes.find((p) => p.id === 'state-prop-1-2026')!;
    const gapDay = file.rounds.find((r) => r.id === 'state-prop-1-2026-2026-r4')!.awarded;
    const prop1 = liveModel().programmes.find((p) => p.pool === 'state-prop-1-2026')!;
    // The latest combined notice's limit, already in the caps: the 2023 Super NOFA's entry, which
    // the 2025 notice (Round 3, p.19) keeps.
    const combined = file.caps.find((c) => c.source.label.startsWith('2023 Super NOFA'))!;
    expect(combined.dollars).toBe(50_000_000);
    expect(capOn(prop1, gapDay)).toBe(15_000_000);
    expect(capOn(prop1, Date.parse('2028-06-15T00:00:00Z') / 86_400_000)).toBe(combined.dollars);
    const last = file.caps[file.caps.length - 1];
    expect(last.from).toBe(gapDay + 1);
    expect(last.source.label).toMatch(/^Tier 2, an inference/);
    expect(last.source.label).toMatch(/2026 MHP Gap NOFA/);
    expect(last.source.label).toMatch(/2025 Super NOFA/);
  });
});

/**
 * Each City call as its own document prints it: id, the document's name, issued, dollars, cap per
 * home, smallest and largest site, and the sites with their acquisition dollars.
 */
const CITY_CALLS: [
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
  number | null,
  [string, number | null][]
][] = [
  [
    'city-2016-upper-yard-rfq',
    'Balboa Park Upper Yard RFQ (2016)',
    '2016-04-11',
    2_000_000,
    250_000,
    null,
    null,
    [['Balboa Park Upper Yard', 6_150_000]]
  ],
  [
    'city-2016-490-south-van-ness-rfq',
    '490 South Van Ness Avenue RFQ (2016)',
    '2016-05-20',
    2_000_000,
    250_000,
    null,
    null,
    [['490 South Van Ness Avenue', null]]
  ],
  [
    'city-2017-octavia-rsu-rfp',
    'Octavia Boulevard Parcels R, S and U RFP (2017)',
    '2017-06-19',
    2_000_000,
    null,
    null,
    null,
    []
  ],
  [
    'city-2017-4th-and-folsom-rfp',
    '266 4th Street (4th and Folsom) RFP (2017)',
    '2017-08-25',
    2_000_000,
    250_000,
    null,
    90,
    []
  ],
  [
    'city-2017-francis-scott-key-annex-rfp',
    'Francis Scott Key Annex educator RFP (2017)',
    '2017-10-03',
    3_000_000,
    null,
    100,
    null,
    [['1360 43rd Avenue', null]]
  ],
  [
    'city-2017-1064-mission-rfq',
    '1064-1068 Mission Street RFQ (2017)',
    '2017-10-10',
    3_000_000,
    null,
    null,
    250,
    [['1064 Mission Street', null]]
  ],
  [
    'city-2019-180-jones-rfq',
    '180 Jones Street RFQ (2019)',
    '2019-03-15',
    13_950_000,
    null,
    60,
    null,
    [['180 Jones Street', null]]
  ],
  [
    'city-2019-600-7th-rfq',
    '600 7th Street RFQ (2019)',
    '2019-05-17',
    null,
    null,
    150,
    null,
    [['600 7th Street', null]]
  ],
  [
    'city-2019-730-stanyan-rfq',
    '730 Stanyan Street RFQ (2019)',
    '2019-09-10',
    null,
    null,
    120,
    null,
    [['730 Stanyan Street', 15_900_000]]
  ],
  [
    'city-2019-laguna-honda-rfq',
    'Laguna Honda Hospital Campus RFQ (2019)',
    '2019-11-18',
    null,
    null,
    null,
    null,
    [['Laguna Honda Hospital Senior Housing', null]]
  ],
  [
    'city-2019-prop-a-nofa',
    '2019 Prop A Acquisition and Predevelopment NOFA',
    '2019-12-27',
    30_000_000,
    null,
    null,
    null,
    [
      ['4200 Geary Boulevard', 10_500_000],
      ['2550 Irving Street', 9_000_000]
    ]
  ],
  [
    'city-2020-homeownership-nofa',
    '2020 Affordable Homeownership NOFA',
    '2020-11-05',
    1_500_000,
    null,
    null,
    null,
    []
  ],
  [
    'city-2020-multisite-rfq',
    'Multisite RFQ (2020)',
    '2020-11-30',
    null,
    250_000,
    null,
    null,
    [
      ['772 Pacific Avenue', null],
      ['967 Mission Street', null],
      ['1939 Market Street', 12_000_000],
      ['1515 South Van Ness Avenue', null],
      ['88 Bluxome Street', null],
      ['Pier 70 Parcel C2A', null],
      ['160 Freelon Street', null],
      ['71 Boardman Place', null],
      ['725 Harrison Street', null]
    ]
  ],
  [
    'city-2022-families-nofa',
    '2022 NOFA for Families including Families Experiencing Homelessness',
    '2022-04-25',
    16_000_000,
    250_000,
    null,
    null,
    [['2530 18th Street', 7_000_000]]
  ],
  [
    'city-2023-site-acquisition-nofa',
    '2023 Site Acquisition and Predevelopment NOFA',
    '2023-01-27',
    66_500_000,
    350_000,
    null,
    null,
    [
      ['1234 Great Highway', 23_348_500],
      ['650 Divisadero Street', 12_250_000],
      ['250 Laguna Honda Boulevard', 5_500_000],
      ['3300 Mission Street', 3_850_000],
      ['249 Pennsylvania Avenue', null]
    ]
  ],
  [
    'city-2023-educator-nofa',
    '2023 Educator Housing NOFA',
    '2023-02-24',
    32_000_000,
    350_000,
    null,
    null,
    [
      ['750 Golden Gate Avenue', null],
      ['2205 Mission Street', null]
    ]
  ],
  [
    'city-2023-1979-mission-rfq',
    '1979 Mission Street RFQ (2023)',
    '2023-08-03',
    null,
    300_000,
    null,
    null,
    [['1979 Mission Street', null]]
  ],
  [
    'city-2024-western-addition-senior-nofa',
    '2024 Western Addition Senior Rental NOFA',
    '2024-05-13',
    3_000_000,
    200_000,
    80,
    null,
    []
  ],
  [
    'city-2024-state-land-family-nofa',
    '2024 Family Rental on State-Owned Land NOFA',
    '2024-05-23',
    5_000_000,
    55_000,
    80,
    null,
    [['850 Turk Street', null]]
  ]
];

/** The calls left out, each with the reason its own document gives. */
const LEFT_OUT: { call: string; why: string }[] = [
  {
    call: 'Housing for a Healthy California PSH RFP (2021)',
    why:
      'no call for new homes: its "Project Type: Rehabilitation of under-utilized permanent ' +
      'supportive housing" (MOHCD HHC RFP of April 29, 2021, p.2)'
  },
  {
    call: 'Interim-use RFPs (180 Jones, 600 7th, 967 Mission)',
    why: 'no call for building money: they lease vacant sites for uses until construction'
  },
  {
    call: '2022 9% tax credit queue RFP',
    why: "no call for building money: it ranks projects for San Francisco's 9% credit set-aside"
  },
  {
    call: '2024 Prop A bond programmes',
    why: "no call: the bond's spending programmes, its first issuance lent to pipeline projects"
  },
  {
    call: '2025 Prop A RFI, victims and survivors housing',
    why: 'no call for new affordable homes: an unscored request for information on transitional housing'
  },
  {
    call: '2026 Affordable Housing Opportunity Fund NOFA (Prop G)',
    why: 'no call for building money: rent-subsidy grants to existing affordable sites'
  },
  {
    call: '2026 Midtown Park Apartments RFQ',
    why: 'no call for new homes: the rehabilitation of a 140-unit City-owned property'
  }
];

/** A call's printed name with its year dropped, lower case: how a left-out entry would name it. */
const nameKey = (name: string): string =>
  name
    .replace(/\s*\((?:19|20)\d{2}\)$/, '')
    .replace(/^(?:19|20)\d{2}\s+/, '')
    .toLowerCase();

const callOf = (id: string) => live().cityCalls.find((c) => c.id === id)!;

describe("the live file's City calls", () => {
  it('holds each call for new affordable homes, every one found, as its own document prints it', () => {
    const calls = live().cityCalls;
    expect(
      calls.map((c) => [
        c.id,
        c.issued,
        c.dollars,
        c.perHomeCap,
        c.minHomes,
        c.maxHomes,
        c.sites.map((s) => [s.name, s.acquisitionDollars])
      ])
    ).toEqual(
      CITY_CALLS.map(([id, , issued, dollars, cap, min, max, sites]) => [
        id,
        dayOf(issued),
        dollars,
        cap,
        min,
        max,
        sites
      ])
    );
  });

  it("names a site's record by an AFF: id (project-records fills them), and cites each call's pages", () => {
    const calls = live().cityCalls;
    for (const s of calls.flatMap((c) => c.sites)) {
      if (s.record !== null) expect(s.record).toMatch(/^AFF:/);
    }
    for (const c of calls) {
      expect(c.source.url).toMatch(/^https:\/\//);
      expect(c.source.label).toMatch(/PDF p\.\d+/);
      expect(c.source.retrieved).toMatch(/^2026-11-2[89]$/);
    }
  });

  it('names each document left out with the reason it gives, and none of them is a held call', () => {
    expect(CITY_CALLS_LEFT_OUT).toEqual(LEFT_OUT);
    const held = new Set(CITY_CALLS.map(([, name]) => nameKey(name)));
    expect(CITY_CALLS_LEFT_OUT.filter((c) => held.has(nameKey(c.call)))).toEqual([]);
    // The check bites: a held call's name, entered as left out, is caught.
    expect(held.has(nameKey('1064-1068 Mission Street RFQ'))).toBe(true);
  });

  it("4th and Folsom's dollars are its predevelopment offer, named so in its source", () => {
    const c = callOf('city-2017-4th-and-folsom-rfp');
    expect(c.dollars).toBe(2_000_000);
    expect(c.source.label).toMatch(/predevelopment/i);
    expect(c.source.label).toContain('up to $2,000,000 in predevelopment funding');
  });

  it('every call names what its money is for, or says its document prints no sum', () => {
    const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
    for (const c of live().cityCalls) {
      if (c.dollars === null) expect(c.source.label).toContain('Dollars: no sum printed');
      else expect(c.source.label).toContain(`Dollars: ${usd(c.dollars)} for `);
    }
  });

  it("the acquisition calls keep their sums, each with its use in the document's words", () => {
    const prop = callOf('city-2019-prop-a-nofa');
    expect(prop.dollars).toBe(30_000_000);
    expect(prop.source.label).toContain('"Acquisition and Predevelopment Financing"');
    const home = callOf('city-2020-homeownership-nofa');
    expect(home.dollars).toBe(1_500_000);
    expect(home.source.label).toContain('"acquisition and predevelopment funding" (PDF p.2)');
    const site = callOf('city-2023-site-acquisition-nofa');
    expect(site.dollars).toBe(66_500_000);
    expect(site.source.label).toContain('"for site acquisition and predevelopment"');
  });

  it('the five site calls offer their predevelopment sums', () => {
    const ids = [
      'city-2016-upper-yard-rfq',
      'city-2016-490-south-van-ness-rfq',
      'city-2017-octavia-rsu-rfp',
      'city-2017-francis-scott-key-annex-rfp',
      'city-2017-1064-mission-rfq'
    ];
    expect(
      ids.map((id) => [id, callOf(id).dollars, /predevelopment/i.test(callOf(id).source.label)])
    ).toEqual([
      ['city-2016-upper-yard-rfq', 2_000_000, true],
      ['city-2016-490-south-van-ness-rfq', 2_000_000, true],
      ['city-2017-octavia-rsu-rfp', 2_000_000, true],
      ['city-2017-francis-scott-key-annex-rfp', 3_000_000, true],
      ['city-2017-1064-mission-rfq', 3_000_000, true]
    ]);
  });

  it("1979 Mission's cap is the multi-bedroom one, the studio cap in its source", () => {
    const c = callOf('city-2023-1979-mission-rfq');
    expect(c.perHomeCap).toBe(300_000);
    expect(c.source.label).toContain('$200,000 per studio/PSH');
  });

  it('the 2024 calls name a smallest site and, 120 being only preferred, no largest', () => {
    for (const id of [
      'city-2024-western-addition-senior-nofa',
      'city-2024-state-land-family-nofa'
    ]) {
      const c = callOf(id);
      expect([c.minHomes, c.maxHomes]).toEqual([80, null]);
      expect(c.source.label).toContain('with up to 120 units preferred');
    }
  });

  it("acquisition dollars: the City's price, else its acquisition loan; evaluation costs give null", () => {
    const site = (id: string, name: string) => callOf(id).sites.find((s) => s.name === name)!;
    // A price the City paid.
    expect(site('city-2016-upper-yard-rfq', 'Balboa Park Upper Yard').acquisitionDollars).toBe(
      6_150_000
    );
    // No price printed: the City's acquisition loan.
    expect(site('city-2023-site-acquisition-nofa', '1234 Great Highway').acquisitionDollars).toBe(
      23_348_500
    );
    expect(callOf('city-2023-site-acquisition-nofa').source.label).toContain(
      '"MOHCD Acquisition Cost: $23,348,500"'
    );
    // Only an evaluation's cost lines, no price or City loan for the site: null.
    expect(site('city-2023-educator-nofa', '2205 Mission Street').acquisitionDollars).toBeNull();
  });
});

describe('the whole live file compiled', () => {
  const awards = () => parseCtcacCsv(readFileSync(CTCAC_AWARDS_CSV, 'utf8'));

  it('prints accepted cases, undecided awards, the bond figures matching and the calls left out', () => {
    const file = live();
    const model = liveModel();
    const check = ctcacCheck(file, awards(), ACCEPTED_CASES);
    const ctx = { asOf: LIVE_AS_OF, fixture: false };
    const text = roundsReport(file, model, ctx, check).join('\n');
    expect(check.accepted.length).toBeGreaterThan(0);
    for (const a of check.accepted) expect(text).toContain(`  - ${a}`);
    // No 4% award of the transcription falls on a row of 2026 round 3, the one undecided round.
    expect(check.undecided).toEqual([]);
    expect(text).toMatch(/whose bond row is undecided[^\n]*\n {2}- none\n/);
    const bondFigures = text.split('\n').filter((l) => / build .*, design /.test(l));
    expect(bondFigures).toHaveLength(7);
    for (const l of bondFigures) expect(l).toMatch(/: matches$/);
    expect(text).toMatch(/- City calls left out:\n/);
    for (const c of CITY_CALLS_LEFT_OUT) expect(text).toContain(`  - ${c.call}: ${c.why}`);
  });

  it('parses through parseCalibration beside miniAffordableModel()', () => {
    const model = liveModel();
    const cal = parseCalibration(miniCalibrationWith(model));
    expect(cal.rounds).toEqual(model);
  });

  it('decides at least one application in every programme but the one behind', () => {
    const model = liveModel();
    const holders = model.programmes.filter((p) => p.rides?.how !== 'behind');
    expect(holders.map((p) => p.pool)).toEqual([
      'federal-tax-credits',
      'state-tax-credits',
      'state-ahsc',
      'state-prop-1-2026'
    ]);
    for (const p of holders) expect(p.odds.decided).toBeGreaterThanOrEqual(1);
  });
});
