// What a building's outline has before its front line that the LiDAR has low: a stair, a landing or
// a porch mapped as a part of the building, which a body as tall as the house would hide the door
// behind.
import {
  area,
  difference,
  inflate,
  polygons,
  region,
  union,
  type Ring
} from '../../../src/lib/solids/rings.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { StreetSide } from '../fronts/sides.js';
import { isVegCell } from '../lidar/derive.js';
import type { LidarMosaic } from '../lidar/mosaic.js';
import { cellMask } from '../lidar/raster.js';
import { boundsOf } from '../near-index.js';
import { clamp } from './levels.js';
import { overlap, sideFrame } from './pavement.js';

/** The low parts before a building's front line. */
export interface LowPart {
  /** The ground that the body gives up, EPSG:7131: that of the low parts, from the line on. */
  ground: Ring[];
  /** The middle of the largest one along the front, from its left end as seen from the street. */
  middleU: number;
}

/** Further than any part of a building before its line. */
const FAR_M = 1000;

/** The heights over the ground on a polygon's cells, lowest first, and the share that has one. */
function heightsOver(
  polygon: Ring[],
  { dx, dy }: { dx: number; dy: number },
  mosaic: LidarMosaic
): { heights: number[]; seenShare: number } {
  const [x0, y0, x1, y1] = boundsOf(polygon[0]);
  const w = mosaic.window({ x0: x0 + dx, y0: y0 + dy, x1: x1 + dx, y1: y1 + dy });
  if (!w) return { heights: [], seenShare: 0 };
  const mask = cellMask(w, [polygon], dx, dy);
  const cells = Array.from(mask.keys()).filter((c) => mask[c]);
  const heights = cells
    .filter((c) => !isVegCell(w, c) && Number.isFinite(w.hag[c]))
    .map((c) => w.hag[c])
    .sort((a, b) => a - b);
  return { heights, seenShare: heights.length / Math.max(1, cells.length) };
}

const at = (sorted: readonly number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

/**
 * What the outline has before the front line that the LiDAR has low; null for nothing.
 *
 * @param footprint the building's polygons, EPSG:7131, each its outer ring and its holes
 * @param shift the raster stands at footprint + shift
 */
export function lowBefore(
  footprint: readonly Ring[][],
  side: StreetSide,
  shift: { dx: number; dy: number },
  mosaic: LidarMosaic
): LowPart | null {
  const sizes = FRONT_KIT.before;
  const { fromCity, toCity, lengthM } = sideFrame(side);
  const plan = region(footprint.flat().map((ring) => ring.map(fromCity)));
  const between = (u0: number, u1: number, v0: number, v1: number): Ring[] =>
    overlap(plan, [
      [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1]
      ]
    ]);
  const inCity = (rings: Ring[]): Ring[] => rings.map((ring) => ring.map(([u, v]) => toCity(u, v)));
  const parts = polygons(between(-FAR_M, FAR_M, sizes.fromM, FAR_M));
  const isBefore = (part: Ring[]): boolean => {
    const us = part[0].map(([u]) => u);
    const out: Ring = [
      [-FAR_M, sizes.outM],
      [FAR_M, sizes.outM],
      [FAR_M, FAR_M],
      [-FAR_M, FAR_M]
    ];
    return (
      Math.min(...us) >= -sizes.pastEndM &&
      Math.max(...us) <= lengthM + sizes.pastEndM &&
      area(overlap(part, [out])) > sizes.leastM2
    );
  };
  const before = parts.filter(isBefore);
  if (!before.length) return null;
  const [near, deep] = sizes.houseM;
  const behind = polygons(between(0, lengthM, -deep, -near)).flatMap(
    (polygon) => heightsOver(inCity(polygon), shift, mosaic).heights
  );
  if (!behind.length) return null;
  const houseM = at(
    behind.sort((a, b) => a - b),
    0.5
  );
  const isLow = (part: Ring[]): boolean => {
    const { heights, seenShare } = heightsOver(inCity(part), shift, mosaic);
    if (!heights.length || seenShare < sizes.seenShare) return false;
    const [lower, middle, upper] = [0.25, 0.5, 0.75].map((share) => at(heights, share));
    if (upper - lower <= sizes.room.flatM && middle > sizes.room.overM) return false;
    return at(heights, sizes.share) < Math.min(sizes.lowM, sizes.houseShare * houseM);
  };
  const low = before.filter(isLow);
  if (!low.length) return null;
  const rest = parts.filter((part) => !low.includes(part));
  const around = overlap(inflate(union(...low), sizes.besideM), [
    [
      [-FAR_M, 0],
      [FAR_M, 0],
      [FAR_M, FAR_M],
      [-FAR_M, FAR_M]
    ]
  ]);
  const [largest] = [...low].sort((a, b) => area(b) - area(a));
  const us = largest[0].map(([u]) => clamp(u, 0, lengthM));
  return {
    ground: inCity(rest.length ? difference(around, union(...rest)) : around),
    middleU: (Math.min(...us) + Math.max(...us)) / 2
  };
}
