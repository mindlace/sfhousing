import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { rawPath, readLock, writeLock } from '../lib/lock';
import { ROOF_FITS_FILES, ROOF_FITS_ID } from '../lib/roofs/artifact';
import type { RoofCandidate } from '../lib/roofs/candidates';
import { encodeLidarTile } from '../lib/lidar/tile';
import { encodeImageryTile } from '../lib/roofs/imagery-tile';
import type { LockEntry } from '../lib/lock';
import {
  footprintsGeojson,
  imageryPlanes,
  roofsCommand,
  sampleLockProblem,
  type RoofsCommandOpts,
  type RoofsDeps
} from '../steps/roofs';
import { roofsReusing } from '../steps/roofs-reuse';
import { flatBox, gable, manyPlanes, moved, toRoofjsonLine } from './fit-faces';
import { MINI, parquetRows } from './helpers';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of the mini fixture's lock and raw files, without its building-roof-fits entry. */
function miniCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-roofs-cmd-'));
  dirs.push(dir);
  cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  const lock = readLock(join(dir, 'sources.lock.json'));
  writeLock(join(dir, 'sources.lock.json'), {
    sources: lock.sources.filter((s) => s.id !== ROOF_FITS_ID)
  });
  return dir;
}

const lockOf = (dir: string) => join(dir, 'sources.lock.json');

const flag = (args: string[], name: string): string => args[args.indexOf(name) + 1];

const candidatesIn = (file: string): RoofCandidate[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as RoofCandidate);

