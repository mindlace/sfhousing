// `npm run pipeline -- towers <command> <lot or building id>`: what a person or an agent uses to
// model a tower by hand (pipeline/towers/README.md). This side finds the building, makes today's
// mesh and the shape file's, and checks the file; the Python one (pipeline/lidar-raster/towers)
// reads the LiDAR and the City's photo, measures and draws. Nothing here is part of a build.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  alsoDrawn,
  begunShapes,
  describeBuilding,
  findBuilding,
  linesToModel,
  newFile,
  readableShapes,
  readShape,
  refuseNoLot,
  Refused,
  shapeFileNames,
  type Draft
} from '../assayer/buildings.js';
import { checkShape } from '../assayer/check.js';
import { bytesOf, cornersOf } from '../assayer/corners.js';
import { describeScores, withScores, writeScored, type Measured } from '../assayer/score-file.js';
import { writeFileAtomic } from '../lib/atomic.js';
import type { Duck } from '../lib/duck.js';
import { canonicalJson } from '../lib/lock.js';
import type { ArtifactPiece } from '../lib/solids/assemble.js';
import { shapeMesh } from '../lib/towers/join.js';
import { towersRun } from '../lib/towers/python.js';
import { staleScores } from '../lib/towers/scores.js';
import { TOWERS_DIR, type ShapeFile } from '../lib/towers/shape.js';
import {
  replacedBy,
  scoreHashes,
  siteOf,
  todayPieces,
  type TowerSite
} from '../lib/towers/site.js';
import type { LocalMesh } from '../lib/towers/solids.js';
import { treeHash } from '../lib/version.js';
import type { SolidsCommandOpts } from './solids.js';
import { buildingsAt, gridCorners, openCity, type CityBuilding } from './towers-building.js';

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

/** Written whole or not at all, as another command on the building may be reading it. */
const writeCorners = (path: string, corners: Float64Array): void =>
  writeFileAtomic(path, bytesOf(corners));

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
  writeScored(dir, file, scored);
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

async function runCommand(o: TowersCommandOpts, out: (line: string) => void): Promise<number> {
  const { command, lotOrBid, rest, work } = parse(o.args);
  if (command === 'score') return scoreCommand(o, parseScore(rest), work, out);
  const dir = o.towersDir ?? TOWERS_DIR;
  const names = shapeFileNames(dir);
  const db = await openCity(o, o.workDir);
  try {
    if (lotOrBid === undefined) {
      const files = begunShapes(dir, (error) => o.err?.(`not read: ${error.message}`));
      for (const line of await linesToModel(o, db, files, rest.includes('--json'))) out(line);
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
      file = name ? readShape(dir, name) : undefined;
    } catch (error) {
      if (command !== 'check') throw error;
      const [where, ...problems] = (error as Error).message.split('\n');
      out(where);
      for (const problem of problems) out(`  FAULT ${problem.trim()}`);
      return 1;
    }
    const tower = towerAt(o, db, building, file, work);
    if (command === 'new') {
      refuseNoLot(building);
      const draft = await tower.draft();
      out(newFile(dir, building, (await tower.readSite()).origin, draft));
      return 0;
    }
    if (command === 'check') {
      const twice = alsoDrawn(readableShapes(dir, names), building.bid);
      const { ok, lines } = await checkShape(db, file!, await tower.readSite(), twice);
      for (const line of lines) out(line);
      return ok ? 0 : 1;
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
