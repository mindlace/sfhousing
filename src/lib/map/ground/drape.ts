// Lines and sheets that follow the ground. Worker-safe.
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { cornerSamples, crossings, fromSamples, sampleM, squaresOf, type Square } from './squares';
import { doubleArea, isInside, triangulate } from './triangulate';

export const DRAPE_STEP_M = 8;
export { SHEET_EDGE_M } from './squares';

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
 * The points a sheet puts between two ends of an edge: where it passes between squares. In order
 * from `a`; from `b` they are the same points in reverse.
 */
export function splitEdge(g: GroundGrid, a: LngLat, b: LngLat): LngLat[] {
  return crossings(g, a, b).map(({ lng, lat }) => [lng, lat]);
}

export interface Sheet {
  /** lng, lat, z. */
  positions: Float64Array;
  /** Triangles, counter-clockwise from above. */
  indices: Uint32Array;
}

/** What of a polygon's rings is in one square. */
interface Piece {
  square: Square;
  /** Runs of a ring from where it comes in to where it goes out. */
  runs: number[][];
  /** Rings that never leave it. */
  rings: number[][];
}

/** A place's distance round a square's sides, counter-clockwise from the south-west corner. */
function roundSquare({ x: x0, y: y0, size }: Square, x: number, y: number): number {
  if (y === y0) return x - x0;
  if (x === x0 + size) return size + y - y0;
  if (y === y0 + size) return 2 * size + x0 + size - x;
  return 3 * size + y0 + size - y;
}

/**
 * A polygon (outer ring first) as triangles that bend with the ground.
 *
 * It is cut along the grid's squares (squares.ts) and each piece made into triangles on its own,
 * so none reaches past its square: off the ground by SQUARE_GAP_M at most, or, in a square of one
 * cell, by a quarter of how far the cell's corners are from lying in a plane. Pieces share their
 * points along a square's side, and sheets share `splitEdge`'s along an edge.
 */
