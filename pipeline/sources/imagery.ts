// The City and County of San Francisco 2023 near-infrared aerial photos (layer p2023_irg8cm),
// resampled onto the LiDAR's 500 m tiles as sfir/1 and locked beside the LiDAR in
// pipeline/lidar.lock.json. Fetch time only: the pinned Python resampler (pipeline/lidar-raster)
// downloads the zoom-19 photo tiles, the tiles stay in the raw cache and the private R2 sources
// archive, and nothing here is ever published.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tempSibling, writeFileAtomic } from '../lib/atomic';
import { sharedCache } from '../lib/cache-root';
import { openDuck, type Duck } from '../lib/duck';
import { run as realRun } from '../lib/exec';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock';
import { uvRun } from '../lib/lidar/python';
import { rawPath, type Lock, type LockEntry, type LockFile } from '../lib/lock';
import { storeFile } from '../lib/raw';
import { encodeImageryTile, imageryCells, type ImageryTile } from '../lib/roofs/imagery-tile';
import { lidarSyncHint } from '../steps/doctor';
import { cityTiles, lidarTilesOf } from './lidar';

export const IMAGERY_ID = 'sf-irg-2023';

export const IMAGERY_LAYER = {
  url: 'https://tile.sf.gov/api/tiles/p2023_irg8cm/{z}/{x}/{y}',
  capabilities: 'https://tile.sf.gov/api/WMTSCapabilities.xml',
  zoom: 19,
  homepage: 'https://sfplanninggis.org/1938/',
  license:
    'City and County of San Francisco 2023 orthoimagery; free educational use with attribution (owner decision 2026-10-12); never published'
};

const LAYER = 'p2023_irg8cm';
const TILE_SIZE_M = 500;
const TILE_RES_M = 0.125;
/** Tiles per resampler run: the run prints nothing until it ends, so this is the progress grain. */
const BATCH = 16;

/** "tx_ty" -> raw file path of each locked tile; empty for a null lock or one without the id. */
export function imageryTilesOf(
  lock: Lock | null,
  rawDir: string,
  byName: boolean
): Map<string, string> {
  const out = new Map<string, string>();
  const entry = lock?.sources.find((s) => s.id === IMAGERY_ID);
  for (const f of entry?.files ?? []) {
    const m = /^sf-irg-2023\/(-?\d+_-?\d+)\.sfir$/.exec(f.name);
    if (m) out.set(m[1], rawPath(rawDir, f, byName));
  }
  return out;
}

export function imageryTileName(tx: number, ty: number): string {
  return `${IMAGERY_ID}/${tx}_${ty}.sfir`;
}

