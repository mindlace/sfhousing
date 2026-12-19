// The outline measures: what the face finder reads off the plain form's outline (vector, not the
// 1 m grid), and how far the footprint mirrors across the middle of its front.
import {
  faceProfiles,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections
} from '../geom/faces';
import type { Massing } from '../geom/massing';
import { area, boundsOf, intersect } from '../geom/rings';
import type { Lot } from '../population/types';
import type { OUTLINE_MEASURE_IDS } from './registry';

export type OutlineMeasures = Record<(typeof OUTLINE_MEASURE_IDS)[number], number>;

/**
 * mirrorFit (on trial): the footprint's area shared with its mirror image across
 * x = (minX + maxX) / 2, over the footprint's area; 0 with no footprint.
 */
function mirrorFitOf(footprint: ReturnType<typeof footprintOf>): number {
  if (!footprint.length) return 0;
  const { minX, maxX } = boundsOf(footprint);
  const mirrored = footprint.map((ring) =>
    ring.map(([x, y]): [number, number] => [minX + maxX - x, y]).reverse()
  );
  const total = area(footprint);
  return total > 0 ? area(intersect(footprint, mirrored)) / total : 0;
}

/**
 * The outline measures of a building taken to the detail level: street features per 10 m of
 * street face, edge jogs per 10 m of outline on every face, small roof parts, and the mirror fit.
 */
export function measureOutline(detailed: Massing, lot: Lot): OutlineMeasures {
  const footprint = footprintOf(detailed);
  const profiles = faceProfiles(footprint, streetDirections(lot));
  const street = profiles.filter((p) => p.street);
  const streetSpanM = street.reduce((sum, p) => sum + p.spanM, 0);
  const streetFeatures = street.flatMap((p) => p.features).filter(isFlair).length;
  const jogs = profiles.flatMap((p) => p.features).filter(isEdgeJog).length;
  let perimeterM = 0;
  for (const ring of footprint)
    for (let i = 0; i < ring.length; i++) {
      const q = ring[(i + 1) % ring.length];
      perimeterM += Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    }
  return {
    streetFeatures: streetSpanM ? (streetFeatures / streetSpanM) * 10 : 0,
    edgeJogs: perimeterM ? (jogs / perimeterM) * 10 : 0,
    smallRoofParts: roofParts(detailed).filter(isSmallRoofPart).length,
    mirrorFit: mirrorFitOf(footprint)
  };
}
