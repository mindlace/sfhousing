import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDuck, type Duck } from '../lib/duck';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { rawPath, readLock, writeLock, type LockEntry } from '../lib/lock';
import { ROOF_FITS_ID, roofFitsInputsOf, roofFitsUpstreamVersion } from '../lib/roofs/artifact';
import { assemblePiecesCounting } from '../lib/solids/assemble';
import { SOLIDS_FILES, SOLIDS_ID, solidsUpstreamVersion } from '../lib/solids/artifact';
import { runSql } from '../lib/sql';
import { solidsCodeHash } from '../lib/version';
import { loadRenderBoxes } from '../steps/render-boxes';
import { holedRepairLines, solidsCommand, type SolidsCommandOpts } from '../steps/solids';
import { solidsReusing } from '../steps/solids-reuse';
import { MINI, openMiniDuck } from './helpers';

const dirs: string[] = [];

interface Copy {
  dir: string;
  lockPath: string;
  rawDir: string;
  byName: true;
  repoRoot: string;
}

/** A copy of the mini fixture's lock and raw files, without any building-solids entry. */
function miniCopy(): Copy {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-solids-cmd-'));
  dirs.push(dir);
  cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  const lockPath = join(dir, 'sources.lock.json');
  const lock = readLock(lockPath);
  writeLock(lockPath, { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) });
  return { dir, lockPath, rawDir: join(dir, 'raw'), byName: true, repoRoot: process.cwd() };
}

function withoutBoxes(c: Copy): Copy {
  const d = miniCopy();
  const lock = readLock(d.lockPath);
  writeLock(d.lockPath, { sources: lock.sources.filter((s) => s.id !== 'building-boxes') });
  return { ...d, repoRoot: c.repoRoot };
}

const solidsEntry = (c: Copy): LockEntry =>
  readLock(c.lockPath).sources.find((s) => s.id === SOLIDS_ID)!;

const fileOf = (c: Copy, e: LockEntry, name: string): string =>
  rawPath(
    c.rawDir,
    e.files.find((f) => f.name === name)!,
    true
  );

let db: Duck;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

interface PieceRow {
  parcel_id: string | null;
  bid: string;
  ordinal: number;
  method: string;
  fallback: string | null;
  open_edges: number;
}

const keyOf = (bid: string, parcel: string | null) => `${bid}|${parcel ?? ''}`;

async function pieceKeys(c: Copy, e: LockEntry): Promise<string[]> {
  const rows = await db.all<{ bid: string; parcel_id: string | null }>(
    `SELECT bid, parcel_id FROM read_parquet(${q(fileOf(c, e, SOLIDS_FILES.pieces))})`
  );
  return rows.map((r) => keyOf(r.bid, r.parcel_id)).sort();
}

/** The (bid, parcel id) pairs of render_pieces, as build's 76_render_boxes.sql makes them. */
async function renderPieceKeys(): Promise<string[]> {
  const mini = await openMiniDuck();
  try {
    await runSql(mini, '50_clip.sql');
    await loadRenderBoxes(
      mini,
      boxesFilesOf(readLock(join(MINI, 'sources.lock.json')), join(MINI, 'raw'), true)!
    );
    const rows = await mini.all<{ bid: string; parcel_id: string | null }>(
      'SELECT DISTINCT bid, parcel_id FROM render_pieces'
    );
    return rows.map((r) => keyOf(r.bid, r.parcel_id)).sort();
  } finally {
    mini.close();
  }
}

async function piecesOf(c: Copy): Promise<Map<string, PieceRow>> {
  const rows = await db.all<PieceRow>(
    `SELECT parcel_id, bid, ordinal, method, fallback, open_edges
     FROM read_parquet(${q(fileOf(c, solidsEntry(c), SOLIDS_FILES.pieces))})`
  );
  return new Map(rows.map((r) => [keyOf(r.bid, r.parcel_id), r]));
}

const shas = (c: Copy): string[] => solidsEntry(c).files.map((f) => f.sha256);

