import { fnv1a32 } from '../../src/lib/generator/seed';
import { rngFor, type Rng } from '../lib/rng';
import type { BandIndex, Era } from '../population/types';

/** The judge's classifier, fixed before any strategy is compared. */
export interface ForestSettings {
  trees: number;
  depth: number;
  minLeaf: number;
  featuresPerSplit: 'sqrt' | number;
  thresholdsPerFeature: number;
  seed: number;
}

export const FOREST: ForestSettings = {
  trees: 100,
  depth: 8,
  minLeaf: 5,
  featuresPerSplit: 'sqrt',
  thresholdsPerFeature: 16,
  seed: 1
};

/** One tree as flat arrays; a node is a leaf when `feature` is -1. */
interface Tree {
  feature: Int32Array;
  threshold: Float64Array;
  left: Int32Array;
  right: Int32Array;
  /** At a leaf, the share of its training rows that are simulated. */
  value: Float64Array;
}

export interface Forest {
  trees: unknown[];
  features: number;
}

function featuresPerSplit(settings: ForestSettings, features: number): number {
  const wanted =
    settings.featuresPerSplit === 'sqrt'
      ? Math.round(Math.sqrt(features))
      : Math.floor(settings.featuresPerSplit);
  return Math.max(1, Math.min(features, wanted));
}

interface Grower {
  /** The rows' measures by feature: feature f of row r at `f * rowCount + r`. */
  columns: Float64Array;
  rowCount: number;
  y: Uint8Array;
  /** Scratch for the node's values of one feature and its labels, in node order. */
  values: Float64Array;
  labels: Uint8Array;
  /** Scratch for one feature's thresholds, as drawn and sorted, and the rows at or under each. */
  thresholds: Float64Array;
  sorted: Float64Array;
  below: Float64Array;
  belowSimulated: Float64Array;
  rng: Rng;
  settings: ForestSettings;
  candidates: Int32Array;
  perSplit: number;
  nodes: { feature: number; threshold: number; left: number; right: number; value: number }[];
}

