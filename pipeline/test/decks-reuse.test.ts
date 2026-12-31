// The live `decks` command on one bridge of hand-made roads, its Python stood in for.
import { createHash } from 'node:crypto';
import {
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECKS } from '../decks-config';
import {
  DECKS_FILES,
  DECKS_ID,
  decksFileOf,
  decksUpstreamVersion,
  parseDeckLines,
  type LngLat
} from '../lib/decks/artifact';
import { openDuck } from '../lib/duck';
import type { RunResult } from '../lib/exec';
import { canonicalJson, rawPath, readLock, writeLock, type LockEntry } from '../lib/lock';
import { EPT_URL } from '../sources/lidar';
import { decksCommand, type DecksCommandOpts } from '../steps/decks';
import { decksReusing } from '../steps/decks-reuse';
import { STRUCTURES } from '../structures';
import { MINI } from './helpers';

const NOW = '2026-12-24T00:00:00.000Z';
const MEASURED = '[\n{"paint": "highway", "at": [[-122.44, 37.7, 12.5]]}\n]\n';
const UNSEEN =
  '[\n{"id": "w8", "paint": "highway", "at": [[-122.44, 37.7, 12, 3, "not seen"]]}\n]\n';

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

type Pair = readonly [LngLat, LngLat];
/** Three pieces, one after the other. */
const PIECES = [0, 1, 2].map((i): Pair => [
  [-122.44 + i * 0.001, 37.71],
  [-122.44 + (i + 1) * 0.001, 37.71]
]);

/** The bytes of a roads parquet: a motorway of `pieces`, the second one a bridge. */
async function roads(file: string, pieces: readonly Pair[]): Promise<Uint8Array> {
  const db = await openDuck();
  const selects = pieces.map((ends, i) => {
    const flags = i === 1 ? `[{"values": ['is_bridge'], "between": NULL::DOUBLE[]}]` : 'NULL';
    return `SELECT 's${i}' AS id, 'road' AS subtype, 'motorway' AS class, NULL::VARCHAR AS subclass,
      NULL::STRUCT("value" VARCHAR, "between" DOUBLE[])[] AS subclass_rules, 'Road' AS name,
      ${flags}::STRUCT("values" VARCHAR[], "between" DOUBLE[])[] AS road_flags,
      NULL::STRUCT("values" VARCHAR[], "between" DOUBLE[])[] AS rail_flags,
      NULL::STRUCT("value" INTEGER, "between" DOUBLE[])[] AS level_rules,
      [{connector_id: 'c${i}', "at": 0::DOUBLE}, {connector_id: 'c${i + 1}', "at": 1::DOUBLE}]
        AS connectors,
      [{property: '', dataset: 'OpenStreetMap', license: 'ODbL-1.0', record_id: 'w${i + 7}@1',
        "between": NULL::DOUBLE[]}] AS sources,
      ST_GeomFromText('LINESTRING(${ends.map((at) => at.join(' ')).join(', ')})') AS geom`;
  });
  try {
    await db.run(`COPY (${selects.join(' UNION ALL ')}) TO '${file}' (FORMAT parquet)`);
  } finally {
    await db.close();
  }
  return readFileSync(file);
}

/** Locks naming the roads, the mini basemap and stand-ins for the rest. */
async function setup(pieces = PIECES) {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-decks-run-'));
  dirs.push(dir);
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
  writeLock(lockPath, {
    sources: [
      source('datasf-streets', 'streets.geojson', text('streets')),
      source(
        'overture-roads',
        'overture-roads.parquet',
        await roads(join(dir, 'overture-roads.parquet'), pieces)
      ),
      source('protomaps-basemap', 'protomaps-basemap.pmtiles', basemap),
      source('usgs-3dep-13', 'usgs-3dep-13/n38w123.tif', text('usgs'))
    ]
  });
  writeLock(lidarLockPath, {
    sources: [source('usgs-lidar-sf', 'usgs-lidar-sf/101_-50.sfhl', text('tile'))]
  });
  return { dir, lockPath, lidarLockPath, rawDir, indexDir: join(dir, 'decks-index') };
}
type Setup = Awaited<ReturnType<typeof setup>>;

