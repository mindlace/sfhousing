/**
 * The height limits on the ground: every lid at its limit above the slope under it, with its rims,
 * walls and labels, and the contours on the slope. Pure and worker-safe, and staged like the
 * worker's own builds, so a page can spread a view over frames.
 *
 * Rims and walls are split where their lid's edge is (`splitEdge`), so all three share points.
 */
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { drapePath, drapeSheetSteps, splitEdge, type Sheet } from '../ground/drape';
import { stagedBuild, type StagedBuild } from './city';
import { storiesToM } from './room';
import type { HeightCity, HeightLids, LabelSet, LidRims, LidWalls } from './types';

/** One face of a lid: `sheet` lies its piece's limit above the ground. */
export interface LidSheet {
  piece: number;
  sheet: Sheet;
}

export interface WallData {
  count: number;
  /** lng, lat of each wall's two ends. */
  a: Float64Array;
  b: Float64Array;
  /** The higher side. */
  piece: Uint32Array;
  /** Per wall: low and high at a, low and high at b. */
  z: Float32Array;
}

export interface DrapedLids {
  sheets: LidSheet[];
  rims: LidRims;
  walls: WallData;
  labels: LabelSet;
  paintLabels: LabelSet;
}

export interface DrapedContours {
  /** Chain i spans starts[i]..starts[i + 1], as `HeightCity.chains` has them. */
  starts: Uint32Array;
  /** lng, lat, z. */
  positions: Float64Array;
  labels: LabelSet;
}

type LngLat = [number, number];

/** Points between two yields: about 1 ms. */
const POINTS_PER_UNIT = 2048;

export const createLidDrape = (l: HeightLids, g: GroundGrid): StagedBuild<DrapedLids> =>
  stagedBuild(lidSteps(l, g), 'lid drape');
export const createContourDrape = (c: HeightCity, g: GroundGrid): StagedBuild<DrapedContours> =>
  stagedBuild(contourSteps(c, g), 'contour drape');

function whole<T>(build: StagedBuild<T>): T {
  build.step(Infinity, () => 0);
  return build.result();
}
export const drapeLids = (l: HeightLids, g: GroundGrid): DrapedLids => whole(createLidDrape(l, g));
export const drapeContours = (c: HeightCity, g: GroundGrid): DrapedContours =>
  whole(createContourDrape(c, g));

/** The worker's walls with their heights at both ends, as they are on a flat map. */
export function flatWalls(w: LidWalls): WallData {
  const z = new Float32Array(4 * w.count);
  for (let i = 0; i < w.count; i++) z.set([w.zLo[i], w.zHi[i], w.zLo[i], w.zHi[i]], 4 * i);
  return { count: w.count, a: w.a, b: w.b, piece: w.piece, z };
}

const pairs = (flat: Float64Array): LngLat[] =>
  Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);

export function* lidSteps(l: HeightLids, g: GroundGrid): Generator<void, DrapedLids, void> {
  const sheets: LidSheet[] = [];
  let since = 0;
  for (const { piece, rings } of l.faces) {
    const limitM = storiesToM(l.pieces.stories[piece]);
    const sheet = yield* drapeSheetSteps(g, rings.map(pairs), limitM);
    sheets.push({ piece, sheet });
    since += sheet.positions.length / 3;
    if (since >= POINTS_PER_UNIT) {
      since = 0;
      yield;
    }
  }
  const rims = yield* rimSteps(l.rims, g);
  yield;
  const walls = yield* wallSteps(l.walls, g);
  yield;
  return {
    sheets,
    rims,
    walls,
    labels: liftLabels(l.labels, g),
    paintLabels: liftLabels(l.paintLabels, g)
  };
}

function* rimSteps(r: LidRims, g: GroundGrid): Generator<void, LidRims, void> {
  const starts = new Uint32Array(r.starts.length);
  const positions: number[] = [];
  const put = (lng: number, lat: number, z: number) =>
    positions.push(lng, lat, groundAt(g, lng, lat) + z);
  let since = 0;
  for (let k = 0; k + 1 < r.starts.length; k++) {
    let from: LngLat | null = null;
    for (let v = r.starts[k]; v < r.starts[k + 1]; v++) {
      const [lng, lat, z] = r.positions.subarray(3 * v, 3 * v + 3);
      if (from) for (const between of splitEdge(g, from, [lng, lat])) put(...between, z);
      put(lng, lat, z);
      from = [lng, lat];
      if (++since % POINTS_PER_UNIT === 0) yield;
    }
    starts[k + 1] = positions.length / 3;
  }
  return { starts, positions: new Float64Array(positions), piece: r.piece, kind: r.kind };
}

function* wallSteps(w: LidWalls, g: GroundGrid): Generator<void, WallData, void> {
  const a: number[] = [];
  const b: number[] = [];
  const piece: number[] = [];
  const z: number[] = [];
  for (let i = 0; i < w.count; i++) {
    const end: LngLat = [w.b[2 * i], w.b[2 * i + 1]];
    let from: LngLat = [w.a[2 * i], w.a[2 * i + 1]];
    let fromM = groundAt(g, ...from);
    for (const to of [...splitEdge(g, from, end), end]) {
      const toM = groundAt(g, ...to);
      a.push(...from);
      b.push(...to);
      piece.push(w.piece[i]);
      z.push(fromM + w.zLo[i], fromM + w.zHi[i], toM + w.zLo[i], toM + w.zHi[i]);
      [from, fromM] = [to, toM];
    }
    if ((i + 1) % POINTS_PER_UNIT === 0) yield;
  }
  return {
    count: piece.length,
    a: new Float64Array(a),
    b: new Float64Array(b),
    piece: new Uint32Array(piece),
    z: new Float32Array(z)
  };
}

function* contourSteps(city: HeightCity, g: GroundGrid): Generator<void, DrapedContours, void> {
  const { starts: from, positions: flat } = city.chains;
  const starts = new Uint32Array(from.length);
  const positions: number[] = [];
  let since = 0;
  for (let k = 0; k + 1 < from.length; k++) {
    const path = drapePath(g, pairs(flat.subarray(2 * from[k], 2 * from[k + 1])), 0);
    for (const p of path) positions.push(...p);
    starts[k + 1] = positions.length / 3;
    since += path.length;
    if (since >= POINTS_PER_UNIT) {
      since = 0;
      yield;
    }
  }
  yield;
  return {
    starts,
    positions: new Float64Array(positions),
    labels: liftLabels(city.labels, g)
  };
}

/** Each label at its own height above the ground under it. */
function liftLabels(set: LabelSet, g: GroundGrid): LabelSet {
  const position = set.position.slice();
  for (let i = 0; i < position.length; i += 3)
    position[i + 2] += groundAt(g, position[i], position[i + 1]);
  return { ...set, position };
}