/** The first position in ascending `sorted` holding `value` or more; its length when none. */
function firstAtLeast(sorted: Float64Array, value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Grows the node over `rows[start..end)`, reordering them in place; returns its index. */
function grow(grower: Grower, rows: Int32Array, start: number, end: number, depth: number): number {
  const { columns, rowCount, y, values, labels, rng, settings, candidates } = grower;
  const size = end - start;
  let simulated = 0;
  for (let k = start; k < end; k++) {
    labels[k - start] = y[rows[k]];
    simulated += labels[k - start];
  }
  const node = grower.nodes.length;
  grower.nodes.push({ feature: -1, threshold: 0, left: -1, right: -1, value: simulated / size });
  if (depth === 0 || size < 2 * settings.minLeaf || simulated === 0 || simulated === size)
    return node;

  let bestImpurity = Infinity;
  let bestFeature = -1;
  let bestThreshold = 0;
  // Partial Fisher-Yates: the first `perSplit` of `candidates` are this split's features.
  for (let pick = 0; pick < grower.perSplit; pick++) {
    const swap = pick + Math.floor(rng() * (candidates.length - pick));
    const feature = candidates[swap];
    candidates[swap] = candidates[pick];
    candidates[pick] = feature;
    const column = feature * rowCount;
    for (let k = 0; k < size; k++) values[k] = columns[column + rows[start + k]];
    // Draw the thresholds, then count every row once into the gaps between them, sorted.
    const { thresholds, sorted, below, belowSimulated } = grower;
    const thresholdCount = thresholds.length;
    for (let t = 0; t < thresholdCount; t++) thresholds[t] = values[Math.floor(rng() * size)];
    sorted.set(thresholds);
    sorted.sort();
    below.fill(0);
    belowSimulated.fill(0);
    for (let k = 0; k < size; k++) {
      const gap = firstAtLeast(sorted, values[k]);
      below[gap]++;
      belowSimulated[gap] += labels[k];
    }
    for (let q = 1; q < thresholdCount; q++) {
      below[q] += below[q - 1];
      belowSimulated[q] += belowSimulated[q - 1];
    }
    // Rows at or under sorted[q] are those counted in gaps 0..q; read in the order drawn.
    for (let t = 0; t < thresholdCount; t++) {
      const threshold = thresholds[t];
      const position = firstAtLeast(sorted, threshold);
      const leftCount = below[position];
      const leftSimulated = belowSimulated[position];
      const rightCount = size - leftCount;
      if (leftCount < settings.minLeaf || rightCount < settings.minLeaf) continue;
      const rightSimulated = simulated - leftSimulated;
      // Gini impurity weighted by rows (halved, which ranks splits the same).
      const impurity =
        leftSimulated -
        (leftSimulated * leftSimulated) / leftCount +
        rightSimulated -
        (rightSimulated * rightSimulated) / rightCount;
      if (impurity < bestImpurity) {
        bestImpurity = impurity;
        bestFeature = feature;
        bestThreshold = threshold;
      }
    }
  }
  if (bestFeature < 0) return node;

  let middle = start;
  const column = bestFeature * rowCount;
  for (let k = start; k < end; k++)
    if (columns[column + rows[k]] <= bestThreshold) {
      const held = rows[middle];
      rows[middle] = rows[k];
      rows[k] = held;
      middle++;
    }
  const left = grow(grower, rows, start, middle, depth - 1);
  const right = grow(grower, rows, middle, end, depth - 1);
  Object.assign(grower.nodes[node], {
    feature: bestFeature,
    threshold: bestThreshold,
    left,
    right
  });
  return node;
}

/**
 * A seeded random forest telling label 1 (simulated) from label 0 (real): each tree grows on a
 * bootstrap of the rows by Gini splits over a few random features at a few thresholds taken from
 * the node's own values. The bootstrap takes as many rows of each class: when a fold's training
 * rows lean to one class, a plain bootstrap moves every score of the held rows the other way,
 * which pulls pooled out-of-fold scores on noise below 0.50 (measured -0.004 with labels by block).
 * The same rows in the same order and the same settings give the same forest.
 */
export function trainForest(
  x: Float64Array[],
  y: Uint8Array,
  settings: ForestSettings = FOREST
): Forest {
  if (x.length === 0) throw new Error('trainForest: no rows');
  if (x.length !== y.length) throw new Error('trainForest: rows and labels differ in number');
  const features = x[0].length;
  const rowCount = x.length;
  const columns = new Float64Array(features * rowCount);
  for (let r = 0; r < rowCount; r++) {
    if (x[r].length !== features)
      throw new Error(`trainForest: row ${r} has ${x[r].length} features`);
    for (let f = 0; f < features; f++) {
      if (!Number.isFinite(x[r][f]))
        throw new Error(`trainForest: row ${r} feature ${f} not finite`);
      columns[f * rowCount + r] = x[r][f];
    }
  }
  const byClass: number[][] = [[], []];
  for (let k = 0; k < x.length; k++) byClass[y[k] === 1 ? 1 : 0].push(k);
  const trees: Tree[] = [];
  for (let index = 0; index < settings.trees; index++) {
    const rng = rngFor('massing-forest', settings.seed, index);
    // A bootstrap drawn half from each class, so leaves never lean to the training share.
    const rows = new Int32Array(x.length);
    for (let k = 0; k < rows.length; k++) {
      const pool = byClass[k & 1].length > 0 ? byClass[k & 1] : byClass[1 - (k & 1)];
      rows[k] = pool[Math.floor(rng() * pool.length)];
    }
    const grower: Grower = {
      columns,
      rowCount,
      y,
      values: new Float64Array(rowCount),
      labels: new Uint8Array(rowCount),
      thresholds: new Float64Array(settings.thresholdsPerFeature),
      sorted: new Float64Array(settings.thresholdsPerFeature),
      below: new Float64Array(settings.thresholdsPerFeature + 1),
      belowSimulated: new Float64Array(settings.thresholdsPerFeature + 1),
      rng,
      settings,
      candidates: Int32Array.from({ length: features }, (_, f) => f),
      perSplit: featuresPerSplit(settings, features),
      nodes: []
    };
    grow(grower, rows, 0, rows.length, settings.depth);
    const nodes = grower.nodes;
    trees.push({
      feature: Int32Array.from(nodes, (n) => n.feature),
      threshold: Float64Array.from(nodes, (n) => n.threshold),
      left: Int32Array.from(nodes, (n) => n.left),
      right: Int32Array.from(nodes, (n) => n.right),
      value: Float64Array.from(nodes, (n) => n.value)
    });
  }
  return { trees, features };
}

/** The forest's share for simulated: the mean over its trees of the leaf's simulated share. */
export function predictForest(forest: Forest, x: Float64Array): number {
  if (x.length !== forest.features)
    throw new Error(
      `predictForest: a vector of ${x.length} values for a forest of ${forest.features} features`
    );
  let sum = 0;
  for (const entry of forest.trees) {
    const tree = entry as Tree;
    let node = 0;
    while (tree.feature[node] >= 0)
      node = x[tree.feature[node]] <= tree.threshold[node] ? tree.left[node] : tree.right[node];
    sum += tree.value[node];
  }
  return sum / forest.trees.length;
}

/** One building's measures, real (0) or simulated (1). */
export interface JudgeRow {
  id: string;
  block: string;
  band: BandIndex;
  era: Era;
  label: 0 | 1;
  x: Float64Array;
  /**
   * A simulated row for a lot the strategy gave nothing for: scored NOTHING_SCORE, never
   * trained on, left out of variety, odd, sameness and giveaways.
   */
  nothing?: true;
}

/** The inner fold of a city block: every row of a block, twins included, shares it. */
export function innerFold(block: string, folds: number): number {
  return fnv1a32('massing-fold:' + block) % folds;
}

/** Rows in an order of their own, so the forest does not depend on the order they came in. */
function compareRows(a: JudgeRow, b: JudgeRow): number {
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  if (a.label !== b.label) return a.label - b.label;
  if (a.block !== b.block) return a.block < b.block ? -1 : 1;
  if (a.band !== b.band) return a.band - b.band;
  for (let f = 0; f < Math.min(a.x.length, b.x.length); f++)
    if (a.x[f] !== b.x[f]) return a.x[f] - b.x[f];
  return a.x.length - b.x.length;
}

/**
 * Each row's score from the one forest, over every band, that never saw its block: rows go to
 * folds by block (`innerFold`), and each fold is scored by a forest trained on the others.
 * Scores line up with `rows`.
 */
export function outOfFoldScores(
  rows: JudgeRow[],
  folds: number,
  settings: ForestSettings = FOREST
): Float64Array {
  if (!Number.isInteger(folds) || folds < 2)
    throw new Error('outOfFoldScores: needs 2 folds or more');
  const scores = new Float64Array(rows.length);
  const order = rows.map((_, i) => i).sort((a, b) => compareRows(rows[a], rows[b]));
  const foldOf = rows.map((row) => innerFold(row.block, folds));
  for (let fold = 0; fold < folds; fold++) {
    const training = order.filter((i) => foldOf[i] !== fold);
    const held = order.filter((i) => foldOf[i] === fold);
    if (held.length === 0) continue;
    if (training.length === 0) throw new Error(`outOfFoldScores: fold ${fold} holds every row`);
    const forest = trainForest(
      training.map((i) => rows[i].x),
      Uint8Array.from(training, (i) => rows[i].label),
      { ...settings, seed: fnv1a32(`massing-fold-forest:${settings.seed}:${fold}`) }
    );
    for (const i of held) scores[i] = predictForest(forest, rows[i].x);
  }
  return scores;
}
