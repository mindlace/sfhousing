import { describe, expect, it } from 'vitest';
import type { ProgrammeRecord, RoundRecord, RoundsFile } from '../../enrichment/rounds-schema';
import {
  CITY_CALLS_LEFT_OUT,
  CLOSING_POOL,
  DESIGN_BOND_FIGURES,
  NO_FINAL_LIST,
  STATE_TOTALS,
  compileRounds,
  crunchMultiple,
  roundsReport,
  type CompileCtx,
  type CtcacCheck
} from '../../lib/fzp-cal/rounds';
import { CalibrationError } from '../../lib/fzp-cal/types';
import { MINI_AS_OF, MINI_POOLS, agreeingCtcac, miniCompileFile } from './rounds-mini';

const ctx: CompileCtx = { asOf: MINI_AS_OF, fixture: true };
const live: CompileCtx = { asOf: MINI_AS_OF, fixture: false };
const none: CtcacCheck = { mismatches: [], accepted: [], undecided: [] };

const compile = (f: RoundsFile = miniCompileFile()) =>
  compileRounds(f, MINI_POOLS, agreeingCtcac(f), ctx, []);

const retrieved = { label: 'Fixture', url: 'https://example.org/rounds', retrieved: '2026-01-01' };

type Row = RoundRecord['sanFrancisco'][number];

