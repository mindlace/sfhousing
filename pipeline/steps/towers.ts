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
import { pastFootprint, solidFindings, triangleLimit } from '../lib/towers/check.js';
import { fewestTriangles, joinSolids, openEdgeCount, shapeMesh } from '../lib/towers/join.js';
import { towersRun } from '../lib/towers/python.js';
import {
  formatShapeFile,
  MAX_PAST_FOOTPRINT_M,
  parseShapeFile,
  shapeFileName,
  TOWERS_DIR,
  type Shape,
  type ShapeFile
} from '../lib/towers/shape.js';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids.js';
import { treeHash } from '../lib/version.js';
import type { SolidsCommandOpts } from './solids.js';
import {
  buildingsAt,
  gridCorners,
  openCity,
  siteOf,
  todayPieces,
  toFrame,
  TOWER_M,
  type CityBuilding,
  type TowerSite
} from './towers-building.js';

export interface TowersCommandOpts extends Omit<SolidsCommandOpts, 'assemble' | 'now'> {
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
   * `plain` and `detailed` are there when the shape file has them.
   */
  meshes: { today: string; plain?: string; detailed?: string };
}

type Version = 'plain' | 'detailed';
const VERSIONS: readonly Version[] = ['plain', 'detailed'];

/** Commands Python runs. */
const PYTHON_COMMANDS = ['profile', 'walls', 'photo', 'score', 'look'];
const COMMANDS = ['list', 'new', 'check', ...PYTHON_COMMANDS];

