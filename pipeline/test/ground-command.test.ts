import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inflateRawBody } from '../../src/lib/data/column-file';
import { decodeGround, encodeGround } from '../../src/lib/data/ground-codec';
import { GROUND } from '../ground-config';
import { writeArtifactIndex } from '../lib/boxes-index';
import {
  DECKS_FILES,
  DECKS_ID,
  decksInputsOf,
  decksUpstreamVersion,
  type DeckLine
} from '../lib/decks/artifact';
import type { RunResult } from '../lib/exec';
import {
  GROUND_FILES,
  GROUND_ID,
  groundFarFileOf,
  groundFileOf,
  groundUpstreamVersion
} from '../lib/ground/artifact';
import type { MaskTile } from '../lib/ground/masks';
import { canonicalJson, rawPath, readLock, writeLock, type LockEntry } from '../lib/lock';
import { EPT_URL } from '../sources/lidar';
import {
  groundCommand,
  groundFixtureCommand,
  groundInputsNow,
  type GroundCommandOpts
} from '../steps/ground';
import { groundReusing } from '../steps/ground-reuse';
import { MINI } from './helpers';

// One z15 tile the mini basemap has, not the 324 of the map area, and the z11 tile round it.
vi.mock('../ground-config', async (original) => {
  const { GROUND } = await original<typeof import('../ground-config')>();
  const grid = { x0: 5240 * 256, y0: 12667 * 256, width: 256, height: 256 };
  const far = { ...GROUND.far, x0: 327 * 256, y0: 791 * 256, width: 256, height: 256 };
  return { GROUND: { ...GROUND, grid, far } };
});

const SIDE = 256;
const DM = Int16Array.from({ length: SIDE * SIDE }, (_, i) => ((i * 7) % 4100) - 108);
const FAR_DM = Int16Array.from({ length: SIDE * SIDE }, (_, i) => (i * 11) % 7900);
const REFILLS = '[\n{"lngLat": [-122.4, 37.7], "changeM": -5.1}\n]\n';
const NOW = '2026-12-21T00:00:00.000Z';

/** A deck with a slab, a path with none, and a deck no height was read for. */
const DECK: DeckLine = {
  id: 'w1',
  structure: null,
  paint: 'minor',
  slab: true,
  rule: 'recovered',
  stations: [
    [-122.42, 37.76, 29.2, 8, 7.5],
    [-122.419, 37.76, 30, 8, 7.5]
  ],
  approaches: [[], []],
  square: [false, false],
  approachAtEdge: [false, false]
};
const PAINT: DeckLine = { ...DECK, id: 'w2', paint: 'path', slab: false };
const GUESSED: DeckLine = { ...DECK, id: 'w3', rule: 'worked-out' };

const dirs: string[] = [];
let lines: { out: string[]; err: string[] };
beforeEach(() => {
  lines = { out: [], err: [] };
  vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.out.push(l));
  vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.err.push(l));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-ground-test-'));
  dirs.push(dir);
  return dir;
}

/** Locks naming the mini basemap and stand-ins for the USGS file, one LiDAR tile and another. */
function setup() {
  const dir = tempDir();
  const rawDir = join(dir, 'raw');
  mkdirSync(rawDir);
  const source = (id: string, name: string, bytes: Uint8Array): LockEntry => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(rawDir, sha256), bytes);
    return {
      id,
      files: [{ url: 'u', sha256, bytes: bytes.length, archiveKey: 'k', name }],
      retrievedAt: '2026-01-01T00:00:00.000Z',
      upstreamVersion: 'v',
      rowCount: 1,
      license: 'x',
      homepage: 'h'
    };
  };
  const text = (s: string) => new TextEncoder().encode(s);
  const lockPath = join(dir, 'sources.lock.json');
  const lidarLockPath = join(dir, 'lidar.lock.json');
  const basemap = readFileSync(join(MINI, 'raw/protomaps-basemap.pmtiles'));
  const sources = [
    source('datasf-streets', 'streets.geojson', text('streets')),
    source('protomaps-basemap', 'protomaps-basemap.pmtiles', basemap),
    source('usgs-3dep-13', 'usgs-3dep-13/n38w123.tif', text('usgs'))
  ];
  const decks = source(DECKS_ID, DECKS_FILES.decks, text(JSON.stringify([DECK, PAINT, GUESSED])));
  const upstreamVersion = decksUpstreamVersion(decksInputsOf({ sources }, null, 'c'.repeat(64)));
  writeLock(lockPath, { sources: [...sources, { ...decks, upstreamVersion }] });
  writeLock(lidarLockPath, {
    sources: [source('usgs-lidar-sf', 'usgs-lidar-sf/101_-50.sfhl', text('tile'))]
  });
  return { dir, lockPath, lidarLockPath, rawDir, indexDir: join(dir, 'ground-index') };
}
type Setup = ReturnType<typeof setup>;

