// Which building is meant and which have a shape file, what is still to model, and a new file to
// start from.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import type { Duck } from '../lib/duck.js';
import {
  drawnTwice,
  formatShapeFile,
  parseShapeFile,
  SHAPE_FORMAT,
  shapeFileName,
  type DrawnBy,
  type Point2,
  type ShapeFile
} from '../lib/towers/shape.js';
import { replacedBy, todayPieces, type RawFiles } from '../lib/towers/site.js';
import { buildingsAt, TOWER_M, type CityBuilding } from '../steps/towers-building.js';
import { boundsOfRings, planAt, toCity, type Bounds } from './plans.js';

/** A refusal: the message, and the exit code it ends with. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly code: 1 | 2
  ) {
    super(message);
  }
}

const CRANE = 'a leg of the gantry crane at Hunters Point, no building';

/** A building this tall is a tower to model whether the boxes slice it or not. */
const TALL_M = 60;

/** Buildings `list` leaves out that are as tall as a tower, and why; the lot beside. */
export const NOT_TOWERS: ReadonlyMap<string, string> = new Map([
  ['81e1d92b-4985-4694-a4b4-8a1877952edd', CRANE], // 4591A090
  ['61b52cea-c6a2-4203-9fa3-40598292d0df', CRANE], // 4591A090
  ['65c7dc4d-c02b-41a2-bf11-8bd785acd792', CRANE], // 4591A090
  ['b5374acb-643d-49a8-a4cb-00793f2ec81f', CRANE] // 4591A090
]);

/** A building `list` gives; its triangles are read apart. */
export interface TowerToModel {
  bid: string;
  /** Every lot it stands on, sorted. */
  lots: string[];
  /** The height the map draws it to today. */
  heightM: number;
  areaM2: number;
}

/**
 * The buildings of `TALL_M` or more, and those of `TOWER_M` that the boxes slice into slabs, that no
 * file draws or replaces and `NOT_TOWERS` does not name: the tallest first. Null is a file that
 * cannot be read.
 */
export async function towersToModel(
  db: Duck,
  files: ReadonlyMap<string, ShapeFile | null>
): Promise<TowerToModel[]> {
  const rows = await db.all<{ bid: string; lots: string[] | null; height_m: number; m2: number }>(`
    SELECT bid, list_sort(list_distinct(list(parcel_id) FILTER (parcel_id IS NOT NULL))) AS lots,
           max(height_m)::DOUBLE AS height_m, round(any_value(ST_Area(b.geom)))::DOUBLE AS m2
    FROM render_pieces LEFT JOIN bx_roofs USING (bid) JOIN buildings b USING (bid)
    GROUP BY bid
    HAVING max(height_m) >= CASE WHEN any_value(sliced) THEN ${TOWER_M} ELSE ${TALL_M} END
    ORDER BY height_m DESC, bid`);
  const done = new Set([
    ...files.keys(),
    ...[...files.values()].flatMap((file) => (file ? replacedBy(file) : []))
  ]);
  return rows
    .filter(({ bid }) => !done.has(bid) && !NOT_TOWERS.has(bid))
    .map((r) => ({ bid: r.bid, lots: r.lots ?? [], heightM: r.height_m, areaM2: r.m2 }));
}

/**
 * A shape file has to be under this; the largest there is has 0.31 MB. The server holds the files it
 * reads to the same (`MOST_BYTES` in rust/assay/src/shape_file.rs).
 */
const MOST_SHAPE_BYTES = 16_000_000;

/**
 * Reads one shape file, and only a regular file: a pipe would keep the worker waiting, and a device
 * may have no end. Opened so, neither does.
 */
export function readShape(dir: string, name: string): ShapeFile {
  const file = openSync(join(dir, name), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const is = fstatSync(file);
    if (!is.isFile()) throw new Refused(`${name}: no shape file: it is no regular file`, 2);
    if (is.size >= MOST_SHAPE_BYTES)
      throw new Refused(`${name}: no shape file: it has ${MOST_SHAPE_BYTES / 1e6} MB or more`, 2);
    return parseShapeFile(readFileSync(file, 'utf8'), name);
  } finally {
    closeSync(file);
  }
}

