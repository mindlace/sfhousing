// `npm run pipeline -- ground [--fixture]`: compose the ground surface of the map area from the
// locked LiDAR tiles, the point cloud they came from, the USGS elevation, the basemap's shores and
// the locked bridge decks (pipeline/lidar-raster, sfh_ground.compose), and lock it as the
// `ground-surface` artifact. `build` only reads the artifact.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { decodeGround, encodeGround, type GroundGrid } from '../../src/lib/data/ground-codec';
import { GROUND } from '../ground-config.js';
import { DECKS_ID, decksFileOf, decksLockProblem, parseDeckLines } from '../lib/decks/artifact.js';
import {
  GROUND_FILES,
  GROUND_GATED,
  GROUND_HOMEPAGE,
  GROUND_ID,
  GROUND_LABEL,
  GROUND_LICENSE,
  groundInputsOf,
  groundUpstreamVersion,
  type GroundInputs
} from '../lib/ground/artifact.js';
import { maskTiles } from '../lib/ground/masks.js';
import { uvRun } from '../lib/lidar/python.js';
import {
  canonicalJson,
  rawPath,
  readLock,
  verifyRaw,
  writeLock,
  type LockFile
} from '../lib/lock.js';
import { storeDerivedFile } from '../lib/raw.js';
import { groundCodeHash } from '../lib/version.js';
import { EPT_URL, LIDAR_ID, LIDAR_LOCK, lidarTilesOf, readLidarLock } from '../sources/lidar.js';
import { lidarSyncHint } from './doctor.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** The mini fixture's fixed retrieval date (make-fixture.ts); `ground --fixture` stamps it. */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';
const TILE_PIXELS = 256;

