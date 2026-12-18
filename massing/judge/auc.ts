/**
 * The area under the ROC curve of `scores` for telling label 1 (simulated) from label 0 (real):
 * the Mann-Whitney statistic, the share of (simulated, real) pairs where the simulated row scores
 * higher, ties counted half. 0.50 is a coin toss. NaN when either class is missing. A score that
 * is not finite, or a label other than 0 or 1, throws: either would be counted silently wrong.
 */
export function auc(scores: ArrayLike<number>, labels: ArrayLike<number>): number {
  const count = scores.length;
  if (labels.length !== count) throw new Error('auc: scores and labels differ in number');
  for (let k = 0; k < count; k++) {
    if (!Number.isFinite(scores[k])) throw new Error(`auc: score ${k} is not finite`);
    if (labels[k] !== 0 && labels[k] !== 1) throw new Error(`auc: label ${k} is not 0 or 1`);
  }
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let positives = 0;
  let positiveRankSum = 0;
  let start = 0;
  while (start < count) {
    let end = start;
    while (end < count && scores[order[end]] === scores[order[start]]) end++;
    // Ranks start + 1 .. end share their mean.
    const meanRank = (start + 1 + end) / 2;
    for (let k = start; k < end; k++)
      if (labels[order[k]] === 1) {
        positives++;
        positiveRankSum += meanRank;
      }
    start = end;
  }
  const negatives = count - positives;
  if (positives === 0 || negatives === 0) return NaN;
  return (positiveRankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}
