import { describe, expect, it } from 'vitest';
import type { AffordableModel, Pathway, Provenance } from '../../../src/lib/timelapse/types';
import type { Spell } from '../../lib/fzp-cal/types';
import { MONTH_DAYS } from '../../../src/lib/timelapse/time';
import type { RoundsFile } from '../../enrichment/rounds-schema';
import { isoOf } from '../../project-records/parse';
import type {
  AffordableRecord,
  LoanKind,
  RecordedApplication
} from '../../lib/affordable-records/types';
import {
  bondAwards,
  checkApplications,
  affordableTransitions,
  closingDaysOf,
  fitAffordable,
  fixtureProvenance,
  GAP_LOAN_READING,
  phaseGapsOf,
  roundYear
} from '../../lib/fzp-cal/affordable-fit';
import { miniAffordableRecords, miniRoundsFile } from '../fixtures/affordable-mini';

const ASOF = 20742;
const live = { asOf: ASOF, fixture: false };

/** The mini records with record 4's gap loan moved into the five years to ASOF. */
function recent(): AffordableRecord[] {
  return miniAffordableRecords().map((r) =>
    r.id === 'AFF:F-4'
      ? { ...r, loans: [{ kind: 'finalGap' as const, day: ASOF - 400, dollars: 9_000_000 }] }
      : r
  );
}

function patch(
  records: AffordableRecord[],
  id: string,
  f: (r: AffordableRecord) => AffordableRecord
): AffordableRecord[] {
  return records.map((r) => (r.id === id ? f(r) : r));
}

function withStart(records: AffordableRecord[], id: string, day: number): AffordableRecord[] {
  return patch(records, id, (r) => ({ ...r, days: { ...r.days, constructionStart: day } }));
}

function bare(id: string, patchWith: Partial<AffordableRecord> = {}): AffordableRecord {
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
    ...patchWith
  };
}

/** recent() with every acquired day cleared, plus n records acquired on 18000 and started 400·(k + 1) later. */
function timed(n: number): AffordableRecord[] {
  const cleared = recent().map((r) => ({ ...r, days: { ...r.days, acquired: null } }));
  const added = Array.from({ length: n }, (_, k) =>
    bare(`AFF:T-${k}`, {
      days: {
        acquired: 18000,
        entitled: null,
        permitIssued: null,
        constructionStart: 18000 + 400 * (k + 1),
        placedInService: null
      }
    })
  );
  return [...cleared, ...added];
}

function withHomes(records: AffordableRecord[], homes: Record<string, number>): AffordableRecord[] {
  return records.map((r) => (r.id in homes ? { ...r, homes: homes[r.id] } : r));
}

function phase(
  id: string,
  site: string,
  permitIssued: number | null,
  constructionStart: number | null
): AffordableRecord {
  return bare(id, {
    site,
    days: {
      acquired: null,
      entitled: null,
      permitIssued,
      constructionStart,
      placedInService: null
    }
  });
}

/** Site A: three phases with permits; site B: one start with a permit, one without, one with neither. */
function sites(): AffordableRecord[] {
  return [
    phase('AFF:A-2', 'Site A', 19300, null),
    phase('AFF:A-1', 'Site A', 19000, 19200),
    phase('AFF:A-3', 'Site A', 19900, null),
    phase('AFF:B-1', 'Site B', 19400, 19500),
    phase('AFF:B-2', 'Site B', null, 19800),
    phase('AFF:B-3', 'Site B', null, null)
  ];
}

function withoutLoans(records: AffordableRecord[], kind: LoanKind): AffordableRecord[] {
  return records.map((r) => ({ ...r, loans: r.loans.filter((l) => l.kind !== kind) }));
}

function withCallRecord(file: RoundsFile, record: string | null): RoundsFile {
  return {
    ...file,
    cityCalls: file.cityCalls.map((c) => ({
      ...c,
      sites: c.sites.map((s) => ({ ...s, record }))
    }))
  };
}

function app(programme: string, round: string): RecordedApplication {
  return { programme, round, outcome: 'notAwarded', dollars: null, day: null };
}