/** The least corner and size of a candidate's footprint. */
function boundsOf(c: RoofCandidate): { x0: number; y0: number; w: number; d: number } {
  const pts = c.polygons7131.flatMap((p) => p[0]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  return { x0, y0, w: Math.max(...xs) - x0, d: Math.max(...ys) - y0 };
}

/** Canned stats for every candidate of the tiles asked for, as the point stream writes them. */
async function runPoints(args: string[]): Promise<void> {
  const out = flag(args, '--out');
  const tiles = flag(args, '--tiles').split(',');
  const folders = flag(args, '--folders').split(',');
  for (const [i, t] of tiles.entries()) {
    mkdirSync(join(out, folders[i]), { recursive: true });
    const rows = candidatesIn(join(flag(args, '--candidates'), `${t}.ndjson`)).map((c) => ({
      bid: c.bid,
      points: 400,
      top_dropped: 10,
      canopy_dropped: 3,
      green_share: null,
      window_ok: true,
      eave_reach_p50_m: 0.1,
      eave_reach_p90_m: 0.3,
      exposed_faces: 2,
      facade_points_min: 4,
      facade_points_median: 6
    }));
    writeFileSync(
      join(out, folders[i], 'stats.ndjson'),
      rows.map((r) => JSON.stringify(r) + '\n').join('')
    );
  }
}

/** b13 as a gable and b01 as a flat box, each in its own frame; LoD 1.3 empty. */
async function runRoofjson(args: string[]): Promise<void> {
  const cands = new Map(candidatesIn(flag(args, '--candidates')).map((c) => [c.bid, c]));
  const lines: string[] = [];
  if (flag(args, '--lod') === '2.2' && flag(args, '--in').endsWith('detailed')) {
    const b01 = boundsOf(cands.get('b01')!);
    lines.push(toRoofjsonLine('b01', moved(flatBox(6, 20, 12), b01.x0, b01.y0)));
    const b13 = boundsOf(cands.get('b13')!);
    lines.push(
      toRoofjsonLine('b13', moved(gable({ w: b13.w, d: b13.d, ridgeM: 10 }), b13.x0, b13.y0))
    );
  }
  writeFileSync(flag(args, '--out'), lines.map((l) => l + '\n').join(''));
}

const deps: Partial<RoofsDeps> = {
  ensureRoofer: async () => ({ bin: '/roofer', env: {} }),
  runPoints,
  runRoofer: async () => ({ code: 0 }),
  runRoofjson
};

const errs: string[] = [];

function opts(dir: string): RoofsCommandOpts {
  return {
    lockPath: lockOf(dir),
    rawDir: join(dir, 'raw'),
    byName: true,
    repoRoot: process.cwd(),
    fixture: true,
    lidarLockPath: join(MINI, 'lidar.lock.json'),
    deps,
    out: () => {},
    err: (l) => errs.push(l)
  };
}

const fits = (dir: string): string => {
  const entry = readLock(lockOf(dir)).sources.find((s) => s.id === ROOF_FITS_ID)!;
  return rawPath(
    join(dir, 'raw'),
    entry.files.find((f) => f.name === ROOF_FITS_FILES.fits)!,
    true
  );
};

describe('roofs command on a copy of the mini fixture', () => {
  const dirA = miniCopy();
  const dirB = miniCopy();

  it('writes one row a candidate in bid order, the same bytes twice, and the lock entry', async () => {
    expect(await roofsCommand(opts(dirA))).toBe(0);
    expect(await roofsCommand(opts(dirB))).toBe(0);
    expect(errs).toEqual([]);
    expect(readFileSync(fits(dirA))).toEqual(readFileSync(fits(dirB)));
    const rows = await parquetRows(fits(dirA), 'bid, status, reason');
    expect(rows.map((r) => r.bid)).toEqual([
      'b01',
      'b02',
      'b04',
      'b06',
      'b13',
      'broad',
      'city-0000007'
    ]);
    expect(rows.find((r) => r.bid === 'broad')).toMatchObject({
      status: 'fallback',
      reason: 'no_output'
    });
    const entry = readLock(lockOf(dirA)).sources.find((s) => s.id === 'building-roof-fits')!;
    expect(entry.upstreamVersion).toMatch(/^roof-fits\/2 .* sample=0 /);
  });

  it('fits the flat box and blobs its mesh, and prints its counts', async () => {
    const lines: string[] = [];
    const d = miniCopy();
    expect(await roofsCommand({ ...opts(d), out: (l) => lines.push(l) })).toBe(0);
    const [b01] = await parquetRows(
      fits(d),
      'status, rung, accepted_by, triangles, octet_length(indices) AS ib, octet_length(surfaces) AS sb',
      "bid = 'b01'"
    );
    expect(b01).toMatchObject({ status: 'fitted', rung: 'detailed', accepted_by: 'rmse' });
    expect(Number(b01.ib)).toBe(12 * Number(b01.triangles));
    expect(Number(b01.sb)).toBe(Number(b01.triangles));
    expect(lines).toContain('roofs.candidates 7');
    expect(lines).toContain('roofs.fitted.accepted.within_1m 0');
    expect(lines).toContain('roofs.fallback.no_output 5');
    expect(lines).toContain('roofs.canopy_dropped 21');
    expect(lines[lines.length - 1]).toBe('roofs: complete');
  });

  it('refuses --sample on the committed lock', async () => {
    expect(
      await roofsCommand({ ...opts(dirA), sample: true, lockPath: 'pipeline/sources.lock.json' })
    ).toBe(2);
  });

  it('refuses --sample on a symlink to the committed lock', () => {
    const repo = miniCopy();
    mkdirSync(join(repo, 'pipeline'));
    const committed = join(repo, 'pipeline', 'sources.lock.json');
    cpSync(lockOf(repo), committed);
    const link = join(repo, 'linked.lock.json');
    symlinkSync(committed, link);
    expect(sampleLockProblem({ sample: true, lockPath: link, repoRoot: repo })).toMatch(
      /^roofs --sample writes a sample artifact/
    );
    expect(sampleLockProblem({ sample: true, lockPath: lockOf(repo), repoRoot: repo })).toBeNull();
  });

  it('refuses without a roofer install, naming roofer-install', async () => {
    const seen: string[] = [];
    const d = miniCopy();
    const code = await roofsCommand({
      ...opts(d),
      err: (l) => seen.push(l),
      deps: {
        ...deps,
        ensureRoofer: async (_cache, o) => {
          await o!.fetchBytes!('https://example.invalid/roofer.tar.gz');
          return { bin: '/roofer', env: {} };
        }
      }
    });
    expect(code).toBe(1);
    expect(seen.join('\n')).toContain('npm run pipeline -- roofer-install');
  });

  it('reuses an earlier run with the same inputs', async () => {
    const d = miniCopy();
    const indexDir = join(d, 'index');
    const seen: string[] = [];
    expect(await roofsReusing({ ...opts(d), indexDir })).toBe(0);
    const first = readFileSync(fits(d));
    expect(await roofsReusing({ ...opts(d), indexDir, out: (l) => seen.push(l) })).toBe(0);
    expect(seen).toContainEqual(expect.stringMatching(/^roofs: reused [0-9a-f]{64}$/));
    expect(readFileSync(fits(d))).toEqual(first);
  });

  it('fails a run whose roofer failed on a tile, locks and indexes nothing, and retries that tile', async () => {
    // A cache root of its own: the other tests' roofer output must not stand in for the retry.
    const saved = process.env.SFH_CACHE_DIR;
    const root = mkdtempSync(join(tmpdir(), 'sfh-roofs-fail-'));
    dirs.push(root);
    process.env.SFH_CACHE_DIR = root;
    try {
      const d = miniCopy();
      const indexDir = join(d, 'index');
      let fail = true;
      const calls: string[] = [];
      const runRoofer: RoofsDeps['runRoofer'] = async (_bin, _args, _env, log) => {
        calls.push(`${basename(dirname(log))}/${basename(log)}`);
        return { code: fail ? 1 : 0 };
      };
      const run = (out: string[], errors: string[]) =>
        roofsReusing({
          ...opts(d),
          indexDir,
          deps: { ...deps, runRoofer },
          out: (l) => out.push(l),
          err: (l) => errors.push(l)
        });
      const [out1, err1] = [[] as string[], [] as string[]];
      expect(await run(out1, err1)).toBe(1);
      expect(calls).toHaveLength(1);
      const folder = calls[0].split('/')[0];
      const tile = folder.replace(/-[0-9a-f]{16}$/, '');
      expect(out1).not.toContain('roofs: complete');
      expect(err1.join('\n')).toContain(`roofs: roofer failed on 1 tile: ${tile}`);
      expect(err1.join('\n')).toMatch(/fits\.parquet for inspection/);
      expect(readLock(lockOf(d)).sources.some((s) => s.id === ROOF_FITS_ID)).toBe(false);

      fail = false;
      calls.length = 0;
      const [out2, err2] = [[] as string[], [] as string[]];
      expect(await run(out2, err2)).toBe(0);
      expect(out2).not.toContainEqual(expect.stringMatching(/^roofs: reused/));
      expect(out2.at(-1)).toBe('roofs: complete');
      expect(calls).toEqual([`${folder}/roofer-detailed.log`]);
      expect(err2).toEqual([]);
      expect(readLock(lockOf(d)).sources.some((s) => s.id === ROOF_FITS_ID)).toBe(true);
    } finally {
      process.env.SFH_CACHE_DIR = saved;
    }
  });
});

describe('a run over tiles that are there', () => {
  const TILES = [101, 102, 103];
  const cand = (bid: string, tx: number, over: Partial<RoofCandidate> = {}): RoofCandidate => {
    const [x0, y0] = [tx * 500 + 100, 25100];
    return {
      bid,
      tx,
      ty: 50,
      shiftDx: 0,
      shiftDy: 0,
      groundM: 13,
      eaveM: 6,
      ridgeM: 6,
      areaM2: 100,
      lng: -122.4,
      lat: 37.7,
      polygons7131: [
        [
          [
            [x0, y0],
            [x0 + 10, y0],
            [x0 + 10, y0 + 10],
            [x0, y0 + 10],
            [x0, y0]
          ]
        ]
      ],
      neighbours7131: [],
      ...over
    };
  };
  const CITY = [cand('a1', 101), cand('a2', 101), cand('b1', 102), cand('c1', 103)];

  /** A city of three tiles, 6 m high everywhere, on the mini's lock. */
  function city(): string {
    const dir = miniCopy();
    mkdirSync(join(dir, 'raw/usgs-lidar-sf'), { recursive: true });
    const lidar = readLock(join(MINI, 'lidar.lock.json')).sources[0];
    const files = TILES.map((tx) => {
      const name = `usgs-lidar-sf/${tx}_50.sfhl`;
      const bytes = encodeLidarTile({
        tx,
        ty: 50,
        sizeM: 500,
        res: 0.25,
        groundRes: 1,
        hagCm: new Int16Array(2000 * 2000).fill(600),
        groundCm: new Int16Array(500 * 500).fill(1300),
        veg: new Uint8Array(2000 * 2000)
      });
      writeFileSync(join(dir, 'raw', name), bytes);
      return { ...lidar.files[0], name };
    });
    writeLock(join(dir, 'lidar.lock.json'), { sources: [{ ...lidar, files }] });
    return dir;
  }

  interface More {
    force?: boolean;
    topM?: number;
    /** Buildings whose first fit has too many triangles, so that roofer runs once more. */
    dense?: string[];
    /** Runs after the points of a batch, with the arguments of the stream. */
    afterPoints?: (args: string[]) => void;
    /** Runs in the place of roofer. */
    onRoofer?: () => void;
    versionOf?: (name: string) => string;
    /** What the command must return: 0 unless given. */
    code?: number;
    errors?: string[];
  }

  /**
   * One run in the cache root `root`: its fits file, and the tiles each part ran for (roofer's
   * second run of a tile as `<tile> fewer`).
   */
  async function run(root: string, candidates: RoofCandidate[], more: More = {}) {
    const saved = process.env.SFH_CACHE_DIR;
    process.env.SFH_CACHE_DIR = root;
    const ran = { points: [] as string[], roofer: [] as string[], decode: [] as string[] };
    const tileOf = (folder: string) => folder.replace(/-[0-9a-f]{16}$/, '');
    try {
      const d = city();
      const code = await roofsCommand({
        ...opts(d),
        lidarLockPath: join(d, 'lidar.lock.json'),
        force: more.force,
        err: (l) => (more.errors ?? errs).push(l),
        deps: {
          ...deps,
          ...(more.versionOf ? { versionOf: more.versionOf } : {}),
          candidates: async () => ({
            candidates,
            boxes: new Map(
              candidates.map((c) => [
                c.bid,
                [{ rings7131: c.polygons7131[0], topM: more.topM ?? 6 }]
              ])
            )
          }),
          runPoints: async (args) => {
            ran.points.push(...flag(args, '--tiles').split(','));
            await runPoints(args);
            more.afterPoints?.(args);
          },
          runRoofer: async (_bin, _args, _env, log) => {
            more.onRoofer?.();
            const fewer = basename(log) === 'roofer-fewer-planes.log' ? ' fewer' : '';
            ran.roofer.push(tileOf(basename(dirname(log))) + fewer);
            return { code: 0 };
          },
          runRoofjson: async (args) => {
            const file = flag(args, '--candidates');
            ran.decode.push(basename(file, '.ndjson'));
            const lines =
              flag(args, '--lod') === '2.2'
                ? candidatesIn(file).map((c) => {
                    const b = boundsOf(c);
                    const first = basename(flag(args, '--in')).endsWith('detailed');
                    const fit =
                      first && more.dense?.includes(c.bid)
                        ? manyPlanes(2000)
                        : flatBox(b.w, b.d, 6);
                    return toRoofjsonLine(c.bid, moved(fit, b.x0, b.y0)) + '\n';
                  })
                : [];
            writeFileSync(flag(args, '--out'), lines.join(''));
          }
        }
      });
      expect(code).toBe(more.code ?? 0);
      if (code !== 0) return { ...ran, fits: Buffer.alloc(0), rows: [] };
      return {
        ...ran,
        fits: readFileSync(fits(d)),
        rows: await parquetRows(fits(d), 'bid, status, reason, rung')
      };
    } finally {
      process.env.SFH_CACHE_DIR = saved;
    }
  }
  const root = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-roofs-tiles-'));
    dirs.push(dir);
    return dir;
  };

  it('makes the tile of a changed candidate only, and gives what a run from nothing gives', async () => {
    const cache = root();
    const first = await run(cache, CITY);
    expect(first.points).toEqual(['101_50', '102_50', '103_50']);
    expect(first.roofer).toEqual(['101_50', '102_50', '103_50']);
    expect(first.rows.map((r) => r.reason ?? r.status)).toEqual(CITY.map(() => 'fitted'));
    const changed = CITY.map((c) => (c.bid === 'b1' ? { ...c, groundM: 14 } : c));
    const again = await run(cache, changed);
    expect(again.points).toEqual(['102_50']);
    expect(again.roofer).toEqual(['102_50']);
    expect([...new Set(again.decode)]).toEqual(['102_50']);
    expect(again.fits).toEqual((await run(root(), changed)).fits);
  });

  it('runs nothing when nothing changed, and decodes all again with --force', async () => {
    const cache = root();
    const first = await run(cache, CITY);
    const again = await run(cache, CITY);
    expect([again.points, again.roofer, again.decode]).toEqual([[], [], []]);
    expect(again.fits).toEqual(first.fits);
    const forced = await run(cache, CITY, { force: true });
    expect([...new Set(forced.decode)]).toEqual(['101_50', '102_50', '103_50']);
    expect(forced.roofer).toEqual([]);
    expect(forced.fits).toEqual(first.fits);
  });

  it('drops a tile whose last candidate went, and makes a tile that is new', async () => {
    const cache = root();
    await run(cache, CITY.slice(0, 3));
    const next = [CITY[0], CITY[1], CITY[3]];
    const again = await run(cache, next);
    expect(again.roofer).toEqual(['103_50']);
    expect(again.rows.map((r) => r.bid)).toEqual(['a1', 'a2', 'c1']);
    expect(again.fits).toEqual((await run(root(), next)).fits);
  });

  it('makes a tile again when one of its two candidates went', async () => {
    const cache = root();
    await run(cache, CITY);
    const next = CITY.slice(1);
    const again = await run(cache, next);
    expect(again.roofer).toEqual(['101_50']);
    expect(again.fits).toEqual((await run(root(), next)).fits);
  });

  it('judges the fits again, with no new roofer run, when only the boxes changed', async () => {
    const cache = root();
    await run(cache, CITY);
    const again = await run(cache, CITY, { topM: 7 });
    expect(again.roofer).toEqual([]);
    expect([...new Set(again.decode)]).toEqual(['101_50', '102_50', '103_50']);
    expect(again.fits).toEqual((await run(root(), CITY, { topM: 7 })).fits);
  });

  it('judges the fits again when another earcut is installed', async () => {
    const cache = root();
    const first = await run(cache, CITY, { versionOf: () => '2.2.4' });
    expect((await run(cache, CITY, { versionOf: () => '2.2.4' })).decode).toEqual([]);
    const again = await run(cache, CITY, { versionOf: () => '3.0.0' });
    expect([...new Set(again.decode)]).toEqual(['101_50', '102_50', '103_50']);
    expect(again.roofer).toEqual([]);
    expect(again.fits).toEqual(first.fits);
  });

  it('takes the points of a run that stopped before roofer', async () => {
    const cache = root();
    const onRoofer = () => {
      throw new Error('stopped');
    };
    await expect(run(cache, CITY, { onRoofer })).rejects.toThrow('stopped');
    const again = await run(cache, CITY);
    expect(again.points).toEqual([]);
    expect(again.roofer).toEqual(['101_50', '102_50', '103_50']);
    expect(again.fits).toEqual((await run(root(), CITY)).fits);
  });

  it('keeps the whole tiles of a stream that failed on another tile', async () => {
    const cache = root();
    const afterPoints = (args: string[]) => {
      const folder = flag(args, '--folders').split(',')[1];
      rmSync(join(flag(args, '--out'), folder, 'stats.ndjson'));
      throw new Error('no memory');
    };
    await expect(run(cache, CITY, { afterPoints })).rejects.toThrow('no memory');
    expect((await run(cache, CITY)).points).toEqual(['102_50']);
  });

  describe('roofer once more, on fewer planes', () => {
    // manyPlanes stands on 10 by 8 m.
    const small = (bid: string, tx: number): RoofCandidate => {
      const c = cand(bid, tx);
      const [[[x0, y0]]] = c.polygons7131[0];
      const ring: [number, number][] = [
        [x0, y0],
        [x0 + 10, y0],
        [x0 + 10, y0 + 8],
        [x0, y0 + 8],
        [x0, y0]
      ];
      return { ...c, polygons7131: [[ring]] };
    };
    const two = [small('a1', 101), small('a2', 101)];

    it('takes the kept output when the same buildings need it', async () => {
      const cache = root();
      const first = await run(cache, two, { dense: ['a1'], topM: 8 });
      expect(first.roofer).toEqual(['101_50', '101_50 fewer']);
      expect(first.rows.map((r) => r.rung)).toEqual(['fewer_planes', 'detailed']);
      const again = await run(cache, two, { dense: ['a1'], topM: 8, force: true });
      expect(again.roofer).toEqual([]);
      expect(again.fits).toEqual(first.fits);
    });

    it('refuses the kept output when other buildings need it', async () => {
      const cache = root();
      await run(cache, two, { dense: ['a1'], topM: 8 });
      const again = await run(cache, two, { dense: ['a1', 'a2'], topM: 8, force: true });
      expect(again.roofer).toEqual(['101_50 fewer']);
      const whole = await run(root(), two, { dense: ['a1', 'a2'], topM: 8 });
      expect(again.fits).toEqual(whole.fits);
    });
  });

  describe('one run at a time', () => {
    const lockFile = (cache: string) => join(cache, 'roofs-work/tiles.lock');
    const hold = (cache: string, pid: number) => {
      mkdirSync(join(cache, 'roofs-work'), { recursive: true });
      const holder = { pid, host: hostname(), startedAt: '2026-12-30T12:00:00.000Z' };
      writeFileSync(lockFile(cache), JSON.stringify(holder));
    };
    const tilesOf = (cache: string) => readdirSync(join(cache, 'roofs-work/tiles')).sort();

    it('stops at once while another run holds the tiles, and touches nothing', async () => {
      const cache = root();
      hold(cache, process.pid);
      const errors: string[] = [];
      const second = await run(cache, CITY, { code: 1, errors });
      expect(second.points).toEqual([]);
      expect(errors.join('\n')).toContain(`pid ${process.pid} on ${hostname()}`);
      expect(errors.join('\n')).toContain(lockFile(cache));
      expect(existsSync(lockFile(cache))).toBe(true);
      expect(existsSync(join(cache, 'roofs-work/tiles'))).toBe(false);
    });

    it('takes over from a run that is dead, clears its folder and lets go at the end', async () => {
      const cache = root();
      hold(cache, 2 ** 30);
      const left = join(cache, 'roofs-work/runs/dead/101_50-0000000000000000');
      mkdirSync(left, { recursive: true });
      writeFileSync(join(left, 'points.laz'), 'HALF');
      expect((await run(cache, CITY)).points).toEqual(['101_50', '102_50', '103_50']);
      expect(readdirSync(join(cache, 'roofs-work/runs'))).toEqual([]);
      expect(existsSync(lockFile(cache))).toBe(false);
    });

    it('lets go of the tiles when it fails', async () => {
      const cache = root();
      const onRoofer = () => {
        throw new Error('stopped');
      };
      await expect(run(cache, CITY, { onRoofer })).rejects.toThrow('stopped');
      expect(existsSync(lockFile(cache))).toBe(false);
      expect(readdirSync(join(cache, 'roofs-work/runs'))).toEqual([]);
    });

    it('writes points to a folder of its own and keeps a finished tile that is there', async () => {
      const cache = root();
      const tiles = join(cache, 'roofs-work/tiles');
      const afterPoints = (args: string[]) => {
        const out = flag(args, '--out');
        expect(dirname(out)).toBe(join(cache, 'roofs-work/runs'));
        expect(tilesOf(cache)).toEqual([]);
        // Another writer has finished the first tile and left a second one half done.
        const [one, two] = flag(args, '--folders').split(',');
        cpSync(join(out, one), join(tiles, one), { recursive: true });
        writeFileSync(join(tiles, one, 'points.laz'), 'THEIRS');
        mkdirSync(join(tiles, two));
        writeFileSync(join(tiles, two, 'points.laz'), 'HALF');
      };
      await run(cache, CITY, { afterPoints });
      const [one, two] = tilesOf(cache);
      expect(readFileSync(join(tiles, one, 'points.laz'), 'utf8')).toBe('THEIRS');
      expect(existsSync(join(tiles, two, 'points.laz'))).toBe(false);
      expect(existsSync(join(tiles, two, 'stats.ndjson'))).toBe(true);
    });
  });

  it('marks the folder of every tile it uses, so that the others can be told by their age', async () => {
    const cache = root();
    await run(cache, CITY);
    const tiles = join(cache, 'roofs-work/tiles');
    const names = readdirSync(tiles).sort();
    const long = new Date('2026-01-01T00:00:00Z');
    for (const n of names) utimesSync(join(tiles, n), long, long);
    await run(cache, CITY.slice(0, 3));
    expect(names.map((n) => statSync(join(tiles, n)).mtimeMs > long.getTime())).toEqual([
      true,
      true,
      false
    ]);
  });
});

