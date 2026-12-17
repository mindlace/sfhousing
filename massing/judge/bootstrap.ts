import { rngFor } from '../lib/rng';
import type { JudgeRow } from './forest';

/** A statistic over some rows by index (repeats allowed); null where it has no value. */
export type RowStatistic = (idx: number[]) => number | null;

export interface IntervalOptions {
  draws?: number;
  level?: number;
  seed?: number;
}

export interface Interval {
  estimate: number;
  low: number;
  high: number;
  /** Draws where the statistic had no value (such as a band holding one class), left out. */
  skipped: number;
}

const DRAWS = 1000;
const LEVEL = 0.95;
const SEED = 1;

/** Each row set's indices by block, blocks in sorted order so draws do not depend on row order. */
function indexByBlock(sets: JudgeRow[][]): { blocks: string[]; members: number[][][] } {
  const blocks = [...new Set(sets.flatMap((rows) => rows.map((row) => row.block)))].sort();
  const position = new Map(blocks.map((block, i) => [block, i]));
  const members = sets.map((rows) => {
    const byBlock: number[][] = blocks.map(() => []);
    rows.forEach((row, i) => byBlock[position.get(row.block)!].push(i));
    return byBlock;
  });
  return { blocks, members };
}

/** Linear interpolation between order statistics. */
function quantile(sorted: number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(sorted.length - 1, below + 1);
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below);
}

const valueOf = (stat: RowStatistic, idx: number[]): number | null => {
  const value = stat(idx);
  return value === null || !Number.isFinite(value) ? null : value;
};

/**
 * Resamples city blocks with replacement, as many as there are, each draw taking every row of
 * every block drawn, and reads the statistic on each draw. The interval is the draws' percentiles
 * at `level`; the estimate is the statistic on every row. With several sets, the same blocks are
 * drawn for each, and `combine` turns their statistics into the one reported.
 */
function resample(
  sets: JudgeRow[][],
  stats: RowStatistic[],
  combine: (values: number[]) => number,
  opts: IntervalOptions
): Interval {
  const draws = opts.draws ?? DRAWS;
  const level = opts.level ?? LEVEL;
  const full = stats.map((stat, s) =>
    valueOf(
      stat,
      sets[s].map((_, i) => i)
    )
  );
  if (full.some((value) => value === null))
    throw new Error('blockInterval: the statistic has no value on every row');
  const estimate = combine(full as number[]);

  const { blocks, members } = indexByBlock(sets);
  const rng = rngFor('massing-blocks', opts.seed ?? SEED);
  const values: number[] = [];
  let skipped = 0;
  for (let draw = 0; draw < draws; draw++) {
    const picks = blocks.map(() => Math.floor(rng() * blocks.length));
    const drawn: number[] = [];
    for (let s = 0; s < sets.length; s++) {
      const idx: number[] = [];
      for (const pick of picks) for (const i of members[s][pick]) idx.push(i);
      const value = valueOf(stats[s], idx);
      if (value === null) break;
      drawn.push(value);
    }
    if (drawn.length < sets.length) skipped++;
    else values.push(combine(drawn));
  }
  if (values.length === 0) throw new Error(`blockInterval: all ${draws} draws had no value`);
  values.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return { estimate, low: quantile(values, tail), high: quantile(values, 1 - tail), skipped };
}

/** The statistic on every row, with an interval from resampling city blocks. */
export function blockInterval(
  rows: JudgeRow[],
  stat: RowStatistic,
  opts: IntervalOptions = {}
): Interval {
  return resample([rows], [stat], ([value]) => value, opts);
}

/**
 * `statA` on `a` less `statB` on `b`, with an interval from the same block draws for both: two
 * strategies on the same lots are compared on the same blocks each time.
 */
export function differenceInterval(
  a: JudgeRow[],
  b: JudgeRow[],
  statA: RowStatistic,
  statB: RowStatistic,
  opts: IntervalOptions = {}
): Interval {
  return resample([a, b], [statA, statB], ([valueA, valueB]) => valueA - valueB, opts);
}