const USAGE = `Usage: npm run pipeline -- towers <command> <lot or building id> [--work <dir>]

  list [<lot or id>]                every shape file, or the buildings on a lot
  profile <lot> [--step 6]          plan area and extents by height, steps, roof heights
  walls <lot> <z0> <z1> [--turn deg] [--tol 0.5] [--all]
                                    the lines the wall points gather on, and the outline
  photo <lot> [--year 2023 2025] [--margin 12]
                                    the City's aerial from above
  new <lot>                         a shape file to start from
  check <lot>                       faults, corners past the footprint, triangles
  score <lot> [--version plain|detailed]
                                    today and both shapes on the same points, then where one is wrong
  look <lot> [slices|sides|roof|3d] [--version plain|detailed] [--z 5 40 90] [--above 100]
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

/** The shape files' names by building id. */
function shapeFileNames(dir: string): Map<string, string> {
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return new Map(names.sort().map((n) => [n.slice(n.indexOf('_') + 1, -'.json'.length), n]));
}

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

  constructor(
    private readonly o: TowersCommandOpts,
    private readonly db: Duck,
    readonly building: CityBuilding,
    /** Its shape file, read when there is one. */
    readonly file: ShapeFile | undefined,
    readonly work: string
  ) {}

  async readSite(): Promise<TowerSite> {
    const replaced = (this.file?.replaces ?? []).map((r) => r.bid);
    this.site ??= await siteOf(this.db, this.building.bid, replaced);
    return this.site;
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
    const pieces = await todayPieces(this.db, this.o, this.building.bid);
    const today = await gridCorners(
      this.db,
      pieces.map((p) => p.mesh),
      request.frame
    );
    writeCorners(join(this.work, request.meshes.today), today);
    for (const version of VERSIONS) {
      if (!this.file?.[version]) continue;
      request.meshes[version] = `${version}.bin`;
      writeCorners(
        join(this.work, `${version}.bin`),
        cornersOf(await shapeMesh(this.file, version))
      );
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
  const shape: Shape = {
    solids: [{ name: 'tower', levels: [{ z: 0, rect: bounds }, { z: topM }] }]
  };
  const file: ShapeFile = {
    format: 'sfh-shape/1',
    bid,
    lots,
    sources: ['LiDAR'],
    guesses: [],
    frame: await tower.frame(),
    pastFootprintM: 0,
    plain: shape,
    detailed: shape
  };
  const path = join(dir, shapeFileName(file));
  writeFileSync(path, formatShapeFile(file), { flag: 'wx' });
  out(path);
}

/** A cleaned mesh is expected within this many times the fewest triangles its faces need. */
const MOST_OVER_FEWEST = 1.05;

/**
 * The fewest triangles the shape's faces need, before or after cleaning: cleaning can part what
 * was one face, and the cleaned mesh then counts what it parted as needed.
 */
async function fewestOf(shape: Shape, cleaned: LocalMesh): Promise<number> {
  const joined = await joinSolids(solidMeshes(shape).map((s) => s.mesh));
  return Math.min(fewestTriangles(cleaned), fewestTriangles(joined));
}

/** Prints what is wrong with the building's shapes; whether nothing stops them being drawn. */
async function check(tower: Tower, file: ShapeFile, out: (line: string) => void): Promise<boolean> {
  const { footprint } = await tower.readSite();
  const inFrame = footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)));
  let faultCount = 0;
  for (const version of VERSIONS) {
    const shape = file[version];
    if (!shape) {
      out(`${version}: none, the plain shape is drawn near too`);
      continue;
    }
    const { faults, notes } = solidFindings(shape);
    const mesh = faults.length ? null : await shapeMesh(file, version).catch((e: Error) => e);
    if (mesh instanceof Error) faults.push(mesh.message);
    else if (mesh) {
      const open = openEdgeCount(mesh);
      if (open) faults.push(`the joined mesh has ${open} open edges`);
      const count = mesh.indices.length / 3;
      const limit = triangleLimit(file.lots, version);
      out(`${version}: ${open ? 'OPEN' : 'closed'}, ${count} triangles of at most ${limit}`);
      if (count > limit) faults.push(`${count - limit} triangles over the limit`);
      if (!open && file.join !== false) {
        const fewest = await fewestOf(shape, mesh);
        const over = Math.round((count / fewest - 1) * 100);
        if (count > MOST_OVER_FEWEST * fewest)
          notes.push(`${over}% over the fewest triangles its faces need, ${fewest}`);
      }
      const lowest = mesh.positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), 1e9);
      if (lowest > 0.01) notes.push(`nothing touches the ground, the lowest z is ${lowest}`);
      const { corners, furthestM, at } = pastFootprint(mesh, inFrame);
      if (corners) {
        const [x, y, z] = at.map((v) => v.toFixed(1));
        const past =
          `${corners} corner(s) over 0.5 m past the footprint, the furthest ` +
          `${furthestM.toFixed(1)} m at x ${x}, y ${y}, z ${z} (the file says ${file.pastFootprintM} m)`;
        if (furthestM > MAX_PAST_FOOTPRINT_M)
          faults.push(`${past}; ${MAX_PAST_FOOTPRINT_M} m is the most`);
        else notes.push(past);
      }
    } else out(`${version}: not joined`);
    for (const note of notes) out(`  note  ${note}`);
    for (const fault of faults) out(`  FAULT ${fault}`);
    faultCount += faults.length;
  }
  out(faultCount ? `check: ${faultCount} fault(s)` : 'check: ok');
  return faultCount === 0;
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
  const named = lotOrBid !== undefined && !lotOrBid.startsWith('--');
  if (!COMMANDS.includes(command) || (!named && (command !== 'list' || lotOrBid !== undefined)))
    throw new Refused(USAGE, 2);
  if (!PYTHON_COMMANDS.includes(command) && rest.length)
    throw new Refused(`${command} does not take ${rest.join(' ')}`, 2);
  return { command, lotOrBid, rest, work };
}

async function runCommand(o: TowersCommandOpts, out: (line: string) => void): Promise<number> {
  const { command, lotOrBid, rest, work } = parse(o.args);
  const dir = o.towersDir ?? TOWERS_DIR;
  const names = shapeFileNames(dir);
  const read = (name: string): ShapeFile =>
    parseShapeFile(readFileSync(join(dir, name), 'utf8'), name);
  if (lotOrBid === undefined) {
    for (const name of names.values()) out(`${name}  ${read(name).name?.text ?? ''}`.trimEnd());
    return 0;
  }
  const db = await openCity(o, o.workDir);
  try {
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
    const folder = work ? resolve(work) : join(o.workDir, building.bid);
    mkdirSync(folder, { recursive: true });
    const tower = new Tower(o, db, building, file, folder);
    if (command === 'new') {
      await newFile(tower, dir, out);
      return 0;
    }
    if (command === 'check') return (await check(tower, file!, out)) ? 0 : 1;
    const request = await tower.writeRequest();
    if (command === 'profile' && (await tower.readSite()).shiftDoubted)
      out(
        "note: this building's LiDAR-to-footprint shift is doubted: trust the points, not the footprint"
      );
    // a landmark's one shape is its plain one
    const onlyPlain = ['score', 'look'].includes(command) && file?.detailed === null;
    const version = onlyPlain && !rest.includes('--version') ? ['--version', 'plain'] : [];
    out((await tower.python(command, request, [...rest, ...version])).trimEnd());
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