function withApplication(
  records: AffordableRecord[],
  id: string,
  a: RecordedApplication
): AffordableRecord[] {
  return patch(records, id, (r) => ({ ...r, applications: [...r.applications, a] }));
}

/** Adds an awarded bond application on `awardDay` and sets the construction start. */
function withAward(
  records: AffordableRecord[],
  id: string,
  round: string,
  awardDay: number,
  startDay: number
): AffordableRecord[] {
  const a: RecordedApplication = {
    programme: 'federal-tax-credits',
    round,
    outcome: 'awarded',
    dollars: 15_000_000,
    day: awardDay
  };
  return withStart(withApplication(records, id, a), id, startDay);
}

function withAwardDay(
  records: AffordableRecord[],
  id: string,
  day: number | null
): AffordableRecord[] {
  return patch(records, id, (r) => ({
    ...r,
    applications: r.applications.map((a) =>
      a.programme === 'federal-tax-credits' && a.outcome === 'awarded' ? { ...a, day } : a
    )
  }));
}

/** Gap loans: preliminary on ASOF − 900, final on ASOF − 400, additional on ASOF − 300. */
function gapLoans(
  preliminary: number | null,
  final: number | null,
  additional: number | null
): AffordableRecord['loans'] {
  const loans: AffordableRecord['loans'] = [];
  if (preliminary !== null)
    loans.push({ kind: 'preliminaryGap', day: ASOF - 900, dollars: preliminary });
  if (final !== null) loans.push({ kind: 'finalGap', day: ASOF - 400, dollars: final });
  if (additional !== null)
    loans.push({ kind: 'additionalGap', day: ASOF - 300, dollars: additional });
  return loans;
}

function withGapLoans(
  records: AffordableRecord[],
  id: string,
  preliminary: number | null,
  final: number | null,
  additional: number | null
): AffordableRecord[] {
  return patch(records, id, (r) => ({ ...r, loans: gapLoans(preliminary, final, additional) }));
}

/** Every object in the model with a tier. */
function provenancesOf(m: AffordableModel): Provenance[] {
  const out: Provenance[] = [];
  const walk = (v: unknown) => {
    if (v === null || typeof v !== 'object') return;
    if ('tier' in v) out.push(v as Provenance);
    for (const x of Object.values(v)) walk(x);
  };
  walk(m);
  return out;
}

