// What level a building stands at, and how far down its walls run. Worker-safe.
import { groundUnder, type GroundGrid } from '$lib/data/ground-codec';
import { EARTH_CIRCUMFERENCE_M, lngLatToGrid } from '$lib/data/mesh-grid';
import {
  boxesIntersect,
  pathBox,
  projectPath,
  segDist2,
  type XY,
  type XYBox
} from '$lib/plan/geometry';
import { pointInRings } from '$lib/sim/world/runner/lot-at';
import type { ModelMesh, ModelPlacement } from '../mesh/lot-control';
import { FOOTPRINT_M } from '../pack-timed';
import type { PackedCell, TimedPackedCell } from '../types';
import { farGroundM } from './far';

/** Walls run this far below the lowest ground under the building. */
export const WALL_FOOT_M = 10;
/** ... and this far under the ground drawn far off, where that is lower (far.ts): over a cliff. */
export const FAR_FOOT_M = 5;
/** Parts whose rings come this near are one building. */
const TOUCH_M = 0.3;
/** A model's vertices this near its bottom are its foot. */
const MODEL_FOOT_M = 0.05;

export interface Stand {
  baseM: number;
  /** Where its walls end (`footUnder`). */
  footM: number;
}

/** Where walls round these places end, over ground no lower than `lowestM`. */
export function footUnder(
  g: GroundGrid,
  ring: readonly [number, number][],
  lowestM: number
): number {
  let footM = lowestM - WALL_FOOT_M;
  for (const [lng, lat] of ring)
    footM = Math.min(footM, farGroundM(g, ...lngLatToGrid(lng, lat)) - FAR_FOOT_M);
  return footM;
}

export type StandInput = Pick<
  PackedCell,
  'partCount' | 'startIndices' | 'positions' | 'partTopM' | 'partSlot'
> & {
  /** Per part: [fromDay, toDay) of its revision. */
  partWindow?: Float32Array;
  /** Per part: its stored ground and the lowest point of it; NaN for none. */
  partGroundM?: Float32Array;
};

/** A cell's stands, two floats a part (`standsOf`), or null: it stands at 0, on a flat map. */
export type StandsOf = (c: TimedPackedCell) => Float32Array | null;

/** A part of some height: its ring in degrees and in metres, and the metres' box. */
interface Solid {
  k: number;
  ring: [number, number][];
  metres: XY[];
  box: XYBox;
}

/** Twice the signed area of a, b, c. */
const turn = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const cross = (a: XY, b: XY, c: XY, d: XY) =>
  turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;

/** Whether two rings overlap or come within TOUCH_M. */
function touch(a: Solid, b: Solid): boolean {
  if (!boxesIntersect(a.box, b.box)) return false;
  const near = TOUCH_M * TOUCH_M;
  for (let i = 1; i < a.metres.length; i++)
    for (let j = 1; j < b.metres.length; j++) {
      const [a0, a1, b0, b1] = [a.metres[i - 1], a.metres[i], b.metres[j - 1], b.metres[j]];
      if (cross(a0, a1, b0, b1)) return true;
      if (segDist2(a1, b0, b1) <= near || segDist2(b1, a0, a1) <= near) return true;
    }
  // apart at every edge: one is inside the other, or they are apart
  return pointInRings(a.metres[0], [b.metres]) || pointInRings(b.metres[0], [a.metres]);
}

const areaOf = ({ metres }: Solid) =>
  Math.abs(
    metres.reduce((sum, p, i) => sum + turn(metres[0], p, metres[(i + 1) % metres.length]), 0)
  );

/** The parts of one slot and revision as buildings: each the parts that touch, one through another. */
function buildingsOf(parts: Solid[]): Solid[][] {
  const left = new Set(parts);
  const out: Solid[][] = [];
  for (const first of parts) {
    if (!left.delete(first)) continue;
    const building = [first];
    for (const part of building)
      for (const other of left)
        if (touch(part, other)) {
          left.delete(other);
          building.push(other);
        }
    out.push(building);
  }
  return out;
}

/**
 * Two floats a part: baseM, footM. footM NaN: the part is flat and follows the ground.
 *
 * Parts of one slot and revision that touch are one building: it stands at the median ground under
 * its largest footprint, its foot under the lowest ground of any. A part with a stored ground
 * takes that instead, and joins no other.
 */
