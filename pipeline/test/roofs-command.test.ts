import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { rawPath, readLock, writeLock } from '../lib/lock';
import { ROOF_FITS_FILES, ROOF_FITS_ID } from '../lib/roofs/artifact';
import type { RoofCandidate } from '../lib/roofs/candidates';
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
import { flatBox, gable, moved, toRoofjsonLine } from './fit-faces';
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
  const cands = candidatesIn(flag(args, '--candidates'));
  for (const t of tiles) {
    mkdirSync(join(out, t), { recursive: true });
    const rows = cands
      .filter((c) => `${c.tx}_${c.ty}` === t)
      .map((c) => ({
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
    writeFileSync(join(out, t, 'stats.ndjson'), rows.map((r) => JSON.stringify(r) + '\n').join(''));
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
      const tile = calls[0].split('/')[0];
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
      expect(calls).toEqual([`${tile}/roofer-detailed.log`]);
      expect(err2).toEqual([]);
      expect(readLock(lockOf(d)).sources.some((s) => s.id === ROOF_FITS_ID)).toBe(true);
    } finally {
      process.env.SFH_CACHE_DIR = saved;
    }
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