describe('fitAffordable: the records alone', () => {
  it('pairs each bond award with its construction start', () => {
    const m = fitAffordable(recent(), [], miniRoundsFile(), live);
    expect(m.closingDays.days).toEqual([50, 50]);
    expect(m.closingDays.provenance.n).toBe(2);
  });

  it('leaves a negative closing lag out and counts it', () => {
    // record 3 starts on 19000, before its award on 19050
    expect(closingDaysOf(withStart(recent(), 'AFF:F-3', 19000))).toEqual({
      days: [50],
      negative: 1
    });
  });

  it('divides total loan dollars by total homes', () => {
    const m = fitAffordable(recent(), [], miniRoundsFile(), live);
    expect(m.predevelopmentPerHome.dollars).toBeCloseTo(2_000_000 / 60, 6);
    // record 2's loan, and the call's 4,000,000 for record 1's site, which has no acquisition loan
    expect(m.acquisitionPerHome.dollars).toBeCloseTo(8_000_000 / 120, 6);
    expect(m.gapPerHome.dollars).toBe(150_000);
    expect(m.gapPerHome.provenance.n).toBe(1);
  });

  it("takes a record's gap commitment: the final gap loan over the preliminary, plus any additional", () => {
    // record 4: preliminary 5,000,000, final 9,000,000, additional 1,000,000, all in the window
    const all = withGapLoans(recent(), 'AFF:F-4', 5_000_000, 9_000_000, 1_000_000);
    expect(fitAffordable(all, [], miniRoundsFile(), live).gapPerHome.dollars).toBeCloseTo(
      10_000_000 / 60,
      6
    );
    const preliminary = withGapLoans(recent(), 'AFF:F-4', 5_000_000, null, null);
    expect(fitAffordable(preliminary, [], miniRoundsFile(), live).gapPerHome.dollars).toBeCloseTo(
      5_000_000 / 60,
      6
    );
  });

  it("adds a gap record's predevelopment and acquisition loans to its gap commitment", () => {
    const rs = patch(recent(), 'AFF:F-4', (r) => ({
      ...r,
      loans: [
        { kind: 'acquisition', day: 18000, dollars: 3_000_000 },
        { kind: 'predevelopment', day: 18500, dollars: 1_000_000 },
        ...r.loans
      ]
    }));
    const m = fitAffordable(rs, [], miniRoundsFile(), live);
    expect(m.gapPerHome.dollars).toBeCloseTo(13_000_000 / 60, 6);
  });

  it('leaves out a gap record whose latest gap loan is older than five years', () => {
    const old = withGapLoans(recent(), 'AFF:F-4', null, null, null);
    const rs = patch(old, 'AFF:F-4', (r) => ({
      ...r,
      loans: [{ kind: 'finalGap', day: ASOF - 5 * 366, dollars: 9_000_000 }]
    }));
    expect(() => fitAffordable(rs, [], miniRoundsFile(), live)).toThrow(/gapPerHome/);
  });

  it('takes 6 years at tier 1 with 9 records and the median with 10', () => {
    const nine = fitAffordable(timed(9), [], miniRoundsFile(), live).yearsToConstruction;
    expect(nine.years).toBe(6);
    expect(nine.provenance.tier).toBe(1);
    const ten = fitAffordable(timed(10), [], miniRoundsFile(), live).yearsToConstruction;
    expect(ten.years).toBeCloseTo(2200 / (12 * MONTH_DAYS), 9);
    expect(ten.provenance.n).toBe(10);
  });

  it('bounds a call by its smallest selected site and the largest City-backed new building', () => {
    // record 4 holds 120 homes and an award; record 3, own, holds 300 and is not City-backed
    const m = fitAffordable(
      withHomes(recent(), { 'AFF:F-4': 120, 'AFF:F-3': 300 }),
      [],
      miniRoundsFile(),
      live
    );
    expect([m.call.minHomes, m.call.maxHomes]).toEqual([60, 120]);
  });

  it('writes call.homes: each selected record once, ascending, the list minHomes is taken over', () => {
    // A second call names record 4 (120 homes), record 1 again, a site with no record and an
    // unknown record: only records 1 and 4 count, each once.
    const file = miniRoundsFile();
    const [first] = file.cityCalls;
    const second = {
      ...first,
      id: 'city-call-2024',
      sites: [
        { name: 'Large site', record: 'AFF:F-4', acquisitionDollars: null },
        { name: 'Same site', record: 'AFF:F-1', acquisitionDollars: null },
        { name: 'No record', record: null, acquisitionDollars: null },
        { name: 'Unknown', record: 'AFF:NOPE', acquisitionDollars: null }
      ]
    };
    const m = fitAffordable(
      withHomes(recent(), { 'AFF:F-4': 120 }),
      [],
      { ...file, cityCalls: [second, first] },
      live
    );
    expect(m.call.homes).toEqual([60, 120]);
    expect(m.call.minHomes).toBe(m.call.homes![0]);
    expect(m.call.provenance.method).toContain('2 records the City calls selected');
  });

  it('ignores a larger City-backed building that holds no award, a null origin included', () => {
    const noAward = bare('AFF:X-1', { homes: 400, origin: 'call', newConstruction: true });
    const nullOrigin = bare('AFF:X-2', { homes: 500, origin: null, newConstruction: true });
    const m = fitAffordable(
      withHomes([...recent(), noAward, nullOrigin], { 'AFF:F-4': 120, 'AFF:F-2': 250 }),
      [],
      miniRoundsFile(),
      live
    );
    expect(m.call.maxHomes).toBe(120);
    expect(m.call.provenance.method).toContain('hold a bond and credit award');
  });

  it("counts sponsors' own buildings awarded since 2018", () => {
    const m = fitAffordable(recent(), [], miniRoundsFile(), live);
    expect(m.own.homes).toEqual([60]);
    expect(m.own.perYear).toBeCloseTo(1 / 9, 12);
  });

  it('measures the phase gap by permit days where every record of the site has one, else by starts', () => {
    const g = phaseGapsOf(sites());
    expect(g).toEqual({ days: [300, 600, 300], byPermit: 2, byStart: 1 });
  });

  it('pairs the latest award that has a day when a later award has none', () => {
    const later: RecordedApplication = {
      programme: 'federal-tax-credits',
      round: 'federal-tax-credits-2024-r1',
      outcome: 'awarded',
      dollars: null,
      day: null
    };
    const rs = withApplication(recent(), 'AFF:F-4', later);
    expect(closingDaysOf(rs)).toEqual({ days: [50, 50], negative: 0 });
  });

  it("spans closingDays' window over the kept records only", () => {
    // record 3's negative lag is left out, so only record 4's start (19500) is in the window
    const m = fitAffordable(withStart(recent(), 'AFF:F-3', 19000), [], miniRoundsFile(), live);
    expect(m.closingDays.provenance.n).toBe(1);
    expect(m.closingDays.provenance.window).toEqual([isoOf(19500), isoOf(19500)]);
  });

  it('counts the records whose start precedes acquisition and leaves them out of the ten', () => {
    const backwards = bare('AFF:T-back', {
      days: {
        acquired: 19000,
        entitled: null,
        permitIssued: null,
        constructionStart: 18500,
        placedInService: null
      }
    });
    const nine = fitAffordable([...timed(9), backwards], [], miniRoundsFile(), live);
    expect(nine.yearsToConstruction.years).toBe(6);
    expect(nine.yearsToConstruction.provenance.method).toMatch(/less 1 whose construction start/);
    const ten = fitAffordable([...timed(10), backwards], [], miniRoundsFile(), live);
    expect(ten.yearsToConstruction.provenance.n).toBe(10);
    expect(ten.yearsToConstruction.provenance.method).toMatch(/less 1 whose construction start/);
  });

  it("counts the call's distinct records once", () => {
    // named: record 1; City-backed new buildings holding an award: record 4
    const m = fitAffordable(recent(), [], miniRoundsFile(), live);
    expect(m.call.provenance.n).toBe(2);
  });

  it('gives every value a window', () => {
    const m = fitAffordable([...recent(), ...sites()], [], miniRoundsFile(), live);
    expect(m.phaseGap.provenance.window).toEqual([isoOf(19000), isoOf(19900)]);
    expect(m.call.provenance.window).toEqual([isoOf(19400), isoOf(19400)]);
    expect(m.yearsToConstruction.provenance.window).toEqual(['2025-12-01', '2025-12-31']);
    for (const p of provenancesOf(m)) expect(p.window).toBeDefined();
  });

  it('returns no tables and no site draw', () => {
    const m = fitAffordable(recent(), [], miniRoundsFile(), live);
    expect(m.transitions).toEqual({});
    expect(m.siteDraw).toBeNull();
  });

  it('the fixture flag sets every tier to 4 and every label to start "Fixture"', () => {
    const m = fitAffordable(recent(), [], miniRoundsFile(), { asOf: ASOF, fixture: true });
    const ps = provenancesOf(m);
    // closing, three per-home values, years, call, own and the phase gap; no tables, no draw yet
    expect(ps).toHaveLength(8);
    for (const p of ps) {
      expect(p.tier).toBe(4);
      expect(p.label.startsWith('Fixture')).toBe(true);
    }
    expect(fixtureProvenance({ tier: 0, label: 'X', sources: [], method: 'm' })).toMatchObject({
      tier: 4,
      label: 'Fixture (tier 4): X'
    });
  });

  it('throws naming the field when nothing is there to count', () => {
    expect(() =>
      fitAffordable(withoutLoans(recent(), 'predevelopment'), [], miniRoundsFile(), live)
    ).toThrow(/predevelopmentPerHome/);
    expect(() => fitAffordable(recent(), [], withCallRecord(miniRoundsFile(), null), live)).toThrow(
      /call\.minHomes/
    );
  });

  it('cites three loan evaluations, each with its page and words', () => {
    expect(GAP_LOAN_READING.evaluations).toHaveLength(3);
    for (const e of GAP_LOAN_READING.evaluations) {
      expect(e.file).toMatch(/\.pdf$/);
      expect(e.page).not.toBe('');
      expect(e.quote).not.toBe('');
    }
  });
});

