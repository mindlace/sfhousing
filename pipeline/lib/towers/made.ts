// The work on one hand-made model of the `solids` step: from one object to the model's pieces on its
// lots, or why it cannot be drawn. It reads nothing but the object, so that its result can be kept
// (kept.ts). Whether the model is the shape to draw is asked where the results are put together
// (draw.ts), so that a review or a score makes no model again.
import type { Ring } from '../../../src/lib/solids/rings.js';
import { openDuck, type Duck } from '../duck.js';
import { packMesh, type PackedMesh } from '../solids/blob.js';
import { createCutter, type Cutter } from '../solids/cut.js';
import { shapeMesh } from './join.js';
import {
  curvedFallback,
  lngLatOf,
  modelBuilding,
  modelFit,
  modelLngLat,
  ringsOnGrid,
  snapModel,
  type ModelFallback
} from './pieces.js';
import type { ShapeFile } from './shape.js';

/** What `keptCodeHash` starts from. */
export const MODEL_WORK_CODE = ['pipeline/lib/towers/made.ts'];

export interface ModelInput {
  file: Omit<ShapeFile, 'review' | 'comparison'>;
  /** In EPSG:7131, as `siteOf` gives it, the ground of the replaced buildings in it. */
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[] }[];
  /** On the grid. */
  lots: [string, Ring[]][];
}

export type ModelResult =
  | { fallback: ModelFallback; why: string }
  | {
      pieces: [lot: string, mesh: PackedMesh][];
      /** The whole shape on the grid, not cut by lot. */
      mesh: PackedMesh;
      pastM: number;
      overlaps: { bid: string; areaM2: number }[];
      leftOut: { lot: string; volumeM3: number }[];
    };

/** What the work on a model uses besides its object. */
export interface ModelTools {
  db: Duck;
  cutter: Cutter;
}

/** The point of EPSG:7131, in the city, that `projectionOf` places. */
const A_POINT: [number, number] = [50_000, 25_000];

/**
 * What turns the coordinates, as no hash of the code tells it: the version of DuckDB's spatial
 * extension, which is installed apart from the package, and where it puts one point, which also
 * tells PROJ's environment (`PROJ_DATA`, `PROJ_NETWORK`) and two builds under one version.
 */
export async function projectionOf(db: Duck): Promise<string> {
  const [{ version }] = await db.all<{ version: string }>(
    "SELECT extension_version AS version FROM duckdb_extensions() WHERE extension_name = 'spatial'"
  );
  return [version, ...(await lngLatOf(db, [A_POINT]))].join(' ');
}

/**
 * A DuckDB with no table in it, which only turns coordinates, and the library that cuts.
 * `projects`: `projectionOf` it.
 */
export async function modelTools(): Promise<ModelTools & { projects: string; close(): void }> {
  const db = await openDuck();
  try {
    const projects = await projectionOf(db);
    return { db, projects, cutter: await createCutter(), close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Whether an error is the run's and not one file's: it was cancelled, or memory ran out. Every file
 * after it would fail too, so it ends the run.
 */
export function endsTheRun(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  // the join's library does not work on after a trap
  if (error instanceof RangeError || error instanceof WebAssembly.RuntimeError) return true;
  return (
    error.name === 'AbortError' ||
    /out of memory|cannot enlarge memory|bad_alloc|interrupt error/i.test(error.message)
  );
}

async function modelOf({ db, cutter }: ModelTools, i: ModelInput): Promise<ModelResult> {
  const { file } = i;
  const mesh = await shapeMesh(file);
  const tooCurved = curvedFallback(mesh);
  if (tooCurved) return tooCurved;
  const [footprint, ...theirs] = await ringsOnGrid(db, [
    i.footprint,
    ...i.neighbours.map((n) => n.rings)
  ]);
  const fit = modelFit(mesh, await modelLngLat(db, mesh, file.frame));
  const built = modelBuilding({
    file,
    fit,
    lots: new Map(i.lots),
    footprint,
    neighbours: i.neighbours.map(({ bid }, at) => ({ bid, rings: theirs[at] })),
    cutter
  });
  if ('fallback' in built) return built;
  return {
    pieces: [...built.pieces].map(([lot, piece]) => [lot, packMesh(piece)]),
    mesh: packMesh(snapModel(fit)),
    pastM: built.pastFootprintM,
    overlaps: built.overlaps,
    leftOut: built.leftOut
  };
}

/**
 * The model of one file. One that throws is `failed`, with its message; an error that ends the run
 * is thrown on.
 */
export const modelWork =
  (tools: ModelTools) =>
  (i: ModelInput): Promise<ModelResult> =>
    modelOf(tools, i).catch((error: unknown): ModelResult => {
      if (endsTheRun(error)) throw error;
      return { fallback: 'failed', why: (error as Error).message };
    });
