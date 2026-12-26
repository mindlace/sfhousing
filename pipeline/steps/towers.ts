// `npm run pipeline -- towers <command> <lot or building id>`: what a person or an agent uses to
// model a tower by hand (pipeline/towers/README.md). This side finds the building, makes today's
// mesh and the shape file's, and checks the file; the Python one (pipeline/lidar-raster/towers)
// reads the LiDAR and the City's photo, measures and draws. Nothing here is part of a build.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import type { Duck } from '../lib/duck.js';
import { canonicalJson } from '../lib/lock.js';
import type { ArtifactPiece } from '../lib/solids/assemble.js';
import {
  countOf,
  oneFault,
  pastFootprint,
  roofedCourts,
  solidFindings
} from '../lib/towers/check.js';
import { cleaningFaults, onLots, pieceFaults } from '../lib/towers/faults.js';
import { fewestTriangles, joinSolids, openEdgeCount, shapeMesh } from '../lib/towers/join.js';
import { curvedFallback } from '../lib/towers/pieces.js';
import { towersRun } from '../lib/towers/python.js';
import {
  describeDrawn,
  describeError,
  drawnVersions,
  scoreFallbacks,
  staleScores
} from '../lib/towers/scores.js';
import {
  drawnTwice,
  formatShapeFile,
  parseShapeFile,
  SHAPE_FORMAT,
  shapeFileName,
  shapeHash,
  TOWERS_DIR,
  type ShapeFile,
  type VersionScore
} from '../lib/towers/shape.js';
import {
  replacedBy,
  scoreHashes,
  siteOf,
  todayPieces,
  type TowerSite
} from '../lib/towers/site.js';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids.js';
import { treeHash } from '../lib/version.js';
import { TOWERS } from '../solids-config.js';
import type { SolidsCommandOpts } from './solids.js';
import {
  buildingsAt,
  gridCorners,
  openCity,
  toFrame,
  TOWER_M,
  type CityBuilding
} from './towers-building.js';

export interface TowersCommandOpts extends Omit<
  SolidsCommandOpts,
  'assemble' | 'cutter' | 'now' | 'shapesDir'
> {
  /** The words after `towers`. */
  args: string[];
  /** Holds the city's tables and a folder a building; `--work` names another folder. */
  workDir: string;
  /** The shape files' folder (default the committed one). */
  towersDir?: string;
  /** The shared cache's LiDAR nodes; missing ones are downloaded into it. */
  eptDir: string;
  python?: typeof towersRun;
}

/** `<work>/request.json`: a building as the Python side reads it. */
export interface TowerRequest {
  bid: string;
  groundM: number;
  shift: [number, number];
  frame: ShapeFile['frame'];
  /** Rings in EPSG:7131 metres, holes too; the ground of the buildings the file replaces with it. */
  footprint: [number, number][][];
  neighbours: { bid: string; rings: [number, number][][]; topM: number }[];
  /**
   * Files beside this one: little-endian float64 triangle corners, nine a triangle, in the frame.
   * `model` is there when the building has a shape file.
   */
  meshes: { today: string; model?: string };
}

/** Commands Python runs. */
const PYTHON_COMMANDS = ['profile', 'walls', 'photo', 'score', 'look'];
const COMMANDS = ['list', 'new', 'check', ...PYTHON_COMMANDS];

const USAGE = `Usage: npm run pipeline -- towers <command> <lot or building id> [--work <dir>]

  list [--json]                     the towers still to model, the tallest first
  list <lot or id>                  the buildings on a lot, each with its shape file
  profile <lot> [--step 6]          plan area and extents by height, steps, roof heights
  walls <lot> <z0> <z1> [--turn deg] [--tol 0.5] [--all]
                                    the lines the wall points gather on, and the outline
  photo <lot> [--year 2023 2025] [--margin 12]
                                    the City's aerial from above
  new <lot>                         a shape file to start from
  check <lot>                       faults, corners past the footprint, triangles
  score <lot>... | --all | --stale [--dry-run]
                                    today's shape and the file's on the same points, written to the
                                    file; of one tower, also where its shape is wrong. --stale: only
                                    files changed since they were scored. --dry-run: writes nothing
  look <lot> [slices|sides|roof|3d] [--z 5 40 90] [--above 100]
                                    pictures`;

