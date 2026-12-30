import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MAP_TOOL_VERSIONS } from '../config/map';
import { sharedCache, type SharedCache } from '../lib/cache-root';
import { openDuck } from '../lib/duck';
import { run as realRun, which as realWhich } from '../lib/exec';
import { BOXES_ID, boxesLockProblem } from '../lib/lidar/artifact';
import { LIDAR_PROJECT, LIDAR_VENV, uvRun } from '../lib/lidar/python';
import { readLock } from '../lib/lock';
import { OUTLINES_ID } from '../lib/outlines/artifact';
import { outlinesRefusal } from '../lib/outlines/gate';
import {
  ROOFER_PROBE_CWD,
  ROOFER_VERSION_TEXT,
  type RooferPlatform,
  readRooferPin,
  rooferInstallDir,
  rooferPlatform,
  rooferReceipt,
  rooferRuntime
} from '../lib/roofs/roofer';

const LIVE_LOCK = join(resolve(import.meta.dirname, '../..'), 'pipeline/sources.lock.json');

const LIDAR_IMPORTS = 'import laspy, lazrs, numpy, scipy, pyproj, PIL';

/** The command that installs the rasterizer's pinned Python into LIDAR_VENV. */
export function lidarSyncHint(): string {
  const env = `UV_PROJECT_ENVIRONMENT=${LIDAR_VENV}`;
  return `${env} uv sync --project ${LIDAR_PROJECT} --frozen (needs network once)`;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  /** Needed only by an optional command (fetch --only usgs-lidar-sf): a failure is a warning. */
  optional?: boolean;
  found?: string;
  hint?: string;
}

/** Print one line per check; exit 1 only when a required check failed. */
export function reportDoctor(checks: DoctorCheck[], out: (line: string) => void): number {
  for (const c of checks) {
    const detail = c.ok ? (c.found ?? '') : `${c.found ? `${c.found} ` : ''}-> ${c.hint ?? ''}`;
    const tag = c.ok ? 'OK  ' : c.optional ? 'WARN' : 'FAIL';
    out(`${tag} ${c.name}${detail ? `  ${detail}` : ''}`);
  }
  return checks.every((c) => c.ok || c.optional) ? 0 : 1;
}

/**
 * Required: the building outlines in the lock must be of its sources and the committed answers, or
 * every step from `boxes` to `build` stops. OK without a lock or without the entry.
 */
export function outlinesLockCheck(lockPath: string, fixture = false): DoctorCheck {
  const name = 'outlines-lock';
  if (!existsSync(lockPath)) return { name, ok: true, found: 'no lock' };
  const lock = readLock(lockPath);
  if (!lock.sources.some((s) => s.id === OUTLINES_ID))
    return { name, ok: true, found: `no ${OUTLINES_ID} entry` };
  const problem = outlinesRefusal(lock, fixture);
  return problem
    ? { name, ok: false, found: `stale ${OUTLINES_ID}`, hint: problem }
    : { name, ok: true, found: `${OUTLINES_ID} current` };
}

/**
 * Required: a building-boxes artifact in the lock must match its gated sources (`build` would
 * stop on it). OK without a lock or without the entry.
 */
export function boxesLockCheck(lockPath: string): DoctorCheck {
  if (!existsSync(lockPath)) return { name: 'boxes-lock', ok: true, found: 'no lock' };
  const lock = readLock(lockPath);
  if (!lock.sources.some((s) => s.id === BOXES_ID))
    return { name: 'boxes-lock', ok: true, found: `no ${BOXES_ID} entry` };
  const problem = boxesLockProblem(lock);
  return problem
    ? { name: 'boxes-lock', ok: false, found: `stale ${BOXES_ID}`, hint: problem }
    : { name: 'boxes-lock', ok: true, found: `${BOXES_ID} current` };
}

/** What the checks ask the machine through. */
export interface ToolDeps {
  run: typeof realRun;
  which: typeof realWhich;
}

/** Required: the tippecanoe on the path is the pinned one, which the map's key names. */
export async function tippecanoeCheck({ run, which }: ToolDeps): Promise<DoctorCheck> {
  const hint = `brew install tippecanoe (need ${MAP_TOOL_VERSIONS.tippecanoe})`;
  if (!(await which('tippecanoe'))) return { name: 'tippecanoe', ok: false, hint };
  const r = await run('tippecanoe', ['--version']);
  const out = `${r.stdout}${r.stderr}`.trim();
  const ok = r.code === 0 && out.includes(`v${MAP_TOOL_VERSIONS.tippecanoe}`);
  return { name: 'tippecanoe', ok, found: out || undefined, hint: ok ? undefined : hint };
}

const RUST_DIR = resolve(import.meta.dirname, '../../rust');
const RUST_HINT =
  'install rustup (https://rustup.rs), then run cargo --version in rust/ (only for scripts/assay)';

/** Optional: cargo is needed only to build scripts/assay's program, by the version rust/ pins. */
async function rustCheck({ run, which }: ToolDeps): Promise<DoctorCheck> {
  const absent: DoctorCheck = { name: 'rust', ok: false, optional: true, hint: RUST_HINT };
  if (!(await which('cargo'))) return absent;
  const toolchain = readFileSync(join(RUST_DIR, 'rust-toolchain.toml'), 'utf8');
  const pinned = /^channel = "(.+)"$/m.exec(toolchain)?.[1];
  // rustup reads the pin from the folder it is run in
  const r = await run('cargo', ['--version'], { cwd: RUST_DIR });
  const out = r.stdout.trim();
  const ok = r.code === 0 && out.split(' ')[1] === pinned;
  return {
    name: 'rust',
    ok,
    optional: true,
    found: out || r.stderr.trim().split('\n').at(-1) || undefined,
    hint: ok ? undefined : RUST_HINT
  };
}

