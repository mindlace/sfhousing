import { describe, expect, it } from 'vitest';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { Pool } from '../../../src/lib/timelapse/types';
import type { ProgrammeRecord, RoundRecord, RoundsFile } from '../../enrichment/rounds-schema';
import { FIXTURE_LABEL } from '../../lib/fzp-cal/ctcac';
import {
  ADDED_STATE,
  CLOSING_POOL,
  bondCtcacAwards,
  compileRounds,
  medianLead,
  roundPoolProblems,
  stateApplicationOf,
  stateCreditOdds
} from '../../lib/fzp-cal/rounds';
import { CalibrationError } from '../../lib/fzp-cal/types';
import type { CtcacAward } from '../../sources/ctcac';
import {
  MINI_AS_OF,
  MINI_CTCAC,
  MINI_POOLS,
  agreeingCtcac,
  miniCalibrationWith,
  miniCompileFile
} from './rounds-mini';

const compile = (f = miniCompileFile(), pools: Pool[] = MINI_POOLS, ctcac = MINI_CTCAC) =>
  compileRounds(f, pools, agreeingCtcac(f, ctcac), { asOf: MINI_AS_OF, fixture: true }, []);

const retrieved = { label: 'Fixture', url: 'https://example.org/rounds', retrieved: '2026-01-01' };

type Row = RoundRecord['sanFrancisco'][number];

function rows(prefix: string, awarded: (boolean | null)[]): Row[] {
  return awarded.map((a, i) => ({
    application: `${prefix}-${i + 1}`,
    name: 'Fixture',
    homes: 60,
    awarded: a
  }));
}

function round(
  id: string,
  awarded: number,
  statewide: RoundRecord['statewide'],
  sf: Row[],
  applicationsDue: number | null = awarded - 50
): RoundRecord {
  return { id, applicationsDue, awarded, statewide, sanFrancisco: sf, source: retrieved };
}

function programme(f: RoundsFile, id: string): ProgrammeRecord {
  return f.programmes.find((p) => p.id === id)!;
}

/** Each lead as one round, its award day 100 days apart from the last. */
function roundsWithLeads(leads: number[]): RoundRecord[] {
  return leads.map((lead, i) =>
    round(`x-2022-r${i + 1}`, 19000 + i * 100, null, [], 19000 + i * 100 - lead)
  );
}

function withLateBondRound(): RoundsFile {
  const f = miniCompileFile();
  programme(f, CLOSING_POOL).rounds.push(
    round('federal-tax-credits-2026-r2', 20800, null, rows('CA-2026-2', [null]))
  );
  return f;
}

function ctcac(
  application: string,
  credit: '4%' | '9%',
  stateAward: number,
  project = 'Fixture'
): CtcacAward {
  return {
    application,
    year: Number(application.split('-')[1]),
    credit,
    construction: 'New Construction',
    stage: 'Placed in Service',
    project,
    totalUnits: 60,
    lowIncomeUnits: 59,
    stateAward
  };
}