interface Request extends Record<string, unknown> {
  masks: string;
  out: string;
  far: { masks: string };
}

/** Stands in for `uvRun`: writes `dm` and `far` where the request says, or fails with `fail`. */
function composer(a: { dm?: Int16Array; far?: Int16Array; fail?: string } = {}) {
  const calls: { args: string[]; request: Request; masks: MaskTile[]; farMasks: MaskTile[] }[] = [];
  const run = async (args: string[]): Promise<RunResult> => {
    const request = JSON.parse(
      readFileSync(args[args.indexOf('--request') + 1], 'utf8')
    ) as Request;
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as MaskTile[];
    calls.push({ args, request, masks: read(request.masks), farMasks: read(request.far.masks) });
    if (a.fail) return { stdout: 'decks: 2 in 3 tiles\n', stderr: a.fail, code: 1 };
    mkdirSync(request.out, { recursive: true });
    writeFileSync(join(request.out, 'grid.i16'), new Uint8Array((a.dm ?? DM).slice().buffer));
    writeFileSync(join(request.out, 'far.i16'), new Uint8Array((a.far ?? FAR_DM).slice().buffer));
    writeFileSync(join(request.out, 'refills.json'), REFILLS);
    writeFileSync(join(request.out, 'stats.json'), '{}\n');
    return { stdout: 'ground: {}\n', stderr: '', code: 0 };
  };
  return { calls, run };
}

const optsOf = (s: Setup, run: GroundCommandOpts['run']): GroundCommandOpts => ({
  lockPath: s.lockPath,
  lidarLockPath: s.lidarLockPath,
  rawDir: s.rawDir,
  byName: false,
  eptDir: join(s.dir, 'ept'),
  jobs: 3,
  now: NOW,
  run
});

const groundEntry = (lockPath: string) =>
  readLock(lockPath).sources.find((e) => e.id === GROUND_ID);

const drop = (path: string, id: string) =>
  writeLock(path, { sources: readLock(path).sources.filter((e) => e.id !== id) });

