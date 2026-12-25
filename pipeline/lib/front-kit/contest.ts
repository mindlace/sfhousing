// Which body a house with a front stands on: today's shape, or the clean one where the LiDAR has it
// about as near. Both are measured without their fronts, over the same cells of the raster.
import type { Ring } from '../../../src/lib/solids/rings.js';
import type { StreetSide } from '../fronts/sides.js';
import { roofErrorOver, type RoofCells, type RoofErrorResult } from '../roofs/roof-error.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { bodyAt } from './body.js';
import { cleanBody, cleanPieces, cleanRuns, withFalseFront } from './clean-body.js';
import { sideFrame, type SideFrame } from './pavement.js';

/** The clean body is taken while its roof is at most this much further from the LiDAR on average. */
export const CLEAN_BODY_WORSE_M = 0.3;
/** Two heights apart by a rounding are one. */
const ROUNDING_M = 1e-9;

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

/** How far each body's roof is from the LiDAR on average; NaN for a clean one that is none. */
export interface Contest {
  todayMeanM: number;
  cleanMeanM: number;
  /** The clean body as pieces for today's, where it is taken. */
  pieces: ArtifactPiece[] | null;
}

/** @param i.lots each lot's rings on the grid, read even-odd */
export function contestOf(i: {
  roof: HouseRoof;
  side: StreetSide;
  pieces: readonly ArtifactPiece[];
  lots: ReadonlyMap<string, Ring[]>;
}): Contest {
  const { roof, side, pieces, lots } = i;
  const frame = sideFrame(side);
  const todayMeanM = errorOfPieces(pieces, frame, roof.cells).meanM;
  const none = { todayMeanM, cleanMeanM: NaN, pieces: null };
  const heightAt = heightsOf(roof.cells);
  const input = {
    footprint: roof.footprint,
    side,
    roofM: (u: number, v: number) => heightAt(...frame.toCity(u, v))
  };
  const runs = cleanRuns(input);
  const solid = cleanBody(input, runs);
  if (!runs || !solid) return none;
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
  if (bodyOf({ todayMeanM, cleanMeanM }) === 'today')
    return { todayMeanM, cleanMeanM, pieces: null };
  const { roofM } = bodyAt(
    frame,
    pieces.map((p) => p.mesh)
  );
  const withWall = withFalseFront(runs, roofM);
  return { todayMeanM, cleanMeanM, pieces: cleanPieces(withWall, input, pieces, lots) };
}
