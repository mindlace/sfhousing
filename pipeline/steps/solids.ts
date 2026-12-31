// `npm run pipeline -- solids [--fixture]`: mesh every building's render boxes on each lot into one
// closed solid and lock them as the `building-solids` artifact. The render boxes are build's own
// (the locked building-boxes artifact through 76_render_boxes.sql); `build` only reads the solids.
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { solidTriangles } from '../../src/lib/solids/piece';
import { MAP_SQL_VARS } from '../config/map-sql-vars.js';
import {
  emptyFrontCounts,
  FRONT_BLOBS,
  FRONT_COLUMNS,
  frontRows,
  readLots,
  readNeighbours,
  type CityFronts
} from '../lib/front-kit/city.js';
import { createFrontBuilder } from '../lib/front-kit/join.js';
import { readRoofSurvey } from '../lib/front-kit/roof-survey.js';
import { FRONTS_ID, frontsLockProblem, readFronts } from '../lib/fronts/artifact.js';
import { withKeptDay } from '../lib/derived-entry.js';
import { openDuck, type Duck } from '../lib/duck.js';
import { keepEach, keeperFor, type Keeper, type KeptRun } from '../lib/kept.js';
import { keptCodeHash } from '../lib/kept-code.js';
import { BOXES_ID, boxesFilesOf, boxesLockProblem } from '../lib/lidar/artifact.js';
import { openLidarMosaic } from '../lib/lidar/mosaic.js';
import {
  canonicalJson,
  isCommittedLock,
  readLock,
  verifyRaw,
  writeLock,
  type Lock,
  type LockEntry
} from '../lib/lock.js';
import { loadOutlines } from '../lib/outlines/artifact.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { storeDerivedFile } from '../lib/raw.js';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsFileOf,
  roofFitsLockProblem
} from '../lib/roofs/artifact.js';
import { solidToBlobs } from '../lib/solids/blob.js';
import {
  type ArtifactBuilding,
  FIT_PIECE_FALLBACKS,
  fitCounts,
  PIECE_FALLBACKS,
  type ArtifactPiece,
  type HoledRepair
} from '../lib/solids/assemble.js';
import {
  SOLIDS_FILES,
  SOLIDS_HOMEPAGE,
  SOLIDS_ID,
  SOLIDS_LABEL,
  SOLIDS_LICENSE,
  solidsInputsOf,
  solidsUpstreamVersion
} from '../lib/solids/artifact.js';
import type { Cutter } from '../lib/solids/cut.js';
import { joinBuilding } from '../lib/solids/join.js';
import { lotsOf } from '../lib/solids/read.js';
import {
  TODAY_WORK_CODE,
  unpackPieces,
  type Assemble,
  type TodayResult
} from '../lib/solids/today.js';
import { BATCH_BUILDINGS, todayOf } from '../lib/solids/today-inputs.js';
import { runSql } from '../lib/sql.js';
import {
  BRIDGE_BUILDINGS,
  bridgeBuildingProblems,
  bridgeFrontsProblem,
  type BridgeBuilding
} from '../lib/towers/bridges.js';
import {
  modelInputs,
  reviewNotes,
  towerProblems,
  towersOf,
  type Towers
} from '../lib/towers/draw.js';
import {
  MODEL_WORK_CODE,
  modelTools,
  modelWork,
  type ModelInput,
  type ModelResult
} from '../lib/towers/made.js';
import { shapesDirOf, shapesHash, shapesIn } from '../lib/towers/shapes-hash.js';
import { shapeFileName, type ShapeFile } from '../lib/towers/shape.js';
import { replacedBy, sitesOf, surveyLock } from '../lib/towers/site.js';
import { solidsCodeHash } from '../lib/version.js';
import { lidarTilesOf } from '../sources/lidar.js';
import { STEP_SOURCE_IDS, loadNormalised, normaliseAll } from '../sources/normalise.js';
import { loadRenderBoxes } from './render-boxes.js';

/** The mini fixture's fixed retrieval date, as `boxes --fixture` stamps it (make-fixture.ts). */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';
/** Kept models made again in each run: one takes many times a plain shape's time. */
const MODELS_SAMPLE = 100;
/** Repaired polygons that gained a hole named in the output, to look at on the map. */
const HOLED_SHOWN = 20;