describe('ground', () => {
  it('locks the grid, the far grid, the refills and the inputs', async () => {
    const s = setup();
    expect(await groundCommand(optsOf(s, composer().run))).toBe(0);

    const lock = readLock(s.lockPath);
    expect(lock.sources.map((e) => e.id)).toEqual([
      DECKS_ID,
      'datasf-streets',
      GROUND_ID,
      'protomaps-basemap',
      'usgs-3dep-13'
    ]);
    const entry = groundEntry(s.lockPath)!;
    expect(entry).toMatchObject({
      retrievedAt: NOW,
      license: 'ODbL-1.0',
      label: 'Ground surface (USGS 3DEP LiDAR 2023, USGS 1/3 arc-second and OpenStreetMap)'
    });
    expect(entry.files.map((f) => f.name)).toEqual(Object.values(GROUND_FILES));
    const bytes = entry.files.map((f) => readFileSync(rawPath(s.rawDir, f)));
    expect(groundFileOf(lock, s.rawDir, false)).toBe(rawPath(s.rawDir, entry.files[0]));

    const grid = decodeGround(await inflateRawBody(new Uint8Array(bytes[0])));
    expect(grid).toEqual({ x0: 5240 * 256, y0: 12667 * 256, width: SIDE, height: SIDE, dm: DM });
    expect(groundFarFileOf(lock, s.rawDir, false)).toBe(rawPath(s.rawDir, entry.files[1]));
    const far = decodeGround(await inflateRawBody(new Uint8Array(bytes[1])));
    const farAt = { x0: 327 * 256, y0: 791 * 256, width: SIDE, height: SIDE };
    expect(far).toEqual({ ...farAt, dm: FAR_DM });
    expect(bytes[2].toString()).toBe(REFILLS);
    const inputs = JSON.parse(bytes[3].toString());
    expect(bytes[3].toString()).toBe(`${canonicalJson(inputs)}\n`);
    expect(entry.upstreamVersion).toBe(groundUpstreamVersion(inputs));
  });

  it('asks compose for the grid with every number, and leaves no work folder', async () => {
    const s = setup();
    const python = composer();
    await groundCommand(optsOf(s, python.run));
    const [{ args, request, masks, farMasks }] = python.calls;
    expect(args.slice(0, 3)).toEqual(['python', '-m', 'sfh_ground.compose']);
    const files = [s.lockPath, s.lidarLockPath].flatMap((p) => readLock(p).sources);
    const file = (id: string) => rawPath(s.rawDir, files.find((e) => e.id === id)!.files[0]);
    expect(request).toEqual({
      grid: { x0: 5240 * 256, y0: 12667 * 256, width: SIDE, height: SIDE },
      tiles: [{ tx: 101, ty: -50, path: file('usgs-lidar-sf') }],
      usgs: file('usgs-3dep-13'),
      masks: request.masks,
      far: {
        ...{ zoom: 11, x0: 327 * 256, y0: 791 * 256, width: SIDE, height: SIDE, maskZoom: 10 },
        masks: request.far.masks
      },
      ept: { url: EPT_URL, cache: join(s.dir, 'ept') },
      jobs: 3,
      out: request.out,
      abutmentM: 2,
      shadowM: 4,
      rimCells: 2,
      lowShare: 0.1,
      scanDepth: 7,
      surveyGapM: 60,
      blendM: 100,
      seaM: 1,
      lakeRimShare: 0.1,
      streetsUnder: GROUND.streetsUnder,
      deckLines: [DECK.stations]
    });
    expect(masks.map(({ x, y }) => [x, y])).toEqual([[5240, 12667]]);
    expect(masks[0].land.length).toBeGreaterThan(0);
    // the zoom 10 tile over the far grid's zoom 11 one
    expect(farMasks.map(({ x, y }) => [x, y])).toEqual([[163, 395]]);
    expect(farMasks[0].land.length).toBeGreaterThan(0);
    expect(existsSync(dirname(request.masks))).toBe(false);
  });

  it('hands over the slabs whose height was read, never a worked-out one', async () => {
    const s = setup();
    const python = composer();
    await groundCommand(optsOf(s, python.run));
    const lock = readLock(s.lockPath);
    const decks = rawPath(s.rawDir, lock.sources.find((e) => e.id === DECKS_ID)!.files[0]);
    const locked: DeckLine[] = JSON.parse(readFileSync(decks, 'utf8'));
    expect(locked.map((line) => line.rule)).toEqual(['recovered', 'recovered', 'worked-out']);
    expect(python.calls[0].request.deckLines).toEqual([DECK.stations]);
  });

  it('locks nothing when the Python run fails', async () => {
    const s = setup();
    const before = readFileSync(s.lockPath);
    const python = composer({ fail: 'no node 7-1-2-3' });
    const opts = { ...optsOf(s, python.run), indexDir: s.indexDir, force: false };
    expect(await groundReusing(opts)).toBe(1);
    expect(python.calls).toHaveLength(1);
    expect(lines.err.join('\n')).toContain('no node 7-1-2-3');
    expect(lines.out).toEqual(['decks: 2 in 3 tiles']);
    expect(readFileSync(s.lockPath)).toEqual(before);
    expect(readdirSync(s.indexDir)).toEqual([]);
  });

  it('locks nothing when the grid has the wrong size', async () => {
    const s = setup();
    const before = readFileSync(s.lockPath);
    const python = composer({ dm: DM.slice(SIDE) });
    expect(await groundCommand(optsOf(s, python.run))).toBe(1);
    expect(lines.err.join('\n')).toMatch(/65280 samples.*256 x 256/);
    expect(readFileSync(s.lockPath)).toEqual(before);
  });

  it('locks nothing when the far grid has the wrong size', async () => {
    const s = setup();
    const before = readFileSync(s.lockPath);
    const python = composer({ far: FAR_DM.slice(SIDE) });
    expect(await groundCommand(optsOf(s, python.run))).toBe(1);
    expect(lines.err.join('\n')).toMatch(/far grid.*65280 samples.*256 x 256/);
    expect(readFileSync(s.lockPath)).toEqual(before);
  });

  it.each(['usgs-3dep-13', 'protomaps-basemap', 'usgs-lidar-sf'])(
    'exits 2 naming the source when %s is not locked',
    async (id) => {
      const s = setup();
      drop(id === 'usgs-lidar-sf' ? s.lidarLockPath : s.lockPath, id);
      const python = composer();
      const opts = { ...optsOf(s, python.run), indexDir: s.indexDir, force: false };
      expect(await groundReusing(opts)).toBe(2);
      expect(lines.err).toEqual([expect.stringContaining(`${id} is not locked`)]);
      expect(python.calls).toHaveLength(0);
      expect(groundEntry(s.lockPath)).toBeUndefined();
    }
  );

  it('says to run decks, not fetch, when the decks are not there or not of this lock', async () => {
    const problem = async (change: (s: Setup, decks: LockEntry) => void) => {
      const s = setup();
      const python = composer();
      change(
        s,
        readLock(s.lockPath).sources.find((e) => e.id === DECKS_ID)!
      );
      lines.err = [];
      const code = await groundCommand(optsOf(s, python.run));
      expect(python.calls).toHaveLength(0);
      expect(groundEntry(s.lockPath)).toBeUndefined();
      return { code, message: lines.err.join('\n') };
    };
    const relock = (s: Setup, decks: LockEntry) => {
      drop(s.lockPath, DECKS_ID);
      writeLock(s.lockPath, { sources: [...readLock(s.lockPath).sources, decks] });
    };
    const unlocked = await problem((s) => drop(s.lockPath, DECKS_ID));
    expect(unlocked).toEqual({
      code: 2,
      message: 'bridge-decks is not locked: run npm run pipeline -- decks'
    });
    const noFile = await problem((s, decks) => rmSync(rawPath(s.rawDir, decks.files[0])));
    expect(noFile.code).toBe(1);
    expect(noFile.message).toMatch(/missing raw file bridge-decks\/decks\.json/);
    expect(noFile.message).toMatch(/run npm run pipeline -- decks$/);
    expect(noFile.message).not.toContain('fetch');
    const older = await problem((s, decks) =>
      relock(s, { ...decks, upstreamVersion: 'decks/1 x' })
    );
    expect(older.code).toBe(1);
    expect(older.message).toMatch(/not decks\/2.*: run npm run pipeline -- decks$/);
  });

  it('stops on a raw file that is missing', async () => {
    const s = setup();
    rmSync(rawPath(s.rawDir, readLock(s.lidarLockPath).sources[0].files[0]));
    const python = composer();
    expect(await groundCommand(optsOf(s, python.run))).toBe(1);
    expect(lines.err.join('\n')).toMatch(/missing raw file usgs-lidar-sf\/101_-50\.sfhl/);
    expect(lines.err.join('\n')).toContain('fetch --restore --lidar');
    expect(python.calls).toHaveLength(0);
  });

  it('reuses an earlier run with the same inputs, and --force runs again', async () => {
    const s = setup();
    const python = composer();
    const opts = { ...optsOf(s, python.run), indexDir: s.indexDir, force: false };
    expect(await groundReusing(opts)).toBe(0);
    const locked = readFileSync(s.lockPath);

    drop(s.lockPath, GROUND_ID);
    expect(await groundReusing({ ...opts, now: '2027-01-01T00:00:00.000Z' })).toBe(0);
    expect(python.calls).toHaveLength(1);
    expect(lines.out.at(-1)).toMatch(/^ground: reused [0-9a-f]{64}$/);
    expect(readFileSync(s.lockPath)).toEqual(locked);

    expect(await groundReusing({ ...opts, force: true })).toBe(0);
    expect(python.calls).toHaveLength(2);
  });

  it('runs again over an artifact locked before there was a far grid', async () => {
    const s = setup();
    const python = composer();
    const opts = { ...optsOf(s, python.run), indexDir: s.indexDir, force: false };
    // its lock entry and its index record, under the key of GROUND without `far`
    await groundReusing(opts);
    const { far: _far, ...before } = GROUND;
    const config = createHash('sha256').update(canonicalJson(before)).digest('hex');
    const older = { ...(await groundInputsNow(opts)), config };
    const inputs = `${canonicalJson(older)}\n`;
    const key = createHash('sha256').update(inputs).digest('hex');
    writeFileSync(join(s.rawDir, key), inputs);
    const entry = groundEntry(s.lockPath)!;
    const files = entry.files
      .filter((f) => f.name !== GROUND_FILES.far)
      .map((f) => (f.name === GROUND_FILES.inputs ? { ...f, sha256: key } : f));
    const old = { ...entry, files, upstreamVersion: groundUpstreamVersion(older) };
    writeLock(s.lockPath, {
      sources: [...readLock(s.lockPath).sources.filter((e) => e.id !== GROUND_ID), old]
    });
    rmSync(s.indexDir, { recursive: true });
    writeArtifactIndex(s.indexDir, key, old);

    expect(await groundReusing(opts)).toBe(0);
    expect(python.calls).toHaveLength(2);
    expect(groundFarFileOf(readLock(s.lockPath), s.rawDir, false)).not.toBeNull();
  });

  it('runs again when a source moved', async () => {
    const s = setup();
    const python = composer();
    const opts = { ...optsOf(s, python.run), indexDir: s.indexDir, force: false };
    await groundReusing(opts);
    const lidar = readLock(s.lidarLockPath);
    const [file] = lidar.sources[0].files;
    const sha256 = createHash('sha256').update('new tile').digest('hex');
    writeFileSync(join(s.rawDir, sha256), 'new tile');
    writeLock(s.lidarLockPath, {
      sources: [{ ...lidar.sources[0], files: [{ ...file, sha256 }] }]
    });
    expect(await groundReusing(opts)).toBe(0);
    expect(python.calls).toHaveLength(2);
  });

  it('locks a grid file by name for the mini, with no Python', async () => {
    const dir = tempDir();
    cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
    const gridFile = join(dir, 'ground.bin');
    const grid = { x0: 1, y0: 2, width: SIDE, height: SIDE, dm: DM };
    writeFileSync(gridFile, deflateRawSync(encodeGround(grid)));
    const o = { lockPath: join(dir, 'sources.lock.json'), rawDir: join(dir, 'raw'), gridFile };
    expect(await groundFixtureCommand(o)).toBe(0);
    const first = readFileSync(o.lockPath);
    expect(groundEntry(o.lockPath)!.retrievedAt).toBe('2026-10-10T00:00:00.000Z');
    const locked = readFileSync(join(dir, 'raw', GROUND_FILES.ground));
    expect(decodeGround(await inflateRawBody(new Uint8Array(locked)))).toEqual(grid);
    expect(readFileSync(join(dir, 'raw', GROUND_FILES.refills), 'utf8')).toBe('[]\n');
    expect(groundFarFileOf(readLock(o.lockPath), join(dir, 'raw'), true)).toBeNull();
    expect(await groundFixtureCommand(o)).toBe(0);
    expect(readFileSync(o.lockPath)).toEqual(first);
  });
});
