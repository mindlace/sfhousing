import { describe, expect, it } from 'vitest';
import type { RoundRecord, RoundsFile } from '../../enrichment/rounds-schema';
import { compileRounds, ctcacCheck, sfCounts } from '../../lib/fzp-cal/rounds';
import { ACCEPTED_CASES, type AcceptedCase } from '../../lib/fzp-cal/rounds-accepted';
import type { CtcacAward } from '../../sources/ctcac';
import { MINI_AS_OF, MINI_POOLS, miniCompileFile } from './rounds-mini';

type Row = RoundRecord['sanFrancisco'][number];

function award(
  application: string,
  year: number,
  project: string,
  credit: '4%' | '9%' = '4%',
  stateAward = 0
): CtcacAward {
  return {
    application,
    year,
    credit,
    construction: 'New Construction',
    stage: 'Placed in Service',
    project,
    totalUnits: 60,
    lowIncomeUnits: 59,
    stateAward
  };
}

function bondRound(id: string, awarded: number, sanFrancisco: Row[]): RoundRecord {
  const file = miniCompileFile();
  const bond = file.programmes.find((p) => p.id === 'federal-tax-credits')!;
  return {
    ...structuredClone(bond.rounds[0]),
    id,
    awarded,
    applicationsDue: awarded - 50,
    sanFrancisco
  };
}

const row = (application: string, name: string, awarded: boolean | null): Row => ({
  application,
  name,
  homes: 60,
  awarded
});

/** The mini file with these bond rounds added; its own rows (CA-2022-2, CA-2023-1) stay awarded. */
function fileWith(...rounds: RoundRecord[]): RoundsFile {
  const file = miniCompileFile();
  file.programmes.find((p) => p.id === 'federal-tax-credits')!.rounds.push(...rounds);
  return file;
}

const OWN: CtcacAward[] = [
  award('CA-2022-2', 2022, 'Fixture'),
  award('CA-2023-1', 2023, 'Fixture')
];

const CASE_22_570: AcceptedCase = {
  application: 'CA-22-570',
  round: 'federal-tax-credits-2022-r2',
  list: 'awarded',
  workbook: 'no row',
  reason: 'the State’s two documents disagree'
};

const r3 = () =>
  bondRound('federal-tax-credits-2021-r3', 19000, [row('CA-21-760', '600 7th', false)]);

/** The mini file with 98 Franklin awarded in its 2022 r2 bond round, which the workbook lacks. */
function withFranklin(): RoundsFile {
  const file = miniCompileFile();
  file.programmes
    .find((p) => p.id === 'federal-tax-credits')!
    .rounds.find((r) => r.id === 'federal-tax-credits-2022-r2')!
    .sanFrancisco.push(row('CA-22-570', '98 Franklin', true));
  return file;
}