describe('the applications against the rounds file', () => {
  it('throws on an unknown programme, naming the record', () => {
    expect(() =>
      checkApplications(
        withApplication(recent(), 'AFF:F-3', app('state-nope', 'state-nope-2023-r1')),
        miniRoundsFile()
      )
    ).toThrow(/AFF:F-3.*state-nope/);
  });

  it('throws on a round the file lacks in a year it covers', () => {
    expect(() =>
      checkApplications(
        withApplication(
          recent(),
          'AFF:F-3',
          app('federal-tax-credits', 'federal-tax-credits-2023-r2')
        ),
        miniRoundsFile()
      )
    ).toThrow(/AFF:F-3.*federal-tax-credits-2023-r2/);
  });

  it('keeps a 2019 bond award before the first round and counts it', () => {
    const rs = withAward(recent(), 'AFF:F-6', 'federal-tax-credits-2019-r0', 18000, 18100);
    expect(checkApplications(rs, miniRoundsFile())).toEqual({ 'federal-tax-credits': 1 });
    expect(closingDaysOf(rs).days).toContain(100);
  });

  it('checks a State credit application against the bond rounds', () => {
    const ok = app('state-tax-credits', 'federal-tax-credits-2023-r1');
    const bad = app('state-tax-credits', 'federal-tax-credits-2023-r9');
    expect(() =>
      checkApplications(withApplication(recent(), 'AFF:F-3', ok), miniRoundsFile())
    ).not.toThrow();
    expect(() =>
      checkApplications(withApplication(recent(), 'AFF:F-3', bad), miniRoundsFile())
    ).toThrow(/AFF:F-3/);
  });

  it('passes an other: application and throws on a malformed round', () => {
    expect(() =>
      checkApplications(
        withApplication(recent(), 'AFF:F-3', app('other:HUD Section 202', '2019')),
        miniRoundsFile()
      )
    ).not.toThrow();
    expect(() =>
      checkApplications(
        withApplication(
          recent(),
          'AFF:F-3',
          app('federal-tax-credits', 'federal-tax-credits-2023')
        ),
        miniRoundsFile()
      )
    ).toThrow(/AFF:F-3/);
  });

  it('fitAffordable runs the cross-check first', () => {
    expect(() =>
      fitAffordable(
        withApplication(recent(), 'AFF:F-3', app('state-nope', 'state-nope-2023-r1')),
        [],
        miniRoundsFile(),
        live
      )
    ).toThrow(/AFF:F-3.*state-nope/);
  });

  it('reads a round id with r0 and refuses a malformed one', () => {
    expect(roundYear('federal-tax-credits-2019-r0')).toBe(2019);
    expect(roundYear('state-prop-1-2026-2026-r1')).toBe(2026);
    expect(roundYear('federal-tax-credits-2023')).toBeNull();
  });

  it('counts a record awarded twice once, at its latest award, and a day-less award by its round', () => {
    const twice = withAward(recent(), 'AFF:F-4', 'federal-tax-credits-2022-r2', 19050, 19500);
    expect(
      bondAwards(twice, ASOF)
        .filter((a) => a.record.id === 'AFF:F-4')
        .map((a) => a.year)
    ).toEqual([2023]);
    const dayless = withAwardDay(recent(), 'AFF:F-3', null);
    expect(bondAwards(dayless, ASOF).find((a) => a.record.id === 'AFF:F-3')!.year).toBe(2022);
  });

  it('marks a first-try award', () => {
    const awards = bondAwards(recent(), ASOF);
    expect(awards.map((a) => [a.record.id, a.firstTry])).toEqual([
      ['AFF:F-3', true],
      ['AFF:F-4', true]
    ]);
  });
});