export async function doctor(
  deps: ToolDeps & {
    nodeVersion?: string;
    /** The main lock (default pipeline/sources.lock.json). */
    lockPath?: string;
    /** The lock is the test city's, so its outlines go by its own answers. */
    fixture?: boolean;
    /** The shared cache roofer installs into (default the machine's). */
    cache?: SharedCache;
    /** The roofer build to look for (default this machine's). */
    rooferTarget?: RooferPlatform;
  } = {
    run: realRun,
    which: realWhich
  }
): Promise<DoctorCheck[]> {
  const { run, which } = deps;
  const checks: DoctorCheck[] = [];

  const nodeVersion = deps.nodeVersion ?? process.version;
  const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0);
  checks.push({
    name: 'node',
    ok: major >= 22,
    found: nodeVersion,
    hint: major >= 22 ? undefined : 'install Node >=22 (see .nvmrc / engines in package.json)'
  });

  checks.push(await tippecanoeCheck({ run, which }));

  const pmHint = 'brew install pmtiles';
  if (!(await which('pmtiles'))) {
    checks.push({ name: 'pmtiles', ok: false, hint: pmHint });
  } else {
    const r = await run('pmtiles', ['version']);
    let out = `${r.stdout}${r.stderr}`.trim();
    let ok = r.code === 0 && out.includes(MAP_TOOL_VERSIONS.pmtiles);
    if (r.code === 0 && !ok && /\bdev\b/.test(out)) {
      const b = await run('brew', ['list', '--versions', 'pmtiles']);
      out = b.stdout.trim();
      ok = b.code === 0 && out.includes(MAP_TOOL_VERSIONS.pmtiles);
    }
    checks.push({
      name: 'pmtiles',
      ok,
      found: out || undefined,
      hint: ok ? undefined : `${pmHint} (need ${MAP_TOOL_VERSIONS.pmtiles})`
    });
  }

  const w = await run('npx', ['wrangler', '--version']);
  checks.push({
    name: 'wrangler',
    ok: w.code === 0,
    found: w.stdout.trim() || undefined,
    hint: w.code === 0 ? undefined : 'npm install'
  });

  for (const ext of ['spatial', 'httpfs']) {
    try {
      const db = await openDuck({ httpfs: ext === 'httpfs' });
      db.close();
      checks.push({ name: `duckdb-${ext}`, ok: true, found: `LOAD ${ext}` });
    } catch (e) {
      checks.push({
        name: `duckdb-${ext}`,
        ok: false,
        found: e instanceof Error ? e.message.split('\n')[0] : String(e),
        hint: 'npm install (needs network once to INSTALL DuckDB extensions)'
      });
    }
  }

  checks.push(outlinesLockCheck(deps.lockPath ?? LIVE_LOCK, deps.fixture));
  checks.push(boxesLockCheck(deps.lockPath ?? LIVE_LOCK));

  // The LiDAR rasterizer (fetch --only usgs-lidar-sf) runs in a pinned uv project. Nothing else
  // needs Python, so both checks are optional.
  if (!(await which('uv'))) {
    checks.push({
      name: 'uv',
      ok: false,
      optional: true,
      hint: 'brew install uv (only for fetch --only usgs-lidar-sf)'
    });
  } else {
    const v = await run('uv', ['--version']);
    checks.push({ name: 'uv', ok: true, optional: true, found: v.stdout.trim() || undefined });
    const probe = await uvRun(['python', '-c', LIDAR_IMPORTS], {}, { run });
    const ok = probe.code === 0;
    checks.push({
      name: 'lidar-python',
      ok,
      optional: true,
      found: ok
        ? 'laspy lazrs numpy scipy pyproj pillow'
        : probe.stderr.trim().split('\n').at(-1) || undefined,
      // Absolute paths: uv resolves a relative UV_PROJECT_ENVIRONMENT against the project root.
      hint: ok ? undefined : lidarSyncHint()
    });
  }

  checks.push(await rustCheck({ run, which }));

  checks.push(
    await rooferCheck(run, deps.cache ?? sharedCache(), deps.rooferTarget ?? rooferPlatform())
  );

  return checks;
}

const ROOFER_HINT = 'npm run pipeline -- roofer-install (only for npm run pipeline -- roofs)';

/** Optional: roofer is needed only by `roofs`. Absent is a warning; present must match the pin. */
async function rooferCheck(
  run: typeof realRun,
  cache: SharedCache,
  platform: RooferPlatform | null
): Promise<DoctorCheck> {
  const absent: DoctorCheck = { name: 'roofer', ok: false, optional: true, hint: ROOFER_HINT };
  if (!platform) return { ...absent, found: 'no pinned build for this platform' };
  const pin = readRooferPin();
  const dir = rooferInstallDir(cache, platform, pin);
  const receipt = rooferReceipt(dir);
  if (receipt === null) return absent;
  const wanted = pin.platforms[platform].sha256;
  if (receipt !== wanted)
    return {
      name: 'roofer',
      ok: false,
      optional: true,
      found: `sha256 ${receipt}, pinned ${wanted}`,
      hint: ROOFER_HINT
    };
  const { bin, env } = rooferRuntime(dir, pin);
  const v = await run(bin, ['--version'], { env, cwd: ROOFER_PROBE_CWD });
  const out = v.stdout.trim();
  const ok = v.code === 0 && out === ROOFER_VERSION_TEXT;
  return {
    name: 'roofer',
    ok,
    optional: true,
    found: out || v.stderr.trim().split('\n').at(-1) || undefined,
    hint: ok ? undefined : `${ROOFER_HINT} (need ${ROOFER_VERSION_TEXT})`
  };
}
