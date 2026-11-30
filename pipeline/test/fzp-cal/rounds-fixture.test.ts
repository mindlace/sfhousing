// The fixture's synthetic sources: the mini rounds file, the mini funding's riding streams and the
// fixture's own CTCAC transcription compile together (round-records Task 10).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRoundsFile } from '../../enrichment/rounds-schema';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { baselineFunding } from '../../lib/fzp-cal/funding';
import {
  ACCEPTED,
  bondCtcacAwards,
  compileRounds,
  crunchMultiple,
  ctcacCheck,
  roundPoolProblems,
  ROUNDS_JSON
} from '../../lib/fzp-cal/rounds';
import { isoToDay as day } from '../../project-records/multiphase';
import { parseCtcacCsv, readCtcacHeader } from '../../sources/ctcac';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { AS_OF, fundingFile, MOHCD_DAY } from './mini-cal-input';

const FIXTURE_CTCAC = join(import.meta.dirname, '../fixtures/mini/enrichment/ctcac-sf-awards.csv');

const file = parseRoundsFile(JSON.parse(readFileSync(ROUNDS_JSON.fixture, 'utf8')), 'fixture');
const rows = parseCtcacCsv(readFileSync(FIXTURE_CTCAC, 'utf8'));
const bf = baselineFunding(
  fundingFile,
  MOHCD_RAW,
  AS_OF,
  FIXTURE_CAL,
  {},
  MOHCD_DAY
).baselineFunding;
const m = compileRounds(file, bf.pools, rows, { asOf: AS_OF, fixture: true }, ACCEPTED.fixture);

describe("the fixture's synthetic sources", () => {
  it("the fixture's synthetic rounds compile to five programmes, one riding with and one behind", () => {
    expect(m.programmes).toHaveLength(5);
    expect(m.programmes.filter((p) => p.rides?.how === 'with').map((p) => p.pool)).toEqual([
      'state-tax-credits'
    ]);
    expect(m.programmes.filter((p) => p.rides?.how === 'behind').map((p) => p.pool)).toEqual([
      'state-mhp-general-fund-2026'
    ]);
    expect(m.programmes.every((p) => p.provenance.tier === 4)).toBe(true);
    expect(file.cityCalls).toHaveLength(1);
  });

  it("the fixture's transcription passes against the fixture's rounds", () => {
    const check = ctcacCheck(file, rows, ACCEPTED.fixture);
    expect(check.mismatches).toEqual([]);
    expect(check.accepted).toEqual([]);
    expect(ACCEPTED.fixture).toEqual([]);
    expect(readCtcacHeader(readFileSync(FIXTURE_CTCAC, 'utf8'))).not.toBeNull();
  });

  it('leaves the 9% row out of the check', () => {
    const nine = rows.filter((r) => r.credit === '9%');
    expect(nine.map((r) => r.application)).toEqual(['CA-2023-050']);
    expect(bondCtcacAwards(rows).has('CA-23-050')).toBe(false);
    const without = rows.filter((r) => r.credit !== '9%');
    expect(ctcacCheck(file, without, ACCEPTED.fixture)).toEqual(
      ctcacCheck(file, rows, ACCEPTED.fixture)
    );
  });

  it('gives the State credits odds above 0 and below 1', () => {
    const { awarded, decided } = m.programmes.find((p) => p.pool === 'state-tax-credits')!.odds;
    expect(awarded).toBeGreaterThan(0);
    expect(awarded).toBeLessThan(decided);
  });

  it("the stream behind pays the two years after the first stream's last run", () => {
    const pool = bf.pools.find((p) => p.id === 'state-mhp-general-fund-2026')!;
    const paying = pool.inflows.filter(
      (f) => (f.kind === 'once' ? f.dollars : f.dollarsPerYear) > 0
    );
    expect(paying.map((f) => (f.kind === 'once' ? f.day : f.from))).toEqual([
      day('2030-07-01'),
      day('2031-07-01')
    ]);
  });

  it('every State and federal pool of the mini funding is named by one programme', () => {
    expect(roundPoolProblems(file, bf.pools)).toEqual([]);
  });

  it('every provenance label of the compile is tier 4 and labelled Fixture', () => {
    const labels = [
      ...m.programmes.map((p) => p.provenance),
      ...m.settings.list.map((s) => s.provenance)
    ];
    expect(labels.every((p) => p.tier === 4 && p.label.startsWith('Fixture'))).toBe(true);
  });

  it('the bond programme has a crunch multiple and every holder a yearly calendar', () => {
    const bond = file.programmes.find((p) => p.id === 'federal-tax-credits')!;
    expect(crunchMultiple(bond)).toBeGreaterThan(0);
    for (const p of m.programmes.filter((x) => x.rides === null)) {
      expect(p.yearly.length, p.pool).toBeGreaterThan(0);
    }
  });
});