/** A refusal: the message, and the exit code it ends with. */
class Refused extends Error {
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
interface TowerToModel {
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

/** The shape files' names by building id. */
function shapeFileNames(dir: string): Map<string, string> {
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return new Map(names.sort().map((n) => [n.slice(n.indexOf('_') + 1, -'.json'.length), n]));
}

/** The shape files that can be read; `unread` is told of each other. */
function readableShapes(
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

/** What else draws a building that this one's file does, or has it replaced. */
const alsoDrawn = (files: ReadonlyMap<string, ShapeFile>, bid: string): string[] =>
  drawnTwice(files)
    .filter(({ bids }) => bids.includes(bid))
    .map(({ problem }) => problem);

const describeBuilding = (b: CityBuilding, name: string | undefined): string =>
  `${b.bid}  ${b.topM.toFixed(1)} m  lots ${b.lots.join(', ') || 'none'}  ${name ?? 'no file'}`;

/** The one building meant: by its id, or the only one, or the only tower, on a lot. */
async function findBuilding(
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

const cornersOf = (mesh: LocalMesh): Float64Array =>
  Float64Array.from(
    [...mesh.indices].flatMap((v) => [...mesh.positions.subarray(3 * v, 3 * v + 3)])
  );

/** Written whole or not at all, as another command on the building may be reading it. */
function writeCorners(path: string, corners: Float64Array): void {
  const bytes = Buffer.alloc(corners.length * 8);
  corners.forEach((v, i) => bytes.writeDoubleLE(v, i * 8));
  writeFileAtomic(path, bytes);
}

/** What the points say of a building with no file: the frame's turn, its top and its plan. */
interface Draft {
  angle: number;
  topM: number;
  /** x0, y0, x1, y1 in the frame. */
  bounds: [number, number, number, number];
}

class Tower {
  private site?: TowerSite;
  private today?: ArtifactPiece[];
  private model?: LocalMesh;

  constructor(
    private readonly o: TowersCommandOpts,
    private readonly db: Duck,
    readonly building: CityBuilding,
    /** Its shape file, read when there is one. */
    readonly file: ShapeFile | undefined,
    readonly work: string
  ) {}

  async readSite(): Promise<TowerSite> {
    this.site ??= await siteOf(this.db, this.building.bid, replacedBy(this.file));
    return this.site;
  }

  /** What is drawn today where the model stands: its own building and the ones it replaces. */
  async readToday(): Promise<ArtifactPiece[]> {
    if (!this.today) {
      await this.readSite(); // names a replaced building the data does not have
      const drawnThere = [this.building.bid, ...replacedBy(this.file)];
      this.today = await todayPieces(this.db, this.o, drawnThere);
    }
    return this.today;
  }

  /** The file's shape as it is drawn; undefined when there is no file. */
  async mesh(): Promise<LocalMesh | undefined> {
    if (this.file) this.model ??= await shapeMesh(this.file);
    return this.model;
  }

  /** The hashes a score is held to, from today's data; the LiDAR's points are not read. */
  async hashes(): Promise<{ today: string; points: string }> {
    return scoreHashes(this.o, await this.readSite(), await this.readToday());
  }

  /** The request in that frame, naming today's mesh alone; no mesh is written yet. */
  private async bare(frame: ShapeFile['frame']): Promise<TowerRequest> {
    const { bid, groundM, shift, footprint, neighbours } = await this.readSite();
    return { bid, groundM, shift, frame, footprint, neighbours, meshes: { today: 'today.bin' } };
  }

  /** The draft, worked out from the points once and kept in the work folder. */
  async draft(): Promise<Draft> {
    const site = await this.readSite();
    const code = await treeHash(this.o.repoRoot, ['pipeline/lidar-raster/towers/sfh_towers'], []);
    const of = createHash('sha256').update(canonicalJson({ site, code })).digest('hex');
    const kept = join(this.work, 'draft.json');
    if (existsSync(kept)) {
      const { of: was, draft } = JSON.parse(readFileSync(kept, 'utf8')) as {
        of: string;
        draft: Draft;
      };
      if (was === of) return draft;
    }
    const request = await this.bare({ crs: 'EPSG:7131', origin: site.origin, angle: 0 });
    const path = join(this.work, 'draft-request.json');
    writeFileAtomic(path, JSON.stringify({ ...request, meshes: {} }));
    const draft = JSON.parse(await this.python('angle', path, [])) as Draft;
    writeFileAtomic(kept, JSON.stringify({ of, draft }));
    return draft;
  }

  async frame(): Promise<ShapeFile['frame']> {
    if (this.file) return this.file.frame;
    const { angle } = await this.draft();
    return { crs: 'EPSG:7131', origin: (await this.readSite()).origin, angle };
  }

  /** Writes the request and its meshes, and gives its path. */
  async writeRequest(): Promise<string> {
    const request = await this.bare(await this.frame());
    const pieces = await this.readToday();
    const today = await gridCorners(
      this.db,
      pieces.map((p) => p.mesh),
      request.frame
    );
    writeCorners(join(this.work, request.meshes.today), today);
    const model = await this.mesh();
    if (model) {
      request.meshes.model = 'model.bin';
      writeCorners(join(this.work, request.meshes.model), cornersOf(model));
    }
    const path = join(this.work, 'request.json');
    writeFileAtomic(path, JSON.stringify(request, null, 1) + '\n');
    return path;
  }

  /** Runs a command of sfh_towers.cli and gives what it printed; throws when it fails. */
  async python(command: string, request: string, rest: string[]): Promise<string> {
    const files = ['--request', request, '--cache', this.o.eptDir];
    const asked = ['python', '-m', 'sfh_towers.cli', command, ...files, ...rest];
    const { code, stdout, stderr } = await (this.o.python ?? towersRun)(asked);
    if (code === 0) return stdout;
    const said = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n');
    throw new Refused(code === 127 ? `uv is needed for this: ${said}` : said, code === 2 ? 2 : 1);
  }
}

async function newFile(tower: Tower, dir: string, out: (line: string) => void): Promise<void> {
  const { bid, lots } = tower.building;
  if (!lots.length) throw new Refused(`${bid} stands on no lot`, 1);
  const { bounds, topM } = await tower.draft();
  const file: ShapeFile = {
    format: SHAPE_FORMAT,
    bid,
    lots,
    sources: ['LiDAR'],
    guesses: [],
    frame: await tower.frame(),
    pastFootprintM: 0,
    shape: { solids: [{ name: 'tower', levels: [{ z: 0, rect: bounds }, { z: topM }] }] }
  };
  const path = join(dir, shapeFileName(file));
  writeFileSync(path, formatShapeFile(file), { flag: 'wx' });
  out(path);
}

/** A cleaned mesh is expected within this many times the fewest triangles its faces need. */
const MOST_OVER_FEWEST = 1.05;

/** Prints what is wrong with the building's shape; whether nothing stops it being drawn. */
async function check(
  db: Duck,
  tower: Tower,
  file: ShapeFile,
  twice: readonly string[],
  out: (line: string) => void
): Promise<boolean> {
  const { shape } = file;
  const site = await tower.readSite();
  const { faults, notes } = solidFindings(shape);
  const fault = (line: string) => faults.push(oneFault(line));
  const mesh = faults.length ? null : await tower.mesh().catch((e: Error) => e);
  if (mesh instanceof Error) fault(mesh.message);
  else if (mesh) {
    const open = openEdgeCount(mesh);
    if (open) fault(`the joined mesh has ${open} open edges`);
    const count = mesh.indices.length / 3;
    out(`${open ? 'OPEN' : 'closed'}, ${count} triangles of at most ${TOWERS.triangles}`);
    if (count > TOWERS.triangles) fault(`${count - TOWERS.triangles} triangles over the limit`);
    const tooCurved = curvedFallback(mesh);
    if (tooCurved) fault(tooCurved.why);
    if (!open && file.join !== false) {
      const solids = solidMeshes(shape);
      const joined = await joinSolids(solids.map((s) => s.mesh));
      faults.push(...(await cleaningFaults(solids, joined, mesh)));
      // cleaning can part what was one face, and the cleaned mesh then counts what it parted
      const fewest = Math.min(fewestTriangles(mesh), fewestTriangles(joined));
      const over = Math.round((count / fewest - 1) * 100);
      if (count > MOST_OVER_FEWEST * fewest)
        notes.push(`${over}% over the fewest triangles its faces need, ${fewest}`);
    }
    const lowest = mesh.positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), 1e9);
    if (lowest > 0.01) notes.push(`nothing touches the ground, the lowest z is ${lowest}`);
    const inFrame = site.footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)));
    const { corners, furthestM, at } = pastFootprint(mesh, inFrame);
    if (corners || furthestM > 0.5) {
      const [x, y, z] = at.map((v) => v.toFixed(1));
      const past =
        `${corners} corner(s) over 0.5 m past the footprint, the furthest ` +
        `${furthestM.toFixed(1)} m at x ${x}, y ${y}, z ${z} (the file says ${file.pastFootprintM} m)`;
      if (furthestM > TOWERS.pastFootprintM)
        fault(`${past}; ${TOWERS.pastFootprintM} m is the most`);
      else notes.push(past);
    }
    for (const { areaM2, furthestM: into, at: place } of roofedCourts(mesh, inFrame)) {
      const [x, y] = place.map((v) => v.toFixed(1));
      notes.push(
        `the shape covers ${areaM2.toFixed(1)} m2 of a court in the footprint, up to ` +
          `${into.toFixed(1)} m from its walls at x ${x}, y ${y}: look at the points there, ` +
          'nothing else tells a roof over an open court'
      );
    }
    if (!faults.length)
      try {
        faults.push(
          ...pieceFaults(file.lots, solidMeshes(shape), mesh, await onLots(db, file, mesh, site))
        );
      } catch (error) {
        fault((error as Error).message);
      }
  } else out('not joined');
  faults.push(...twice.map(oneFault));
  for (const note of notes) out(`  note  ${note}`);
  for (const { line } of faults) out(`  FAULT ${line}`);
  out(faults.length ? `check: ${countOf(faults)} fault(s)` : 'check: ok');
  return faults.length === 0;
}

