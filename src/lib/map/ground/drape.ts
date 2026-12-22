// Lines and sheets that follow the ground. Worker-safe.
import earcut from 'earcut';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

export const DRAPE_STEP_M = 8;
export const SHEET_EDGE_M = 32;
/** An edge this short is never split: the grid's spacing. */
const MIN_EDGE_M = 4;
/** How far the ground may be off an edge at its quarter points, and off a triangle's centre. */
const EDGE_GAP_M = 0.5;
const CENTRE_GAP_M = 0.75;
/**
 * A triangle this thin gets no vertex at its centre, and an edge made inside it stays whole. On
 * steep ground the edge rule alone never ends: a long edge can pass at its quarter points while
 * the edges beside it fail for ever. No other sheet has these edges, so neighbours still agree.
 */
const MIN_WIDTH_M = 0.5;
/** In place of an edge's middle vertex: the edge is not split. */
const WHOLE = -1;

type LngLat = [number, number];
type LngLatZ = [number, number, number];

const lengthM = (ax: number, ay: number, bx: number, by: number) =>
  Math.hypot((bx - ax) * M_PER_DEG_LNG, (by - ay) * M_PER_DEG_LAT);

/**
 * lng/lat(/z) points resampled to at most DRAPE_STEP_M, each at ground + offsetM + its own z.
 * A null grid adds no points and uses ground 0.
 */
export function drapePath(
  g: GroundGrid | null,
  path: readonly (readonly number[])[],
  offsetM: number
): LngLatZ[] {
  const out: LngLatZ[] = [];
  const put = (lng: number, lat: number, z: number) =>
    out.push([lng, lat, (g ? groundAt(g, lng, lat) : 0) + offsetM + z]);
  path.forEach(([lng, lat, z = 0], i) => {
    if (g && i > 0) {
      const [fromLng, fromLat, fromZ = 0] = path[i - 1];
      // less a hair, so that 80 m is ten steps whatever the rounding
      const steps = Math.ceil(lengthM(fromLng, fromLat, lng, lat) / DRAPE_STEP_M - 1e-6);
      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        put(fromLng + (lng - fromLng) * t, fromLat + (lat - fromLat) * t, fromZ + (z - fromZ) * t);
      }
    }
    put(lng, lat, z);
  });
  return out;
}

/**
 * Whether an edge is split at its middle. Only its own two ends decide, taken in one order, so
 * two sheets that share an edge agree.
 */
function splits(g: GroundGrid, ax: number, ay: number, bx: number, by: number): boolean {
  if (bx < ax || (bx === ax && by < ay)) return splits(g, bx, by, ax, ay);
  const length = lengthM(ax, ay, bx, by);
  if (length > SHEET_EDGE_M) return true;
  if (length <= MIN_EDGE_M) return false;
  const from = groundAt(g, ax, ay);
  const rise = groundAt(g, bx, by) - from;
  return [0.25, 0.5, 0.75].some(
    (t) =>
      Math.abs(groundAt(g, ax + (bx - ax) * t, ay + (by - ay) * t) - from - rise * t) > EDGE_GAP_M
  );
}

/**
 * The points a sheet puts between two ends of an edge, in order from `a`; from `b` they are the
 * same points in reverse.
 */
export function splitEdge(g: GroundGrid, a: LngLat, b: LngLat): LngLat[] {
  if (!splits(g, a[0], a[1], b[0], b[1])) return [];
  const middle: LngLat = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return [...splitEdge(g, a, middle), middle, ...splitEdge(g, middle, b)];
}

export interface Sheet {
  /** lng, lat, z. */
  positions: Float64Array;
  /** Triangles, counter-clockwise from above. */
  indices: Uint32Array;
}

const isClosed = (ring: number[][]) => {
  const last = ring[ring.length - 1];
  return ring.length > 1 && ring[0][0] === last[0] && ring[0][1] === last[1];
};