/** The hashes of the two works' code (`solidsWorkCode`). */
export interface SolidsWorkCode {
  today: string;
  models: string;
}

/** `keptCodeHash` of what makes a plain shape and of what makes a model. */
export const solidsWorkCode = (repoRoot: string): SolidsWorkCode => ({
  today: keptCodeHash(repoRoot, TODAY_WORK_CODE),
  models: keptCodeHash(repoRoot, MODEL_WORK_CODE)
});

export interface SolidsCommandOpts {
  /** The lock read and written: the committed one, the mini's, or a scratch lock (`--lock`). */
  lockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>` (the mini fixture), and the artifact is stored by name. */
  byName: boolean;
  repoRoot: string;
  /**
   * The lock entry's retrievedAt (default now; with `fixture`, the mini fixture's date), unless the
   * products are the locked ones (`withKeptDay`).
   */
  now?: Date;
  /** The mini fixture: its SB 79 exemption transcription and fixed retrievedAt. */
  fixture?: boolean;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** The piece assembly (default assemblePiecesCounting); tests swap it to fault the lot read. */
  assemble?: Assemble;
  /** The library that cuts a building by lot (default createCutter); tests swap it to fault a cut. */
  cutter?: Cutter;
  /**
   * The hand-made towers' files (default the committed ones, the mini's own with `fixture`); a
   * folder that is not there holds none.
   */
  shapesDir?: string;
  /** Buildings a bridge's model stands for (default the committed list, none with `fixture`). */
  bridgeBuildings?: readonly BridgeBuilding[];
  /** The lock that names the survey (default the live one; the mini's with `byName`). */
  lidarLockPath?: string;
  /**
   * Where each building's plain shape and each model are kept (`sharedCache().kept`); without it,
   * and with `assemble` or `cutter` given, nothing outlives the run.
   */
  keptDir?: string | null;
  /** Make every shape and model again, and write over what was kept. */
  force?: boolean;
  /** `solidsWorkCode`, from a caller that reads or waits before this starts. */
  code?: SolidsWorkCode;
  /** Told the shape files whose model threw: the run goes on, and is not one to use again. */
  onFailedModels?: (files: string[]) => void;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

class Ndjson {
  private fd: number;
  constructor(readonly path: string) {
    this.fd = openSync(path, 'w');
  }
  push(row: Record<string, unknown>): void {
    writeSync(this.fd, JSON.stringify(row) + '\n');
  }
  close(): void {
    closeSync(this.fd);
  }
}

const PIECE_COLUMNS = `{parcel_id: 'VARCHAR', bid: 'VARCHAR', ordinal: 'INTEGER',
  method: 'VARCHAR', fallback: 'VARCHAR', fit_fallback: 'VARCHAR', hs: 'INTEGER',
  ground_m: 'DOUBLE', ground_min_m: 'DOUBLE',
  boxes: 'STRUCT(k INTEGER, height_m DOUBLE, base_m DOUBLE, cx INTEGER, cy INTEGER)[]',
  centre_x: 'INTEGER', centre_y: 'INTEGER', tile_x: 'INTEGER', tile_y: 'INTEGER',
  open_edges: 'INTEGER', outside_vertices: 'INTEGER', triangles: 'INTEGER',
  prism_triangles: 'INTEGER', prism_triangles_no_ground: 'INTEGER',
  stage1_triangles: 'INTEGER', replaced: 'BOOLEAN', vertices: 'VARCHAR', indices: 'VARCHAR',
  mesh: 'VARCHAR'}`;
const BUILDING_COLUMNS = `{bid: 'VARCHAR', method: 'VARCHAR', fit_reason: 'VARCHAR',
  model_reason: 'VARCHAR', model_past_m: 'DOUBLE',
  model_overlaps: 'STRUCT(bid VARCHAR, area_m2 DOUBLE)[]',
  pieces: 'INTEGER', pieces_fallback: 'INTEGER', triangles: 'INTEGER', piece_triangles: 'INTEGER',
  prism_triangles: 'INTEGER', vertices: 'VARCHAR', indices: 'VARCHAR'}`;

function pieceRow(p: ArtifactPiece): Record<string, unknown> {
  const { vertices, indices } = solidToBlobs(p.mesh);
  return {
    parcel_id: p.parcelId,
    bid: p.bid,
    ordinal: p.ordinal,
    method: p.method,
    fallback: p.fallback,
    fit_fallback: p.fitFallback,
    hs: p.hs,
    ground_m: p.groundM,
    ground_min_m: p.groundMinM,
    boxes: p.boxes.map((b) => ({
      k: b.k,
      height_m: b.heightM,
      base_m: b.baseM,
      cx: b.cx,
      cy: b.cy
    })),
    centre_x: p.centreX,
    centre_y: p.centreY,
    tile_x: p.tileX,
    tile_y: p.tileY,
    open_edges: p.openEdges,
    outside_vertices: p.outsideVertices,
    triangles: solidTriangles(p.mesh),
    prism_triangles: p.prismTriangles,
    prism_triangles_no_ground: p.prismTrianglesNoGround,
    stage1_triangles: p.stage1Triangles,
    replaced: p.replaced,
    vertices: vertices.toString('base64'),
    indices: indices.toString('base64'),
    mesh: createHash('sha256').update(vertices).update(indices).digest('hex')
  };
}

function buildingRow(b: ArtifactBuilding): Record<string, unknown> {
  const { vertices, indices } = solidToBlobs(b.mesh);
  return {
    bid: b.bid,
    method: b.method,
    fit_reason: b.fitReason,
    model_reason: b.model?.reason ?? null,
    model_past_m: b.model?.pastM ?? null,
    model_overlaps: b.model?.overlaps?.map((o) => ({ bid: o.bid, area_m2: o.areaM2 })) ?? null,
    pieces: b.pieces,
    pieces_fallback: b.piecesFallback,
    triangles: b.triangles,
    piece_triangles: b.pieceTriangles,
    prism_triangles: b.prismTriangles,
    vertices: vertices.toString('base64'),
    indices: indices.toString('base64')
  };
}

/** The run's counts, one line each in key order. */
interface SolidsCounts {
  [key: string]: number;
}

function emptyCounts(): SolidsCounts {
  const c: SolidsCounts = {
    'solids.buildings': 0,
    'solids.buildings.prisms': 0,
    'solids.buildings.parts': 0,
    'solids.buildings.fitted': 0,
    'solids.buildings.fit_fell_back': 0,
    'solids.buildings.modelled': 0,
    'solids.buildings.model_fallback': 0,
    'solids.buildings.replaced': 0,
    'solids.pieces': 0,
    'solids.pieces.dropped': 0,
    'solids.pieces.lot_missing': 0,
    'solids.pieces.fitted': 0,
    'solids.pieces.modelled': 0,
    'solids.pieces.model_no_lot': 0,
    'solids.rings.cleaned': 0,
    'solids.rings.repaired': 0,
    'solids.rings.crossed_kept': 0,
    'solids.rings.repaired_holed': 0,
    'solids.rings.simplified': 0,
    'solids.rings.simplify_kept': 0,
    'solids.corners.before': 0,
    'solids.corners.after': 0,
    'solids.pieces.simplify_rung.full': 0,
    'solids.pieces.simplify_rung.one': 0,
    'solids.pieces.simplify_rung.none': 0,
    'solids.pieces.fallback_simplified': 0,
    'solids.pieces.hole_filled': 0,
    'solids.triangles.pieces': 0,
    'solids.triangles.prisms': 0,
    'solids.triangles.max_piece': 0
  };
  Object.assign(c, emptyFrontCounts());
  for (const f of PIECE_FALLBACKS) c[`solids.pieces.fallback.${f}`] = 0;
  for (const f of FIT_PIECE_FALLBACKS) c[`solids.pieces.fit_fallback.${f}`] = 0;
  return c;
}

const byHole = (a: HoledRepair, b: HoledRepair): number =>
  b.holeArea - a.holeArea ||
  (a.bid < b.bid ? -1 : a.bid > b.bid ? 1 : 0) ||
  (a.parcelId ?? '').localeCompare(b.parcelId ?? '');

/** The repaired polygons that gained a hole, largest hole first, one line each, at most 20. */
export function holedRepairLines(repairs: readonly HoledRepair[]): string[] {
  return [...repairs]
    .sort(byHole)
    .slice(0, HOLED_SHOWN)
    .map(
      (r) => `repaired with a hole: ${r.bid} lot ${r.parcelId ?? 'none'} hole ${r.holeArea} step²`
    );
}

/** Whether the making threw, by an error that may pass. */
const hasFailed = (made: ModelResult): boolean => 'fallback' in made && made.fallback === 'failed';

/**
 * The models of the shape files, from the store or made and kept: all of them, drawn or not. A file
 * that throws is not kept, as its error may pass. An error that ends the run is thrown on, once
 * `err` has the file's name.
 */
export async function modelsOf(
  db: Duck,
  shapes: ReadonlyMap<string, ShapeFile>,
  sites: Awaited<ReturnType<typeof sitesOf>>,
  keeper: Keeper,
  o: { code: string; cutter?: Cutter; err: (line: string) => void }
): Promise<KeptRun<ModelResult>> {
  const tools = await modelTools();
  const model = modelWork({ db: tools.db, cutter: o.cutter ?? tools.cutter });
  try {
    return await keepEach<ModelInput, ModelResult>(
      { ...keeper, sample: MODELS_SAMPLE },
      {
        step: 'solids-models',
        code: `${o.code} spatial ${tools.projects}`,
        items: modelInputs(db, shapes, sites),
        work: (input) =>
          model(input).catch((error: unknown) => {
            // one file's own fault can look like memory running out
            o.err(`${shapeFileName(input.file)}: the run stopped while this tower was modelled`);
            throw error;
          }),
        keeps: (made) => !hasFailed(made)
      }
    );
  } finally {
    tools.close();
  }
}

/**
 * Joins each building's plain shape (`today`) with the hand-made `towers`, a batch at a time so
 * that only one batch's meshes are in memory, and writes the rows of the three files (blobs as
 * base64), the houses of `city` with their fronts, beside the pieces as they are. Returns the
 * counts and the repaired polygons that gained a hole (the largest 20).
 */
async function writeSolidRows(
  db: Duck,
  files: { pieces: string; buildings: string; fronts: string },
  today: KeptRun<TodayResult>,
  towers: Towers,
  city: CityFronts | null
): Promise<{ counts: SolidsCounts; holed: HoledRepair[] }> {
  const counts = emptyCounts();
  let holed: HoledRepair[] = [];
  const bids = (
    await db.all<{ bid: string }>('SELECT DISTINCT bid FROM render_pieces ORDER BY bid')
  ).map((r) => r.bid);
  const pieceOut = new Ndjson(files.pieces);
  const buildingOut = new Ndjson(files.buildings);
  const frontOut = new Ndjson(files.fronts);
  try {
    for (let at = 0; at < bids.length; at += BATCH_BUILDINGS) {
      const batch = bids.slice(at, at + BATCH_BUILDINGS);
      const pieces: ArtifactPiece[] = [];
      for (const bid of batch) {
        const plain = today.read(bid);
        for (const [key, n] of Object.entries(plain.counts)) counts[key] += n;
        holed = [...holed, ...plain.holed].sort(byHole).slice(0, HOLED_SHOWN);
        const { pieces: own, building } = joinBuilding(bid, plain, towers);
        pieces.push(...own);
        counts['solids.buildings']++;
        if (building.model?.reason) counts['solids.buildings.model_fallback']++;
        // a fitted building is counted fitted or fit_fell_back from its pieces
        if (towers.replaced.has(bid)) counts['solids.buildings.replaced']++;
        else if (building.method !== 'fitted') counts[`solids.buildings.${building.method}`]++;
        buildingOut.push(buildingRow(building));
      }
      const fitted = fitCounts(pieces);
      counts['solids.pieces.fitted'] += fitted.fittedPieces;
      counts['solids.buildings.fitted'] += fitted.fittedBuildings;
      counts['solids.buildings.fit_fell_back'] += fitted.fitFellBack;
      for (const f of FIT_PIECE_FALLBACKS)
        counts[`solids.pieces.fit_fallback.${f}`] += fitted.fitFallbacks[f];
      for (const p of pieces) {
        const triangles = solidTriangles(p.mesh);
        counts['solids.pieces']++;
        if (p.method === 'modelled') {
          counts['solids.pieces.modelled']++;
          if (p.parcelId === null) counts['solids.pieces.model_no_lot']++;
        }
        if (p.fallback) counts[`solids.pieces.fallback.${p.fallback}`]++;
        counts['solids.triangles.pieces'] += triangles;
        counts['solids.triangles.prisms'] += p.prismTriangles;
        counts['solids.triangles.max_piece'] = Math.max(
          counts['solids.triangles.max_piece'],
          triangles
        );
        pieceOut.push(pieceRow(p));
      }
      if (city) {
        const lots = await lotsOf(db, batch[0], batch[batch.length - 1]);
        for (const row of frontRows(city, pieces, lots, counts)) frontOut.push(row);
      }
    }
  } finally {
    pieceOut.close();
    buildingOut.close();
    frontOut.close();
  }
  return { counts, holed };
}

/** Big enough for any one row's base64 mesh. */
const MAX_OBJECT_BYTES = 1 << 30;

const readRows = (path: string, columns: string): string =>
  `read_json(${q(path)}, format = 'newline_delimited', columns = ${columns},
             maximum_object_size = ${MAX_OBJECT_BYTES})`;

/**
 * A database holding `render_pieces` and `parcels` as `solids` meshes them: the lock's sources
 * less building-solids normalised and loaded, the chosen outlines, the SQL through 50_clip.sql and
 * the render boxes (76). Checks nothing: the caller verifies the lock and the raw cache first. The
 * normalised files go in a temporary folder removed once loaded. `lock`: the one at `lockPath`, from
 * a caller that has read it.
 */
export async function loadSolidsDb(
  o: SolidsCommandOpts,
  lock: Lock = readLock(o.lockPath)
): Promise<Duck> {
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const norm = mkdtempSync(join(tmpdir(), 'sfh-solids-norm-'));
  const db = await openDuck({ vars: MAP_SQL_VARS });
  try {
    await normaliseAll(db, main, o.rawDir, norm, { byName: o.byName, ids: STEP_SOURCE_IDS });
    await loadNormalised(db, norm, STEP_SOURCE_IDS);
    await loadOutlines(db, main, o.rawDir, o.byName);
    await runSql(db, '50_clip.sql');
    await loadRenderBoxes(db, boxesFilesOf(main, o.rawDir, o.byName)!);
    return db;
  } catch (error) {
    db.close();
    throw error;
  } finally {
    rmSync(norm, { recursive: true, force: true });
  }
}

/**
 * Why the lock's building-roof-fits entry cannot be drawn, or null (no entry, or a usable one): a
 * gated input it was fitted on has moved (`roofFitsLockProblem`), or it is a sample run and the
 * lock is the committed one by real path (a sample is for scratch locks only).
 */
export function roofFitsProblem(lock: Lock, o: SolidsCommandOpts): string | null {
  const entry = lock.sources.find((s) => s.id === ROOF_FITS_ID);
  if (!entry) return null;
  const problem = roofFitsLockProblem(lock);
  if (problem) return problem;
  if (
    parseRoofFitsUpstreamVersion(entry.upstreamVersion).sample &&
    isCommittedLock(o.lockPath, o.repoRoot)
  )
    return `${ROOF_FITS_ID} is a sample run: run npm run pipeline -- roofs`;
  return null;
}

/** The lock's fronts, read before anything is loaded; null without a building-fronts entry. */
async function lockedFronts(lock: Lock, o: SolidsCommandOpts): ReturnType<typeof readFronts> {
  const db = await openDuck();
  try {
    return await readFronts(db, lock, o.rawDir, o.byName);
  } finally {
    db.close();
  }
}

/**
 * The buildings with a front record that a shape file draws or replaces, sorted. `fronts` gives
 * such a building none, drawn or not, so these are of fronts made before the file, and V47 would
 * miss the houses at the end of the build.
 */
const frontsOfTowers = (
  shapes: ReadonlyMap<string, ShapeFile>,
  records: ReadonlyMap<string, unknown>
): string[] =>
  [...new Set([...shapes].flatMap(([bid, file]) => [bid, ...replacedBy(file)]))]
    .filter((bid) => records.has(bid))
    .sort();

/** The LiDAR that the bodies are chosen by: its tiles, and what of it is not there as locked. */
interface Survey {
  tiles: Map<string, string>;
  faults: string[];
}

async function surveyOf(o: SolidsCommandOpts): Promise<Survey> {
  const lock = surveyLock(o);
  const tiles = lidarTilesOf(lock, o.rawDir, o.byName);
  if (!lock || !tiles.size) return { tiles, faults: ['no LiDAR lock'] };
  return { tiles, faults: await verifyRaw(lock, o.rawDir, { byName: o.byName }) };
}

/** What the houses' fronts are made from, the LiDAR's roofs read where every tile is as locked. */
async function cityOf(
  db: Duck,
  fronts: Pick<CityFronts, 'records' | 'sides'>,
  { tiles, faults }: Survey,
  out: (line: string) => void
): Promise<CityFronts> {
  const mosaic = faults.length ? null : openLidarMosaic(tiles);
  if (!mosaic) {
    const why = tiles.size
      ? `LiDAR tiles missing or not as locked, ${faults.length} of ${tiles.size} ` +
        '(fetch --restore --lidar gets them)'
      : faults.join();
    out(`${why}: every house's body is today's`);
  }
  const neighbours = await readNeighbours(db);
  return {
    ...fronts,
    neighbours,
    lots: await readLots(db),
    build: await createFrontBuilder(),
    roofs:
      mosaic &&
      (await readRoofSurvey(db, mosaic, [...fronts.records.keys()].sort(), {
        outlinesOf: (bid) => neighbours.of(bid),
        mainSideOf: (bid) => fronts.sides.get(bid)?.find((s) => s.role === 'main')
      }))
  };
}

/**
 * Refuse without a current building-boxes entry, or with a building-roof-fits entry it cannot draw
 * (`roofFitsProblem`), or a building-fronts entry made on other inputs or with a record of a
 * building that a shape file names; verify the raw cache (the lock minus building-solids);
 * normalise, run the SQL through 50_clip and the render boxes (76); take each building's plain
 * shape and each hand-made model from the store, or make and keep it (`todayOf`, `modelsOf`); join
 * them into buildings.parquet and pieces.parquet, and the houses with a front into fronts.parquet,
 * beside inputs.json; store them and replace the lock's building-solids entry.
 * A building with an accepted roof fit is drawn from it where the assembly can
 * (`assemblePiecesCounting`); without a building-roof-fits entry every building is meshed from
 * its boxes, as the step says. Prints one line a count, the bytes and the seconds. A piece naming
 * a lot the parcel read lacks stops it: nothing is written.
 *
 * A building with a shape file (`shapesDir`) is drawn from it where `towersOf` lets it. Every
 * file is checked first (`towerProblems`), and any problem stops the command with all of them
 * printed; how many of them are not reviewed is a line. They hold their comparison with today's
 * shape, so the LiDAR is not read for them. A building of `bridgeBuildings` draws nothing, and its
 * piece says replaced; any fault of that list stops the command too. The LiDAR is read for the
 * houses with a front, whose body is today's shape or a clean one (`contestOf`). Without its tiles
 * the committed lock gets no artifact; from another lock every body is today's, as the step says.
 * Returns the exit code.
 */
export async function solidsCommand(o: SolidsCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  const workCode = o.code ?? solidsWorkCode(o.repoRoot);
  if (!existsSync(o.lockPath)) {
    err(`no ${o.lockPath}: run npm run pipeline -- fetch first`);
    return 1;
  }
  const lock = readLock(o.lockPath);
  const refused = outlinesRefusal(lock, o.byName);
  if (refused) {
    err(refused);
    return 1;
  }
  if (!lock.sources.some((s) => s.id === BOXES_ID)) {
    err(`no ${BOXES_ID} artifact: run npm run pipeline -- boxes`);
    return 1;
  }
  const boxesProblem = boxesLockProblem(lock);
  if (boxesProblem) {
    err(boxesProblem);
    return 1;
  }
  const fitsProblem = roofFitsProblem(lock, o);
  if (fitsProblem) {
    err(fitsProblem);
    return 1;
  }
  const frontsProblem = frontsLockProblem(lock);
  if (frontsProblem) {
    err(frontsProblem);
    return 1;
  }
  let shapes: Map<string, ShapeFile>;
  try {
    shapes = shapesIn(o.shapesDir ?? shapesDirOf(o.fixture));
  } catch (error) {
    err((error as Error).message);
    return 1;
  }
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  if (bad.length > 0) {
    err(`raw files do not match the lock:\n  ${bad.join('\n  ')}`);
    if (bad.some((m) => m.includes(': missing raw file ')))
      err('run npm run pipeline -- fetch --restore');
    return 1;
  }
  const fronts = await lockedFronts(lock, o);
  const named = fronts ? frontsOfTowers(shapes, fronts.records) : [];
  if (named.length) {
    err(
      `${FRONTS_ID} have a record of ${named.join(', ')}, which a shape file draws or replaces: ` +
        'run npm run pipeline -- fronts, then npm run pipeline -- solids'
    );
    return 1;
  }
  const bridgeBuildings = o.bridgeBuildings ?? (o.fixture ? [] : BRIDGE_BUILDINGS);
  const bridgeFronts = fronts && bridgeFrontsProblem(bridgeBuildings, fronts.records);
  if (bridgeFronts) {
    err(bridgeFronts);
    return 1;
  }
  const lidar = fronts && (await surveyOf(o));
  if (lidar?.faults.length && isCommittedLock(o.lockPath, o.repoRoot)) {
    err(
      `the LiDAR is not as locked, and the houses' bodies are chosen by it:\n  ` +
        `${lidar.faults.join('\n  ')}\nrun npm run pipeline -- fetch --restore --lidar`
    );
    return 1;
  }

  const fitsParquet = roofFitsFileOf(lock, o.rawDir, o.byName);
  if (!fitsParquet) out(`no ${ROOF_FITS_ID}: every building is meshed from its boxes`);
  const db = await loadSolidsDb(o, lock);
  // made once the load has returned, so a failed load leaves no work folder behind
  const work = mkdtempSync(join(tmpdir(), 'sfh-solids-'));
  const { cutter, assemble } = o;
  const keptDir = cutter || assemble ? null : (o.keptDir ?? null);
  const keeper = keeperFor({ keptDir, force: o.force, out });
  try {
    const plain = (bids?: string[]) =>
      todayOf(db, { fitsParquet, code: workCode.today }, keeper, bids, { cutter, assemble });
    const sites = await sitesOf(
      db,
      new Map([...shapes].map(([bid, file]) => [bid, replacedBy(file)]))
    );
    let towers: Towers = { drawn: new Map(), audits: new Map(), replaced: new Set(), notes: [] };
    let reviews: string[] = [];
    const bridgeProblems = await bridgeBuildingProblems(db, bridgeBuildings, shapes);
    for (const problem of bridgeProblems) err(problem);
    if (!shapes.size && bridgeProblems.length) return 1;
    if (shapes.size) {
      // the buildings that the files name first, so that a file out of order stops the run early
      const named = [...shapes].flatMap(([bid, file]) => [bid, ...replacedBy(file)]);
      const theirs = await plain(named);
      const problems = await towerProblems(db, o, shapes, sites, (bid) =>
        unpackPieces(theirs.read(bid))
      );
      if (problems.length)
        err(`the hand-made towers are not in order:\n  ${problems.join('\n  ')}`);
      if (problems.length || bridgeProblems.length) return 1;
      reviews = reviewNotes(o, shapes, sites);
      const models = await modelsOf(db, shapes, sites, keeper, {
        code: workCode.models,
        cutter,
        err
      });
      towers = towersOf(shapes, (bid) => models.read(bid));
      const failed = [...shapes].filter(([bid]) => hasFailed(models.read(bid)));
      if (failed.length) o.onFailedModels?.(failed.map(([, file]) => shapeFileName(file)));
    }
    for (const { bid } of bridgeBuildings) towers.replaced.add(bid);
    if (!fronts) out(`no ${FRONTS_ID}: no house has a front`);
    const today = await plain();
    const city = fronts && lidar && (await cityOf(db, fronts, lidar, out));
    const rows = {
      pieces: join(work, 'pieces.ndjson'),
      buildings: join(work, 'buildings.ndjson'),
      fronts: join(work, 'fronts.ndjson')
    };
    const { counts, holed } = await writeSolidRows(db, rows, today, towers, city);
    // no front was held clear of these
    if (city)
      counts['solids.fronts.not_polygons'] = city.neighbours.notPolygons + city.lots.notPolygons;
    for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
    for (const line of [...holedRepairLines(holed), ...towers.notes, ...reviews]) out(line);
    const lotMissing = counts['solids.pieces.lot_missing'];
    if (lotMissing > 0) {
      err(`${lotMissing} pieces name a lot the parcel read lacks: ${SOLIDS_ID} not written`);
      return 1;
    }

    // a run that could not read the survey says so: a build that ships refuses it, and it is not
    // indexed as one that did
    const survey = city && !city.roofs ? null : surveyLock(o);
    const code = await solidsCodeHash(o.repoRoot);
    const inputs = solidsInputsOf(lock, survey, code, shapesHash(shapes));
    const art = join(work, 'artifact');
    mkdirSync(art, { recursive: true });
    const local = {
      buildings: join(art, 'buildings.parquet'),
      pieces: join(art, 'pieces.parquet'),
      fronts: join(art, 'fronts.parquet'),
      inputs: join(art, 'inputs.json')
    };
    // One thread and an ORDER BY: the same inputs give the same bytes. The sort spills to disk.
    await db.run('SET threads = 1');
    await db.run(`SET temp_directory = ${q(join(work, 'spill'))}`);
    await db.run(
      `COPY (SELECT * REPLACE (from_base64(vertices) AS vertices, from_base64(indices) AS indices)
             FROM ${readRows(rows.buildings, BUILDING_COLUMNS)} ORDER BY bid)
       TO ${q(local.buildings)} (FORMAT parquet, COMPRESSION zstd)`
    );
    await db.run(
      `COPY (SELECT * REPLACE (from_base64(vertices) AS vertices, from_base64(indices) AS indices)
             FROM ${readRows(rows.pieces, PIECE_COLUMNS)}
             ORDER BY parcel_id NULLS LAST, bid, ordinal)
       TO ${q(local.pieces)} (FORMAT parquet, COMPRESSION zstd)`
    );
    const blobs = FRONT_BLOBS.map((name) => `from_base64(${name}) AS ${name}`).join(', ');
    await db.run(
      `COPY (SELECT * REPLACE (${blobs}) FROM ${readRows(rows.fronts, FRONT_COLUMNS)}
             ORDER BY parcel_id NULLS LAST, bid, ordinal)
       TO ${q(local.fronts)} (FORMAT parquet, COMPRESSION zstd)`
    );
    writeFileSync(local.inputs, canonicalJson(inputs) + '\n');

    const files = [];
    for (const key of ['buildings', 'pieces', 'fronts', 'inputs'] as const)
      files.push(await storeDerivedFile(o.rawDir, o.byName, SOLIDS_FILES[key], local[key]));
    const retrievedAt = o.now ?? new Date(o.fixture ? FIXTURE_RETRIEVED_AT : Date.now());
    const entry: LockEntry = {
      id: SOLIDS_ID,
      files,
      retrievedAt: retrievedAt.toISOString(),
      upstreamVersion: solidsUpstreamVersion(inputs),
      rowCount: counts['solids.pieces'],
      license: SOLIDS_LICENSE,
      label: SOLIDS_LABEL,
      homepage: SOLIDS_HOMEPAGE
    };
    writeLock(o.lockPath, { sources: [...main.sources, withKeptDay(lock, entry)] });
    const bytes = files.reduce((s, f) => s + f.bytes, 0);
    out(
      `${SOLIDS_ID} ${bytes} B (${files.map((f) => `${f.name} ${f.bytes}`).join(', ')}), ` +
        `${((Date.now() - t0) / 1000).toFixed(1)} s`
    );
    out(`wrote the ${SOLIDS_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    keeper.close();
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}