/** What sfh_towers writes for `score --scores`; null for an error no point measured. */
interface Measured {
  points: number;
  pastSupportM: number | null;
  pastSilentShare: number | null;
  versions: Record<
    'today' | 'model',
    { wallM: number | null; roofM: number | null; triangles: number }
  >;
}

/** The file with what was measured, its hashes and its distance past the footprint. */
async function withScores(tower: Tower, file: ShapeFile, measured: Measured): Promise<ShapeFile> {
  const name = shapeFileName(file);
  const known = (version: 'today' | 'model'): VersionScore => {
    const { wallM, roofM, triangles } = measured.versions[version];
    if (roofM === null) {
      const whose = version === 'today' ? "today's" : "the model's";
      throw new Refused(`${name}: no point measures ${whose} roofs: no score`, 1);
    }
    return { wallM, roofM, triangles };
  };
  const { footprint } = await tower.readSite();
  const { furthestM } = pastFootprint(
    (await tower.mesh())!,
    footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)))
  );
  if (furthestM > TOWERS.pastFootprintM)
    throw new Refused(
      `${name}: ${furthestM.toFixed(2)} m past the footprint, and ${TOWERS.pastFootprintM} m is the most: no score`,
      1
    );
  const pastFootprintM = Math.round(furthestM * 10) / 10;
  const measuredFile: ShapeFile = { ...file, pastFootprintM };
  return {
    ...measuredFile,
    scores: {
      hashes: { shape: shapeHash(measuredFile), ...(await tower.hashes()) },
      points: measured.points,
      today: known('today'),
      model: known('model'),
      pastFootprintM,
      pastSupportM: measured.pastSupportM,
      pastSilentShare: measured.pastSilentShare
    }
  };
}