export interface GroundCommandOpts {
  lockPath: string;
  lidarLockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>`, and the artifact is stored by name. */
  byName: boolean;
  /** The point cloud's download cache. */
  eptDir: string;
  /** Processes the composer runs. */
  jobs: number;
  /** The lock entry's retrievedAt. */
  now: string;
  /** Runs the composer; tests swap it. */
  run?: typeof uvRun;
}

/** What the surface would be derived from now: the locks as they are, this tree's code. */
export async function groundInputsNow(
  o: Pick<GroundCommandOpts, 'lockPath' | 'lidarLockPath'>
): Promise<GroundInputs> {
  const code = await groundCodeHash(REPO_ROOT);
  return groundInputsOf(readLock(o.lockPath), readLidarLock(o.lidarLockPath), code);
}

/**
 * Why the command cannot start, with its exit code, or null: no lock (1), a source that is not
 * locked (2), decks of another schema, roads or basemap (1), a raw file that is missing or not the
 * locked one (1).
 */
export async function groundSourcesProblem(
  o: GroundCommandOpts
): Promise<{ code: number; message: string } | null> {
  if (!existsSync(o.lockPath))
    return { code: 1, message: `no ${o.lockPath}: run npm run pipeline -- fetch first` };
  const lock = readLock(o.lockPath);
  const gated = lock.sources.filter((s) => (GROUND_GATED as readonly string[]).includes(s.id));
  const lidar = readLidarLock(o.lidarLockPath) ?? { sources: [] };
  const missing = [...GROUND_GATED, LIDAR_ID].filter(
    (id) => ![...gated, ...lidar.sources].some((s) => s.id === id)
  );
  if (missing.length > 0) {
    const lines = missing.map((id) => {
      const command = id === DECKS_ID ? 'decks' : `fetch --only ${id}`;
      return `${id} is not locked: run npm run pipeline -- ${command}`;
    });
    return { code: 2, message: lines.join('\n') };
  }
  const stale = decksLockProblem(lock);
  if (stale) return { code: 1, message: stale };
  for (const [sources, restore] of [
    [gated.filter((s) => s.id !== DECKS_ID), 'fetch --restore'],
    [lidar.sources, 'fetch --restore --lidar'],
    [gated.filter((s) => s.id === DECKS_ID), 'decks']
  ] as const) {
    const bad = await verifyRaw({ sources: [...sources] }, o.rawDir, { byName: o.byName });
    if (bad.length > 0)
      return {
        code: 1,
        message: `raw files do not match the lock:\n  ${bad.join('\n  ')}\nrun npm run pipeline -- ${restore}`
      };
  }
  return null;
}

/** The tiles, `side` pixels wide, that a grid touches. */
function tilesUnder(
  g: { x0: number; y0: number; width: number; height: number },
  side: number
): { x: number; y: number }[] {
  const tiles: { x: number; y: number }[] = [];
  for (let y = Math.floor(g.y0 / side); y * side < g.y0 + g.height; y++)
    for (let x = Math.floor(g.x0 / side); x * side < g.x0 + g.width; x++) tiles.push({ x, y });
  return tiles;
}

/** compose.py's request (its docstring names the fields), its masks written into `work`. */
async function writeRequest(o: GroundCommandOpts, work: string): Promise<string> {
  const { grid, far, ...numbers } = GROUND;
  const lock = readLock(o.lockPath);
  const file = (id: string): string =>
    rawPath(o.rawDir, lock.sources.find((s) => s.id === id)!.files[0], o.byName);
  const basemap = file('protomaps-basemap');
  const masks = join(work, 'masks.json');
  writeFileSync(masks, JSON.stringify(await maskTiles(basemap, tilesUnder(grid, TILE_PIXELS))));
  const farTiles = tilesUnder(far, TILE_PIXELS * 2 ** (far.zoom - far.maskZoom));
  const farMasks = join(work, 'far-masks.json');
  writeFileSync(farMasks, JSON.stringify(await maskTiles(basemap, farTiles, far.maskZoom)));

  const decks = decksFileOf(lock, o.rawDir, o.byName)!;
  // The fill tells abutment from low ground by the deck's height to within `abutmentM`, so a line
  // whose height was not read has no part in it.
  const deckLines = parseDeckLines(JSON.parse(readFileSync(decks, 'utf8')))
    .filter((line) => line.slab && line.rule !== 'worked-out')
    .map((line) => line.stations);

  const tiles = [...lidarTilesOf(readLidarLock(o.lidarLockPath), o.rawDir, o.byName)];
  const request = {
    grid,
    tiles: tiles.map(([key, path]) => {
      const [tx, ty] = key.split('_').map(Number);
      return { tx, ty, path };
    }),
    usgs: file('usgs-3dep-13'),
    masks,
    far: { ...far, masks: farMasks },
    ept: { url: EPT_URL, cache: o.eptDir },
    jobs: o.jobs,
    out: join(work, 'out'),
    deckLines,
    ...numbers
  };
  const path = join(work, 'request.json');
  writeFileSync(path, JSON.stringify(request));
  return path;
}

function readSamples(file: string): Int16Array {
  const bytes = readFileSync(file);
  const dm = new Int16Array(bytes.length / 2);
  for (let i = 0; i < dm.length; i++) dm[i] = bytes.readInt16LE(i * 2);
  return dm;
}

/** A grid the composer wrote, or null, having said so, when it is not the size of `at`. */
function readGrid(
  file: string,
  name: string,
  { x0, y0, width, height }: { x0: number; y0: number; width: number; height: number }
): GroundGrid | null {
  const dm = readSamples(file);
  if (dm.length === width * height) return { x0, y0, width, height, dm };
  console.error(
    `the composed ${name} has ${dm.length} samples, not ${width} x ${height}: ${GROUND_ID} not written`
  );
  return null;
}

/**
 * Store the artifact's files, `refillsFile` moved and far.bin only with a far grid, and replace the
 * lock's entry.
 */
async function lockGround(
  o: { lockPath: string; rawDir: string; byName: boolean; now: string },
  work: string,
  grid: GroundGrid,
  far: GroundGrid | null,
  refillsFile: string,
  inputs: GroundInputs
): Promise<void> {
  const packed = (name: string, g: GroundGrid): string => {
    const path = join(work, name);
    writeFileSync(path, deflateRawSync(encodeGround(g), { level: 9 }));
    return path;
  };
  const local = {
    ground: packed('ground.bin', grid),
    far: far && packed('far.bin', far),
    refills: refillsFile,
    inputs: join(work, 'inputs.json')
  };
  writeFileSync(local.inputs, `${canonicalJson(inputs)}\n`);
  const files: LockFile[] = [];
  for (const key of ['ground', 'far', 'refills', 'inputs'] as const) {
    const path = local[key];
    if (path) files.push(await storeDerivedFile(o.rawDir, o.byName, GROUND_FILES[key], path));
  }
  // Read again: the lock may have changed during the run, and its other entries stay.
  const others = readLock(o.lockPath).sources.filter((s) => s.id !== GROUND_ID);
  writeLock(o.lockPath, {
    sources: [
      ...others,
      {
        id: GROUND_ID,
        files,
        retrievedAt: o.now,
        upstreamVersion: groundUpstreamVersion(inputs),
        rowCount: grid.dm.length,
        license: GROUND_LICENSE,
        label: GROUND_LABEL,
        homepage: GROUND_HOMEPAGE
      }
    ]
  });
  console.log(`${GROUND_ID} ${files.map((f) => `${f.name} ${f.bytes} B`).join(', ')}`);
  console.log(`wrote the ${GROUND_ID} entry of ${o.lockPath}`);
}

/**
 * Refuse without the sources locked and in raw (`groundSourcesProblem`); run the composer in
 * a temporary folder and lock what it wrote. A failed run, or a grid of another size, locks
 * nothing. A rerun fetches no point twice: `eptDir` keeps them. Returns the exit code.
 */
export async function groundCommand(o: GroundCommandOpts): Promise<number> {
  const t0 = Date.now();
  const problem = await groundSourcesProblem(o);
  if (problem) {
    console.error(problem.message);
    return problem.code;
  }
  const inputs = await groundInputsNow(o);
  mkdirSync(o.eptDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'sfh-ground-'));
  try {
    const request = await writeRequest(o, work);
    const run = o.run ?? uvRun;
    const r = await run(['python', '-m', 'sfh_ground.compose', '--request', request]);
    if (r.stdout.trim()) console.log(r.stdout.trim());
    if (r.code !== 0) {
      console.error(`sfh_ground.compose failed (exit ${r.code}): ${r.stderr.trim()}`);
      if (r.code === 127) console.error(lidarSyncHint());
      return 1;
    }
    const grid = readGrid(join(work, 'out/grid.i16'), 'grid', GROUND.grid);
    const far = readGrid(join(work, 'out/far.i16'), 'far grid', GROUND.far);
    if (!grid || !far) return 1;
    await lockGround(o, work, grid, far, join(work, 'out/refills.json'), inputs);
    console.log(`ground: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Lock the mini fixture's ground, by name, from `gridFile` (encodeGround's bytes, raw-deflated),
 * with no refills and no far grid, so its terrain holds the edge. Runs no Python.
 */
export async function groundFixtureCommand(o: {
  lockPath: string;
  rawDir: string;
  gridFile: string;
}): Promise<number> {
  const grid = decodeGround(new Uint8Array(inflateRawSync(readFileSync(o.gridFile))));
  const inputs = await groundInputsNow({
    lockPath: o.lockPath,
    lidarLockPath: LIDAR_LOCK.fixture
  });
  const work = mkdtempSync(join(tmpdir(), 'sfh-ground-fixture-'));
  try {
    const refills = join(work, 'refills.json');
    writeFileSync(refills, '[]\n');
    const at = { lockPath: o.lockPath, rawDir: o.rawDir, byName: true, now: FIXTURE_RETRIEVED_AT };
    await lockGround(at, work, grid, null, refills, inputs);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
