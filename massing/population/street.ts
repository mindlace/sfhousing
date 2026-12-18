import { frameFromFront, toFrame, type Frame, type Pt, type Ring } from '../geom/frame';
import {
  area,
  boundsNear,
  boundsOf,
  pointInPolygon,
  pointInRing,
  region,
  type Bounds
} from '../geom/rings';

/** Where along a side the ground outside is tried. */
const ALONG = [0.2, 0.5, 0.8] as const;
/** How far outside the side, in metres; both must be clear. */
const OUTWARD_M = [2.5, 5] as const;
/** Clear places out of the three that make a street side. */
const CLEAR_NEEDED = 2;
/** Outward normals this close in direction (cosine) face the same street. */
const SAME_DIRECTION = 0.95;

function signedArea(ring: Ring): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    twice += ax * by - bx * ay;
  }
  return twice / 2;
}

interface Side {
  length: number;
  /** Unit outward normal. */
  outward: Pt;
}

function sidesOf(outer: Ring): Side[] {
  const ccw = signedArea(outer) >= 0;
  return outer.map((a, i) => {
    const b = outer[(i + 1) % outer.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) return { length, outward: [0, 0] };
    const right: Pt = [(b[1] - a[1]) / length, (a[0] - b[0]) / length];
    return { length, outward: ccw ? right : [-right[0], -right[1]] };
  });
}

/**
 * One flag per side of the lot (side i from outer[i] to outer[i + 1]): a street side when, at 20%,
 * 50% and 80% along it, the points 2.5 m and 5 m outward both fall in no parcel (the lot itself
 * included), at two places of the three. `nearbyParcels7131` holds each nearby parcel's rings
 * (outer first, holes after).
 */
export function streetSides(outer7131: Ring, nearbyParcels7131: Ring[][]): boolean[] {
  const sides = sidesOf(outer7131);
  const inSomeParcel = (p: Pt): boolean =>
    pointInRing(p, outer7131) || nearbyParcels7131.some((rings) => pointInPolygon(p, rings));
  return outer7131.map((a, i) => {
    const { length, outward } = sides[i];
    if (length === 0) return false;
    const b = outer7131[(i + 1) % outer7131.length];
    let clear = 0;
    for (const t of ALONG) {
      const at: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const open = OUTWARD_M.every(
        (d) => !inSomeParcel([at[0] + outward[0] * d, at[1] + outward[1] * d])
      );
      if (open) clear++;
    }
    return clear >= CLEAR_NEEDED;
  });
}

/**
 * The front: of the street sides, the direction (outward normals within cos 0.95) with the most
 * street length, and in it the longest side; the first at a tie. With no street side, the longest
 * side and `fallback` true.
 */
export function chooseFront(
  outer7131: Ring,
  sides: boolean[]
): { edge: number; fallback: boolean } {
  const geometry = sidesOf(outer7131);
  const longestOf = (indices: number[]): number =>
    indices.reduce((best, i) => (geometry[i].length > geometry[best].length ? i : best));
  const street = geometry.map((_, i) => i).filter((i) => sides[i] && geometry[i].length > 0);
  if (street.length === 0) return { edge: longestOf(geometry.map((_, i) => i)), fallback: true };
  let bestGroup: number[] = [];
  let bestLength = -1;
  for (const i of street) {
    const group = street.filter(
      (j) =>
        geometry[j].outward[0] * geometry[i].outward[0] +
          geometry[j].outward[1] * geometry[i].outward[1] >
        SAME_DIRECTION
    );
    const length = group.reduce((s, j) => s + geometry[j].length, 0);
    if (length > bestLength + 1e-9) {
      bestGroup = group;
      bestLength = length;
    }
  }
  return { edge: longestOf(bestGroup), fallback: false };
}

/** Nearby parcels are looked for this far beyond a lot's bounds: past the farthest point tried. */
const NEAR_M = 6;
/** The index's cell, in metres. */
const INDEX_CELL_M = 50;

export interface IndexedParcel {
  id: string;
  /** Each polygon [outer, ...holes], EPSG:7131. */
  polygons: Ring[][];
  bounds: Bounds;
}

/** Every parcel by a grid over its bounds, to find the ones near a lot. */
export class ParcelIndex {
  private cells = new Map<string, IndexedParcel[]>();

  constructor(parcels: { id: string; polygons: Ring[][] }[]) {
    for (const p of parcels) {
      const entry = { ...p, bounds: boundsOf(p.polygons.flat()) };
      for (const key of this.keys(entry.bounds, 0)) {
        const list = this.cells.get(key) ?? [];
        list.push(entry);
        this.cells.set(key, list);
      }
    }
  }

  private *keys(b: Bounds, padM: number): Generator<string> {
    const [i0, i1] = [b.minX - padM, b.maxX + padM].map((x) => Math.floor(x / INDEX_CELL_M));
    const [j0, j1] = [b.minY - padM, b.maxY + padM].map((y) => Math.floor(y / INDEX_CELL_M));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) yield `${i},${j}`;
  }

  /** Parcels other than `ids` whose bounds come within `padM` of the given bounds. */
  near(ids: string[], b: Bounds, padM: number = NEAR_M): IndexedParcel[] {
    const found = new Set<IndexedParcel>();
    for (const key of this.keys(b, padM))
      for (const p of this.cells.get(key) ?? [])
        if (!ids.includes(p.id) && boundsNear(p.bounds, b, padM)) found.add(p);
    return [...found].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  }
}

export interface FramedLot {
  outer7131: Ring;
  outer: Ring;
  rings: Ring[];
  areaM2: number;
  streetSides: boolean[];
  frameFallback: boolean;
  frame: Frame;
}

/**
 * A lot turned to its street: the largest polygon's outer ring (made CCW) gives the sides; the
 * front is chosen among the street sides, and with none the longest side is the front and is
 * marked a street side (`frameFallback`), so every distance to the street means something. The
 * lots of the building's own group (`sameGround`) never count as the ground beside it.
 */
export function frameLot(
  id: string,
  polygons7131: Ring[][],
  index: ParcelIndex,
  sameGround: string[] = []
): FramedLot {
  if (polygons7131.length === 0) throw new Error(`${id}: the lot has no polygon`);
  const largest = polygons7131.reduce((best, p) =>
    Math.abs(signedArea(p[0])) > Math.abs(signedArea(best[0])) ? p : best
  );
  const outer7131 = signedArea(largest[0]) >= 0 ? largest[0] : [...largest[0]].reverse();
  const nearby = index
    .near([id, ...sameGround], boundsOf([outer7131]))
    .flatMap((p) => p.polygons)
    .concat(polygons7131.filter((p) => p !== largest));
  const sides = streetSides(outer7131, nearby);
  const front = chooseFront(outer7131, sides);
  if (front.fallback) sides[front.edge] = true;
  const frame = frameFromFront(outer7131, front.edge);
  const rings = region(polygons7131.flat().map((ring) => ring.map((p) => toFrame(frame, p))));
  return {
    outer7131,
    outer: outer7131.map((p) => toFrame(frame, p)),
    rings,
    areaM2: area(rings),
    streetSides: sides,
    frameFallback: front.fallback,
    frame
  };
}