/** A tower's errors and what is drawn, with every reason the scores give against it: one line. */
function describeScores(file: ShapeFile): string {
  const { points, today, model, pastFootprintM, pastSupportM } = file.scores!;
  const silent = Math.round((file.scores!.pastSilentShare ?? 0) * 100);
  const errors = Object.entries({ today, model }).map(
    ([version, { wallM, roofM }]) => `${version} ${describeError(wallM)} / ${describeError(roofM)}`
  );
  const support =
    pastSupportM === null
      ? ''
      : `, its walls there ${pastSupportM} m from a point, ${silent}% of them with none within 1 m`;
  const against = scoreFallbacks(file).map((f) => `${f.fallback}: ${f.why}`);
  const drawn = against.length ? 'today' : 'model';
  const why = against.join('; ') || drawnVersions(file).why;
  return (
    `${shapeFileName(file)}: wall / roof error in metres on ${points} points: ${errors.join(', ')}; ` +
    `${pastFootprintM} m past the footprint${support}; draws ${describeDrawn(drawn)}: ${why}`
  );
}

interface ScoreOptions {
  dryRun: boolean;
  /** Print where the shape is wrong too. */
  whole: boolean;
}

/** Scores one tower and writes its file, unless it is a dry run or there is none. */
async function score(
  tower: Tower,
  dir: string,
  { dryRun, whole }: ScoreOptions,
  out: (line: string) => void
): Promise<void> {
  const { file } = tower;
  const request = await tower.writeRequest();
  const numbers = join(tower.work, 'scores.json');
  const text = await tower.python('score', request, ['--scores', numbers]);
  if (whole) out(text.trimEnd());
  if (!file) return;
  const measured = JSON.parse(readFileSync(numbers, 'utf8')) as Measured;
  const scored = await withScores(tower, file, measured);
  out(describeScores(scored));
  if (dryRun) return;
  const name = shapeFileName(file);
  if (canonicalJson(readShape(dir, name)) !== canonicalJson(file))
    throw new Refused(`${name}: changed while it was scored, so nothing is written`, 1);
  writeFileAtomic(join(dir, name), formatShapeFile(scored));
}