describe('compileRounds', () => {
  it('compiles the mini file to five programmes, two riders, and closes only the bond pool', () => {
    const m = compile();
    expect(m.programmes.map((p) => p.pool)).toEqual(miniCompileFile().programmes.map((p) => p.id));
    expect(m.programmes.filter((p) => p.closes).map((p) => p.pool)).toEqual([
      'federal-tax-credits'
    ]);
    expect(m.programmes.filter((p) => p.rides !== null)).toHaveLength(2);
    expect(m.addedState).toBe('state-prop-1-2026');
    expect(ADDED_STATE).toBe('state-prop-1-2026');
    expect(m.programmes.every((p) => p.provenance.tier === 4)).toBe(true);
    expect(m.programmes.every((p) => p.provenance.label.startsWith(FIXTURE_LABEL))).toBe(true);
    expect(m.settings.default).toBe('today-holds');
    expect(m.settings.list.map((s) => [s.id, s.multiples])).toEqual([
      ['today-holds', {}],
      ['crunch-2021', { 'federal-tax-credits': 0.2 }]
    ]);
  });

  it('writes tier 2 without the fixture flag, each part with its own tier', () => {
    const m = compileRounds(
      miniCompileFile(),
      MINI_POOLS,
      MINI_CTCAC,
      { asOf: MINI_AS_OF, fixture: false },
      []
    );
    expect(m.programmes.every((p) => p.provenance.tier === 2)).toBe(true);
    const bond = m.programmes[0].provenance.method;
    expect(bond).toMatch(/tier 0/);
    expect(bond).toMatch(/tier 1/);
    expect(bond).toMatch(/tier 2/);
    expect(bond).toMatch(/December 2025.*30% of a project[’']s cost basis/);
    expect(bond).toMatch(/does not compute/);
    expect(m.programmes[1].provenance.method).not.toMatch(/cost basis/);
  });

  it('yearly, recorded and leadDays on the mini file', () => {
    const bond = compile().programmes[0];
    expect(bond.yearly).toEqual([{ month: 4, day: 3 }]); // 2023-04-03, the last full year
    expect(bond.recorded).toEqual([]);
    expect(bond.leadDays).toBe(50);
    expect(bond.caps).toEqual([{ from: 18000, dollars: 20000000 }]);
    expect(bond.startWithin).toEqual({ days: 222, extension: 90 });
    const prop1 = compile().programmes[2];
    expect(prop1.yearly).toEqual([{ month: 2, day: 16 }]);
    expect(prop1.startWithin).toBeNull();
  });

  it('a round after the dataset date is recorded and leaves yearly as it was', () => {
    const bond = compile(withLateBondRound()).programmes[0];
    expect(bond.recorded).toEqual([20800]);
    expect(bond.yearly).toEqual([{ month: 4, day: 3 }]);
  });

  it("a programme with no lead takes the bond programme's", () => {
    const f = miniCompileFile();
    for (const r of programme(f, 'state-ahsc').rounds) r.applicationsDue = null;
    for (const r of programme(f, CLOSING_POOL).rounds) r.applicationsDue = r.awarded - 70;
    const m = compile(f);
    expect(m.programmes[1].leadDays).toBe(70);
  });

  it('medianLead of an even count is the mean of the middle two, half up', () => {
    expect(medianLead(roundsWithLeads([10, 20, 21, 40]))).toBe(21); // (20 + 21) / 2 = 20.5 -> 21
    expect(medianLead(roundsWithLeads([40, 10, 30]))).toBe(30);
    expect(medianLead([round('x-2022-r1', 19000, null, [], null)])).toBeNull();
  });

  it('undecided rows count in neither number; rounds before rulesFrom are left out', () => {
    const f = miniCompileFile();
    const bond = programme(f, CLOSING_POOL);
    bond.rounds = [
      round('federal-tax-credits-2021-r1', 18750, { applications: 50, awards: 5 }, [
        ...rows('CA-2021', [true, true, true, true, true])
      ]),
      round(
        'federal-tax-credits-2022-r2',
        19050,
        { applications: 50, awards: 20 },
        rows('CA-2022', [true, true, true, true, true, true, true, false, false, false])
      ),
      round('federal-tax-credits-2023-r1', 19450, null, rows('CA-2023', [null, null]))
    ];
    bond.rulesFrom = 'federal-tax-credits-2022-r2';
    const m = compile(f, MINI_POOLS, [ctcac('CA-2022-1', '4%', 1)]);
    expect(m.programmes[0].odds).toEqual({ awarded: 7, decided: 10 });
    expect(m.programmes[0].provenance.method).not.toMatch(/statewide/);
    expect(m.programmes[0].yearly).toEqual([{ month: 2, day: 27 }]); // 2023 is not held
  });

  it('under 10 decided takes the statewide share of the held rounds and says so', () => {
    const f = miniCompileFile();
    const bond = programme(f, CLOSING_POOL);
    bond.rounds = [
      round('federal-tax-credits-2021-r1', 18750, { applications: 500, awards: 5 }, [
        ...rows('CA-2021', [true])
      ]),
      round(
        'federal-tax-credits-2022-r2',
        19050,
        { applications: 100, awards: 40 },
        rows('CA-2022', [true, true, true, false, false, false])
      ),
      round(
        'federal-tax-credits-2023-r1',
        19450,
        { applications: 20, awards: 10 },
        rows('CA-2023', [true, false, false])
      ),
      round('federal-tax-credits-2024-r1', 19800, null, rows('CA-2024', [null]))
    ];
    const m = compile(f, MINI_POOLS, [ctcac('CA-2022-1', '4%', 1)]);
    expect(m.programmes[0].odds).toEqual({ awarded: 50, decided: 120 });
    expect(m.programmes[0].provenance.method).toMatch(/statewide/);
  });

  it('fails naming the pool when nothing is decided since rulesFrom', () => {
    const f = miniCompileFile();
    const ahsc = programme(f, 'state-ahsc');
    ahsc.rounds = [
      round('state-ahsc-2022-r1', 19100, { applications: 10, awards: 5 }, rows('A-2022', [true])),
      round('state-ahsc-2023-r2', 19450, null, rows('A-2023', [null]))
    ];
    ahsc.rulesFrom = 'state-ahsc-2023-r2';
    expect(() => compile(f)).toThrow(CalibrationError);
    expect(() => compile(f)).toThrow(/state-ahsc.*decided/);
  });

  it('fails naming the pool when no year before the dataset year has every list held', () => {
    const f = miniCompileFile();
    const ahsc = programme(f, 'state-ahsc');
    ahsc.rounds = [
      round('state-ahsc-2023-r1', 19450, null, rows('A-2023', [null])),
      round('state-ahsc-2024-r2', 19800, { applications: 10, awards: 5 }, rows('A-2024', [true])),
      round('state-ahsc-2026-r3', 20500, { applications: 10, awards: 5 }, rows('A-2026', [true]))
    ];
    // 2024 is complete: yearly takes it
    expect(compile(f).programmes[1].yearly).toEqual([{ month: 3, day: 18 }]);
    ahsc.rounds[1].statewide = null;
    ahsc.rounds[1].sanFrancisco[0].awarded = null;
    expect(() => compile(f)).toThrow(CalibrationError);
    expect(() => compile(f)).toThrow(/state-ahsc.*year/);
  });

  it('a rider behind compiles to no calendar and odds of 0 of 0 under its own pool id', () => {
    const p = compile().programmes[4];
    expect(p).toMatchObject({
      pool: 'state-mhp-general-fund-2026',
      closes: false,
      rides: { on: 'state-prop-1-2026', how: 'behind' },
      recorded: [],
      yearly: [],
      leadDays: 0,
      odds: { awarded: 0, decided: 0 },
      caps: [],
      startWithin: null
    });
    expect(p.provenance.method).toMatch(/state-prop-1-2026/);
  });

  it('a rider with compiles to no calendar and its own odds, never the statewide share', () => {
    const m = compile();
    const p = m.programmes[3];
    expect(p).toMatchObject({
      pool: 'state-tax-credits',
      closes: false,
      rides: { on: 'federal-tax-credits', how: 'with' },
      recorded: [],
      yearly: [],
      leadDays: 0,
      odds: { awarded: 1, decided: 2 },
      caps: [],
      startWithin: null
    });
    // the bond programme has 2 decided and takes the statewide 10 of 20; the rider never does
    expect(m.programmes[0].odds).toEqual({ awarded: 10, decided: 20 });
    expect(p.provenance.method).not.toMatch(/statewide/);
    expect(p.provenance.method).toMatch(/federal-tax-credits/);
  });

  it('a rider with fails naming its pool when the ridden programme has no award to count', () => {
    const f = miniCompileFile();
    for (const r of programme(f, CLOSING_POOL).rounds) {
      for (const row of r.sanFrancisco) row.awarded = false;
    }
    const nine = [ctcac('CA-2022-9', '9%', 0)]; // a 9% row is not checked
    expect(() => compile(f, MINI_POOLS, nine)).toThrow(CalibrationError);
    expect(() => compile(f, MINI_POOLS, nine)).toThrow(/state-tax-credits/);
  });

  it('a State pool no programme names fails the build; so does one two name', () => {
    const extra: Pool = { ...MINI_POOLS[1], id: 'state-extra', label: 'state-extra' };
    expect(roundPoolProblems(miniCompileFile(), MINI_POOLS)).toEqual([]);
    expect(roundPoolProblems(miniCompileFile(), [...MINI_POOLS, extra])).toEqual([
      expect.stringMatching(/state-extra/)
    ]);
    expect(() => compile(miniCompileFile(), [...MINI_POOLS, extra])).toThrow(/state-extra/);

    const twice = miniCompileFile();
    twice.programmes.push({ ...structuredClone(programme(twice, 'state-ahsc')), id: 'ahsc-2' });
    expect(roundPoolProblems(twice, MINI_POOLS)).toEqual([expect.stringMatching(/state-ahsc/)]);
    expect(() => compile(twice)).toThrow(CalibrationError);

    const city = miniCompileFile();
    programme(city, 'state-ahsc').pool = 'city-general';
    const problems = roundPoolProblems(city, MINI_POOLS);
    expect(problems.some((s) => /city-general/.test(s))).toBe(true);
    expect(problems.some((s) => /state-ahsc/.test(s))).toBe(true);
  });

  it('an empty transcription fails the compile', () => {
    expect(() => compile(miniCompileFile(), MINI_POOLS, [])).toThrow(CalibrationError);
    expect(() => compile(miniCompileFile(), MINI_POOLS, [])).toThrow(/transcription/);
  });

  it('the compiled model parses beside the mini affordable model', () => {
    expect(() => parseCalibration(miniCalibrationWith(compile()))).not.toThrow();
    const live = compileRounds(
      miniCompileFile(),
      MINI_POOLS,
      MINI_CTCAC,
      { asOf: MINI_AS_OF, fixture: false },
      []
    );
    expect(() => parseCalibration(miniCalibrationWith(live))).not.toThrow();
  });
});

describe('the State credits', () => {
  it('matches the two spellings of one application', () => {
    expect(stateApplicationOf('CA-2021-760')).toBe('CA-21-760');
    expect(stateApplicationOf('CA-21-760')).toBe('CA-21-760');
  });

  it('bondCtcacAwards keeps 4% rows from 2021, one per application, stateAward summed', () => {
    const rows = [
      ...[0, 0, 10, 0, 5].map((s, i) => ctcac('CA-2021-588', '4%', s, `Site ${i + 1}`)),
      ctcac('CA-2020-1', '4%', 7),
      ctcac('CA-2023-151', '9%', 9)
    ];
    const m = bondCtcacAwards(rows);
    expect([...m.keys()]).toEqual(['CA-21-588']);
    expect(m.get('CA-21-588')!.stateAward).toBe(15);
  });

  it("the State credits' odds from a transcription with known counts", () => {
    const bond: ProgrammeRecord = {
      ...structuredClone(programme(miniCompileFile(), CLOSING_POOL)),
      rounds: [
        round('federal-tax-credits-2021-r1', 18750, { applications: 9, awards: 1 }, [
          { application: 'CA-21-100', name: 'Before', homes: 60, awarded: true }
        ]),
        round('federal-tax-credits-2022-r2', 19050, { applications: 9, awards: 1 }, [
          { application: 'CA-22-540', name: 'A', homes: 60, awarded: true },
          { application: 'CA-22-541', name: 'B', homes: 60, awarded: false }
        ]),
        round('federal-tax-credits-2025-r1', 20150, { applications: 9, awards: 1 }, [
          { application: 'CA-25-646', name: 'C', homes: 60, awarded: true }
        ])
      ],
      rulesFrom: 'federal-tax-credits-2022-r2'
    };
    const rows = [
      ctcac('CA-2021-100', '4%', 5),
      ctcac('CA-2022-540', '4%', 0),
      ctcac('CA-2025-646', '4%', 25393178)
    ];
    expect(stateCreditOdds(bond, 'federal-tax-credits-2022-r2', rows)).toEqual({
      awarded: 1,
      decided: 2
    });
  });
});
