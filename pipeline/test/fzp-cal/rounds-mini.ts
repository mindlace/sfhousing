// Test helpers for the rounds compile: the mini rounds file adapted to compile at the mini dataset
// date, its pools, its transcription and a calibration to parse a compiled model in.
import miniCalibration from '../../../src/lib/sim/world/fixtures/mini-calibration.json';
import {
  FIXTURE_PROVENANCE,
  miniAffordableModel,
  miniFinance
} from '../../../src/lib/sim/world/fixtures/money-mini';
import { baselineFixture } from '../../../src/lib/sim/levers/fixtures/finance';
import type { Day } from '../../../src/lib/timelapse/time';
import type { Pool, RoundsModel } from '../../../src/lib/timelapse/types';
import type { RoundsFile } from '../../enrichment/rounds-schema';
import type { CtcacAward } from '../../sources/ctcac';
import { stateApplicationOf } from '../../lib/fzp-cal/rounds';
import { miniRoundsFile } from '../fixtures/affordable-mini';

/** 2026-10-10. */
export const MINI_AS_OF: Day = 20736;

const PROP_1 = 'state-prop-1-2026';
const PROP_1_ROUND = 'state-prop-1-2026-2025-r1';
/** 2025-02-16: the merged fixture's 2026 round a year earlier. */
const PROP_1_AWARDED = 20135;
/** 2021-05-03. */
const BOND_2021_AWARDED = 18750;

/**
 * structuredClone(miniRoundsFile()) adapted to compile at MINI_AS_OF: the state-prop-1-2026 round
 * moved into 2025 (id 'state-prop-1-2026-2025-r1', the rider's rulesFrom renamed to match), and a
 * decided bond round of 2021 before rulesFrom (federal-tax-credits-2021-r1).
 */
export function miniCompileFile(): RoundsFile {
  const file = structuredClone(miniRoundsFile());
  for (const p of file.programmes) {
    if (p.id === PROP_1) {
      const r = p.rounds[0];
      r.id = PROP_1_ROUND;
      r.awarded = PROP_1_AWARDED;
      r.applicationsDue = PROP_1_AWARDED - 50;
      p.rulesFrom = PROP_1_ROUND;
    }
    if (p.rides?.on === PROP_1) p.rulesFrom = PROP_1_ROUND;
  }
  const bond = file.programmes.find((p) => p.id === 'federal-tax-credits')!;
  bond.rounds.unshift({
    id: 'federal-tax-credits-2021-r1',
    applicationsDue: BOND_2021_AWARDED - 50,
    awarded: BOND_2021_AWARDED,
    statewide: { applications: 20, awards: 2 },
    sanFrancisco: [{ application: 'CA-2021-1', name: 'Fixture', homes: 60, awarded: false }],
    source: structuredClone(bond.rounds[0].source)
  });
  return file;
}

/** The State and federal pools of miniFinance(MINI_AS_OF) and one City pool. */
export const MINI_POOLS: Pool[] = miniFinance(MINI_AS_OF).pools.filter(
  (p) => p.kind === 'state' || p.kind === 'federal' || p.id === 'city-general'
);

function ctcacRow(application: string, year: number, stateAward: number): CtcacAward {
  return {
    application,
    year,
    credit: '4%',
    construction: 'New Construction',
    stage: 'Placed in Service',
    project: 'Fixture',
    totalUnits: 60,
    lowIncomeUnits: 59,
    stateAward
  };
}

/** Transcription rows for miniCompileFile()'s awarded bond rows, one with stateAward > 0. */
export const MINI_CTCAC: CtcacAward[] = [
  ctcacRow('CA-2022-2', 2022, 1_000_000),
  ctcacRow('CA-2023-1', 2023, 0)
];

/** miniCalibration with miniAffordableModel(), the given rounds and miniFinance()'s baseline. */
export function miniCalibrationWith(rounds: RoundsModel): unknown {
  const { pools, programmes } = miniFinance();
  const c = structuredClone(miniCalibration) as Record<string, unknown>;
  c.affordable = miniAffordableModel();
  c.rounds = rounds;
  c.baselineFunding = {
    pools,
    programmes,
    provenance: Array.from({ length: pools.length + 1 }, () => structuredClone(FIXTURE_PROVENANCE)),
    check: structuredClone(baselineFixture().baselineFunding.check)
  };
  return c;
}

/**
 * The transcription rows of `base` whose bond row is awarded or undecided, with a row (no state
 * award) for each awarded bond row from 2021 that has none: a transcription the cross-check
 * accepts for a file whose rounds a test has rewritten. An empty base stays empty.
 */
export function agreeingCtcac(
  file: RoundsFile,
  base: readonly CtcacAward[] = MINI_CTCAC
): CtcacAward[] {
  if (base.length === 0) return [];
  const bond = file.programmes.find((p) => p.id === 'federal-tax-credits')!;
  const out = base.filter(
    (a) =>
      a.credit !== '4%' ||
      bond.rounds.some((r) =>
        r.sanFrancisco.some(
          (row) =>
            stateApplicationOf(row.application) === stateApplicationOf(a.application) &&
            row.awarded !== false
        )
      )
  );
  for (const r of bond.rounds) {
    for (const row of r.sanFrancisco) {
      const year = /^CA-(\d{4})-/.exec(row.application)?.[1];
      if (row.awarded !== true || year === undefined || Number(year) < 2021) continue;
      if (out.some((a) => a.application === row.application)) continue;
      out.push(ctcacRow(row.application, Number(year), 0));
    }
  }
  return out;
}