/** The tiles the LiDAR lock holds (the only tiles a roof can stand on), or null with none. */
export function lockedLidarTiles(lock: Lock | null): [number, number][] | null {
  const names = [...lidarTilesOf(lock, '', true).keys()];
  if (names.length === 0) return null;
  return names
    .map((n) => n.split('_').map(Number) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** 'sfir/1 layer=p2023_irg8cm zoom=19 res=0.125 size=500 capabilities=<sha256 12>'. */
export function imageryUpstreamVersion(
  capabilities: Uint8Array,
  size = TILE_SIZE_M,
  res = TILE_RES_M
) {
  const sha = createHash('sha256').update(capabilities).digest('hex').slice(0, 12);
  return `sfir/1 layer=${LAYER} zoom=${IMAGERY_LAYER.zoom} res=${res} size=${size} capabilities=${sha}`;
}

export interface ImageryOpts {
  tiles?: [number, number][];
  /** The raster lock: with LiDAR tiles in it, those are the tiles to do (the city's otherwise). */
  lidarLock?: Lock | null;
  jobs?: number;
  /** Resampler work dir and the photo cache; default under the shared cache. */
  workDir?: string;
  photoDir?: string;
  /** Test seams: a smaller tile and its cell size. */
  sizeM?: number;
  resM?: number;
}

export interface ImageryDeps {
  run: typeof realRun;
  db?: Duck;
  lock?: KeyLockDeps;
  capabilities?: () => Promise<Uint8Array>;
  log?: (line: string) => void;
}

async function liveCapabilities(): Promise<Uint8Array> {
  const res = await fetch(IMAGERY_LAYER.capabilities, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; tile-fetch)' }
  });
  if (!res.ok) throw new Error(`GET ${IMAGERY_LAYER.capabilities}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** What a finished tile leaves in the work dir: its lock file, or null when no photo covers it. */
interface TileDone {
  file: LockFile | null;
}

interface PlaneMeta {
  tx: number;
  ty: number;
  sizeM: number;
  resM: number;
  n: number;
  covered: number;
}

/** A tile directory as sfh_lidar.imagery wrote it. */
export function readImageryPlanes(
  dir: string,
  tx: number,
  ty: number
): { tile: ImageryTile; coveredCells: number } {
  const m = JSON.parse(readFileSync(join(dir, 'tile.json'), 'utf8')) as PlaneMeta;
  const where = `imagery tile ${tx}_${ty}`;
  for (const k of ['tx', 'ty', 'sizeM', 'resM', 'n', 'covered'] as const) {
    if (typeof m[k] !== 'number') throw new Error(`${where} tile.json: missing numeric '${k}'`);
  }
  if (m.tx !== tx || m.ty !== ty) throw new Error(`${where} tile.json: is for ${m.tx}_${m.ty}`);
  const plane = (name: string): Uint8Array => {
    const b = new Uint8Array(readFileSync(join(dir, `${name}.u8`)));
    if (b.length !== m.n * m.n) throw new Error(`${where}: ${name}.u8 has ${b.length} cells`);
    return b;
  };
  const tile = {
    tx,
    ty,
    sizeM: m.sizeM,
    resM: m.resM,
    nir: plane('nir'),
    red: plane('red'),
    covered: plane('covered')
  };
  return { tile, coveredCells: m.covered };
}

/**
 * Resample the photos onto the tiles (default the city's), encode those a photo covers as sfir/1
 * and lock them. Returns the entry and the count of tiles with no imagery (edges, water). The work
 * dir and the photo cache resume: a rerun skips finished tiles and downloaded photos.
 */
export async function fetchImagery(
  rawDir: string,
  opts: ImageryOpts = {},
  deps: ImageryDeps = { run: realRun }
): Promise<{ entry: LockEntry; empty: number }> {
  const sizeM = opts.sizeM ?? TILE_SIZE_M;
  const resM = opts.resM ?? TILE_RES_M;
  const upstream = imageryUpstreamVersion(
    await (deps.capabilities ?? liveCapabilities)(),
    sizeM,
    resM
  );
  let tiles = opts.tiles ?? lockedLidarTiles(opts.lidarLock ?? null);
  if (!tiles) {
    const db = deps.db ?? (await openDuck());
    try {
      tiles = await cityTiles(db);
    } finally {
      if (!deps.db) db.close();
    }
  }
  const hash8 = createHash('sha256').update(upstream).digest('hex').slice(0, 8);
  const workDir = opts.workDir ?? join(sharedCache().lidarWork, `irg-${hash8}`);
  const photoDir = opts.photoDir ?? join(sharedCache().imagery, IMAGERY_ID);
  return withKeyLock(
    `${workDir}.lock`,
    () => fetchLocked(rawDir, opts, deps, { tiles, upstream, workDir, photoDir, sizeM, resM }),
    {
      onWait: (h) =>
        console.log(`${IMAGERY_ID}: waiting for pid ${h.pid} on ${h.host} (${basename(workDir)})`),
      ...deps.lock
    }
  );
}

async function fetchLocked(
  rawDir: string,
  opts: ImageryOpts,
  deps: ImageryDeps,
  ctx: {
    tiles: [number, number][];
    upstream: string;
    workDir: string;
    photoDir: string;
    sizeM: number;
    resM: number;
  }
): Promise<{ entry: LockEntry; empty: number }> {
  const { tiles, upstream, workDir, photoDir, sizeM, resM } = ctx;
  const log = deps.log ?? console.log;
  mkdirSync(workDir, { recursive: true });
  mkdirSync(photoDir, { recursive: true });
  for (let i = 0; i < tiles.length; i += BATCH) {
    const batch = tiles.slice(i, i + BATCH);
    const r = await uvRun(
      [
        'python',
        '-m',
        'sfh_lidar.imagery',
        '--out',
        workDir,
        '--tiles',
        batch.map(([x, y]) => `${x}_${y}`).join(','),
        '--cache',
        photoDir,
        '--size',
        String(sizeM),
        '--res',
        String(resM),
        '--zoom',
        String(IMAGERY_LAYER.zoom),
        '--jobs',
        String(Math.min(opts.jobs ?? 4, 8))
      ],
      {},
      { run: deps.run }
    );
    if (r.code !== 0) {
      const hint = r.code === 127 ? `\n${lidarSyncHint()}` : '';
      throw new Error(`imagery resample failed (exit ${r.code}): ${r.stderr.trim()}${hint}`);
    }
    log(`${IMAGERY_ID}: ${Math.min(i + BATCH, tiles.length)}/${tiles.length} tiles resampled`);
  }
  const files: LockFile[] = [];
  let empty = 0;
  for (const [tx, ty] of tiles) {
    const done = join(workDir, `${tx}_${ty}.locked.json`);
    const kept = existsSync(done) ? (JSON.parse(readFileSync(done, 'utf8')) as TileDone) : null;
    // A tile stored by an earlier run is kept while its raw file is still there.
    if (kept && (kept.file === null || existsSync(rawPath(rawDir, kept.file)))) {
      if (kept.file) files.push(kept.file);
      else empty++;
      continue;
    }
    const { tile, coveredCells } = readImageryPlanes(join(workDir, `${tx}_${ty}`), tx, ty);
    if (tile.sizeM !== sizeM || tile.resM !== resM) {
      throw new Error(
        `imagery tile ${tx}_${ty}: size ${tile.sizeM} res ${tile.resM} is not ${sizeM} / ${resM}`
      );
    }
    if (tile.nir.length !== imageryCells(tile) ** 2) {
      throw new Error(`imagery tile ${tx}_${ty}: planes do not match tile.json`);
    }
    let file: LockFile | null = null;
    if (coveredCells === 0) empty++;
    else {
      const tmp = tempSibling(join(workDir, `.${tx}_${ty}.sfir`));
      writeFileSync(tmp, encodeImageryTile(tile));
      try {
        file = await storeFile(rawDir, imageryTileName(tx, ty), IMAGERY_LAYER.capabilities, tmp);
      } finally {
        rmSync(tmp, { force: true });
      }
      files.push(file);
    }
    writeFileAtomic(done, JSON.stringify({ file } satisfies TileDone));
    if (files.length % 50 === 0) log(`${IMAGERY_ID}: ${files.length} tiles locked`);
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    entry: {
      id: IMAGERY_ID,
      files,
      retrievedAt: new Date().toISOString(),
      upstreamVersion: upstream,
      rowCount: files.length,
      license: IMAGERY_LAYER.license,
      label: 'San Francisco 2023 near-infrared aerial photos (City and County of San Francisco)',
      homepage: IMAGERY_LAYER.homepage
    },
    empty
  };
}