describe('affordableTransitions: the stage tables', () => {
  /** n spells, spell k entering on 17000 + k at age 0 and advancing after 45 + 30k days. */
  function run(n: number, stage: Spell['stage'], pathway: Pathway | null): Spell[] {
    return Array.from({ length: n }, (_, k) => ({
      pathway,
      stage,
      a: 0,
      e: 17000 + k,
      x: 45 + 30 * k,
      outcome: 'advance' as const,
      projectId: `PRJ:A${k}`
    }));
  }
  const filed = (n: number, pathway: Pathway | null = 'streamlined') => run(n, 'filed', pathway);
  /** the hand set plus censored spells beyond the table, so the tail has exposure */
  const withTail = (spells: Spell[]): Spell[] => [
    ...spells,
    ...Array.from({ length: 10 }, (_, k) => ({
      ...spells[0],
      e: 17100 + k,
      x: 2000 + k,
      outcome: 'censored' as const,
      projectId: `PRJ:C${k}`
    }))
  ];

  it('a stage with 29 streamlined spells is absent; with 30 it has a table', () => {
    expect(
      affordableTransitions(withTail(filed(19)), ASOF, false).transitions.filed
    ).toBeUndefined();
    const t = affordableTransitions(withTail(filed(30)), ASOF, false).transitions.filed!;
    expect(t.months).toBeGreaterThan(0);
    expect(t.provenance.tier).toBe(0);
    expect(t.provenance.n).toBe(40);
  });

  it('counts only the streamlined spells toward the floor', () => {
    const t = affordableTransitions(
      [...filed(30), ...filed(5, 'discretionary'), ...filed(5, null)],
      ASOF,
      false
    ).transitions.filed;
    expect(t?.provenance.n).toBe(30);
  });

  it('a cohort spell on another pathway changes no table and is counted by pathway', () => {
    const base = affordableTransitions(withTail(filed(30)), ASOF, false);
    const more = affordableTransitions(
      [...withTail(filed(30)), ...filed(5, 'discretionary')],
      ASOF,
      false
    );
    expect(more.transitions).toEqual(base.transitions);
    expect(more.stages.find((s) => s.stage === 'filed')!.pathways).toMatchObject({
      streamlined: 40,
      discretionary: 5
    });
  });

  it('fits no table for permitIssued', () => {
    const r = affordableTransitions(withTail(run(40, 'permitIssued', 'streamlined')), ASOF, false);
    expect('permitIssued' in r.transitions).toBe(false);
    expect(r.stages.map((s) => s.stage)).not.toContain('permitIssued');
  });

  it('fits the construction table unweighted from the spells as given, and says so', () => {
    const t = affordableTransitions(withTail(run(30, 'construction', 'streamlined')), ASOF, false)
      .transitions.construction!;
    expect(t.provenance.n).toBe(40);
    expect(t.provenance.method).toContain('unweighted');
  });

  it('words the provenance and the tail as the market does', () => {
    const t = affordableTransitions(withTail(filed(30)), ASOF, false).transitions.filed!;
    expect(t.provenance.label).toBe(
      'SF Planning & permit records 2015–2026, 100% affordable projects, streamlined (tier 0)'
    );
    expect(t.provenance.sources.map((s) => s.label)).toHaveLength(2);
    expect(t.provenance.method).toContain('Aalen–Johansen');
    expect(t.tailProvenance.tier).toBe(2);
    expect(Object.keys(t.exit)).toEqual(Object.keys(t.tail.exit));
  });

  it('a fixture build marks the provenance tier 4', () => {
    const t = affordableTransitions(withTail(filed(30)), ASOF, true).transitions.filed!;
    expect(t.provenance.tier).toBe(4);
  });

  it('an absent stage keeps its row with its spell count for the report', () => {
    const rows = affordableTransitions(filed(29), ASOF, false).stages;
    expect(rows.find((s) => s.stage === 'filed')).toMatchObject({
      fitted: false,
      pathways: { streamlined: 29 }
    });
    expect(rows.map((s) => s.stage)).toEqual([
      'preApplication',
      'filed',
      'entitled',
      'permitFiled',
      'construction'
    ]);
  });

  it('fitAffordable writes the tables of the spells it is given', () => {
    const m = fitAffordable(recent(), withTail(filed(30)), miniRoundsFile(), live);
    expect(m.transitions.filed).toBeDefined();
  });
});
