import type { Part, PartCut, PartKind } from '../parts/types';
import type { PART_MEASURE_IDS } from './registry';

export type PartMeasures = Record<(typeof PART_MEASURE_IDS)[number], number>;

const ofKind = (cut: PartCut, kind: PartKind): Part[] => cut.parts.filter((p) => p.kind === kind);

/** Mean of a value over parts, weighted by floor area (by plate for open ground); 0 for none. */
function weighted(parts: Part[], value: (p: Part) => number): number {
  let weight = 0;
  let sum = 0;
  for (const p of parts) {
    const w = p.floorAreaM2 || p.plateM2;
    weight += w;
    sum += w * value(p);
  }
  return weight ? sum / weight : 0;
}

/**
 * The parts as measures, each 0 when the building has no such part: street bar depth and wing
 * width (floor-weighted means), the base's stories, the largest tower plate and the widest court.
 * Nothing here reads homes, so a real building's cached measures hold for any homes wanted.
 */
export function measureParts(cut: PartCut): PartMeasures {
  const base = ofKind(cut, 'base');
  return {
    streetBarDepth: weighted(ofKind(cut, 'street-bar'), (p) => p.depthM),
    wingWidth: weighted(ofKind(cut, 'side-wing'), (p) => p.widthM),
    baseHeight: base.length ? Math.max(...base.map((p) => p.toStory - p.fromStory + 1)) : 0,
    towerPlate: Math.max(0, ...ofKind(cut, 'tower').map((p) => p.plateM2)),
    courtWidth: Math.max(0, ...ofKind(cut, 'court').map((p) => p.widthM))
  };
}