/** The building a shape file's name gives. */
export const bidOf = (name: string): string => name.slice(name.indexOf('_') + 1, -'.json'.length);

/** The names of all shape files, in order; two may give one building. */
export const allShapeNames = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.endsWith('.json'))
        .sort()
    : [];

/** The shape files' names by building id. */
export const shapeFileNames = (dir: string): Map<string, string> =>
  new Map(allShapeNames(dir).map((n) => [bidOf(n), n]));

/** The shape files that can be read; `unread` is told of each other. */
export function readableShapes(
  dir: string,
  names: ReadonlyMap<string, string>,
  unread?: (bid: string, error: Error) => void
): Map<string, ShapeFile> {
  const files = new Map<string, ShapeFile>();
  for (const [bid, name] of names)
    try {
      files.set(bid, readShape(dir, name));
    } catch (error) {
      unread?.(bid, error as Error);
    }
  return files;
}

/** What is kept of a shape file, without its shape. */
export interface KnownShape extends DrawnBy {
  name: string;
  /** Round its plan at `PLAN_Z_M`, in EPSG:7131; null when it has none there. */
  ground: Bounds | null;
}

/** A folder's shape files as they are now. */
export interface FolderShapes {
  /** Each that can be read, also where two names give one building. */
  all: readonly KnownShape[];
  /** By building. */
  files: ReadonlyMap<string, KnownShape>;
  /** The names of those that cannot be read, by building: one that is being written is half there. */
  unread: ReadonlyMap<string, string>;
}

/**
 * Metres over its own ground at which a shape's plan is held to another's: over steps and planting.
 */
export const PLAN_Z_M = 2.5;

/** A file as `shapesIn` last read it: null when it could not be. */
interface Known {
  size: bigint;
  mtimeNs: bigint;
  shape: KnownShape | null;
}

/** Folders whose files are kept; an agent's worktree has one of its own, a megabyte or so. */
const FOLDERS_KEPT = 16;
/** By folder, the one asked for last at the end, then by file name. */
const knownIn = new Map<string, Map<string, Known>>();

/**
 * What tells which buildings each file in the folder draws and where it stands, by its building. One
 * whose size and time have not moved is not read again.
 */
export function shapesIn(towersDir: string): FolderShapes {
  const before = knownIn.get(towersDir);
  const now = new Map<string, Known>();
  const files = new Map<string, KnownShape>();
  const unread = new Map<string, string>();
  const all: KnownShape[] = [];
  for (const name of allShapeNames(towersDir)) {
    const stat = statSync(join(towersDir, name), { bigint: true, throwIfNoEntry: false });
    if (!stat) continue;
    const { size, mtimeNs } = stat;
    let known = before?.get(name);
    if (known?.size !== size || known.mtimeNs !== mtimeNs)
      known = { size, mtimeNs, shape: knownShapeOf(towersDir, name) };
    now.set(name, known);
    if (known.shape) all.push(known.shape);
    // of two names that give one building the last is taken, as `shapeFileNames` does
    const bid = bidOf(name);
    files.delete(bid);
    unread.delete(bid);
    if (known.shape) files.set(bid, known.shape);
    else unread.set(bid, name);
  }
  knownIn.delete(towersDir);
  knownIn.set(towersDir, now);
  if (knownIn.size > FOLDERS_KEPT) knownIn.delete(knownIn.keys().next().value!);
  return { all, files, unread };
}

function knownShapeOf(dir: string, name: string): KnownShape | null {
  try {
    const { bid, lots, replaces, frame, shape } = readShape(dir, name);
    const plan = planAt(shape, PLAN_Z_M).map((ring) => ring.map((p) => toCity(frame, p)));
    return { bid, lots, replaces, name, ground: boundsOfRings(plan) };
  } catch {
    return null;
  }
}

