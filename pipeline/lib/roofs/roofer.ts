import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { moveIntoPlace, tempSibling } from '../atomic';
import type { SharedCache } from '../cache-root';
import { run } from '../exec';
import { nodeHttp } from '../http';

/**
 * roofer (TU Delft and 3DBAG, GPL-3.0) reconstructs roofs from LiDAR. It runs only as a separate
 * process, only for `roofs`, from the pinned release archive (docs/dev/roof-fits.md).
 */
export type RooferPlatform = 'darwin-arm64' | 'linux-x64';

export interface RooferPin {
  version: string;
  license: string;
  homepage: string;
  platforms: Record<RooferPlatform, { url: string; sha256: string; bytes: number }>;
  executable: string;
  share: string;
}

/** What `bin/roofer --version` prints for the pinned release. */
export const ROOFER_VERSION_TEXT = 'roofer 1.0.0 (bb2a85a)';

const PIN_FILE = join(import.meta.dirname, '../../roofer.json');

export function readRooferPin(): RooferPin {
  return JSON.parse(readFileSync(PIN_FILE, 'utf8')) as RooferPin;
}

export function rooferPlatform(
  platform: string = process.platform,
  arch: string = process.arch
): RooferPlatform | null {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  return null;
}

export function rooferInstallDir(
  cache: SharedCache,
  platform: RooferPlatform,
  pin: RooferPin = readRooferPin()
): string {
  return join(cache.tools, 'roofer', pin.version, platform);
}

/** The installed program and the environment it needs to find its PROJ and GDAL data. */
export function rooferRuntime(
  dir: string,
  pin: RooferPin = readRooferPin()
): { bin: string; env: Record<string, string> } {
  const share = join(dir, pin.share);
  return {
    bin: join(dir, pin.executable),
    env: { PROJ_DATA: join(share, 'proj'), GDAL_DATA: join(share, 'gdal') }
  };
}

/** The receipt's sha256 when the install dir holds one, else null. */
export function rooferReceipt(dir: string): string | null {
  const file = join(dir, 'receipt.json');
  if (!existsSync(file)) return null;
  try {
    const { sha256 } = JSON.parse(readFileSync(file, 'utf8')) as { sha256?: unknown };
    return typeof sha256 === 'string' ? sha256 : null;
  } catch {
    return null;
  }
}

/**
 * Every roofer run takes an explicit cwd outside the repository: the program writes
 * `roofer.log.json` into its working directory.
 */
export const ROOFER_PROBE_CWD = tmpdir();

async function fetchArchive(url: string): Promise<Uint8Array> {
  const res = await nodeHttp.get(url);
  if (res.status !== 200) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res.body;
}

async function untar(archive: string, dir: string): Promise<void> {
  const r = await run('tar', ['-xzf', archive, '-C', dir]);
  if (r.code !== 0) throw new Error(`tar ${archive}: ${r.stderr.trim()}`);
}

/**
 * The pinned roofer in the shared cache: reused when its receipt matches the pin, else downloaded
 * to a temporary name, checked (bytes, sha256), unpacked into a temporary folder and moved into
 * place whole, so a refused or failed install leaves nothing behind.
 */
export async function ensureRoofer(
  cache: SharedCache,
  deps: {
    pin?: RooferPin;
    platform?: RooferPlatform;
    fetchBytes?: (url: string) => Promise<Uint8Array>;
    unpack?: (archive: string, dir: string) => Promise<void>;
  } = {}
): Promise<{ bin: string; env: Record<string, string> }> {
  const pin = deps.pin ?? readRooferPin();
  const platform = deps.platform ?? rooferPlatform();
  if (!platform) throw new Error('roofer is pinned for darwin-arm64 and linux-x64 only');
  const entry = pin.platforms[platform];
  const dir = rooferInstallDir(cache, platform, pin);
  const runtime = rooferRuntime(dir, pin);
  if (rooferReceipt(dir) === entry.sha256) return runtime;

  const bytes = await (deps.fetchBytes ?? fetchArchive)(entry.url);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== entry.sha256)
    throw new Error(`roofer archive sha256 ${sha256}, pinned ${entry.sha256}`);
  if (bytes.length !== entry.bytes)
    throw new Error(
      `roofer archive (sha256 matches) is ${bytes.length} bytes, pinned ${entry.bytes}`
    );

  mkdirSync(dirname(dir), { recursive: true });
  const archive = `${tempSibling(dir)}.tar.gz`;
  const stage = tempSibling(dir);
  try {
    writeFileSync(archive, bytes);
    mkdirSync(stage, { recursive: true });
    await (deps.unpack ?? untar)(archive, stage);
    const staged = join(stage, pin.executable);
    if (!existsSync(staged)) throw new Error(`roofer archive holds no ${pin.executable}`);
    // The release tarball does not carry the executable bit.
    chmodSync(staged, 0o755);
    writeFileSync(join(stage, 'receipt.json'), JSON.stringify({ sha256 }));
    // Another install may have finished while this one downloaded: leave it be.
    if (rooferReceipt(dir) === sha256) return runtime;
    rmSync(dir, { recursive: true, force: true });
    try {
      moveIntoPlace(stage, dir);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code === 'ENOTEMPTY' || code === 'EEXIST') && rooferReceipt(dir) === sha256)
        return runtime;
      throw e;
    }
  } finally {
    rmSync(archive, { force: true });
    rmSync(stage, { recursive: true, force: true });
  }
  return runtime;
}

export interface RooferRun {
  pointsDir: string;
  footprints: string;
  outDir: string;
  complexityFactor: number;
  jobs: number;
}

/**
 * The argument list for one batch: LoD 1.3 and 2.2 in one run, class 1 buildings and class 2
 * ground, the footprints' `bid` as the id and their `ground_m` as the floor (strategy `user`), in
 * EPSG:7131, with no terrain clipping (walls stand on the drawn footprint). A lower
 * `complexityFactor` gives simpler models. Every option is in the pinned help.
 */
export function rooferArgs(r: RooferRun): string[] {
  return [
    '--lod13',
    '--no-clip-terrain',
    '--lod22',
    '--srs',
    'EPSG:7131',
    '--bld-class',
    '1',
    '--grnd-class',
    '2',
    '--id-attribute',
    'bid',
    '--h-terrain-attribute',
    'ground_m',
    '--h-terrain-strategy',
    'user',
    '--complexity-factor',
    String(r.complexityFactor),
    '--jobs',
    String(r.jobs),
    r.pointsDir,
    r.footprints,
    r.outDir
  ];
}