export function drapeSheet(g: GroundGrid, rings: number[][][], offsetM: number): Sheet {
  const steps = drapeSheetSteps(g, rings, offsetM);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Edges or squares between two yields of `drapeSheetSteps`: about 1 ms. */
const SHEET_UNIT = 256;

/** `drapeSheet` in short steps, for a polygon that may be the whole view. */
export function* drapeSheetSteps(
  g: GroundGrid,
  rings: number[][][],
  offsetM: number
): Generator<void, Sheet, void> {
  let worked = 0;
  const isUnitDone = () => ++worked % SHEET_UNIT === 0;
  const squares = squaresOf(g);
  const positions: number[] = [];
  const points = { xs: [] as number[], ys: [] as number[] };
  const addVertex = (lng: number, lat: number, z: number, x: number, y: number): number => {
    positions.push(lng, lat, z + offsetM);
    points.ys.push(y);
    return points.xs.push(x) - 1;
  };
  const onRing = (lng: number, lat: number, x: number, y: number) =>
    addVertex(lng, lat, groundAt(g, lng, lat), x, y);
  const samples = new Map<number, number>();
  const sampleVertex = (x: number, y: number): number => {
    const key = y * 2 ** 26 + x;
    let v = samples.get(key);
    if (v === undefined) {
      const [lng, lat] = fromSamples(g, x, y);
      samples.set(key, (v = addVertex(lng, lat, sampleM(g, x, y), x, y)));
    }
    return v;
  };

  const pieces = new Map<number, Piece>();
  const pieceAt = (cellX: number, cellY: number): Piece => {
    const key = squares.keyAt(cellX, cellY);
    let piece = pieces.get(key);
    if (!piece) {
      const size = squares.sizeAt(cellX, cellY);
      const [x, y] = [cellX, cellY].map((c) => Math.floor(c / size) * size);
      pieces.set(key, (piece = { square: { x, y, size }, runs: [], rings: [] }));
    }
    return piece;
  };

  // per row of cells: where the rings cross its middle
  const rows = new Map<number, number[]>();
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [r, given] of rings.entries()) {
    const ring = given.filter(([lng, lat], i) => {
      const [beforeLng, beforeLat] = given[(i + given.length - 1) % given.length];
      return lng !== beforeLng || lat !== beforeLat;
    });
    if (ring.length < 3) continue;
    const corners = ring.map(([lng, lat]) => onRing(lng, lat, ...cornerSamples(g, lng, lat)));
    // the inside is on the left: outer rings run counter-clockwise, holes clockwise
    if (doubleArea(points, corners) > 0 !== (r === 0)) {
      ring.reverse();
      corners.reverse();
    }
    let run: number[] = [];
    let piece: Piece | null = null;
    let first: number[] = [];
    for (const [i, from] of corners.entries()) {
      const next = (i + 1) % ring.length;
      const [ax, ay] = [points.xs[from], points.ys[from]];
      const [bx, by] = [points.xs[corners[next]], points.ys[corners[next]]];
      x0 = Math.min(x0, Math.floor(ax));
      x1 = Math.max(x1, Math.floor(ax));
      y0 = Math.min(y0, Math.floor(ay));
      y1 = Math.max(y1, Math.floor(ay));
      for (let row = Math.ceil(Math.min(ay, by) - 0.5); row + 0.5 < Math.max(ay, by); row++) {
        const x = ax + ((bx - ax) * (row + 0.5 - ay)) / (by - ay);
        const list = rows.get(row);
        if (list) list.push(x);
        else rows.set(row, [x]);
      }
      run.push(from);
      for (const c of crossings(g, ring[i], ring[next])) {
        const v = onRing(c.lng, c.lat, c.x, c.y);
        run.push(v);
        if (piece) piece.runs.push(run);
        else first = run; // the ring began inside a square: its last run goes before this
        piece = pieceAt(c.cellX, c.cellY);
        run = [v];
      }
      if (isUnitDone()) yield;
    }
    if (piece) piece.runs.push([...run, ...first]);
    else pieceAt(Math.floor(points.xs[run[0]]), Math.floor(points.ys[run[0]])).rings.push(run);
  }

  const isCellInside = (x: number, y: number) =>
    (rows.get(y) ?? []).filter((at) => at < x + 0.5).length % 2 === 1;

  /** The samples on a square's sides that are corners of it or of a neighbour, in order round it. */
  const samplesRound = ({ x, y, size }: Square): { at: number; x: number; y: number }[] => {
    const out: { at: number; x: number; y: number }[] = [];
    // each side: its first corner, the way along it, and the cells past it
    for (const [side, cx, cy, dx, dy, ox, oy] of [
      [0, x, y, 1, 0, 0, -1],
      [1, x + size, y, 0, 1, 0, 0],
      [2, x + size, y + size, -1, 0, -1, 0],
      [3, x, y + size, 0, -1, -1, -1]
    ]) {
      out.push({ at: side * size, x: cx, y: cy });
      for (let k = 1; k < size; k++) {
        const [px, py] = [cx + dx * k, cy + dy * k];
        const [pastX, pastY] = [px + ox, py + oy];
        if (squares.keyAt(pastX, pastY) !== squares.keyAt(pastX - dx, pastY - dy))
          out.push({ at: side * size + k, x: px, y: py });
      }
    }
    return out;
  };

  /** The outlines of a square's part of the polygon: each run, then the sides to the next one. */
  const outlinesOf = ({ square, runs }: Piece): number[][] => {
    const around = 4 * square.size;
    const round = samplesRound(square);
    const place = (v: number) => roundSquare(square, points.xs[v], points.ys[v]);
    const starts = runs.map((run) => place(run[0]));
    const left = new Set(runs.keys());
    const out: number[][] = [];
    for (const begin of left) {
      const outline: number[] = [];
      let at = begin;
      do {
        left.delete(at);
        outline.push(...runs[at]);
        const end = place(runs[at][runs[at].length - 1]);
        let next = -1;
        let ahead = Infinity;
        starts.forEach((start, k) => {
          let d = (start - end + around) % around;
          // out where it came in, round what is not the polygon: the rest of the square is
          if (d === 0 && k === at && doubleArea(points, runs[at]) < 0) d = around;
          if (d < ahead) [next, ahead] = [k, d];
        });
        const passed = round
          .map((s) => ({ ...s, d: (s.at - end + around) % around }))
          .filter(({ d }) => d > 0 && d < ahead)
          .sort((a, b) => a.d - b.d);
        for (const s of passed) outline.push(sampleVertex(s.x, s.y));
        at = next;
      } while (left.has(at));
      out.push(outline);
    }
    return out;
  };

  const indices: number[] = [];
  for (const piece of pieces.values()) {
    const outlines = piece.runs.length > 0 ? outlinesOf(piece) : [];
    const holes: number[][] = [];
    for (const ring of piece.rings) (doubleArea(points, ring) > 0 ? outlines : holes).push(ring);
    if (outlines.length === 0 && holes.length > 0)
      outlines.push(samplesRound(piece.square).map((s) => sampleVertex(s.x, s.y)));
    for (const outline of outlines) {
      const own =
        outlines.length === 1
          ? holes
          : holes.filter(([v]) => isInside(points, outline, points.xs[v], points.ys[v]));
      triangulate(points, outline, own, indices);
    }
    if (isUnitDone()) yield;
  }
  for (const square of squares.within(x0, y0, x1, y1)) {
    if (isUnitDone()) yield;
    if (pieces.has(squares.keyAt(square.x, square.y)) || !isCellInside(square.x, square.y))
      continue;
    const outline = samplesRound(square).map((s) => sampleVertex(s.x, s.y));
    triangulate(points, outline, [], indices);
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}