describe('solids command on a copy of the mini fixture', () => {
  let c: Copy;
  const lines: string[] = [];
  const errs: string[] = [];
  const out = (l: string) => lines.push(l);
  const err = (l: string) => errs.push(l);
  let code: number;

  beforeAll(async () => {
    db = await openDuck();
    c = miniCopy();
    code = await solidsCommand({ ...c, fixture: true, out, err });
  });
  afterAll(() => {
    db?.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('locks building-solids with three files and a piece for every render piece key', async () => {
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    const e = solidsEntry(c);
    expect(e.files.map((f) => f.name)).toEqual(Object.values(SOLIDS_FILES));
    expect(await pieceKeys(c, e)).toEqual(await renderPieceKeys());
    const inputs = JSON.parse(readFileSync(fileOf(c, e, SOLIDS_FILES.inputs), 'utf8'));
    expect(e.upstreamVersion).toBe(solidsUpstreamVersion(inputs));
    expect(e.retrievedAt).toBe('2026-10-10T00:00:00.000Z');
  });

  it('writes the columns of the plan, buildings by bid and pieces by lot', async () => {
    const e = solidsEntry(c);
    const cols = async (name: string) =>
      (
        await db.all<{ column_name: string }>(
          `DESCRIBE SELECT * FROM read_parquet(${q(fileOf(c, e, name))})`
        )
      ).map((r) => r.column_name);
    expect(await cols(SOLIDS_FILES.buildings)).toEqual([
      'bid',
      'method',
      'fit_reason',
      'pieces',
      'pieces_fallback',
      'triangles',
      'piece_triangles',
      'prism_triangles',
      'vertices',
      'indices'
    ]);
    expect(await cols(SOLIDS_FILES.pieces)).toEqual([
      'parcel_id',
      'bid',
      'ordinal',
      'method',
      'fallback',
      'fit_fallback',
      'hs',
      'ground_m',
      'ground_min_m',
      'boxes',
      'centre_x',
      'centre_y',
      'tile_x',
      'tile_y',
      'open_edges',
      'outside_vertices',
      'triangles',
      'prism_triangles',
      'prism_triangles_no_ground',
      'stage1_triangles',
      'vertices',
      'indices'
    ]);
    const bids = await db.all<{ bid: string }>(
      `SELECT bid FROM read_parquet(${q(fileOf(c, e, SOLIDS_FILES.buildings))})`
    );
    expect(bids.map((r) => r.bid)).toEqual(bids.map((r) => r.bid).sort());
    const [{ unordered }] = await db.all<{ unordered: number }>(
      `SELECT count(*)::INTEGER AS unordered FROM (
         SELECT parcel_id, bid, ordinal, row_number() OVER () AS pos,
                row_number() OVER (ORDER BY parcel_id NULLS LAST, bid, ordinal) AS want
         FROM read_parquet(${q(fileOf(c, e, SOLIDS_FILES.pieces))})
       ) WHERE pos <> want`
    );
    expect(unordered).toBe(0);
  });

  it('draws b14 as parts, bpier on no lot and b06 closed round its courtyard', async () => {
    const p = await piecesOf(c);
    expect(p.get('b14|3512014')!.method).toBe('parts');
    expect(p.get('bpier|')!).toMatchObject({ parcel_id: null, ordinal: 0 });
    expect(p.get('b06|3512006')!.open_edges).toBe(0);
  });

  it('meshes every mini piece with no fallback: the lot check reads lots on the grid', async () => {
    const p = await piecesOf(c);
    expect([...p.values()].filter((r) => r.fallback !== null)).toEqual([]);
    expect(lines).toContainEqual('solids.pieces.fallback.outside 0');
  });

  it('prints its counts', () => {
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.pieces \d+$/));
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.buildings \d+$/));
    expect(lines).toContainEqual('solids.pieces.lot_missing 0');
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.rings\.cleaned \d+$/));
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.rings\.repaired \d+$/));
    for (const key of [
      'solids.rings.crossed_kept',
      'solids.rings.repaired_holed',
      'solids.rings.simplified',
      'solids.rings.simplify_kept',
      'solids.corners.before',
      'solids.corners.after',
      'solids.pieces.simplify_rung.full',
      'solids.pieces.simplify_rung.one',
      'solids.pieces.simplify_rung.none',
      'solids.pieces.fallback_simplified'
    ])
      expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^${key} \\d+$`)));
    const count = (key: string): number =>
      Number(lines.find((l) => l.startsWith(`${key} `))!.split(' ')[1]);
    expect(count('solids.corners.after')).toBeLessThanOrEqual(count('solids.corners.before'));
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.pieces\.dropped \d+$/));
    expect(lines).toContainEqual('solids.pieces.fallback.collapsed 0');
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.pieces\.fallback\.open \d+$/));
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.triangles\.max_piece \d+$/));
    expect(lines.some((l) => l.startsWith('solids.triangles.prisms '))).toBe(true);
  });

  it('meshes every building from its boxes without a building-roof-fits entry', () => {
    expect(lines).toContainEqual('no building-roof-fits: every building is meshed from its boxes');
    expect(solidsEntry(c).upstreamVersion).toContain('building-roof-fits=-');
    expect(lines).toContainEqual('solids.pieces.fitted 0');
    expect(lines).toContainEqual('solids.buildings.fitted 0');
  });

  it('refuses a sample building-roof-fits entry in the committed lock', async () => {
    const d = miniCopy();
    // a repository whose committed lock is the copy
    mkdirSync(join(d.dir, 'pipeline'));
    const lockPath = join(d.dir, 'pipeline', 'sources.lock.json');
    const lock = readLock(d.lockPath);
    const fits: LockEntry = {
      id: ROOF_FITS_ID,
      files: [],
      retrievedAt: '2026-12-20T00:00:00.000Z',
      upstreamVersion: roofFitsUpstreamVersion(
        roofFitsInputsOf(lock, null, { code: '', roofer: '', sample: true })
      ),
      rowCount: 0,
      license: 'ODbL-1.0',
      label: 'sample fits',
      homepage: 'https://example.org'
    };
    writeLock(lockPath, { sources: [...lock.sources, fits] });
    const seen: string[] = [];
    const opts = { ...d, lockPath, repoRoot: d.dir, fixture: true, out };
    expect(await solidsCommand({ ...opts, err: (l) => seen.push(l) })).toBe(1);
    expect(seen).toEqual(['building-roof-fits is a sample run: run npm run pipeline -- roofs']);
  });

  it('writes the same bytes twice', async () => {
    const first = shas(c);
    expect(await solidsCommand({ ...c, fixture: true, out: () => {}, err })).toBe(0);
    expect(shas(c)).toEqual(first);
  });

  it('refuses without building-boxes', async () => {
    const seen: string[] = [];
    expect(
      await solidsCommand({ ...withoutBoxes(c), fixture: true, out, err: (l) => seen.push(l) })
    ).toBe(1);
    expect(seen.join('\n')).toContain('run npm run pipeline -- boxes');
  });

  it('refuses a stale building-boxes entry', async () => {
    const d = miniCopy();
    const lock = readLock(d.lockPath);
    const boxes = lock.sources.find((s) => s.id === 'building-boxes')!;
    boxes.upstreamVersion = boxes.upstreamVersion.replace(
      /overture-buildings=[0-9a-f]{12}/,
      'overture-buildings=000000000000'
    );
    writeLock(d.lockPath, lock);
    const seen: string[] = [];
    expect(await solidsCommand({ ...d, fixture: true, out, err: (l) => seen.push(l) })).toBe(1);
    expect(seen.join('\n')).toContain('npm run pipeline -- boxes');
    expect(readLock(d.lockPath).sources.some((s) => s.id === SOLIDS_ID)).toBe(false);
  });

  it('exits 1 naming the count when a piece names a lot the parcel read lacks', async () => {
    const d = miniCopy();
    const seen: string[] = [];
    const opts: SolidsCommandOpts = {
      ...d,
      fixture: true,
      out: () => {},
      err: (l) => seen.push(l),
      assemble: (rows, _lots, mesher) => assemblePiecesCounting(rows, new Map(), mesher)
    };
    expect(await solidsCommand(opts)).toBe(1);
    expect(seen.join('\n')).toMatch(/[1-9]\d* pieces name a lot the parcel read lacks/);
    expect(readLock(d.lockPath).sources.some((s) => s.id === SOLIDS_ID)).toBe(false);
  });

  it('reuses an earlier run with the same inputs', async () => {
    const d = miniCopy();
    const indexDir = join(d.dir, 'index');
    const seen: string[] = [];
    expect(await solidsReusing({ ...d, indexDir, fixture: true, out: () => {}, err })).toBe(0);
    const first = shas(d);
    expect(
      await solidsReusing({ ...d, indexDir, fixture: true, out: (l) => seen.push(l), err })
    ).toBe(0);
    expect(seen).toContainEqual(expect.stringMatching(/^solids: reused [0-9a-f]{64}$/));
    expect(shas(d)).toEqual(first);
  });
});

describe('the committed mini building-solids artifact', () => {
  it('is current: derived by the solids code of this tree', async () => {
    const inputs = JSON.parse(readFileSync(join(MINI, 'raw', SOLIDS_FILES.inputs), 'utf8')) as {
      code: string;
    };
    expect(inputs.code, 'commit the code, then run npm run pipeline -- solids --fixture').toBe(
      await solidsCodeHash(resolve(import.meta.dirname, '../..'))
    );
  });
});

describe('holedRepairLines', () => {
  it('names up to 20 repaired polygons that gained a hole, largest hole first', () => {
    const repairs = Array.from({ length: 25 }, (_, i) => ({
      bid: `b${String(i).padStart(2, '0')}`,
      parcelId: i === 3 ? null : `L${i}`,
      holeArea: (i * 7) % 25
    }));
    const lines = holedRepairLines(repairs);
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe('repaired with a hole: b07 lot L7 hole 24 step²');
    expect(lines).toContainEqual('repaired with a hole: b03 lot none hole 21 step²');
    expect(lines.every((l) => !l.includes(' hole 0 '))).toBe(true);
  });
});
