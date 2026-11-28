// The line's compaction is amortized (perf, Task 12): `compact` drops the `gone` rows only when
// they are at least an eighth of a line of `COMPACT_MIN` rows or more; a shorter line is compacted
// whenever it holds one. The rule reads only the line's own columns, so a cloned world (cold
// caches) compacts in the same months as the original and the worlds stay equal.
import { beforeAll, describe, expect, it } from 'vitest';
import type { LedgerEvent } from '$lib/sim/world/types';
import { emptyWorld } from '../columns';
import { staticsOf } from '../statics';
import { benchInput } from '../test/cities.node';
import type { Due, StepSink, World } from '../types';
import { withFunding } from '../world';
import { leaveLine } from './apply';
import { KIND_AFFORDABLE, addLineRow, fundOf, initFunding, type FundLine } from './columns';
import { COMPACT_MIN, compact, isWaiting } from './line-index';
import { createFundingSystem } from './system';
import { withFederalYearly } from '$lib/sim/world/fixtures/mini-finance';
import { benchMoney, oneMoneyTimeline, type MonthEvent } from './test/fixtures';

/** A funded line of `n` rows, row i on lot i. */
function lineOf(n: number): FundLine {
  const w = emptyWorld(0);
  initFunding(w, ['p']);
  const { line } = fundOf(w);
  for (let i = 0; i < n; i++) {
    const r = addLineRow(line);
    line.lot[r] = i;
    line.kind[r] = KIND_AFFORDABLE;
  }
  return line;
}

const goneOf = (line: FundLine) => line.gone.subarray(0, line.n).reduce((a, g) => a + g, 0);

describe('amortized compaction', () => {
  it('a long line keeps its gone rows until they are an eighth of it', () => {
    const n = COMPACT_MIN * 2;
    const line = lineOf(n);
    const share = n / 8;
    for (let lot = 0; lot < share - 1; lot++) leaveLine(line, lot * 3);
    compact(line);
    expect(line.n).toBe(n);
    expect(goneOf(line)).toBe(share - 1);
    expect(isWaiting(line, 0, KIND_AFFORDABLE)).toBe(false);
    expect(isWaiting(line, 1, KIND_AFFORDABLE)).toBe(true);
    leaveLine(line, n - 1);
    compact(line);
    expect(line.n).toBe(n - share);
    expect(goneOf(line)).toBe(0);
    // Order kept: the rows left are the lots that never left, ascending.
    expect(Array.from(line.lot.subarray(0, 4))).toEqual([1, 2, 4, 5]);
    expect(isWaiting(line, 1, KIND_AFFORDABLE)).toBe(true);
  });

  it('a line shorter than COMPACT_MIN is compacted whenever it holds a gone row', () => {
    const line = lineOf(COMPACT_MIN - 1);
    leaveLine(line, 7);
    compact(line);
    expect(line.n).toBe(COMPACT_MIN - 2);
    expect(goneOf(line)).toBe(0);
  });
});

describe('amortized compaction on the bench city (synthCity, bench baseline money)', () => {
  const bench = benchMoney(benchInput());
  const statics = staticsOf(bench);
  // The federal pool at 300,000,000 a year: it runs short, so a long line waits (P2: a short
  // federal pool keeps the row waiting).
  const timeline = oneMoneyTimeline(
    bench,
    withFederalYearly(bench.finance!, bench.asOf, 300_000_000)
  );
  // Expiry off: under it the bench line stays near 800 rows (at most 24 months of applications),
  // below COMPACT_MIN, and the amortized path is never taken.
  const core = withFunding(createFundingSystem({ expiry: false }));
  // The line first holds an eighth of gone rows in month 415 (seed 1, on the option rows, under
  // the money-limited award rule; the next time is after month 480).
  const SPLIT = 400;
  const LAST = 440;

  function tail(world: World, due: Due, seed: number, from: number) {
    const events: MonthEvent[] = [];
    const ledger: LedgerEvent[] = [];
    let month = 0;
    const out: StepSink = {
      event: (e) => events.push({ ...e, month }),
      ledger: (e) => ledger.push(e)
    };
    const kept: number[] = [];
    const lengths: number[] = [];
    for (let m = from; m <= LAST; m++) {
      month = m;
      core.step(world, due, statics, timeline, seed, out);
      const { line } = fundOf(world);
      kept.push(goneOf(line));
      lengths.push(line.n);
    }
    return { events, ledger, kept, lengths };
  }

  const seed = 1;
  let world: World;
  let due: Due;
  // The first SPLIT months are setup: stepped in a hook, outside the test's budget.
  beforeAll(() => {
    world = core.createWorld(statics, timeline, seed, { event() {} });
    due = core.planDue(world, statics, timeline, seed, LAST);
    for (let m = 1; m <= SPLIT; m++) core.step(world, due, statics, timeline, seed, { event() {} });
  });

  it('seed 1: a clone at month 400 steps to month 440 as the original; gone rows wait, then go', () => {
    expect(world.month).toBe(SPLIT);
    const copy = structuredClone(world);
    // The due list is not part of the world: the copy's is planned again (world-core rule 20).
    const copyDue = core.planDue(copy, statics, timeline, seed, LAST);
    const a = tail(world, due, seed, SPLIT + 1);
    const b = tail(copy, copyDue, seed, SPLIT + 1);
    expect(b.events).toEqual(a.events);
    expect(b.ledger).toEqual(a.ledger);
    expect(copy).toEqual(world);
    // Amortized: some step ends with gone rows on the long line, and some step drops them all.
    expect(Math.min(...a.lengths)).toBeGreaterThanOrEqual(COMPACT_MIN);
    expect(Math.max(...a.kept)).toBeGreaterThan(0);
    expect(a.kept.some((g, i) => i > 0 && g === 0 && a.kept[i - 1] > 0)).toBe(true);
  });
});