describe('the fewer-planes footprints', () => {
  const candidate = (bid: string, groundM: number): RoofCandidate => ({
    bid,
    tx: 102,
    ty: 47,
    shiftDx: 0.5,
    shiftDy: -0.25,
    groundM,
    eaveM: null,
    ridgeM: null,
    areaM2: 100,
    lng: 0,
    lat: 0,
    polygons7131: [
      [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 0]
        ]
      ]
    ],
    neighbours7131: []
  });

  it('write every ground_m as a real literal, whole metres too', () => {
    // GDAL types a GeoJSON field Integer when every value is written whole, and roofer then
    // finds no h_ground: a lone footprint on a whole-metre ground failed its roofer run.
    const text = footprintsGeojson([candidate('whole', 13), candidate('part', 13.25)]);
    expect(text).toContain('"bid":"whole","ground_m":13.0}');
    expect(text).toContain('"bid":"part","ground_m":13.25}');
    const parsed = JSON.parse(text);
    expect(parsed.features.map((f: { properties: object }) => f.properties)).toEqual([
      { bid: 'whole', ground_m: 13 },
      { bid: 'part', ground_m: 13.25 }
    ]);
    expect(parsed.features[0].geometry).toEqual({
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [0.5, -0.25],
            [10.5, -0.25],
            [10.5, 9.75],
            [0.5, -0.25]
          ]
        ]
      ]
    });
  });
});