/** `awarded` true rows, then `not` false rows, then `undecided` null rows. */
function rows(prefix: string, awarded: number, not: number, undecided = 0): Row[] {
  const marks: (boolean | null)[] = [
    ...Array<boolean>(awarded).fill(true),
    ...Array<boolean>(not).fill(false),
    ...Array<null>(undecided).fill(null)
  ];
  return marks.map((a, i) => ({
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
  sf: Row[]
): RoundRecord {
  return {
    id,
    applicationsDue: awarded - 50,
    awarded,
    statewide,
    sanFrancisco: sf,
    source: retrieved
  };
}

function bondOf(f: RoundsFile): ProgrammeRecord {
  return f.programmes.find((p) => p.id === CLOSING_POOL)!;
}

/**
 * The mini file with its bond rounds replaced: 1 awarded of 21 decided before rulesFrom (2021),
 * `fromNot` not awarded beside 32 awarded from it (2022 r2 and 2023), and `undecided` rows on a
 * 2023 round whose list is not held.
 */
function bondFile(fromNot: number, undecided: number): RoundsFile {
  const f = miniCompileFile();
  const bond = bondOf(f);
  bond.rounds = [
    round(
      'federal-tax-credits-2021-r1',
      18750,
      { applications: 100, awards: 30 },
      rows('CA-2021', 1, 20)
    ),
    round(
      'federal-tax-credits-2022-r2',
      19050,
      { applications: 90, awards: 50 },
      rows('CA-2022', 20, fromNot)
    ),
    round(
      'federal-tax-credits-2023-r1',
      19450,
      { applications: 80, awards: 40 },
      rows('CA-2023-A', 12, 0)
    ),
    round('federal-tax-credits-2023-r2', 19550, null, rows('CA-2023-B', 0, 0, undecided))
  ];
  bond.rulesFrom = 'federal-tax-credits-2022-r2';
  return f;
}

describe('crunchMultiple', () => {
  it('the crunch multiple from a file with known counts', () => {
    // before rulesFrom: 1 awarded of 21 decided; from it: 32 of 43
    expect(crunchMultiple(bondOf(bondFile(11, 0)))).toBe(0.063988); // 43 / 672
  });

  it('takes the statewide share both sides when the compile writes it', () => {
    // miniCompileFile: before 2 awards of 20 statewide, from 10 of 20 (2 decided in SF)
    expect(crunchMultiple(bondOf(miniCompileFile()))).toBe(0.2);
  });

  it('the crunch multiple fails naming the pool with nothing decided before rulesFrom', () => {
    const f = bondFile(11, 0);
    const bond = bondOf(f);
    bond.rounds[0] = { ...bond.rounds[0], statewide: null, sanFrancisco: rows('CA-2021', 0, 0, 3) };
    expect(() => crunchMultiple(bond)).toThrow(CalibrationError);
    expect(() => crunchMultiple(bond)).toThrow(/federal-tax-credits/);
    bond.rounds.shift();
    expect(() => crunchMultiple(bond)).toThrow(/federal-tax-credits.*before/);
  });

  it("the crunch multiple fails naming the pool when today's awarded is 0", () => {
    const f = bondFile(11, 0);
    const bond = bondOf(f);
    for (const r of bond.rounds.slice(1)) {
      r.sanFrancisco = r.sanFrancisco.map((row) => ({ ...row, awarded: false }));
    }
    expect(() => crunchMultiple(bond)).toThrow(CalibrationError);
    expect(() => crunchMultiple(bond)).toThrow(/federal-tax-credits.*0 awarded/);
  });
});

describe('the settings', () => {
  it('writes today-holds at 1 and crunch-2021 on the bond pool alone', () => {
    const s = compile().settings;
    expect(s.default).toBe('today-holds');
    expect(s.list.map((x) => x.id)).toEqual(['today-holds', 'crunch-2021']);
    expect(s.list[0].multiples).toEqual({});
    expect(Object.keys(s.list[1].multiples)).toEqual(['federal-tax-credits']);
    expect(s.list[1].multiples[CLOSING_POOL]).toBe(0.2);
  });

  it("carries each setting's label, line and source, its method free of a false claim", () => {
    const s = compileRounds(
      miniCompileFile(),
      MINI_POOLS,
      agreeingCtcac(miniCompileFile()),
      live,
      []
    ).settings;
    expect(s.list.map((x) => [x.label, x.line])).toEqual([
      ['Today holds', 'Fixture line.'],
      ['Crunch of 2021', 'Fixture line.']
    ]);
    expect(s.list.every((x) => x.provenance.tier === 2)).toBe(true);
    expect(s.list[0].provenance.sources).toEqual([
      { label: 'Fixture', url: 'https://example.org/rounds' }
    ]);
    expect(s.list[0].provenance.method).not.toMatch(/Every multiple is 1/);
    const crunch = s.list[1].provenance.method;
    expect(crunch).toMatch(/2 awards of 20 applications/);
    expect(crunch).toMatch(/10 awards of 20 applications/);
    expect(crunch).toMatch(/0\.2/);
  });

  it('fails on a setting the compile has no rule for', () => {
    const f = miniCompileFile();
    f.settings.push({ ...f.settings[0], id: 'boom-2030' });
    expect(() => compile(f)).toThrow(/boom-2030/);
  });
});

describe('roundsReport', () => {
  it("prints each programme's counts and each round's statewide share", () => {
    const f = miniCompileFile();
    f.programmes[0].rounds.push(
      round('federal-tax-credits-2023-r2', 19550, null, rows('CA-2023-B', 0, 0, 2))
    );
    const text = roundsReport(f, compile(f), ctx, none).join('\n');
    expect(text).toMatch(
      /Federal tax credits \(federal-tax-credits\): 4 rounds; San Francisco applications 5, decided 3, awarded 2, undecided 2/
    );
    expect(text).toMatch(/odds written: 10 of 20, the statewide share/);
    expect(text).toMatch(
      /federal-tax-credits-2021-r1: statewide 2 awards of 20 applications \(10%\)/
    );
    expect(text).toMatch(/federal-tax-credits-2023-r2: list not held/);
    expect(text).toMatch(/State tax credits \(state-tax-credits\): rides with federal-tax-credits/);
    expect(text).toMatch(/State MHP general fund \(state-mhp-general-fund-2026\): rides behind/);
  });

  it("prints San Francisco's odds when it has 10 decided", () => {
    const f = bondFile(11, 0);
    const text = roundsReport(f, compile(f), ctx, none).join('\n');
    expect(text).toMatch(/odds written: 32 of 43, San Francisco['’]s/);
  });

  it("prints the design's figures beside the build's and marks a difference", () => {
    // a bond file of 78 SF applications, 33 awarded, 32 not, 13 undecided, 1 of 21, 32 of 44
    const f = bondFile(12, 13);
    const text = roundsReport(f, compile(f), live, none).join('\n');
    expect(text).toMatch(/applications: build 78, design 77: differs/);
    expect(text).toMatch(/awarded: build 33, design 38: differs/);
    expect(text).toMatch(/not awarded: build 32, design 35: differs/);
    expect(text).toMatch(/undecided: build 13, design 4: differs/);
    expect(text).toMatch(/build 1 of 21, design 2 of 21: differs/);
    expect(text).toMatch(/build 32 of 44, design 36 of 52: differs/);
  });

  it("prints the design's bond figures matching a build of the same counts", () => {
    expect(DESIGN_BOND_FIGURES).toEqual({
      applications: 77,
      awarded: 38,
      notAwarded: 35,
      undecided: 4,
      before: { awarded: 2, decided: 21 },
      from: { awarded: 36, decided: 52 },
      crunch: 0.137566
    });
    // 2 of 21 before rulesFrom; 24 of 40 and 12 of 12 from it; 4 undecided on a list not held
    const f = miniCompileFile();
    bondOf(f).rounds = [
      round(
        'federal-tax-credits-2021-r1',
        18750,
        { applications: 100, awards: 30 },
        rows('CA-2021', 2, 19)
      ),
      round(
        'federal-tax-credits-2022-r2',
        19050,
        { applications: 90, awards: 50 },
        rows('CA-2022', 24, 16)
      ),
      round(
        'federal-tax-credits-2023-r1',
        19450,
        { applications: 80, awards: 40 },
        rows('CA-2023-A', 12, 0)
      ),
      round('federal-tax-credits-2023-r2', 19550, null, rows('CA-2023-B', 0, 0, 4))
    ];
    bondOf(f).rulesFrom = 'federal-tax-credits-2022-r2';
    const text = roundsReport(f, compile(f), live, none).join('\n');
    for (const line of [
      'applications: build 77, design 77: matches',
      'awarded: build 38, design 38: matches',
      'not awarded: build 35, design 35: matches',
      'undecided: build 4, design 4: matches',
      'build 2 of 21, design 2 of 21: matches',
      'build 36 of 52, design 36 of 52: matches',
      'crunch multiple: build 0.137566, design 0.137566: matches'
    ]) {
      expect(text).toContain(line);
    }
  });

  it("prints the State's total of 68 beside 2022 round 1's 53 awards", () => {
    expect(STATE_TOTALS['federal-tax-credits-2022-r1'].projects).toBe(68);
    const f = bondFile(11, 0);
    const bond = bondOf(f);
    bond.rounds[0] = {
      ...bond.rounds[0],
      id: 'federal-tax-credits-2022-r1',
      statewide: { applications: 96, awards: 53 }
    };
    const text = roundsReport(f, compile(f), ctx, none).join('\n');
    const { source } = STATE_TOTALS['federal-tax-credits-2022-r1'];
    expect(source.page).toBe('p.2');
    expect(text).toContain(
      `federal-tax-credits-2022-r1: statewide 53 (the State's total: 68 projects, ${source.label}, p.2) awards of 96 applications`
    );
  });

  it("prints AHSC round 8's 24 awards with the staff report's 21 beside them", () => {
    expect(STATE_TOTALS['state-ahsc-2024-r8'].projects).toBe(21);
    const f = miniCompileFile();
    const ahsc = f.programmes.find((p) => p.id === 'state-ahsc')!;
    ahsc.rounds[0] = {
      ...ahsc.rounds[0],
      id: 'state-ahsc-2024-r8',
      statewide: { applications: 37, awards: 24 }
    };
    ahsc.rulesFrom = 'state-ahsc-2024-r8';
    const text = roundsReport(f, compile(f), ctx, none).join('\n');
    const { source } = STATE_TOTALS['state-ahsc-2024-r8'];
    expect(source.page).toBe('p.1');
    expect(text).toContain(
      `state-ahsc-2024-r8: statewide 24 (the State's total: 21 projects, ${source.label}, p.1) awards of 37 applications`
    );
  });

  it("prints the State's own total beside a round's statewide awards, with its page", () => {
    expect(STATE_TOTALS['federal-tax-credits-2021-r3'].projects).toBe(62);
    const f = bondFile(11, 0);
    const bond = bondOf(f);
    bond.rounds[0] = {
      ...bond.rounds[0],
      id: 'federal-tax-credits-2021-r3',
      statewide: { applications: 103, awards: 71 }
    };
    const text = roundsReport(f, compile(f), ctx, none).join('\n');
    const { source } = STATE_TOTALS['federal-tax-credits-2021-r3'];
    expect(text).toContain(
      `federal-tax-credits-2021-r3: statewide 71 (the State's total: 62 projects, ${source.label}, ${source.page}) awards of 103 applications`
    );
  });

  it('names each bond round read from the held sheet on a live build', () => {
    const f = miniCompileFile();
    const m = compile(f);
    const held = [{ round: 'federal-tax-credits-2023-r1', note: 'no final list on the page' }];
    const text = roundsReport(f, m, live, none, { stateTotals: {}, noFinalList: held }).join('\n');
    expect(text).toMatch(
      /read from the held sheet[^\n]*\n {2}- federal-tax-credits-2023-r1: no final list on the page/
    );
    const actual = roundsReport(f, m, live, none).join('\n');
    expect(NO_FINAL_LIST).toEqual([]);
    expect(actual).toMatch(/read from the held sheet[^\n]*: none/);
    expect(
      roundsReport(f, m, ctx, none, { stateTotals: {}, noFinalList: held }).join('\n')
    ).not.toMatch(/held sheet/);
  });

  it('prints accepted cases and awards on undecided rows', () => {
    const f = miniCompileFile();
    const check: CtcacCheck = {
      mismatches: [],
      accepted: ['accepted: CA-22-570 ...'],
      undecided: ['CA-24-494 ...']
    };
    const text = roundsReport(f, compile(f), ctx, check).join('\n');
    expect(text).toMatch(/accepted: CA-22-570/);
    expect(text).toMatch(/CA-24-494/);
  });

  it('names the City calls left out on a live build, and none on a fixture', () => {
    const f = miniCompileFile();
    const m = compile(f);
    const liveText = roundsReport(f, m, live, none).join('\n');
    expect(liveText).toMatch(/City calls left out/);
    for (const c of CITY_CALLS_LEFT_OUT) expect(liveText).toContain(`${c.call}: ${c.why}`);
    if (CITY_CALLS_LEFT_OUT.length === 0) expect(liveText).toMatch(/City calls left out: none/);
    expect(roundsReport(f, m, ctx, none).join('\n')).not.toMatch(/City calls/);
  });

  it('prints the design bond figures on a live build only', () => {
    const f = miniCompileFile();
    const m = compile(f);
    expect(roundsReport(f, m, live, none).join('\n')).toMatch(/design/);
    expect(roundsReport(f, m, ctx, none).join('\n')).not.toMatch(/design/);
  });
});