describe('ctcacCheck', () => {
  it('holds CA-22-570 alone, the one case a ruling entered', () => {
    expect(ACCEPTED_CASES.map((c) => [c.application, c.round])).toEqual([
      ['CA-22-570', 'federal-tax-credits-2022-r2']
    ]);
  });

  it('counts an application of several site rows once', () => {
    const file = fileWith(
      bondRound('federal-tax-credits-2021-r2', 18900, [row('CA-21-588', 'Sites', true)])
    );
    const awards = [
      ...OWN,
      ...[1, 2, 3, 4, 5].map(() => award('CA-2021-588', 2021, 'Sites', '4%', 10))
    ];
    const check = ctcacCheck(file, awards, []);
    expect(check).toEqual({ mismatches: [], accepted: [], undecided: [] });
  });

  it('a 4% award with no awarded bond row fails with both rows', () => {
    const file = fileWith(r3());
    const awards = [...OWN, award('CA-2021-760', 2021, '600 7th Street')];
    const { mismatches } = ctcacCheck(file, awards, []);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatch(/CA-2021-760.*600 7th Street/);
    expect(mismatches[0]).toMatch(/federal-tax-credits-2021-r3.*CA-21-760.*not awarded/);
    expect(() =>
      compileRounds(file, MINI_POOLS, awards, { asOf: MINI_AS_OF, fixture: false }, [])
    ).toThrow(/CA-21-760/);
  });

  it('a 4% award with no bond row fails and says no bond row', () => {
    const awards = [...OWN, award('CA-2021-900', 2021, 'Nowhere Court')];
    const { mismatches } = ctcacCheck(miniCompileFile(), awards, []);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatch(/CA-2021-900.*Nowhere Court.*no bond row/);
  });

  it('an awarded bond row the transcription lacks fails with both rows', () => {
    const file = fileWith(
      bondRound('federal-tax-credits-2022-r1', 18950, [row('CA-22-570', 'Lost Place', true)])
    );
    const { mismatches } = ctcacCheck(file, OWN, []);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatch(/federal-tax-credits-2022-r1.*CA-22-570.*Lost Place.*awarded/);
    expect(mismatches[0]).toMatch(/no CTCAC row/);
  });

  it('an award in a round whose list is not held passes and is listed', () => {
    const file = fileWith(
      bondRound('federal-tax-credits-2024-r1', 19800, [row('CA-24-494', 'Pending', null)])
    );
    const awards = [...OWN, award('CA-2024-494', 2024, 'Pending Place')];
    const check = ctcacCheck(file, awards, []);
    expect(check.mismatches).toEqual([]);
    expect(check.undecided).toHaveLength(1);
    expect(check.undecided[0]).toMatch(/CA-24-494/);
    // the row stays undecided: it counts in neither number
    const round = file.programmes
      .find((p) => p.id === 'federal-tax-credits')!
      .rounds.find((r) => r.id === 'federal-tax-credits-2024-r1')!;
    expect(sfCounts([round])).toEqual({ applications: 1, decided: 0, awarded: 0 });
  });

  it('a 9% row is not checked', () => {
    const awards = [...OWN, award('CA-2023-151', 2023, 'Nine', '9%')];
    expect(ctcacCheck(miniCompileFile(), awards, []).mismatches).toEqual([]);
  });

  it('an accepted case passes and prints as accepted', () => {
    const file = withFranklin();
    const check = ctcacCheck(file, OWN, [CASE_22_570]);
    expect(check.mismatches).toEqual([]);
    expect(check.accepted).toHaveLength(1);
    expect(check.accepted[0]).toMatch(/accepted.*CA-22-570/);
    expect(
      compileRounds(file, MINI_POOLS, OWN, { asOf: MINI_AS_OF, fixture: false }, [CASE_22_570])
        .programmes.length
    ).toBeGreaterThan(0);
  });

  it('an accepted case for another round does not excuse the mismatch', () => {
    const other = { ...CASE_22_570, round: 'federal-tax-credits-2022-r9' };
    const { mismatches } = ctcacCheck(withFranklin(), OWN, [other]);
    expect(mismatches).toHaveLength(2); // the disagreement, and the case that excused nothing
    expect(mismatches[0]).toMatch(/CA-22-570.*98 Franklin/);
    expect(mismatches[1]).toMatch(/stale/);
  });

  it('rows before 2021 are not checked', () => {
    const file = fileWith(
      bondRound('federal-tax-credits-2020-r1', 18500, [row('CA-20-100', 'Old', true)])
    );
    const awards = [...OWN, award('CA-2019-5', 2019, 'Older')];
    expect(ctcacCheck(file, awards, []).mismatches).toEqual([]);
  });

  it('takes the year from the round, and names an unnumbered 2021-on row with no CTCAC row', () => {
    const file = fileWith(
      bondRound('federal-tax-credits-2021-r4', 19000, [
        row('federal-tax-credits-2021-r4#1', 'Unnumbered', true)
      ])
    );
    const { mismatches } = ctcacCheck(file, OWN, []);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatch(/#1.*Unnumbered.*awarded.*no State application number/);
    expect(mismatches[0]).toMatch(/no CTCAC row/);
  });

  it('a stale accepted case fails naming the case', () => {
    const check = ctcacCheck(miniCompileFile(), OWN, [CASE_22_570]);
    expect(check.mismatches).toHaveLength(1);
    expect(check.mismatches[0]).toMatch(/CA-22-570.*federal-tax-credits-2022-r2.*stale/);
  });

  it('an accepted case in the workbook form still matches', () => {
    const check = ctcacCheck(withFranklin(), OWN, [{ ...CASE_22_570, application: 'CA-2022-570' }]);
    expect(check.mismatches).toEqual([]);
    expect(check.accepted).toHaveLength(1);
  });
});