export function standsOf(g: GroundGrid, c: StandInput): Float32Array {
  const out = new Float32Array(2 * c.partCount);
  const groups = new Map<string, Solid[]>();
  for (let k = 0; k < c.partCount; k++) {
    const flat = !(c.partTopM[k] > FOOTPRINT_M);
    const ring: [number, number][] = [];
    for (let v = c.startIndices[k]; v < c.startIndices[k + 1]; v++)
      ring.push([c.positions[2 * v], c.positions[2 * v + 1]]);
    const storedM = c.partGroundM?.[2 * k] ?? NaN;
    const storedLowM = c.partGroundM?.[2 * k + 1] ?? NaN;
    if (Number.isFinite(storedM) && Number.isFinite(storedLowM)) {
      out.set([storedM, flat ? NaN : footUnder(g, ring, storedLowM)], 2 * k);
      continue;
    }
    if (flat) {
      out.set([groundUnder(g, [ring]).medianM, NaN], 2 * k);
      continue;
    }
    const metres = projectPath(ring);
    const key = `${c.partSlot[k]} ${c.partWindow?.[2 * k]} ${c.partWindow?.[2 * k + 1]}`;
    const solid: Solid = { k, ring, metres, box: pathBox(metres, TOUCH_M / 2) };
    const group = groups.get(key);
    if (group) group.push(solid);
    else groups.set(key, [solid]);
  }
  for (const group of groups.values())
    for (const building of buildingsOf(group)) {
      const under = building.map((part) => groundUnder(g, [part.ring]));
      const areas = building.map(areaOf);
      const { medianM } = under[areas.indexOf(Math.max(...areas))];
      const footM = Math.min(...building.map((part, i) => footUnder(g, part.ring, under[i].minM)));
      for (const { k } of building) out.set([medianM, footM], 2 * k);
    }
  return out;
}

/** A mesh's extent in its own metres, and the height up to which a vertex is its foot. */
export interface MeshExtent {
  west: number;
  south: number;
  east: number;
  north: number;
  footTopM: number;
}

const extents = new WeakMap<ModelMesh, MeshExtent>();

/** Read once a mesh. */
export function meshExtent(mesh: ModelMesh): MeshExtent {
  const known = extents.get(mesh);
  if (known) return known;
  let [west, south, bottom] = [Infinity, Infinity, Infinity];
  let [east, north] = [-Infinity, -Infinity];
  const { positions } = mesh;
  for (let i = 0; i < positions.length; i += 3) {
    west = Math.min(west, positions[i]);
    east = Math.max(east, positions[i]);
    south = Math.min(south, positions[i + 1]);
    north = Math.max(north, positions[i + 1]);
    bottom = Math.min(bottom, positions[i + 2]);
  }
  const extent = { west, south, east, north, footTopM: bottom + MODEL_FOOT_M };
  extents.set(mesh, extent);
  return extent;
}

/**
 * A model stands at the median ground under its extent, scaled and turned about its anchor as it is
 * drawn (mesh/models.ts), its foot under the lowest.
 */
export function standOfModel(
  g: GroundGrid,
  mesh: ModelMesh,
  anchor: [number, number],
  placement: ModelPlacement
): Stand {
  const { west, south, east, north } = meshExtent(mesh);
  const bearing = ((placement.bearingDeg ?? 0) * Math.PI) / 180;
  const degreesLat = ((placement.scale ?? 1) * 360) / EARTH_CIRCUMFERENCE_M;
  const degreesLng = degreesLat / Math.cos((anchor[1] * Math.PI) / 180);
  const [cos, sin] = [Math.cos(bearing), Math.sin(bearing)];
  const ring = [
    [west, south],
    [west, north],
    [east, north],
    [east, south]
  ].map(([x, y]): [number, number] => [
    anchor[0] + (x * cos + y * sin) * degreesLng,
    anchor[1] + (y * cos - x * sin) * degreesLat
  ]);
  const { medianM, minM } = groundUnder(g, [ring]);
  return { baseM: medianM, footM: footUnder(g, ring, minM) };
}