/** What else draws a building that this one's file does, or has it replaced. */
export const alsoDrawn = (files: ReadonlyMap<string, DrawnBy>, bid: string): string[] =>
  drawnTwice(files)
    .filter(({ bids }) => bids.includes(bid))
    .map(({ problem }) => problem);

export const describeBuilding = (b: CityBuilding, name: string | undefined): string =>
  `${b.bid}  ${b.topM.toFixed(1)} m  lots ${b.lots.join(', ') || 'none'}  ${name ?? 'no file'}`;

/** The one building meant: by its id, or the only one, or the only tower, on a lot. */
export async function findBuilding(
  db: Duck,
  lotOrBid: string,
  names: ReadonlyMap<string, string>
): Promise<CityBuilding> {
  const found = await buildingsAt(db, lotOrBid);
  if (!found.length) throw new Refused(`no building or lot ${lotOrBid}`, 2);
  if (found.length === 1) return found[0];
  const towers = found.filter((b) => b.topM >= TOWER_M || names.has(b.bid));
  if (towers.length === 1) return towers[0];
  const [what, listed] = towers.length ? ['towers', towers] : ['buildings, none a tower', found];
  const lines = listed.map((b) => `  ${describeBuilding(b, names.get(b.bid))}`);
  throw new Refused(
    `lot ${lotOrBid} has ${listed.length} ${what}; give the building's id:\n${lines.join('\n')}`,
    2
  );
}

/** What the points say of a building with no file: the frame's turn, its top and its plan. */
export interface Draft {
  angle: number;
  topM: number;
  /** x0, y0, x1, y1 in the frame. */
  bounds: [number, number, number, number];
}

/** Refuses a building no lot holds: a shape file is named for one. */
export function refuseNoLot({ bid, lots }: Pick<CityBuilding, 'bid' | 'lots'>): void {
  if (!lots.length) throw new Refused(`${bid} stands on no lot`, 1);
}

/** Writes a shape file to start from, its frame about `origin`, and gives its path; never over one. */
export function newFile(
  dir: string,
  building: Pick<CityBuilding, 'bid' | 'lots'>,
  origin: Point2,
  { angle, bounds, topM }: Draft
): string {
  refuseNoLot(building);
  const solids = [{ name: 'tower', levels: [{ z: 0, rect: bounds }, { z: topM }] }];
  const file: ShapeFile = {
    format: SHAPE_FORMAT,
    bid: building.bid,
    lots: building.lots,
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin, angle },
    shape: { solids },
    described: { solids }
  };
  const path = join(dir, shapeFileName(file));
  writeFileSync(path, formatShapeFile(file), { flag: 'wx' });
  return path;
}

/** The towers still to model with their triangles today: a line each and a count, or one of JSON. */
export async function linesToModel(
  o: RawFiles,
  db: Duck,
  files: ReadonlyMap<string, ShapeFile | null>,
  json: boolean
): Promise<string[]> {
  const towers: (TowerToModel & { triangles: number })[] = [];
  for (const tower of await towersToModel(db, files)) {
    const pieces = await todayPieces(db, o, [tower.bid]);
    const corners = pieces.reduce((sum, { mesh }) => sum + mesh.indices.length, 0);
    towers.push({ ...tower, triangles: corners / 3 });
  }
  if (json) return [JSON.stringify(towers)];
  return [
    ...towers.map(
      ({ bid, lots, heightM, areaM2, triangles }) =>
        `${bid}  ${heightM.toFixed(1)} m  ${areaM2} m2  ${triangles} triangles  ` +
        `lots ${lots.join(', ') || 'none'}`
    ),
    `${towers.length} to model`
  ];
}

/** Every shape file as the list of what is still to model takes them; `unread` is told of a bad one. */
export function begunShapes(
  dir: string,
  unread: (error: Error) => void
): Map<string, ShapeFile | null> {
  const bad = new Map<string, null>();
  const read = readableShapes(dir, shapeFileNames(dir), (bid, error) => {
    bad.set(bid, null);
    unread(error);
  });
  return new Map<string, ShapeFile | null>([...read, ...bad]);
}
