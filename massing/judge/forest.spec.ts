import { describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { rngFor, type Rng } from '../lib/rng';
import type { BandIndex } from '../population/types';
import { auc } from './auc';
import { blockInterval } from './bootstrap';
import {
  FOREST,
  innerFold,
  outOfFoldScores,
  predictForest,
  trainForest,
  type ForestSettings,
  type JudgeRow
} from './forest';

const SMALL: ForestSettings = { ...FOREST, trees: 20, depth: 5 };

/** Standard normal by Box-Muller. */
function normal(rng: Rng): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

function noiseVector(rng: Rng, features: number): Float64Array {
  const x = new Float64Array(features);
  for (let f = 0; f < features; f++) x[f] = rng();
  return x;
}

/** Two clouds 4 standard deviations apart on the first of 5 features. */
function cloudRows(count: number, key: string): JudgeRow[] {
  const rng = rngFor('clouds', key);
  const rows: JudgeRow[] = [];
  for (let i = 0; i < count; i++) {
    const label = (i % 2) as 0 | 1;
    const x = new Float64Array(5);
    for (let f = 0; f < 5; f++) x[f] = normal(rng);
    x[0] += label * 4;
    rows.push({ id: `c${i >> 1}`, block: `b${i >> 3}`, band: 0, era: '1990-2022', label, x });
  }
  return rows;
}

const shuffled = <T>(items: T[], key: string): T[] => {
  const rng = rngFor('shuffle', key);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const aucOfRows = (rows: JudgeRow[], scores: ArrayLike<number>, idx: number[]) =>
  auc(
    idx.map((i) => scores[i]),
    idx.map((i) => rows[i].label)
  );

describe('trainForest and predictForest', () => {
  it('learns a threshold on one feature', () => {
    const x: Float64Array[] = [];
    const y = new Uint8Array(400);
    for (let i = 0; i < 400; i++) {
      const rng = rngFor('threshold', i);
      x.push(Float64Array.of(i / 400, rng(), rng()));
      y[i] = i >= 200 ? 1 : 0;
    }
    const forest = trainForest(x, y, SMALL);
    expect(forest.features).toBe(3);
    expect(forest.trees).toHaveLength(20);
    expect(predictForest(forest, Float64Array.of(0.9, 0.5, 0.5))).toBeGreaterThan(0.9);
    expect(predictForest(forest, Float64Array.of(0.1, 0.5, 0.5))).toBeLessThan(0.1);
  });

  it('gives no weight to how many rows each class has', () => {
    // 4 of 5 rows simulated, all noise. A forest whose leaves followed the training share would
    // lean to 0.8; folds whose share of simulated rows differs would then pull their held rows
    // apart and bias the pooled score below 0.5.
    const x: Float64Array[] = [];
    const y = new Uint8Array(500);
    for (let i = 0; i < 500; i++) {
      x.push(noiseVector(rngFor('lean', i), 4));
      y[i] = i % 5 === 0 ? 0 : 1;
    }
    const forest = trainForest(x, y, SMALL);
    let sum = 0;
    for (let i = 0; i < 200; i++)
      sum += predictForest(forest, noiseVector(rngFor('lean-at', i), 4));
    expect(sum / 200).toBeGreaterThan(0.4);
    expect(sum / 200).toBeLessThan(0.6);
  });

  it('refuses a measure that is not a number', () => {
    const y = Uint8Array.of(0, 1);
    expect(() => trainForest([Float64Array.of(1), Float64Array.of(NaN)], y, SMALL)).toThrow(
      /not finite/
    );
    expect(() => trainForest([Float64Array.of(1), Float64Array.of(1, 2)], y, SMALL)).toThrow(
      /features/
    );
  });

  it("refuses a vector whose length is not the forest's", () => {
    const rows = cloudRows(100, 'length');
    const forest = trainForest(
      rows.map((r) => r.x),
      Uint8Array.from(rows.map((r) => r.label)),
      SMALL
    );
    expect(() => predictForest(forest, new Float64Array(4))).toThrow(/5 features/);
    expect(() => predictForest(forest, new Float64Array(6))).toThrow(/5 features/);
  });

  it('gives a share between 0 and 1', () => {
    const rows = cloudRows(200, 'share');
    const forest = trainForest(
      rows.map((r) => r.x),
      Uint8Array.from(rows.map((r) => r.label)),
      SMALL
    );
    for (const row of rows) {
      const share = predictForest(forest, row.x);
      expect(share).toBeGreaterThanOrEqual(0);
      expect(share).toBeLessThanOrEqual(1);
    }
  });
});

describe('outOfFoldScores', () => {
  it('separates two clearly different clouds above 0.95', () => {
    const rows = cloudRows(600, 'separate');
    const scores = outOfFoldScores(rows, 5, SMALL);
    expect(
      auc(
        scores,
        rows.map((r) => r.label)
      )
    ).toBeGreaterThan(0.95);
  });

  it('scores pure noise near 0.50 in every band when one forest covers all bands', () => {
    // 4 bands of 1800, 1800, 600, 200 rows of noise, labels by block; each band's 95% interval
    // holds 0.5. Blocks are as uneven as city blocks: 2.8 buildings on average, with a spread
    // about equal to the mean (a log-normal of that mean and spread, rounded, at least 1), and
    // any band in any block, so the share of simulated rows differs from fold to fold: the case
    // that biased the trial's small forests.
    const rng = rngFor('noise');
    const bandSizes = [1800, 1800, 600, 200];
    const total = bandSizes.reduce((sum, size) => sum + size, 0);
    const blockOf: string[] = [];
    const logSpread = Math.sqrt(Math.log(2));
    while (blockOf.length < total) {
      const size = Math.max(
        1,
        Math.round(Math.exp(Math.log(2.8) - logSpread ** 2 / 2 + logSpread * normal(rng)))
      );
      const block = `block${blockOf.length}`;
      for (let k = 0; k < size; k++) blockOf.push(block);
    }
    const slots = shuffled(blockOf.slice(0, total), 'noise-blocks');
    const sizes = [
      ...slots.reduce((m, b) => m.set(b, (m.get(b) ?? 0) + 1), new Map<string, number>()).values()
    ];
    const mean = sizes.reduce((sum, size) => sum + size, 0) / sizes.length;
    const spread = Math.sqrt(
      sizes.reduce((sum, size) => sum + (size - mean) ** 2, 0) / sizes.length
    );
    expect(mean).toBeGreaterThan(2.5);
    expect(mean).toBeLessThan(3.1);
    expect(spread / mean).toBeGreaterThan(0.75);
    expect(spread / mean).toBeLessThan(1.25);
    const rows: JudgeRow[] = [];
    let slot = 0;
    bandSizes.forEach((size, band) => {
      for (let i = 0; i < size; i++) {
        const block = slots[slot++];
        rows.push({
          id: `n${band}-${i}`,
          block,
          band: band as BandIndex,
          era: '1946-1989',
          label: rngFor('label', block)() < 0.5 ? 0 : 1,
          x: noiseVector(rng, 25)
        });
      }
    });
    const scores = outOfFoldScores(rows, 5);
    const estimates: number[] = [];
    for (let band = 0; band < 4; band++) {
      const interval = blockInterval(rows, (idx) => {
        const inBand = idx.filter((i) => rows[i].band === band);
        const value = aucOfRows(rows, scores, inBand);
        return Number.isFinite(value) ? value : null;
      });
      estimates.push(interval.estimate);
      expect(interval.low).toBeLessThanOrEqual(0.5);
      expect(interval.high).toBeGreaterThanOrEqual(0.5);
    }
    const headline = estimates.reduce((sum, value) => sum + value, 0) / 4;
    expect(headline).toBeGreaterThan(0.45);
    expect(headline).toBeLessThan(0.55);
  });

  it('gives the same scores for the same seed and different ones for another', () => {
    const rows = cloudRows(300, 'seed').map((row, i) =>
      i % 3 === 0 ? { ...row, x: noiseVector(rngFor('blur', i), 5) } : row
    );
    const first = outOfFoldScores(rows, 5, SMALL);
    const again = outOfFoldScores(rows, 5, SMALL);
    const other = outOfFoldScores(rows, 5, { ...SMALL, seed: 2 });
    expect(Array.from(again)).toEqual(Array.from(first));
    expect(Array.from(other)).not.toEqual(Array.from(first));

    // Rows in another order: each row keeps its score.
    const order = shuffled(
      rows.map((_, i) => i),
      'seed'
    );
    const reordered = outOfFoldScores(
      order.map((i) => rows[i]),
      5,
      SMALL
    );
    order.forEach((original, position) => expect(reordered[position]).toBe(first[original]));
  });

  it('keeps every block in one fold', () => {
    // Each block's rows carry the block's number as their one feature and a label drawn for the
    // block. A forest that saw any row of a block while scoring another would read its label off
    // that number; one that never did can only guess from other blocks' independent labels.
    const rows: JudgeRow[] = [];
    for (let block = 0; block < 120; block++) {
      const label = rngFor('block-label', block)() < 0.5 ? 0 : 1;
      for (let i = 0; i < 6; i++)
        rows.push({
          id: `k${block}-${i}`,
          block: `kb${block}`,
          band: 0,
          era: '1901-1945',
          label,
          x: Float64Array.of(block)
        });
    }
    const settings = { ...SMALL, depth: 10, minLeaf: 1 };
    const labels = rows.map((r) => r.label);
    expect(auc(outOfFoldScores(rows, 5, settings), labels)).toBeLessThan(0.65);
    // The same rows with each its own block, as if blocks were split: the label is read off.
    const split = rows.map((row) => ({ ...row, block: row.id }));
    expect(auc(outOfFoldScores(split, 5, settings), labels)).toBeGreaterThan(0.95);

    // The fold is the block's alone: twins and every other row of a block land together.
    expect(innerFold('kb7', 5)).toBe(fnv1a32('massing-fold:kb7') % 5);
    const foldsUsed = new Set(rows.map((r) => innerFold(r.block, 5)));
    expect(foldsUsed.size).toBe(5);
  });

  it('refuses fewer than two folds', () => {
    expect(() => outOfFoldScores(cloudRows(20, 'one'), 1, SMALL)).toThrow(/folds/);
  });
});