/** The words after `score`. */
function parseScore(words: readonly string[]) {
  const left = [...words];
  const take = (flag: string): boolean => {
    const at = left.indexOf(flag);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  };
  const [all, stale, dryRun] = [take('--all'), take('--stale'), take('--dry-run')];
  const unknown = left.filter((word) => word.startsWith('--'));
  if (unknown.length) throw new Refused(`score does not take ${unknown.join(' ')}`, 2);
  if (all ? left.length : !left.length && !stale) throw new Refused(USAGE, 2);
  return { lotsOrBids: left, stale, dryRun };
}

/** The words after `towers`, with `--work` taken out. */
function parse(args: readonly string[]): {
  command: string;
  lotOrBid?: string;
  rest: string[];
  work?: string;
} {
  const words = [...args];
  let work: string | undefined;
  const at = words.indexOf('--work');
  if (at >= 0) {
    work = words[at + 1];
    if (!work || work.startsWith('--')) throw new Refused('--work wants a folder', 2);
    words.splice(at, 2);
  }
  const [command, lotOrBid, ...rest] = words;
  // it takes several towers, or none and a flag that says which
  if (command === 'score') return { command, rest: words.slice(1), work };
  // alone, it gives every tower still to model
  if (command === 'list' && (!words[1] || words.slice(1).join() === '--json'))
    return { command, rest: words.slice(1), work };
  const named = lotOrBid !== undefined && !lotOrBid.startsWith('--');
  if (!COMMANDS.includes(command) || !named) throw new Refused(USAGE, 2);
  if (!PYTHON_COMMANDS.includes(command) && rest.length)
    throw new Refused(`${command} does not take ${rest.join(' ')}`, 2);
  return { command, lotOrBid, rest, work };
}

