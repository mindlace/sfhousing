import { describe, expect, it } from 'vitest';
import { rngFor } from '../lib/rng';
import type { BandIndex } from '../population/types';
import { auc } from './auc';
import { blockInterval, differenceInterval } from './bootstrap';
import type { JudgeRow } from './forest';

const row = (id: string, block: string, band: BandIndex, label: 0 | 1): JudgeRow => ({
  id,
  block,
  band,
  era: '1990-2022',
  label,
  x: new Float64Array(0)
});

/** A real and a simulated row per lot, 4 lots a block over `blocks` blocks, bands in turn. */
function pairedRows(blocks: number): JudgeRow[] {
  const rows: JudgeRow[] = [];
  for (let block = 0; block < blocks; block++)
    for (let lot = 0; lot < 4; lot++) {
      const band = ((block + lot) % 3) as BandIndex;
      rows.push(row(`l${block}-${lot}`, `b${block}`, band, 0));
      rows.push(row(`l${block}-${lot}`, `b${block}`, band, 1));
    }
  return rows;
}

/** Scores: simulated rows lifted by `lift` over noise, drawn per row from `key`. */
const scoresFor = (rows: JudgeRow[], key: string, lift: number) =>
  Float64Array.from(rows, (r, i) => rngFor(key, i)() + r.label * lift);

/** AUC of one band's rows, null when the draw holds one class only. */
const statOfBand =
  (rows: JudgeRow[], scores: ArrayLike<number>, band: BandIndex) => (idx: number[]) => {
    const inBand = idx.filter((i) => rows[i].band === band);
    const value = auc(
      inBand.map((i) => scores[i]),
      inBand.map((i) => rows[i].label)
    );
    return Number.isFinite(value) ? value : null;
  };

const statOfAll = (rows: JudgeRow[], scores: ArrayLike<number>) => (idx: number[]) =>
  auc(
    idx.map((i) => scores[i]),
    idx.map((i) => rows[i].label)
  );

describe('blockInterval', () => {
  it('skips one-class bootstrap draws and never returns NaN', () => {
    // Band 3 lives in two blocks only, one all real, one all simulated: a draw that misses
    // either has one class in band 3.
    const rowsWithOneClassBlock = [
      ...pairedRows(40),
      row('r1', 'b-real', 3, 0),
      row('r2', 'b-real', 3, 0),
      row('s1', 'b-sim', 3, 1),
      row('s2', 'b-sim', 3, 1)
    ];
    const scores = scoresFor(rowsWithOneClassBlock, 'one-class', 0.3);
    const i = blockInterval(rowsWithOneClassBlock, statOfBand(rowsWithOneClassBlock, scores, 3));
    expect(Number.isFinite(i.low) && Number.isFinite(i.high)).toBe(true);
    expect(Number.isFinite(i.estimate)).toBe(true);
    expect(i.skipped).toBeGreaterThan(0);
    // With 42 blocks a draw misses a given block with odds (41/42)^42, about 0.36, so it misses
    // one of two in about 59% of draws.
    expect(i.skipped).toBeGreaterThan(500);
    expect(i.skipped).toBeLessThan(680);
  });

  it('takes the estimate from every row and brackets it', () => {
    const rows = pairedRows(60);
    const scores = scoresFor(rows, 'bracket', 0.2);
    const stat = statOfAll(rows, scores);
    const interval = blockInterval(rows, stat);
    expect(interval.estimate).toBe(stat(rows.map((_, i) => i)));
    expect(interval.low).toBeLessThan(interval.estimate);
    expect(interval.high).toBeGreaterThan(interval.estimate);
    expect(interval.skipped).toBe(0);
  });

  it('narrows at a lower level and with more blocks', () => {
    const few = pairedRows(30);
    const many = pairedRows(300);
    const width = (i: { low: number; high: number }) => i.high - i.low;
    const fewScores = scoresFor(few, 'narrow', 0.2);
    const manyScores = scoresFor(many, 'narrow', 0.2);
    const wide = blockInterval(few, statOfAll(few, fewScores));
    const narrowLevel = blockInterval(few, statOfAll(few, fewScores), { level: 0.5 });
    const narrowBlocks = blockInterval(many, statOfAll(many, manyScores));
    expect(width(narrowLevel)).toBeLessThan(width(wide));
    // Ten times the blocks: about a third of the width (1 / sqrt(10)).
    expect(width(narrowBlocks)).toBeLessThan(width(wide) * 0.5);
  });

  it('gives the same interval for the same seed whatever the order of rows', () => {
    const rows = pairedRows(50);
    const scores = scoresFor(rows, 'order', 0.1);
    const first = blockInterval(rows, statOfAll(rows, scores), { draws: 300, seed: 4 });
    const order = rows.map((_, i) => rows.length - 1 - i);
    const reversedRows = order.map((i) => rows[i]);
    const reversedScores = Float64Array.from(order, (i) => scores[i]);
    const reversed = blockInterval(reversedRows, statOfAll(reversedRows, reversedScores), {
      draws: 300,
      seed: 4
    });
    expect(reversed.low).toBeCloseTo(first.low, 12);
    expect(reversed.high).toBeCloseTo(first.high, 12);
    const otherSeed = blockInterval(rows, statOfAll(rows, scores), { draws: 300, seed: 5 });
    expect(otherSeed.low).not.toBe(first.low);
  });

  it('refuses a statistic with no value on every row', () => {
    expect(() => blockInterval(pairedRows(5), () => null)).toThrow(/every row/);
  });
});