describe('the decoded photo planes', () => {
  const tileFile = (dir: string, fill: number): string => {
    const n = 4;
    const file = join(dir, `${fill}.sfir`);
    writeFileSync(
      file,
      encodeImageryTile({
        tx: 101,
        ty: 50,
        sizeM: 2,
        resM: 0.5,
        nir: new Uint8Array(n * n).fill(fill),
        red: new Uint8Array(n * n).fill(1),
        covered: new Uint8Array(n * n).fill(1)
      })
    );
    return file;
  };
  const entryOf = (sha: string): LockEntry =>
    ({
      id: 'sf-irg-2023',
      files: [{ name: 'sf-irg-2023/101_50.sfir', sha256: sha, bytes: 1, url: 'x' }]
    }) as unknown as LockEntry;

  it('are keyed on the photo entry: a changed entry decodes its own planes', () => {
    const work = mkdtempSync(join(tmpdir(), 'sfh-roofs-planes-'));
    dirs.push(work);
    const a = imageryPlanes(work, entryOf('a'.repeat(64)));
    a.ensure('101_50', tileFile(work, 200));
    expect(readFileSync(join(a.dir, '101_50', 'nir.u8'))[0]).toBe(200);
    // The same entry keeps its planes (a different file is not read again).
    imageryPlanes(work, entryOf('a'.repeat(64))).ensure('101_50', tileFile(work, 9));
    expect(readFileSync(join(a.dir, '101_50', 'nir.u8'))[0]).toBe(200);
    const b = imageryPlanes(work, entryOf('b'.repeat(64)));
    expect(b.dir).not.toBe(a.dir);
    expect(existsSync(join(b.dir, '101_50'))).toBe(false);
    b.ensure('101_50', tileFile(work, 30));
    expect(readFileSync(join(b.dir, '101_50', 'nir.u8'))[0]).toBe(30);
  });
});