/** `towers`' answer to words it cannot take, before any work: the exit code, or null. */
export function towersRefusal(
  args: readonly string[],
  err: (line: string) => void = (line) => console.error(line)
): number | null {
  try {
    const { command, rest } = parse(args);
    if (command === 'score') parseScore(rest);
    return null;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    err(error.message);
    return error.code;
  }
}

const readShape = (dir: string, name: string): ShapeFile =>
  parseShapeFile(readFileSync(join(dir, name), 'utf8'), name);

/** The tower with its work folder made: the one `--work` names, or its own. */
function towerAt(
  o: TowersCommandOpts,
  db: Duck,
  building: CityBuilding,
  file: ShapeFile | undefined,
  work: string | undefined
): Tower {
  const folder = work ? resolve(work) : join(o.workDir, building.bid);
  mkdirSync(folder, { recursive: true });
  return new Tower(o, db, building, file, folder);
}

/**
 * Scores the towers asked for, or every file. Of several, one that fails is named and the others go
 * on; 1 when there was one.
 */
async function scoreCommand(
  o: TowersCommandOpts,
  asked: ReturnType<typeof parseScore>,
  work: string | undefined,
  out: (line: string) => void
): Promise<number> {
  const dir = o.towersDir ?? TOWERS_DIR;
  const names = shapeFileNames(dir);
  const { lotsOrBids, stale, dryRun } = asked;
  const db = await openCity(o, o.workDir);
  try {
    const one = lotsOrBids.length === 1;
    let failed = 0;
    /** Runs a step for one tower; of several, says which failed and why. */
    const each = async (what: string, step: () => Promise<void>): Promise<void> => {
      try {
        await step();
      } catch (error) {
        if (one) throw error;
        const why = error instanceof Error ? error.message : String(error);
        const name = names.get(what) ?? what;
        o.err?.(why.startsWith(name) ? why : `${name}: ${why}`);
        failed++;
      }
    };
    const towers: Tower[] = [];
    const shapes = readableShapes(dir, names);
    for (const lotOrBid of lotsOrBids.length ? lotsOrBids : names.keys())
      await each(lotOrBid, async () => {
        const building = await findBuilding(db, lotOrBid, names);
        const name = names.get(building.bid);
        const tower = towerAt(o, db, building, name ? readShape(dir, name) : undefined, work);
        const twice = alsoDrawn(shapes, building.bid);
        if (twice.length) throw new Refused(`${twice.join('\n')}: no score`, 1);
        if (stale) {
          if (!tower.file)
            throw new Refused(`${building.bid} has no shape file: run towers new`, 2);
          const why = staleScores(tower.file, await tower.hashes());
          if (!why) return;
          out(`${name}: ${why}`);
        }
        towers.push(tower);
      });
    const whole = !stale && one;
    if (!whole) out(`${towers.length} to score`);
    for (const tower of towers)
      await each(tower.building.bid, () => score(tower, dir, { dryRun, whole }, out));
    return failed ? 1 : 0;
  } finally {
    db.close();
  }
}

