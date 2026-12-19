import type { Pt } from '../geom/frame';
import type { HeightGrid } from '../geom/grid';
import type { MeasuredLot } from '../population/types';
import { segmentDistance } from './raster';
import { PART_RULES } from './rules';
import type { PartKind } from './types';

/** Part ids live in an Int16Array: no cut may hold more parts than this. */
export const MAX_PARTS = 32767;

export interface Draft {
  kind: PartKind;
  cells: number[];
}

/** What the cut's stages share: the grid's counts, distances to the front, voxels and drafts. */
export interface CutState {
  g: HeightGrid;
  cells: number;
  cellArea: number;
  maxStories: number;
  builtCount: number;
  lotCount: number;
  built: (k: number) => boolean;
  /** Distance to the nearest street side, or y when the lot has none. */
  frontDist: Float32Array;
  /** The street side (by direction) nearest each cell. */
  streetSide: Int32Array;
  /** One edge of each street side. */
  sides: [Pt, Pt][];
  /** Every edge of each street side. */
  sideEdges: [Pt, Pt][][];
  /** Each street side's unit direction. */
  sideDir: Pt[];
  voxelPart: Int16Array;
  drafts: Draft[];
  /** Adds a draft part and returns its id. */
  add: (kind: PartKind, cells: number[]) => number;
  /** Gives a cell's stories [from, to) (0-based) to a part. */
  assign: (part: number, k: number, from: number, to: number) => void;
}

export function cutState(g: HeightGrid, lot: MeasuredLot): CutState {
  const cells = g.nx * g.ny;
  let maxStories = 1;
  let builtCount = 0;
  let lotCount = 0;
  for (let k = 0; k < cells; k++) if (g.inLot[k]) lotCount++;
  for (let k = 0; k < cells; k++)
    if (g.inLot[k] && g.stories[k]) {
      builtCount++;
      maxStories = Math.max(maxStories, g.stories[k]);
    }

  const streetEdges: [Pt, Pt][] = [];
  lot.outer.forEach((a, i) => {
    const b = lot.outer[(i + 1) % lot.outer.length];
    if (lot.streetSides[i] && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0) streetEdges.push([a, b]);
  });
  // street sides in one direction (within cos 0.95, as street.ts) are one side
  const sideOf: number[] = [];
  const sides: [Pt, Pt][] = [];
  const unit = ([a, b]: [Pt, Pt]): Pt => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  };
  for (const edge of streetEdges) {
    const [ux, uy] = unit(edge);
    const same = sides.findIndex((side) => {
      const [vx, vy] = unit(side);
      return ux * vx + uy * vy >= PART_RULES.sameSide;
    });
    sideOf.push(same >= 0 ? same : sides.push(edge) - 1);
  }
  const sideEdges: [Pt, Pt][][] = sides.map(() => []);
  streetEdges.forEach((edge, i) => sideEdges[sideOf[i]].push(edge));
  const frontDist = new Float32Array(cells);
  const streetSide = new Int32Array(cells);
  for (let k = 0; k < cells; k++) {
    if (!g.inLot[k]) continue;
    const i = k % g.nx;
    const j = (k - i) / g.nx;
    if (!streetEdges.length) {
      frontDist[k] = (j + 0.5) * g.cellM;
      continue;
    }
    const p: Pt = [(i + 0.5) * g.cellM, (j + 0.5) * g.cellM];
    let best = Infinity;
    streetEdges.forEach(([a, b], side) => {
      const d = segmentDistance(p, a, b);
      if (d < best - 1e-9) {
        best = d;
        streetSide[k] = sideOf[side];
      }
    });
    frontDist[k] = g.toStreet[k];
  }

  const voxelPart = new Int16Array(cells * maxStories).fill(-1);
  const drafts: Draft[] = [];
  return {
    g,
    cells,
    cellArea: g.cellM * g.cellM,
    maxStories,
    builtCount,
    lotCount,
    built: (k) => g.inLot[k] === 1 && g.stories[k] > 0,
    frontDist,
    streetSide,
    sides,
    sideEdges,
    sideDir: sides.map(unit),
    voxelPart,
    drafts,
    add(kind, partCells) {
      if (drafts.length >= MAX_PARTS)
        throw new RangeError(`a cut holds at most ${MAX_PARTS} parts (Int16 part ids)`);
      return drafts.push({ kind, cells: partCells }) - 1;
    },
    assign(part, k, from, to) {
      for (let s = from; s < to; s++) voxelPart[k * maxStories + s] = part;
    }
  };
}
