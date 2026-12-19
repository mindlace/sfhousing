// The outline measures: what the face finder reads off the plain form's outline (vector, not the
// 1 m grid), and how far the footprint mirrors across the middle of its front.
import {
  faceProfiles,
  type FaceDirection,
  type FaceProfile,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections
} from '../geom/faces';
import type { Massing } from '../geom/massing';
import { area, boundsOf, intersect, outerPerimeter } from '../geom/rings';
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

/** Two readings of one corner notch agree to this much, in metres. */
const NOTCH_TOLERANCE_M = 0.3;

interface CornerJog {
  direction: FaceDirection;
  endPlaneM: number;
  stepM: number;
}

/**
 * The edge jogs of every face, each physical step once. A notch at a corner is seen by both faces
 * that meet there: the front reads its short side as the step and its long side as the end plane,
 * and the side face reads the same two segments the other way round. A jog whose deeper plane is
 * the end of a run is a candidate; a front or rear candidate and a left or right one whose end
 * plane and step swap (within `NOTCH_TOLERANCE_M`) are one notch, counted once.
 */
export function countEdgeJogs(profiles: readonly FaceProfile[]): number {
  let count = 0;
  const corners: CornerJog[] = [];
  for (const profile of profiles) {
    const { planes } = profile;
    const endOfRun = (i: number): boolean =>
      i === 0 ||
      i === planes.length - 1 ||
      planes[i].fromM - planes[i - 1].toM > 0.05 ||
      planes[i + 1].fromM - planes[i].toM > 0.05;
    for (const jog of profile.features.filter(isEdgeJog)) {
      const i = planes.findIndex((p) => Math.abs(p.fromM - jog.atM) < 1e-9);
      const deeper = i > 0 && planes[i].depthM > planes[i - 1].depthM ? i : i - 1;
      if (i <= 0 || !endOfRun(deeper)) {
        count++;
        continue;
      }
      const plane = planes[deeper];
      corners.push({
        direction: profile.direction,
        endPlaneM: plane.toM - plane.fromM,
        stepM: jog.depthM
      });
    }
  }
  const alongFront = (c: CornerJog): boolean => c.direction === 'front' || c.direction === 'rear';
  const taken = new Set<CornerJog>();
  for (const a of corners.filter(alongFront)) {
    const partner = corners.find(
      (b) =>
        !alongFront(b) &&
        !taken.has(b) &&
        Math.abs(a.endPlaneM - b.stepM) <= NOTCH_TOLERANCE_M &&
        Math.abs(a.stepM - b.endPlaneM) <= NOTCH_TOLERANCE_M
    );
    if (partner) taken.add(partner);
  }
  return count + corners.length - taken.size;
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
  const jogs = countEdgeJogs(profiles);
  const perimeterM = outerPerimeter(footprint);
  return {
    streetFeatures: streetSpanM ? (streetFeatures / streetSpanM) * 10 : 0,
    edgeJogs: perimeterM ? (jogs / perimeterM) * 10 : 0,
    smallRoofParts: roofParts(detailed).filter(isSmallRoofPart).length,
    mirrorFit: mirrorFitOf(footprint)
  };
}