describe('differenceInterval', () => {
  it('puts the difference interval of two equal sets around zero', () => {
    const rows = pairedRows(80);
    const scores = scoresFor(rows, 'equal', 0.2);
    const same = differenceInterval(rows, rows, statOfAll(rows, scores), statOfAll(rows, scores));
    expect(same).toEqual({ estimate: 0, low: 0, high: 0, skipped: 0 });

    // Two strategies drawn from the same law on the same lots: the interval holds zero.
    const other = scoresFor(rows, 'equal-other', 0.2);
    const alike = differenceInterval(rows, rows, statOfAll(rows, scores), statOfAll(rows, other));
    expect(alike.low).toBeLessThan(0);
    expect(alike.high).toBeGreaterThan(0);
  });

  it('leaves out zero when one set is clearly easier to tell', () => {
    const rows = pairedRows(80);
    const easy = scoresFor(rows, 'easy', 0.6);
    const hard = scoresFor(rows, 'hard', 0.05);
    const gap = differenceInterval(rows, rows, statOfAll(rows, easy), statOfAll(rows, hard));
    expect(gap.estimate).toBeGreaterThan(0);
    expect(gap.low).toBeGreaterThan(0);
  });

  it('draws the same blocks for both sets', () => {
    // b holds a's rows in another order: the same draws give equal statistics, so every
    // difference is zero; draws made apart would not be.
    const rows = pairedRows(40);
    const scores = scoresFor(rows, 'same-draws', 0.3);
    const order = rows.map((_, i) => (i * 7) % rows.length);
    const rowsB = order.map((i) => rows[i]);
    const scoresB = Float64Array.from(order, (i) => scores[i]);
    const result = differenceInterval(
      rows,
      rowsB,
      statOfAll(rows, scores),
      statOfAll(rowsB, scoresB)
    );
    expect(result.low).toBeCloseTo(0, 12);
    expect(result.high).toBeCloseTo(0, 12);
  });

  it('draws each set its own blocks when asked to be independent', () => {
    // the same rows twice: shared draws give a difference of exactly zero, independent ones do not
    const rows = pairedRows(40);
    const scores = scoresFor(rows, 'independent', 0.3);
    const stat = statOfAll(rows, scores);
    const independent = differenceInterval(rows, rows, stat, stat, { independent: true });
    expect(independent.estimate).toBe(0);
    expect(independent.low).toBeLessThan(0);
    expect(independent.high).toBeGreaterThan(0);
  });
});