interface Request extends Record<string, unknown> {
  runs: { id: string; line: number[][]; approaches: number[][][] }[];
  out: string;
}

/** Stands in for `uvRun`: a deck 12 m up on every run, or a failure. */
function python(fail?: string) {
  const calls: { args: string[]; request: Request }[] = [];
  const run = async (args: string[]): Promise<RunResult> => {
    const file = args[args.indexOf('--request') + 1];
    const request = JSON.parse(readFileSync(file, 'utf8')) as Request;
    calls.push({ args, request });
    if (fail) return { stdout: 'decks: read\n', stderr: fail, code: 1 };
    const width = { topM: 12, leftM: 8, rightM: 8, rule: 'measured', on: null };
    const heights = request.runs.map((r) => ({
      ...{ id: r.id, isBridge: true, onGround: false },
      approachTopM: r.approaches.map((road) => (road.length > 0 ? [11.9] : [])),
      stations: [0, r.line.at(-1)![2]].map((alongM) => ({ alongM, ...width }))
    }));
    mkdirSync(request.out, { recursive: true });
    writeFileSync(join(request.out, 'heights.json'), JSON.stringify(heights));
    writeFileSync(join(request.out, 'measured.json'), MEASURED);
    writeFileSync(join(request.out, 'unseen.json'), UNSEEN);
    return { stdout: 'decks: {}\n', stderr: '', code: 0 };
  };
  return { calls, run };
}

const optsOf = (s: Setup, run: DecksCommandOpts['run']): DecksCommandOpts => ({
  lockPath: s.lockPath,
  lidarLockPath: s.lidarLockPath,
  rawDir: s.rawDir,
  byName: false,
  eptDir: join(s.dir, 'ept'),
  jobs: 3,
  now: NOW,
  run
});
const decksEntry = (lockPath: string) => readLock(lockPath).sources.find((e) => e.id === DECKS_ID);
const drop = (path: string, id: string) =>
  writeLock(path, { sources: readLock(path).sources.filter((e) => e.id !== id) });

