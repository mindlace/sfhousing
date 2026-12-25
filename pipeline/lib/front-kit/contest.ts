// Which body a house with a front stands on: today's shape, or the clean one where the LiDAR has
// it about as near. Both are measured without their fronts, over the same cells of the raster.
import { area, region, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import { roofErrorOver, type RoofCells, type RoofErrorResult } from '../roofs/roof-error.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { bodyAt } from './body.js';
import {
  cleanBody,
  cleanPieces,
  cleanRuns,
  frontSeenShare,
  ROUNDING_M,
  withFalseFront
} from './clean-body.js';
import { cutDepth, wallSetback } from './layouts.js';
import { sideFrame, type SideFrame } from './pavement.js';

/** The clean body is taken while its roof is at most this much further off on average. */
export const CLEAN_BODY_WORSE_M = 0.3;

/** NaN, of a body with no measured cells, keeps today's. */
export function bodyOf(i: { todayMeanM: number; cleanMeanM: number }): 'today' | 'clean' {
  return i.cleanMeanM - i.todayMeanM <= CLEAN_BODY_WORSE_M + ROUNDING_M ? 'clean' : 'today';
}

/** What the LiDAR has of a house: its outline, EPSG:7131, and the measured cells of its roof. */
export interface HouseRoof {
  footprint: Ring[];
  cells: RoofCells;
}

/** The measured height at a place of EPSG:7131, over the base; null on a cell not measured. */
function heightsOf({ w, shift, k, heightM }: RoofCells): (x: number, y: number) => number | null {
  const grid = new Float64Array(w.nx * w.ny).fill(NaN);
  k.forEach((cell, n) => {
    grid[cell] = heightM[n];
  });
  return (x, y) => {
    const i = Math.floor((x + shift.dx - w.x0) / w.res);
    const j = Math.floor((y + shift.dy - w.y0) / w.res);
    if (i < 0 || j < 0 || i >= w.nx || j >= w.ny) return null;
    const heightAt = grid[j * w.nx + i];
    return Number.isNaN(heightAt) ? null : heightAt;
  };
}

/** Today's shape of a house against the LiDAR. */
function errorOfPieces(
  pieces: readonly ArtifactPiece[],
  frame: SideFrame,
  cells: RoofCells
): RoofErrorResult {
  const xy: number[] = [];
  const zM: number[] = [];
  const indices: number[] = [];
  for (const { mesh } of pieces) {
    const from = zM.length;
    for (let v = 0; v < mesh.x.length; v++) {
      xy.push(...frame.toCity(...frame.fromGrid(mesh.x[v], mesh.y[v])));
      zM.push(mesh.zDm[v] / 10);
    }
    // the grid's y runs south and the city's north
    for (let t = 0; t < mesh.indices.length; t += 3)
      indices.push(from + mesh.indices[t], from + mesh.indices[t + 2], from + mesh.indices[t + 1]);
  }
  return roofErrorOver(cells, {
    xy7131: Float64Array.from(xy),
    zM: Float32Array.from(zM),
    indices: Uint32Array.from(indices)
  });
}

/**
 * Why today's body stands: the LiDAR has too little of the house, there is no clean body, its roof
 * is too far off, it cannot be put on the house's lots, its street edge is too low, or that edge is
 * lower and the LiDAR has little of the roof behind it. In the order they are looked for: a house
 * has the first.
 */
export const KEPT_REASONS = [
  'few_cells',
  'no_clean',
  'worse',
  'off_lots',
  'low_front',
  'unseen_front'
] as const;
export type KeptReason = (typeof KEPT_REASONS)[number];

/** How far each body's roof is from the LiDAR on average; NaN for a clean one that is none. */
export interface Contest {
  todayMeanM: number;
  cleanMeanM: number;
  /** The clean body as pieces for today's, where it is taken; else `kept` says why not. */
  pieces: ArtifactPiece[] | null;
  kept: KeptReason | null;
  /** The same without today's street wall over its roof, where `pieces` have it; else null. */
  withoutFalseFront: ArtifactPiece[] | null;
}

/** Whether the LiDAR has enough of a roof to judge a body by. */
function isSeen({ footprint, cells }: HouseRoof): boolean {
  const { leastCells, leastSeenShare } = FRONT_KIT.cleanBody;
  const seenM2 = cells.k.length * cells.w.res ** 2;
  return cells.k.length >= leastCells && seenM2 >= leastSeenShare * area(region(footprint));
}

/** @param i.lots each lot's rings on the grid, read even-odd */
export function contestOf(i: {
  record: FrontRecord;
  roof: HouseRoof;
  side: StreetSide;
  pieces: readonly ArtifactPiece[];
  lots: ReadonlyMap<string, Ring[]>;
}): Contest {
  const { record, roof, side, pieces, lots } = i;
  const frame = sideFrame(side);
  const todayMeanM = errorOfPieces(pieces, frame, roof.cells).meanM;
  const keep = (kept: KeptReason, cleanMeanM = NaN): Contest => ({
    todayMeanM,
    cleanMeanM,
    pieces: null,
    kept,
    withoutFalseFront: null
  });
  if (!isSeen(roof)) return keep('few_cells');
  const heightAt = heightsOf(roof.cells);
  const input = {
    footprint: roof.footprint,
    side,
    roofM: (u: number, v: number) => heightAt(...frame.toCity(u, v))
  };
  const runs = cleanRuns(input);
  const solid = cleanBody(input, runs);
  if (!runs || !solid) return keep('no_clean');
  const { positions } = solid;
  const corners = Array.from({ length: positions.length / 3 }, (_, v) => v);
  const cleanMeanM = roofErrorOver(roof.cells, {
    xy7131: Float64Array.from(
      corners.flatMap((v) => frame.toCity(positions[3 * v], positions[3 * v + 1]))
    ),
    zM: Float32Array.from(corners, (v) => positions[3 * v + 2]),
    // (u, v) is the city's plane mirrored
    indices: solid.indices.map((_, k, all) => all[k % 3 === 0 ? k : k % 3 === 1 ? k + 1 : k - 1])
  }).meanM;
  if (bodyOf({ todayMeanM, cleanMeanM }) === 'today') return keep('worse', cleanMeanM);

  const clean = cleanPieces(runs, input, pieces, lots);
  if (!clean) return keep('off_lots', cleanMeanM);
  const edgeOf = (own: readonly ArtifactPiece[]): number | null => {
    const meshes = own.map((p) => p.mesh);
    return bodyAt(frame, meshes).roofM;
  };
  const [todayM, cleanM] = [edgeOf(pieces), edgeOf(clean)];
  const { lowFrontM, unseenLowerM, leastFrontSeenShare } = FRONT_KIT.cleanBody;
  const isLowerBy = (m: number): boolean =>
    todayM !== null && cleanM !== null && todayM - cleanM > m + ROUNDING_M;
  if (isLowerBy(lowFrontM)) return keep('low_front', cleanMeanM);
  if (isLowerBy(unseenLowerM) && frontSeenShare(runs, input) < leastFrontSeenShare)
    return keep('unseen_front', cleanMeanM);
  const cutM = cutDepth(wallSetback(record, false));
  const walled = withFalseFront(runs, { ...input, todayM, cleanM, cutM });
  const withWall = walled.length > runs.length ? cleanPieces(walled, input, pieces, lots) : null;
  return {
    todayMeanM,
    cleanMeanM,
    pieces: withWall ?? clean,
    kept: null,
    withoutFalseFront: withWall && clean
  };
}
