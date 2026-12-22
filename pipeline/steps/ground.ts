// `npm run pipeline -- ground [--fixture]`: compose the ground surface of the map area from the
// locked LiDAR tiles, the point cloud they came from, the USGS elevation and the basemap's shores
// (pipeline/lidar-raster, sfh_ground.compose), and lock it as the `ground-surface` artifact. `build`
// only reads the artifact.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { decodeGround, encodeGround, type GroundGrid } from '../../src/lib/data/ground-codec';
import { GROUND } from '../ground-config.js';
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
 * locked (2), a raw file that is missing or not the locked one (1).
 */
export async function groundSourcesProblem(
  o: GroundCommandOpts
): Promise<{ code: number; message: string } | null> {
  if (!existsSync(o.lockPath))
    return { code: 1, message: `no ${o.lockPath}: run npm run pipeline -- fetch first` };
  const gated = readLock(o.lockPath).sources.filter((s) =>
    (GROUND_GATED as readonly string[]).includes(s.id)
  );
  const lidar = readLidarLock(o.lidarLockPath) ?? { sources: [] };
  const missing = [...GROUND_GATED, LIDAR_ID].filter(
    (id) => ![...gated, ...lidar.sources].some((s) => s.id === id)
  );
  if (missing.length > 0) {
    const lines = missing.map(
      (id) => `${id} is not locked: run npm run pipeline -- fetch --only ${id}`
    );
    return { code: 2, message: lines.join('\n') };
  }
  for (const [lock, restore] of [
    [{ sources: gated }, 'fetch --restore'],
    [lidar, 'fetch --restore --lidar']
  ] as const) {
    const bad = await verifyRaw(lock, o.rawDir, { byName: o.byName });
    if (bad.length > 0)
      return {
        code: 1,
        message: `raw files do not match the lock:\n  ${bad.join('\n  ')}\nrun npm run pipeline -- ${restore}`
      };
  }
  return null;
}

/** compose.py's request (its docstring names the fields), its masks written into `work`. */
async function writeRequest(o: GroundCommandOpts, work: string): Promise<string> {
  const { grid, ...numbers } = GROUND;
  const lock = readLock(o.lockPath);
  const file = (id: string): string =>
    rawPath(o.rawDir, lock.sources.find((s) => s.id === id)!.files[0], o.byName);
  const places: { x: number; y: number }[] = [];
  for (let y = grid.y0; y < grid.y0 + grid.height; y += TILE_PIXELS)
    for (let x = grid.x0; x < grid.x0 + grid.width; x += TILE_PIXELS)
      places.push({ x: x / TILE_PIXELS, y: y / TILE_PIXELS });
  const masks = join(work, 'masks.json');
  writeFileSync(masks, JSON.stringify(await maskTiles(file('protomaps-basemap'), places)));

  const tiles = [...lidarTilesOf(readLidarLock(o.lidarLockPath), o.rawDir, o.byName)];
  const request = {
    grid,
    tiles: tiles.map(([key, path]) => {
      const [tx, ty] = key.split('_').map(Number);
      return { tx, ty, path };
    }),
    usgs: file('usgs-3dep-13'),
    masks,
    ept: { url: EPT_URL, cache: o.eptDir },
    jobs: o.jobs,
    out: join(work, 'out'),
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

/** Store the artifact's three files, `refillsFile` moved, and replace the lock's entry. */
async function lockGround(
  o: { lockPath: string; rawDir: string; byName: boolean; now: string },
  work: string,
  grid: GroundGrid,
  refillsFile: string,
  inputs: GroundInputs
): Promise<void> {
  const local = {
    ground: join(work, 'ground.bin'),
    refills: refillsFile,
    inputs: join(work, 'inputs.json')
  };
  writeFileSync(local.ground, deflateRawSync(encodeGround(grid), { level: 9 }));
  writeFileSync(local.inputs, `${canonicalJson(inputs)}\n`);
  const files: LockFile[] = [];
  for (const key of ['ground', 'refills', 'inputs'] as const)
    files.push(await storeDerivedFile(o.rawDir, o.byName, GROUND_FILES[key], local[key]));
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
 * Refuse without the three sources locked and in raw (`groundSourcesProblem`); run the composer in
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
    const dm = readSamples(join(work, 'out/grid.i16'));
    const { x0, y0, width, height } = GROUND.grid;
    if (dm.length !== width * height) {
      console.error(
        `the composed grid has ${dm.length} samples, not ${width} x ${height}: ${GROUND_ID} not written`
      );
      return 1;
    }
    const grid = { x0, y0, width, height, dm };
    await lockGround(o, work, grid, join(work, 'out/refills.json'), inputs);
    console.log(`ground: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Lock the mini fixture's ground, by name, from `gridFile` (encodeGround's bytes, raw-deflated),
 * with no refills. Runs no Python.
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
    await lockGround(at, work, grid, refills, inputs);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
