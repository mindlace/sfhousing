import { sealedIds } from '../judge/fitted';
import type { PartKind, PartRanges, PartRecord } from './types';

export const PART_KINDS: readonly PartKind[] = [
  'street-bar',
  'deep-block',
  'side-wing',
  'rear-bar',
  'base',
  'tower',
  'stepped-top',
  'court',
  'rear-yard',
  'other'
];

/** Linear interpolation between order statistics, as the judge's other fits. */
function quantile(sorted: readonly number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
}

const range = (values: number[]): [number, number] => {
  if (!values.length) return [0, 0];
  const sorted = [...values].sort((a, b) => a - b);
  return [quantile(sorted, 0.05), quantile(sorted, 0.95)];
};

/**
 * Each kind's 5th to 95th percentile of width, depth and stories over the records given (a
 * library's parts). A kind the records never show gets [0, 0] everywhere: no size to lay it at.
 * `fittedOn` is every building the records name.
 */
export function fitPartRanges(records: readonly PartRecord[]): PartRanges {
  const byKind = {} as PartRanges['byKind'];
  for (const kind of PART_KINDS) {
    const own = records.filter((r) => r.kind === kind);
    byKind[kind] = {
      widthM: range(own.map((r) => r.widthM)),
      depthM: range(own.map((r) => r.depthM)),
      stories: range(own.map((r) => r.stories))
    };
  }
  return { fittedOn: sealedIds(records.map((r) => r.buildingId)), byKind };
}