/** Prints the towers still to model with their triangles today: a line each, or as JSON. */
async function listToModel(
  o: TowersCommandOpts,
  db: Duck,
  files: ReadonlyMap<string, ShapeFile | null>,
  { json, out }: { json: boolean; out: (line: string) => void }
): Promise<void> {
  const towers: (TowerToModel & { triangles: number })[] = [];
  for (const tower of await towersToModel(db, files)) {
    const pieces = await todayPieces(db, o, [tower.bid]);
    const corners = pieces.reduce((sum, { mesh }) => sum + mesh.indices.length, 0);
    towers.push({ ...tower, triangles: corners / 3 });
  }
  if (json) {
    out(JSON.stringify(towers));
    return;
  }
  for (const { bid, lots, heightM, areaM2, triangles } of towers)
    out(
      `${bid}  ${heightM.toFixed(1)} m  ${areaM2} m2  ${triangles} triangles  ` +
        `lots ${lots.join(', ') || 'none'}`
    );
  out(`${towers.length} to model`);
}

async function runCommand(o: TowersCommandOpts, out: (line: string) => void): Promise<number> {
  const { command, lotOrBid, rest, work } = parse(o.args);
  if (command === 'score') return scoreCommand(o, parseScore(rest), work, out);
  const dir = o.towersDir ?? TOWERS_DIR;
  const names = shapeFileNames(dir);
  const read = (name: string): ShapeFile => readShape(dir, name);
  const db = await openCity(o, o.workDir);
  try {
    if (lotOrBid === undefined) {
      const unread = new Map<string, null>();
      const read = readableShapes(dir, names, (bid, error) => {
        unread.set(bid, null);
        o.err?.(`not read: ${error.message}`);
      });
      const files = new Map<string, ShapeFile | null>([...read, ...unread]);
      await listToModel(o, db, files, { json: rest.includes('--json'), out });
      return 0;
    }
    if (command === 'list') {
      const found = await buildingsAt(db, lotOrBid);
      if (!found.length) throw new Refused(`no building or lot ${lotOrBid}`, 2);
      for (const b of found) out(describeBuilding(b, names.get(b.bid)));
      return 0;
    }
    const building = await findBuilding(db, lotOrBid, names);
    const name = names.get(building.bid);
    if (command === 'new' && name) throw new Refused(`${join(dir, name)} exists`, 2);
    if (command === 'check' && !name)
      throw new Refused(`${building.bid} has no shape file: run towers new`, 2);
    let file: ShapeFile | undefined;
    try {
      file = name ? read(name) : undefined;
    } catch (error) {
      if (command !== 'check') throw error;
      const [where, ...problems] = (error as Error).message.split('\n');
      out(where);
      for (const problem of problems) out(`  FAULT ${problem.trim()}`);
      return 1;
    }
    const tower = towerAt(o, db, building, file, work);
    if (command === 'new') {
      await newFile(tower, dir, out);
      return 0;
    }
    if (command === 'check') {
      const twice = alsoDrawn(readableShapes(dir, names), building.bid);
      return (await check(db, tower, file!, twice, out)) ? 0 : 1;
    }
    const request = await tower.writeRequest();
    if (command === 'profile' && (await tower.readSite()).shiftDoubted)
      out(
        "note: this building's LiDAR-to-footprint shift is doubted: trust the points, not the footprint"
      );
    out((await tower.python(command, request, rest)).trimEnd());
    return 0;
  } finally {
    db.close();
  }
}

/** Runs one `towers` command; 2 when it is asked wrongly or a lot has two towers, 1 on a fault. */
export async function towersCommand(o: TowersCommandOpts): Promise<number> {
  const out = o.out ?? ((line: string) => console.log(line));
  const err = o.err ?? ((line: string) => console.error(line));
  try {
    return await runCommand({ ...o, err }, out);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return error instanceof Refused ? error.code : 1;
  }
}