/** A polygon (outer ring first) as triangles that bend with the ground. */
export function drapeSheet(g: GroundGrid, rings: number[][][], offsetM: number): Sheet {
  const flat: number[] = [];
  const holes: number[] = [];
  rings.forEach((ring, r) => {
    if (r > 0) holes.push(flat.length / 2);
    const points = isClosed(ring) ? ring.slice(0, -1) : ring;
    for (const [lng, lat] of points) flat.push(lng, lat);
  });

  const tri = earcut(flat, holes.length ? holes : null, 2);
  if (tri.length === 0) return { positions: new Float64Array(0), indices: new Uint32Array(0) };

  const positions: number[] = [];
  const addVertex = (lng: number, lat: number): number =>
    positions.push(lng, lat, groundAt(g, lng, lat) + offsetM) / 3 - 1;
  for (let i = 0; i < flat.length; i += 2) addVertex(flat[i], flat[i + 1]);

  // each edge's middle vertex, or WHOLE
  const middles = new Map<number, number>();
  const edgeKey = (a: number, b: number) => Math.min(a, b) * 2 ** 26 + Math.max(a, b);
  const middleOf = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    let middle = middles.get(key);
    if (middle === undefined) {
      const [ax, ay] = [positions[3 * a], positions[3 * a + 1]];
      const [bx, by] = [positions[3 * b], positions[3 * b + 1]];
      middle = splits(g, ax, ay, bx, by) ? addVertex((ax + bx) / 2, (ay + by) / 2) : WHOLE;
      middles.set(key, middle);
    }
    return middle;
  };

  const edgeM = (a: number, b: number) =>
    lengthM(positions[3 * a], positions[3 * a + 1], positions[3 * b], positions[3 * b + 1]);
  /** A triangle's least width: its height over its longest edge. */
  const widthM = (a: number, b: number, c: number) => {
    const [ax, ay] = [positions[3 * a], positions[3 * a + 1]];
    const doubleArea =
      ((positions[3 * b] - ax) * (positions[3 * c + 1] - ay) -
        (positions[3 * b + 1] - ay) * (positions[3 * c] - ax)) *
      M_PER_DEG_LNG *
      M_PER_DEG_LAT;
    return Math.abs(doubleArea) / Math.max(edgeM(a, b), edgeM(b, c), edgeM(c, a));
  };

  const todo: [number, number, number][] = [];
  for (let i = 0; i < tri.length; i += 3) {
    const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
    const [ax, ay] = [flat[2 * a], flat[2 * a + 1]];
    const turn =
      (flat[2 * b] - ax) * (flat[2 * c + 1] - ay) - (flat[2 * b + 1] - ay) * (flat[2 * c] - ax);
    todo.push(turn > 0 ? [a, b, c] : [a, c, b]);
  }

  const indices: number[] = [];
  for (let next = todo.pop(); next; next = todo.pop()) {
    let [a, b, c] = next;
    let [ab, bc, ca] = [middleOf(a, b), middleOf(b, c), middleOf(c, a)];
    const isWide = widthM(a, b, c) > MIN_WIDTH_M;
    // an edge made inside a thin triangle stays whole
    const inner = (p: number, q: number) => {
      if (!isWide) middles.set(edgeKey(p, q), WHOLE);
    };

    if (ab === WHOLE && bc === WHOLE && ca === WHOLE) {
      const centre = [0, 1, 2].map(
        (k) => (positions[3 * a + k] + positions[3 * b + k] + positions[3 * c + k]) / 3
      );
      const gap = groundAt(g, centre[0], centre[1]) + offsetM - centre[2];
      if (isWide && Math.abs(gap) > CENTRE_GAP_M) {
        const m = addVertex(centre[0], centre[1]);
        todo.push([a, b, m], [b, c, m], [c, a, m]);
      } else indices.push(a, b, c);
      continue;
    }

    // turned so that ab is split, and ca only when all three are
    while (ab === WHOLE || (ca !== WHOLE && bc === WHOLE)) {
      [a, b, c] = [b, c, a];
      [ab, bc, ca] = [bc, ca, ab];
    }
    if (bc === WHOLE) {
      inner(ab, c);
      todo.push([a, ab, c], [ab, b, c]);
    } else if (ca === WHOLE) {
      inner(ab, bc);
      todo.push([ab, b, bc]);
      if (edgeM(a, bc) < edgeM(ab, c)) {
        inner(a, bc);
        todo.push([a, ab, bc], [a, bc, c]);
      } else {
        inner(ab, c);
        todo.push([a, ab, c], [ab, bc, c]);
      }
    } else {
      inner(ab, bc);
      inner(bc, ca);
      inner(ca, ab);
      todo.push([a, ab, ca], [ab, b, bc], [bc, c, ca], [ab, bc, ca]);
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}
