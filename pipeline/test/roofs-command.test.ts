import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDuck } from '../lib/duck';
import { rawPath, readLock } from '../lib/lock';
import { ROOF_FITS_FILES, ROOF_FITS_ID } from '../lib/roofs/artifact';
import type { RoofCandidate } from '../lib/roofs/candidates';
import { roofsCommand, type RoofsCommandOpts, type RoofsDeps } from '../steps/roofs';
import { roofsReusing } from '../steps/roofs-reuse';
import { flatBox, gable, moved, toRoofjsonLine } from './fit-faces';
import { MINI } from './helpers';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of the mini fixture's lock and raw files. */
function miniCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-roofs-cmd-'));
  dirs.push(dir);
  cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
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

async function parquetRows(
  file: string,
  columns: string,
  where = 'true'
): Promise<Record<string, unknown>[]> {
  const db = await openDuck();
  try {
    return await db.all(
      `SELECT ${columns} FROM read_parquet('${file}') WHERE ${where} ORDER BY bid`
    );
  } finally {
    db.close();
  }
}

describe('roofs command on a copy of the mini fixture', () => {
  const dirA = miniCopy();
  const dirB = miniCopy();

  it('writes one row a candidate in bid order, the same bytes twice, and the lock entry', async () => {
    expect(await roofsCommand(opts(dirA))).toBe(0);
    expect(await roofsCommand(opts(dirB))).toBe(0);
    expect(errs).toEqual([]);
    expect(readFileSync(fits(dirA))).toEqual(readFileSync(fits(dirB)));
    const rows = await parquetRows(fits(dirA), 'bid, status, reason');
    expect(rows.map((r) => r.bid)).toEqual(['b01', 'b02', 'b04', 'b06', 'b13', 'broad']);
    expect(rows.find((r) => r.bid === 'broad')).toMatchObject({
      status: 'fallback',
      reason: 'no_output'
    });
    const entry = readLock(lockOf(dirA)).sources.find((s) => s.id === 'building-roof-fits')!;
    expect(entry.upstreamVersion).toMatch(/^roof-fits\/1 .* sample=0 /);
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
    expect(lines).toContain('roofs.candidates 6');
    expect(lines).toContain('roofs.fitted.accepted.within_1m 0');
    expect(lines).toContain('roofs.fallback.no_output 4');
    expect(lines).toContain('roofs.canopy_dropped 18');
    expect(lines[lines.length - 1]).toBe('roofs: complete');
  });

  it('refuses --sample on the committed lock', async () => {
    expect(
      await roofsCommand({ ...opts(dirA), sample: true, lockPath: 'pipeline/sources.lock.json' })
    ).toBe(2);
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
});