describe('decks', () => {
  it('locks the lines, what Python wrote beside the heights, and the inputs', async () => {
    const s = await setup();
    expect(await decksCommand(optsOf(s, python().run))).toBe(0);
    const lock = readLock(s.lockPath);
    expect(lock.sources.map((e) => e.id)).toEqual([
      DECKS_ID,
      'datasf-streets',
      'overture-roads',
      'protomaps-basemap',
      'usgs-3dep-13'
    ]);
    const entry = decksEntry(s.lockPath)!;
    expect(entry).toMatchObject({ retrievedAt: NOW, license: 'ODbL-1.0' });
    expect(entry.files.map((f) => f.name)).toEqual(Object.values(DECKS_FILES));
    const [, measured, unseen, inputsFile] = entry.files.map((f) =>
      readFileSync(rawPath(s.rawDir, f), 'utf8')
    );
    expect([measured, unseen]).toEqual([MEASURED, UNSEEN]);
    const inputs = JSON.parse(inputsFile);
    expect(inputsFile).toBe(`${canonicalJson(inputs)}\n`);
    expect(entry.upstreamVersion).toBe(decksUpstreamVersion(inputs));
    const locked = parseDeckLines(
      JSON.parse(readFileSync(decksFileOf(lock, s.rawDir, false)!, 'utf8'))
    );
    expect(entry.rowCount).toBe(locked.length);
    const deck = locked.find((l) => l.id === 'w8')!;
    expect(deck).toMatchObject({ paint: 'highway', slab: true, square: [false, false] });
    expect(deck.stations.map(([lng, , top]) => [Math.round(lng * 1e3) / 1e3, top])).toEqual([
      [-122.439, 12],
      [-122.438, 12]
    ]);
    expect(deck.approaches.map((a) => a.length)).toEqual([1, 1]);
  });

  it('asks for the runs with every number, and leaves no work folder', async () => {
    const s = await setup();
    const { calls, run } = python();
    await decksCommand(optsOf(s, run));
    const [{ args, request }] = calls;
    expect(args.slice(0, 3)).toEqual(['python', '-m', 'sfh_decks.heights']);
    const usgs = readLock(s.lockPath).sources.find((e) => e.id === 'usgs-3dep-13')!.files[0];
    const { runs, out, ...rest } = request;
    expect(rest).toEqual({
      ...DECKS,
      usgs: rawPath(s.rawDir, usgs),
      ept: { url: EPT_URL, cache: join(s.dir, 'ept') },
      jobs: 3
    });
    expect(runs.map((r) => r.id)).toContain('w8');
    expect(existsSync(dirname(out))).toBe(false);
  });

  it('a failed run locks nothing; a second run with the same inputs is reused', async () => {
    const s = await setup();
    const before = readFileSync(s.lockPath);
    const broken = python('no node 7-1-2-3');
    const at = { indexDir: s.indexDir, force: false };
    expect(await decksReusing({ ...optsOf(s, broken.run), ...at })).toBe(1);
    expect(broken.calls).toHaveLength(1);
    expect(lines.err.join('\n')).toContain('no node 7-1-2-3');
    expect(readFileSync(s.lockPath)).toEqual(before);
    expect(readdirSync(s.indexDir)).toEqual([]);

    const { calls, run } = python();
    const opts = { ...optsOf(s, run), ...at };
    expect(await decksReusing(opts)).toBe(0);
    const locked = readFileSync(s.lockPath);
    drop(s.lockPath, DECKS_ID);
    expect(await decksReusing({ ...opts, now: '2027-01-01T00:00:00.000Z' })).toBe(0);
    expect(calls).toHaveLength(1);
    expect(lines.out.at(-1)).toMatch(/^decks: reused [0-9a-f]{64}$/);
    expect(readFileSync(s.lockPath)).toEqual(locked);

    expect(await decksReusing({ ...opts, force: true })).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it.each(['overture-roads', 'protomaps-basemap', 'usgs-3dep-13'])(
    'exits 2 naming the source when %s is not locked',
    async (id) => {
      const s = await setup();
      drop(s.lockPath, id);
      const { calls, run } = python();
      expect(await decksReusing({ ...optsOf(s, run), indexDir: s.indexDir, force: false })).toBe(2);
      expect(lines.err).toEqual([expect.stringContaining(`${id} is not locked`)]);
      expect(calls).toHaveLength(0);
      expect(decksEntry(s.lockPath)).toBeUndefined();
    }
  );

  it('stops on a raw file that is missing', async () => {
    const s = await setup();
    const roadsFile = readLock(s.lockPath).sources.find((e) => e.id === 'overture-roads')!.files[0];
    rmSync(rawPath(s.rawDir, roadsFile));
    const { calls, run } = python();
    expect(await decksCommand(optsOf(s, run))).toBe(1);
    expect(lines.err.join('\n')).toMatch(/missing raw file overture-roads\.parquet/);
    expect(calls).toHaveLength(0);
  });

  it('stops where a structure of two roads has but one in the data', async () => {
    const { along } = STRUCTURES.find((x) => x.twoRoads)!;
    const s = await setup([PIECES[0], [along[0], along[1]]]);
    const before = readFileSync(s.lockPath);
    const { calls, run } = python();
    expect(await decksCommand(optsOf(s, run))).toBe(1);
    expect(lines.err).toEqual([
      expect.stringMatching(/^bay-bridge-west has two roads .* 1 road there, of level 0$/)
    ]);
    expect(calls).toHaveLength(0);
    expect(readFileSync(s.lockPath)).toEqual(before);
  });

  it('runs again when the LiDAR moved', async () => {
    const s = await setup();
    const { calls, run } = python();
    const opts = { ...optsOf(s, run), indexDir: s.indexDir, force: false };
    await decksReusing(opts);
    const [entry] = readLock(s.lidarLockPath).sources;
    const files = [{ ...entry.files[0], sha256: 'f'.repeat(64) }];
    writeLock(s.lidarLockPath, { sources: [{ ...entry, files }] });
    expect(await decksReusing(opts)).toBe(0);
    expect(calls).toHaveLength(2);
  });
});
