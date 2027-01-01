import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDuck, type Duck } from '../lib/duck';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { boxesKey, reusableEntry, SOLIDS_INDEXED, writeArtifactIndex } from '../lib/boxes-index';
import {
  canonicalJson,
  rawPath,
  readLock,
  sha256File,
  writeLock,
  type LockEntry
} from '../lib/lock';
import { BOXES_ID } from '../lib/lidar/artifact';
import { frontFromBlobs } from '../lib/front-kit/blob';
import { wholeOf } from '../lib/front-kit/join';
import { FRONTS_FILES, FRONTS_ID } from '../lib/fronts/artifact';
import { OUTLINES_FILES, OUTLINES_ID } from '../lib/outlines/artifact';
import { solidEdgeUse } from '../../src/lib/solids/piece';
import { storeDerivedFile } from '../lib/raw';
import { ROOF_FITS_ID, roofFitsInputsOf, roofFitsUpstreamVersion } from '../lib/roofs/artifact';
import { FIT_PIECE_FALLBACKS, assemblePiecesCounting } from '../lib/solids/assemble';
import {
  SOLIDS_FILES,
  SOLIDS_ID,
  solidsInputsOf,
  solidsUpstreamVersion
} from '../lib/solids/artifact';
import { fitsOf } from '../lib/solids/read';
import { runSql } from '../lib/sql';
import { solidFromBlobs } from '../lib/solids/blob';
import { createCutter } from '../lib/solids/cut';
import { BRIDGE_BUILDINGS, type BridgeBuilding } from '../lib/towers/bridges';
import { comparisonHashes, staleComparison, todayHash } from '../lib/towers/comparison';
import { isReviewed } from '../lib/towers/review';
import { reviewHashes } from '../lib/towers/review-hashes';
import {
  formatShapeFile,
  readShapeFiles,
  shapeFileName,
  TOWERS_DIR,
  type ShapeFile,
  type ShapeReview,
  type ShapeSolid,
  type Verdict
} from '../lib/towers/shape';
import { replacedBy, siteOf, todayPieces } from '../lib/towers/site';
import { shapesHash } from '../lib/towers/shapes-hash';
import { solidsCodeHash } from '../lib/version';
import { boxesCommand } from '../steps/boxes';
import { loadRenderBoxes } from '../steps/render-boxes';
import {
  holedRepairLines,
  loadSolidsDb,
  roofFitsProblem,
  solidsCommand,
  type SolidsCommandOpts,
  type SolidsWorkCode
} from '../steps/solids';
import { solidsReusing } from '../steps/solids-reuse';
import { STRUCTURES } from '../structures';
import { drums } from './tower-meshes';
import { MINI, openMiniDuck } from './helpers';

const dirs: string[] = [];

interface Copy {
  dir: string;
  lockPath: string;
  rawDir: string;
  byName: true;
  repoRoot: string;
  /** For a copy whose repository root holds no code. */
  code?: SolidsWorkCode;
}
const NO_CODE: SolidsWorkCode = { today: 'none', models: 'none' };

/**
 * A copy of the mini fixture's lock and raw files, without any building-solids entry, and
 * without its building-roof-fits entry unless `fits` (the stage 1 copy the tests here start from).
 */
function miniCopy(fits = false): Copy {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-solids-cmd-'));
  dirs.push(dir);
  cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  const lockPath = join(dir, 'sources.lock.json');
  const lock = readLock(lockPath);
  const dropped = fits ? [SOLIDS_ID] : [SOLIDS_ID, ROOF_FITS_ID];
  writeLock(lockPath, { sources: lock.sources.filter((s) => !dropped.includes(s.id)) });
  return { dir, lockPath, rawDir: join(dir, 'raw'), byName: true, repoRoot: process.cwd() };
}

/**
 * A copy whose lock sits where a repository's committed lock does (`<dir>/pipeline/
 * sources.lock.json`, the copy's dir its repository root), with a building-roof-fits entry on
 * the lock's own boxes and buildings, a sample run or not; its files are none.
 */
function committedCopy(sample: boolean): Copy {
  const d = miniCopy();
  mkdirSync(join(d.dir, 'pipeline'));
  const lockPath = join(d.dir, 'pipeline', 'sources.lock.json');
  const lock = readLock(d.lockPath);
  const fits: LockEntry = {
    id: ROOF_FITS_ID,
    files: [],
    retrievedAt: '2026-12-20T00:00:00.000Z',
    upstreamVersion: roofFitsUpstreamVersion(
      roofFitsInputsOf(lock, null, { code: '', roofer: '', sample })
    ),
    rowCount: 0,
    license: 'ODbL-1.0',
    label: 'test fits',
    homepage: 'https://example.org'
  };
  writeLock(lockPath, { sources: [...lock.sources, fits] });
  return { ...d, lockPath, repoRoot: d.dir, code: NO_CODE };
}

function withoutBoxes(c: Copy): Copy {
  const d = miniCopy();
  const lock = readLock(d.lockPath);
  writeLock(d.lockPath, { sources: lock.sources.filter((s) => s.id !== 'building-boxes') });
  return { ...d, repoRoot: c.repoRoot };
}

function withoutEntry(c: Copy, id: string): void {
  writeLock(c.lockPath, { sources: readLock(c.lockPath).sources.filter((s) => s.id !== id) });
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

  it('locks building-solids with four files and a piece for every render piece key', async () => {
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
      'model_reason',
      'model_past_m',
      'model_overlaps',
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
      'replaced',
      'vertices',
      'indices',
      'mesh'
    ]);
    expect(await cols(SOLIDS_FILES.fronts)).toEqual([
      'parcel_id',
      'bid',
      'ordinal',
      'type',
      'source',
      'fallback',
      'why',
      'added_triangles',
      'level_m',
      'body',
      'body_vertices',
      'body_indices',
      'front_vertices',
      'front_indices',
      'front_faces',
      'door_lng',
      'door_lat',
      'door_zero_m',
      'garage_lng',
      'garage_lat',
      'garage_zero_m'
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

  it('names each piece by its mesh: the sha256 of its vertices, then its indices', async () => {
    const rows = await db.all<{ vertices: Uint8Array; indices: Uint8Array; mesh: string }>(
      `SELECT vertices, indices, mesh
       FROM read_parquet(${q(fileOf(c, solidsEntry(c), SOLIDS_FILES.pieces))})`
    );
    expect(rows.length).toBeGreaterThan(10);
    for (const { vertices, indices, mesh } of rows)
      expect(mesh).toBe(createHash('sha256').update(vertices).update(indices).digest('hex'));
  });

  it('draws b14 from its shape, bpier on no lot and b06 closed round its courtyard', async () => {
    const p = await piecesOf(c);
    expect(p.get('b14|3512014')!.method).toBe('modelled');
    expect(p.get('bpier|')!).toMatchObject({ parcel_id: null, ordinal: 0 });
    expect(p.get('b06|3512006')!.open_edges).toBe(0);
  });

  it('draws b14 as its parts without a shape file', async () => {
    const d = miniCopy();
    const shapesDir = join(d.dir, 'no-towers');
    expect(await solidsCommand({ ...d, fixture: true, shapesDir, out: () => {}, err })).toBe(0);
    expect((await piecesOf(d)).get('b14|3512014')!.method).toBe('parts');
  });

  it("the committed artifact is what the mini's roof fits and shape file give", async () => {
    const d = miniCopy(true);
    expect(await solidsCommand({ ...d, fixture: true, out: () => {}, err })).toBe(0);
    const committed = {
      ...d,
      lockPath: join(MINI, 'sources.lock.json'),
      rawDir: join(MINI, 'raw')
    };
    for (const name of [SOLIDS_FILES.pieces, SOLIDS_FILES.buildings])
      expect(readFileSync(fileOf(d, solidsEntry(d), name)), name).toEqual(
        readFileSync(fileOf(committed, solidsEntry(committed), name))
      );
  });

  it("keeps the mini's tower and the City's in folders of their own", () => {
    expect([...readShapeFiles(join(MINI, 'towers')).keys()]).toEqual(['b14']);
    expect([...readShapeFiles(TOWERS_DIR).keys()]).not.toContain('b14');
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
    const d = committedCopy(true);
    const seen: string[] = [];
    expect(await solidsCommand({ ...d, fixture: true, out, err: (l) => seen.push(l) })).toBe(1);
    expect(seen).toEqual(['building-roof-fits is a sample run: run npm run pipeline -- roofs']);
  });

  it('refuses a sample building-roof-fits entry through a symlink to the committed lock', () => {
    const d = committedCopy(true);
    const link = join(d.dir, 'linked.lock.json');
    symlinkSync(d.lockPath, link);
    const opts = { ...d, lockPath: link, fixture: true };
    expect(roofFitsProblem(readLock(link), opts)).toBe(
      'building-roof-fits is a sample run: run npm run pipeline -- roofs'
    );
    const copy = join(d.dir, 'copy.lock.json');
    cpSync(d.lockPath, copy);
    expect(roofFitsProblem(readLock(copy), { ...opts, lockPath: copy })).toBeNull();
  });

  it('refuses a sample building-roof-fits entry in the committed lock on a reuse hit', async () => {
    const d = committedCopy(true);
    // a repository the code hash can read: one empty commit
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: d.dir,
        stdio: 'ignore'
      });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'empty');
    // an index hit for exactly this lock: its inputs file in raw and its record
    const inputs = solidsInputsOf(
      readLock(d.lockPath),
      readLock(join(MINI, 'lidar.lock.json')),
      await solidsCodeHash(d.dir),
      shapesHash(readShapeFiles(join(MINI, 'towers')))
    );
    const text = canonicalJson(inputs) + '\n';
    const key = boxesKey(inputs);
    mkdirSync(join(d.rawDir, 'building-solids'), { recursive: true });
    writeFileSync(join(d.rawDir, SOLIDS_FILES.inputs), text);
    const reused: LockEntry = {
      id: SOLIDS_ID,
      files: [
        {
          url: `derived:${SOLIDS_FILES.inputs}`,
          sha256: key,
          bytes: Buffer.byteLength(text),
          archiveKey: `sources/${key}.json`,
          name: SOLIDS_FILES.inputs
        }
      ],
      retrievedAt: '2026-12-20T00:00:00.000Z',
      upstreamVersion: solidsUpstreamVersion(inputs),
      rowCount: 0,
      license: 'ODbL-1.0',
      label: 'seeded',
      homepage: 'https://example.org'
    };
    const indexDir = join(d.dir, 'index');
    writeArtifactIndex(indexDir, key, reused);
    expect(
      await reusableEntry(indexDir, key, d.rawDir, true, SOLIDS_INDEXED),
      'the seeded record is a hit'
    ).not.toBeNull();
    const seen: string[] = [];
    const opts = { ...d, indexDir, fixture: true, out: () => {}, err: (l: string) => seen.push(l) };
    expect(await solidsReusing(opts)).toBe(1);
    expect(seen).toEqual(['building-roof-fits is a sample run: run npm run pipeline -- roofs']);
    expect(readLock(d.lockPath).sources.some((s) => s.id === SOLIDS_ID)).toBe(false);
  });

  it('refuses a building-roof-fits entry fitted on other building boxes', async () => {
    const d = committedCopy(false);
    const lock = readLock(d.lockPath);
    const fits = lock.sources.find((s) => s.id === ROOF_FITS_ID)!;
    fits.upstreamVersion = fits.upstreamVersion.replace(
      /building-boxes=[0-9a-f]{12}/,
      'building-boxes=000000000000'
    );
    writeLock(d.lockPath, lock);
    const seen: string[] = [];
    expect(await solidsCommand({ ...d, fixture: true, out, err: (l) => seen.push(l) })).toBe(1);
    expect(seen).toEqual([
      expect.stringMatching(
        new RegExp(
          '^building-roof-fits were derived from building-boxes 000000000000, ' +
            'the lock has [0-9a-f]{12}: run npm run pipeline -- roofs$'
        )
      )
    ]);
    expect(readLock(d.lockPath).sources.some((s) => s.id === SOLIDS_ID)).toBe(false);
  });

  it('names the building of a fitted fits.parquet row with a missing blob', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-solids-fits-'));
    dirs.push(dir);
    const parquet = join(dir, 'fits.parquet');
    await db.run(
      `COPY (SELECT 'b1' AS bid, 'fitted' AS status, NULL::VARCHAR AS reason,
                    from_hex('00') AS lng_lat, NULL::BLOB AS z_m, from_hex('00') AS indices,
                    from_hex('00') AS surfaces)
       TO ${q(parquet)} (FORMAT parquet)`
    );
    await expect(fitsOf(db, parquet, 'a', 'c')).rejects.toThrow(
      'fits.parquet row b1 is fitted with a missing blob'
    );
  });

  it('writes the same bytes twice', async () => {
    const first = shas(c);
    expect(await solidsCommand({ ...c, fixture: true, out: () => {}, err })).toBe(0);
    expect(shas(c)).toEqual(first);
  });

  const FIRST = new Date('2026-12-01T00:00:00.000Z');
  const LATER = new Date('2026-12-20T00:00:00.000Z');
  /** As if the entry were made by other code: its record of it, and its inputs.json, are others. */
  function recode(d: Copy): void {
    const lock = readLock(d.lockPath);
    const e = lock.sources.find((s) => s.id === SOLIDS_ID)!;
    e.upstreamVersion = e.upstreamVersion.replace(/code=\w+/, 'code=000000000000');
    e.files.find((f) => f.name === SOLIDS_FILES.inputs)!.sha256 = 'e'.repeat(64);
    writeLock(d.lockPath, lock);
  }

  it('keeps its day when other code gives the same products, and takes the new one else', async () => {
    const d = miniCopy();
    const run = (now: Date, shapesDir?: string) =>
      solidsCommand({ ...d, fixture: true, now, shapesDir, out: () => {}, err });
    expect(await run(FIRST)).toBe(0);
    const first = solidsEntry(d);
    expect(first.retrievedAt).toBe(FIRST.toISOString());
    recode(d);
    expect(await run(LATER)).toBe(0);
    // the record of the code is of the new run; only the day is the old one's
    expect(solidsEntry(d)).toEqual(first);
    // b14 as its parts: other pieces
    expect(await run(LATER, join(d.dir, 'no-towers'))).toBe(0);
    expect(shas(d)).not.toEqual(first.files.map((f) => f.sha256));
    expect(solidsEntry(d).retrievedAt).toBe(LATER.toISOString());
  });

  it("keeps the lock's day when it reuses a run of another day with the same products", async () => {
    const d = miniCopy();
    const seen: string[] = [];
    const indexDir = join(d.dir, 'index');
    const opts = { ...d, indexDir, fixture: true, out: (l: string) => seen.push(l), err };
    expect(await solidsReusing({ ...opts, now: LATER })).toBe(0);
    const lock = readLock(d.lockPath);
    lock.sources.find((s) => s.id === SOLIDS_ID)!.retrievedAt = FIRST.toISOString();
    writeLock(d.lockPath, lock);
    recode(d);
    seen.length = 0;
    expect(await solidsReusing(opts)).toBe(0);
    expect(seen).toEqual([expect.stringMatching(/^solids: reused /)]);
    expect(solidsEntry(d).upstreamVersion).not.toContain('code=000000000000');
    expect(solidsEntry(d).retrievedAt).toBe(FIRST.toISOString());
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

  it('runs in full when the survey has moved, though nothing else has', async () => {
    const d = miniCopy();
    const lidarLockPath = join(d.dir, 'lidar.lock.json');
    cpSync(join(MINI, 'lidar.lock.json'), lidarLockPath);
    const ran: string[] = [];
    const reuse = () =>
      solidsReusing(
        {
          ...d,
          indexDir: join(d.dir, 'index'),
          fixture: true,
          lidarLockPath,
          // a tower's comparison names the survey, and would be old once it moves
          shapesDir: join(d.dir, 'no-towers'),
          out: () => {},
          err
        },
        (o) => {
          ran.push(o.lidarLockPath!);
          return solidsCommand(o);
        }
      );
    expect([await reuse(), await reuse(), ran.length]).toEqual([0, 0, 1]);
    const lidar = readLock(lidarLockPath);
    lidar.sources.find((s) => s.id === 'usgs-lidar-sf')!.files[0].sha256 = 'f'.repeat(64);
    writeLock(lidarLockPath, lidar);
    expect([await reuse(), ran.length]).toEqual([0, 2]);
  });
});

describe('hand-made towers', () => {
  const box = (...sides: [number, number, number, number, number, number]): ShapeSolid => ({
    name: 'box',
    box: sides
  });
  type Row = Record<string, unknown> & {
    bid: string;
    parcel_id: string | null;
    method: string;
    replaced: boolean;
    triangles: number;
    vertices: Uint8Array;
    indices: Uint8Array;
  };

  /** The mini's tables, to write shape files where its buildings stand. */
  let city: Duck;
  let before: Row[];
  let beforeBuildings: Row[];
  const mini: SolidsCommandOpts = {
    lockPath: join(MINI, 'sources.lock.json'),
    rawDir: join(MINI, 'raw'),
    byName: true,
    repoRoot: process.cwd(),
    fixture: true
  };
  /** The mini's roof fits are not in `miniCopy()`'s lock, so today's shape is read from a copy. */
  let plainLock: SolidsCommandOpts;

  /** The file with a comparison of it as it is, with errors made up: its shape is the closer. */
  async function scored(file: ShapeFile, lock = plainLock): Promise<ShapeFile> {
    const bids = replacedBy(file);
    const site = await siteOf(city, file.bid, bids);
    const today = await todayPieces(city, lock, [file.bid, ...bids]);
    const errors = (m: number) => ({ wallM: m, roofM: m, triangles: 12 });
    const hashes = comparisonHashes(lock, file, site, today);
    return {
      ...file,
      comparison: { hashes, points: 1000, trees: null, today: errors(1), model: errors(0.3) }
    };
  }
  /** A file on the building's footprint: the solid and a roof box, about its middle. */
  async function shapeOf(
    bid: string,
    lots: string[],
    solid: ShapeSolid,
    over: Partial<ShapeFile> = {}
  ): Promise<ShapeFile> {
    return scored({
      format: 'sfh-shape/2',
      bid,
      lots,
      sources: ['LiDAR'],
      guesses: [],
      frame: { crs: 'EPSG:7131', origin: (await siteOf(city, bid)).origin, angle: 0 },
      shape: { solids: [solid, box(-1, -2, 0, 1, 2, 64)] },
      ...over
    });
  }
  const tower = (over: Partial<ShapeFile> = {}) =>
    shapeOf('b14', ['3512014'], box(-3, -10, 0, 3, 10, 58), over);

  /**
   * Runs `solids` on a copy of the mini with those shape files, without house fronts: the mini's
   * have records of buildings that the files here name. `edit` changes the copy first.
   */
  async function solidsWith(
    files: ShapeFile[],
    over: Partial<SolidsCommandOpts> = {},
    fits = false,
    edit: (c: Copy) => Promise<void> = async (c) => withoutEntry(c, FRONTS_ID)
  ) {
    const c = miniCopy(fits);
    await edit(c);
    const shapesDir = join(c.dir, 'towers');
    mkdirSync(shapesDir);
    for (const f of files) writeFileSync(join(shapesDir, shapeFileName(f)), formatShapeFile(f));
    const [out, errs]: string[][] = [[], []];
    const opts: SolidsCommandOpts = {
      ...c,
      fixture: true,
      shapesDir,
      out: (l) => out.push(l),
      err: (l) => errs.push(l),
      ...over
    };
    const code = await solidsCommand(opts);
    const read = async (name: string): Promise<Row[]> =>
      code === 0
        ? await db.all<Row>(`SELECT * FROM read_parquet(${q(fileOf(c, solidsEntry(c), name))})`)
        : [];
    return {
      c,
      opts,
      code,
      out,
      err: errs.join('\n'),
      rows: await read(SOLIDS_FILES.pieces),
      buildings: await read(SOLIDS_FILES.buildings)
    };
  }
  /** A review by an agent, of no file and no points there are. */
  const review = (verdict: Verdict, over: Partial<ShapeReview> = {}): ShapeReview => ({
    verdict,
    by: 'agent',
    date: '2026-12-26',
    why: 'the hall is a plain box',
    evidence: 'lidar',
    hashes: { shape: '0'.repeat(64), outside: '0'.repeat(64), points: '0'.repeat(64) },
    ...over
  });
  const own = (rows: Row[], bid: string): Row[] => rows.filter((r) => r.bid === bid);
  const others = (rows: Row[], ...bids: string[]): Row[] =>
    rows.filter((r) => !bids.includes(r.bid));

  beforeAll(async () => {
    db = await openDuck();
    city = await loadSolidsDb(mini);
    plainLock = { ...mini, ...miniCopy() };
    const without = await solidsWith([]);
    before = without.rows;
    beforeBuildings = without.buildings;
  });
  afterAll(() => {
    city?.close();
    db?.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('draws a tower that nobody reviewed from its shape and keeps its boxes and ground', async () => {
    const { code, err, out, rows, buildings } = await solidsWith([await tower()]);
    expect([code, err]).toEqual([0, '']);
    const [row] = own(rows, 'b14');
    const [was] = own(before, 'b14');
    expect(row).toMatchObject({ method: 'modelled', fallback: null, replaced: false });
    for (const kept of [
      'parcel_id',
      'ordinal',
      'hs',
      'boxes',
      'ground_m',
      'ground_min_m',
      'centre_x',
      'centre_y',
      'tile_x',
      'tile_y',
      'prism_triangles',
      'stage1_triangles'
    ])
      expect(row[kept], kept).toEqual(was[kept]);
    // a box and a smaller one through its roof: 12 triangles, and the roof is a ring
    expect(row.triangles).toBe(28);
    expect(Math.max(...solidFromBlobs(row.vertices, row.indices).zDm)).toBe(640);
    expect(own(buildings, 'b14')[0]).toMatchObject({
      method: 'modelled',
      model_reason: null,
      model_overlaps: [],
      piece_triangles: 28,
      triangles: 28
    });
    for (const line of [
      'solids.buildings.modelled 1',
      'solids.buildings.model_fallback 0',
      'solids.buildings.replaced 0',
      'solids.pieces.modelled 1',
      'solids.pieces.model_no_lot 0',
      // b10's; b14 was the other
      'solids.buildings.parts 1',
      '1 of 1 hand-made shapes not reviewed'
    ])
      expect(out).toContain(line);
  });

  it('changes no other row', async () => {
    const { rows, buildings } = await solidsWith([await tower()]);
    expect(others(rows, 'b14')).toEqual(others(before, 'b14'));
    expect(others(buildings, 'b14')).toEqual(others(beforeBuildings, 'b14'));
    expect(before.every((r) => !r.replaced)).toBe(true);
    expect(beforeBuildings.every((r) => r.model_reason === null && r.model_overlaps === null)).toBe(
      true
    );
  });

  const twoLots = () => shapeOf('b10', ['3512010', '3512011'], box(-5, -10, 0, 5, 10, 24));

  it('draws a building on two lots as a piece on each', async () => {
    const { rows, out } = await solidsWith([await twoLots()]);
    const b10 = own(rows, 'b10');
    expect(b10.map((r) => r.method)).toEqual(['modelled', 'modelled']);
    expect(b10.every((r) => r.triangles > 0)).toBe(true);
    expect(out).toContain('solids.pieces.modelled 2');
  });

  it('falls back on both lots when one piece fails', async () => {
    const cut = await createCutter();
    let cuts = 0;
    const { code, rows, buildings, out } = await solidsWith([await twoLots()], {
      cutter: (fit, region) => {
        const piece = cut(fit, region)!;
        return ++cuts < 2 ? piece : { ...piece, indices: piece.indices.slice(3) };
      }
    });
    expect(code).toBe(0);
    const b10 = own(rows, 'b10');
    expect(b10.map((r) => r.method)).toEqual(['parts', 'parts']);
    expect(b10).toEqual(own(before, 'b10'));
    expect(own(buildings, 'b10')[0]).toMatchObject({
      method: 'parts',
      model_reason: 'open',
      model_past_m: null,
      model_overlaps: null
    });
    expect(out).toContain('solids.buildings.model_fallback 1');
    expect(out).toContainEqual(
      expect.stringMatching(/3512010_b10\.json: not drawn: open: .*edges/)
    );
  });

  it('draws nothing on no lot, and keeps the row', async () => {
    const file = await shapeOf('b06', ['3512006'], box(-3, -3, 0, 3, 3, 8), {
      shape: { solids: [box(-3, -3, 0, 3, 3, 8), box(-1, -1, 0, 1, 1, 9)] }
    });
    const { rows, out } = await solidsWith([file]);
    const loose = own(rows, 'b06').find((r) => r.parcel_id === null)!;
    expect(loose).toMatchObject({
      method: 'modelled',
      replaced: false,
      triangles: 0
    });
    expect(loose.boxes).toEqual(own(before, 'b06').find((r) => r.parcel_id === null)!.boxes);
    expect(out).toContain('solids.pieces.model_no_lot 1');
  });

  const replacing = { replaces: [{ bid: 'b13', alsoOn: ['3512013'] }] };

  it('a replaced building draws nothing and is marked', async () => {
    const { code, err, rows, buildings, out } = await solidsWith([await tower(replacing)]);
    expect([code, err]).toEqual([0, '']);
    const [r] = own(rows, 'b13');
    const [was] = own(before, 'b13');
    expect(r).toMatchObject({ replaced: true, triangles: 0, method: 'prisms', fallback: null });
    expect([r.boxes, r.centre_x, r.ground_m]).toEqual([was.boxes, was.centre_x, was.ground_m]);
    expect(own(buildings, 'b13')[0]).toMatchObject({ triangles: 0, piece_triangles: 0 });
    expect(out).toContain('solids.buildings.replaced 1');
    // each building is counted once
    const count = (key: string) =>
      Number(out.find((l) => l.startsWith(`solids.buildings${key} `))!.split(' ')[1]);
    const kinds = ['prisms', 'parts', 'fitted', 'fit_fell_back', 'modelled', 'replaced'];
    expect(kinds.reduce((sum, kind) => sum + count(`.${kind}`), 0)).toBe(count(''));
  });

  describe('a model on a lot where only a building it replaces stands', () => {
    /** b14's tower with a wing on b13's ground, whose lot b14 does not stand on. */
    const wing = (over: Partial<ShapeFile> = {}) =>
      tower({
        ...replacing,
        shape: { solids: [box(-3, -10, 0, 3, 10, 58), box(-12.5, -9, 0, -3, 9, 7)] },
        ...over
      });
    const meshOf = (r: Row) => solidFromBlobs(r.vertices, r.indices);

    it("draws its part there on the replaced building's row, on the model's ground", async () => {
      const { code, err, rows, buildings, out } = await solidsWith([await wing()]);
      expect([code, err]).toEqual([0, '']);
      const [[part], [main]] = ['b13', 'b14'].map((bid) => own(rows, bid));
      const [was] = own(before, 'b13');
      expect(part).toMatchObject({ parcel_id: '3512013', method: 'modelled', replaced: false });
      expect(part.triangles).toBeGreaterThan(0);
      for (const kept of ['hs', 'boxes', 'centre_x', 'centre_y', 'tile_x', 'tile_y'])
        expect(part[kept], kept).toEqual(was[kept]);
      // the heights of a model are over its own building's ground, 0.59 m above b13's
      expect([part.ground_m, part.ground_min_m]).toEqual([main.ground_m, main.ground_min_m]);
      expect(part.ground_m).not.toBe(was.ground_m);
      // cut at the lot line: the wing is b13's up to there, the tower b14's
      expect(Math.max(...meshOf(part).zDm)).toBe(70);
      expect(Math.max(...meshOf(main).zDm)).toBe(580);
      expect(Math.max(...meshOf(part).x)).toBe(Math.min(...meshOf(main).x));
      // one building is drawn and one replaced, each counted once
      expect(own(buildings, 'b13')[0]).toMatchObject({ method: 'prisms', triangles: 0 });
      for (const line of [
        'solids.buildings.modelled 1',
        'solids.buildings.replaced 1',
        'solids.pieces.modelled 2'
      ])
        expect(out).toContain(line);
    });

    it('draws nothing of a replaced building that shares its lot', async () => {
      const file = await shapeOf('b06', ['3512006'], box(-3, -3, 0, 3, 3, 8), {
        shape: { solids: [box(-3, -9, 0, 3, 9, 8)] },
        replaces: [{ bid: 'besri' }]
      });
      const { code, rows } = await solidsWith([file]);
      expect(code).toBe(0);
      expect(own(rows, 'besri')).toMatchObject([{ replaced: true, triangles: 0 }]);
      const alone = await solidsWith([await scored({ ...file, replaces: undefined })]);
      expect(own(rows, 'b06')).toEqual(own(alone.rows, 'b06'));
    });

    it('draws nothing of a replaced building on no lot', async () => {
      const { code, rows, out } = await solidsWith([await tower({ replaces: [{ bid: 'bpier' }] })]);
      expect(code).toBe(0);
      expect(own(rows, 'bpier')).toMatchObject([
        { parcel_id: null, replaced: true, triangles: 0, method: 'prisms' }
      ]);
      expect(own(rows, 'b14')[0].triangles).toBe(28);
      expect(out).toContain('solids.pieces.modelled 1');
    });
  });

  describe('a building that a bridge stands for', () => {
    const b13: BridgeBuilding = { bid: 'b13', lot: '3512013', structure: 'bay-bridge-west' };
    const standsFor = (...bridgeBuildings: BridgeBuilding[]) => ({ bridgeBuildings });

    it("draws nothing, and its lot's others stay", async () => {
      const { code, err, rows, buildings, out } = await solidsWith([], standsFor(b13));
      expect([code, err]).toEqual([0, '']);
      const [was] = own(before, 'b13');
      expect(own(rows, 'b13')).toEqual([
        {
          ...was,
          ...{ replaced: true, triangles: 0, open_edges: 0, outside_vertices: 0 },
          ...{ fallback: null, fit_fallback: null },
          ...{ vertices: expect.anything(), indices: expect.anything() },
          // of no bytes
          mesh: createHash('sha256').digest('hex')
        }
      ]);
      const [row] = own(rows, 'b13');
      expect(solidFromBlobs(row.vertices, row.indices).indices).toHaveLength(0);
      expect(own(buildings, 'b13')[0]).toMatchObject({ triangles: 0, piece_triangles: 0 });
      expect(others(rows, 'b13')).toEqual(others(before, 'b13'));
      expect(others(buildings, 'b13')).toEqual(others(beforeBuildings, 'b13'));
      expect(out).toContain('solids.buildings.replaced 1');
    });

    it('stops where the data lacks it, has it on another lot, or a shape file names it', async () => {
      const { c, code, err } = await solidsWith(
        [await tower(replacing)],
        standsFor(
          b13,
          { ...b13, bid: 'nobody' },
          { ...b13, bid: 'b14', lot: '3512014' },
          { ...b13, bid: 'b10', lot: '3512010' }
        )
      );
      expect(code).toBe(1);
      const list = 'pipeline/lib/towers/bridges.ts';
      expect(err.split('\n')).toEqual([
        `${list}: b13 is replaced by 3512014_b14.json`,
        `${list}: the data has no building nobody`,
        `${list}: b14 is drawn by 3512014_b14.json`,
        `${list}: b10 stands on 3512010, 3512011 in the data, on 3512010 in the list`
      ]);
      expect(solidsEntry(c)).toBeUndefined();
    });

    it('stops at its start when it has a front', async () => {
      const { c, code, err, out } = await solidsWith([], standsFor(b13), true, async () => {});
      expect(code).toBe(1);
      expect(err).toBe(
        'building-fronts have a record of b13, a house: pipeline/lib/towers/bridges.ts cannot list it'
      );
      expect(out).toEqual([]);
      expect(solidsEntry(c)).toBeUndefined();
    });

    it('is none of the fixture, which lists none', async () => {
      const { code, out } = await solidsWith([]);
      expect(code).toBe(0);
      expect(out).toContain('solids.buildings.replaced 0');
    });

    it('is of a structure the pipeline knows, and listed once', () => {
      expect(BRIDGE_BUILDINGS.length).toBeGreaterThan(0);
      const known = STRUCTURES.map((s) => s.id);
      for (const { structure } of BRIDGE_BUILDINGS) expect(known).toContain(structure);
      const bids = BRIDGE_BUILDINGS.map((b) => b.bid);
      expect(new Set(bids).size).toBe(bids.length);
    });
  });

  it('draws a replaced building as today when the model falls back', async () => {
    const file = await tower({ ...replacing, review: review('worse') });
    const { rows, buildings, out } = await solidsWith([file]);
    expect(own(rows, 'b13')).toEqual(own(before, 'b13'));
    expect(own(rows, 'b14')).toEqual(own(before, 'b14'));
    expect(own(buildings, 'b14')[0]).toMatchObject({ model_reason: 'worse' });
    for (const line of [
      '1 of 1 hand-made shapes not reviewed',
      "3512014_b14.json: worse, and changed since: today's shape stays until it is reviewed again",
      '3512014_b14.json: not drawn: worse: the review by agent of 2026-12-26: the hall is a plain box'
    ])
      expect(out).toContain(line);
  });

  it('draws both as today when the model is no closer to the points', async () => {
    const file = await tower(replacing);
    file.comparison!.model = file.comparison!.today;
    const { rows, buildings, out } = await solidsWith([file]);
    expect(own(rows, 'b13')).toEqual(own(before, 'b13'));
    expect(own(rows, 'b14')).toEqual(own(before, 'b14'));
    expect(own(buildings, 'b14')[0]).toMatchObject({ model_reason: 'score' });
    expect(out.join('\n')).toMatch(/^3512014_b14\.json: not drawn: score: it is no closer/m);

    // the owner's word stands before the comparison, an agent's does not
    const hashes = reviewHashes(mini, file, await siteOf(city, 'b14', ['b13']));
    const said = async (by: 'owner' | 'agent') =>
      own(
        (await solidsWith([{ ...file, review: review('draw', { by, hashes }) }])).buildings,
        'b14'
      )[0].method;
    expect(await said('owner')).toBe('modelled');
    expect(await said('agent')).not.toBe('modelled');
  });

  describe("the note of an owner's draw that lapsed", () => {
    const LAPSED =
      '3512014_b14.json: draw by the owner, and changed since: the comparison keeps ' +
      "today's shape until the owner has reviewed it again";
    const old = '0'.repeat(64);
    /** What `solids` says and draws of the tower with that `draw`, its comparison lost or won. */
    async function said(
      by: 'owner' | 'agent',
      lapsed: Partial<ShapeReview['hashes']>,
      closer: 'today' | 'model'
    ) {
      const file = await tower();
      if (closer === 'today') file.comparison!.model = file.comparison!.today;
      const now = reviewHashes(mini, file, await siteOf(city, 'b14'));
      const held = review('draw', { by, hashes: { ...now, ...lapsed } });
      const { code, out, buildings } = await solidsWith([{ ...file, review: held }]);
      expect(code).toBe(0);
      return {
        notes: out.filter((line) => line.includes('changed since')),
        reason: own(buildings, 'b14')[0].model_reason
      };
    }

    it.each(['shape', 'outside', 'points'] as const)(
      'names the tower when the comparison keeps it off and its hash of %s is old',
      async (of) => {
        expect(await said('owner', { [of]: old }, 'today')).toEqual({
          notes: [LAPSED],
          reason: 'score'
        });
      }
    );

    it('is not there when the comparison draws the model anyway', async () => {
      expect(await said('owner', { points: old }, 'model')).toEqual({ notes: [], reason: null });
    });

    it("is not there for an agent's", async () => {
      expect(await said('agent', { points: old }, 'today')).toEqual({ notes: [], reason: 'score' });
    });

    it('is not there while the draw is in date', async () => {
      expect(await said('owner', {}, 'today')).toEqual({ notes: [], reason: null });
    });
  });

  it('stops on a comparison that is old or not there, naming the tower and the command', async () => {
    const file = await tower();
    file.shape = { solids: [box(-3, -10, 0, 3, 10, 57)] };
    const { c, code, err } = await solidsWith([file]);
    expect(code).toBe(1);
    expect(err).toMatch(
      /3512014_b14\.json: scored before a change of its shape: run scripts\/assay score b14$/m
    );
    expect(solidsEntry(c)).toBeUndefined();
    delete file.comparison;
    expect((await solidsWith([file])).err).toMatch(/3512014_b14\.json: not scored: run/);
  });

  it('counts a review that is in date, and says no more of a worse one', async () => {
    const file = await tower();
    const hashes = reviewHashes(mini, file, await siteOf(city, 'b14'));
    const { rows, out } = await solidsWith([{ ...file, review: review('worse', { hashes }) }]);
    expect(own(rows, 'b14')).toEqual(own(before, 'b14'));
    expect(out).toContain('0 of 1 hand-made shapes not reviewed');
    expect(out.join('\n')).not.toMatch(/changed since/);
  });

  it('does not count a review as old when only today’s shape changes', async () => {
    const file = await tower();
    // without the roof fits, which hold heights of their own
    const plain = { ...mini, ...miniCopy() };
    const now = async () => ({
      hashes: reviewHashes(mini, file, await siteOf(city, 'b14')),
      today: await todayPieces(city, plain, ['b14', 'b13'])
    });
    const first = await now();
    const held: ShapeFile = { ...file, review: review('fix', { hashes: first.hashes }) };
    await city.run('BEGIN');
    try {
      // the tower's own and its neighbour's
      await city.run(
        "UPDATE render_pieces SET height_m = height_m + 5 WHERE bid IN ('b13', 'b14')"
      );
      const { hashes, today } = await now();
      for (const [i, { mesh }] of today.entries())
        expect(Math.max(...mesh.zDm)).toBeGreaterThan(Math.max(...first.today[i].mesh.zDm));
      expect(hashes).toEqual(first.hashes);
      expect(isReviewed(held, hashes)).toBe(true);
      // the comparison is one with that shape, so it is old
      const site = await siteOf(city, 'b14');
      expect(staleComparison(file, comparisonHashes(plain, file, site, [today[0]]))).toBe(
        "scored before a change of today's mesh"
      );
    } finally {
      await city.run('ROLLBACK');
    }
  });

  it("reads today's shape as the artifact holds it when the tower has no file", async () => {
    const was = ['b14', 'b13'].flatMap((bid) =>
      own(before, bid).map((r) => ({
        parcelId: r.parcel_id,
        ordinal: r.ordinal as number,
        mesh: solidFromBlobs(r.vertices, r.indices)
      }))
    );
    const today = await todayPieces(city, { ...mini, ...miniCopy() }, ['b14', 'b13']);
    expect(today.map(({ parcelId, ordinal, mesh }) => ({ parcelId, ordinal, mesh }))).toEqual(was);
  });

  it('draws the others when one file has more curved walls than a mesh keeps', async () => {
    const drummed = await shapeOf('b14', ['3512014'], box(-3, -10, 0, 3, 10, 58), {
      shape: { solids: drums(254) }
    });
    const files = [drummed, await shapeOf('b13', ['3512013'], box(-3, -10, 0, 3, 10, 7))];
    const { code, err, out, rows, buildings } = await solidsWith(files);
    expect([code, err]).toEqual([0, '']);
    expect(own(rows, 'b14')).toEqual(own(before, 'b14'));
    expect(own(buildings, 'b14')[0]).toMatchObject({ model_reason: 'curved' });
    expect(own(buildings, 'b13')[0]).toMatchObject({ method: 'modelled' });
    expect(out.join('\n')).toMatch(/3512014_b14\.json: not drawn: curved: 254 curved walls/);
  });

  describe('of a house with a front record', () => {
    /** The copy's fronts as `fronts` writes them once `bid` has a shape file. */
    const madeWithout = (bid: string) => async (c: Copy) => {
      const lock = readLock(c.lockPath);
      const entry = lock.sources.find((s) => s.id === FRONTS_ID)!;
      const path = fileOf(c, entry, FRONTS_FILES.records);
      const kept = join(c.dir, 'kept.parquet');
      await city.run(
        `COPY (SELECT * FROM read_parquet(${q(path)}) WHERE bid <> ${q(bid)} ORDER BY bid)
         TO ${q(kept)} (FORMAT parquet)`
      );
      const file = await storeDerivedFile(c.rawDir, true, FRONTS_FILES.records, kept);
      entry.files = entry.files.map((f) => (f.name === file.name ? file : f));
      entry.rowCount--;
      writeLock(c.lockPath, lock);
    };
    const asLocked = async () => {};
    const undrawn = { shape: { solids: drums(254) } };
    const b13 = (over: Partial<ShapeFile> = {}) =>
      shapeOf('b13', ['3512013'], box(-3, -10, 0, 3, 10, 7), over);
    const replacer = () => shapeOf('b14', ['3512014'], box(-3, -10, 0, 3, 10, 58), replacing);

    it.each([
      ['draws', () => b13()],
      ['names and does not draw', () => b13(undrawn)],
      ['replaces', replacer]
    ])('stops at its start on one that a file %s, naming fronts', async (_, file) => {
      const { c, code, err, out } = await solidsWith([await file()], {}, true, asLocked);
      expect(code).toBe(1);
      expect(err).toBe(
        'building-fronts have a record of b13, which a shape file draws or replaces: ' +
          'run npm run pipeline -- fronts, then npm run pipeline -- solids'
      );
      expect(out).toEqual([]);
      expect(solidsEntry(c)).toBeUndefined();
    });

    it.each([
      ['drawn', {}, /solids\.buildings\.modelled 1/],
      ['not drawn', undrawn, /3512013_b13\.json: not drawn: curved/]
    ])('goes on once the fronts have none of it, the shape %s', async (_, over, said) => {
      const edit = madeWithout('b13');
      const { c, code, err, out } = await solidsWith(
        [await scored(await b13(over), mini)],
        {},
        true,
        edit
      );
      expect([code, err]).toEqual([0, '']);
      expect(out.join('\n')).toMatch(said);
      const file = q(fileOf(c, solidsEntry(c), SOLIDS_FILES.fronts));
      const rows = await city.all<{ bid: string }>(
        `SELECT DISTINCT bid FROM read_parquet(${file}) ORDER BY bid`
      );
      expect(rows.map((r) => r.bid)).toEqual(['b01', 'b02', 'b03', 'b04', 'b06', 'b10']);
    });
  });

  describe('when one tower cannot be made', () => {
    const both = async () => [
      await tower(),
      await shapeOf('b10', ['3512010', '3512011'], box(-5, -10, 0, 5, 10, 24))
    ];
    /** Fails at b10's first cut; b14 stands on one lot and is not cut. */
    const failing = (error: unknown): Partial<SolidsCommandOpts> => ({
      cutter: () => {
        throw error;
      }
    });

    it('draws the others, and keeps the message', async () => {
      const files = await both();
      const { code, err, out, rows, buildings } = await solidsWith(
        files,
        failing(new Error('the cut has no inside'))
      );
      expect([code, err]).toEqual([0, '']);
      expect(own(rows, 'b10')).toEqual(own(before, 'b10'));
      expect(own(buildings, 'b10')[0]).toMatchObject({
        method: 'parts',
        model_reason: 'failed: the cut has no inside',
        model_past_m: null
      });
      expect(own(buildings, 'b14')[0]).toMatchObject({ method: 'modelled', model_reason: null });
      expect(out).toContain('solids.buildings.model_fallback 1');
      expect(out).toContain('3512010_b10.json: not drawn: failed: the cut has no inside');
    });

    it.each([
      ['out of memory', new RangeError('Array buffer allocation failed')],
      ['a dead library', new WebAssembly.RuntimeError('memory access out of bounds')],
      ['a full database', new Error('Out of Memory Error: failed to allocate data of size 32 KiB')],
      ['cancelled', new DOMException('The operation was aborted', 'AbortError')],
      ['a cancelled query', new Error('INTERRUPT Error: Interrupted!')]
    ])('stops the run when it is %s, and names the file', async (_, error) => {
      const files = await both();
      const said: string[] = [];
      const over = { ...failing(error), err: (line: string) => said.push(line) };
      await expect(solidsWith(files, over)).rejects.toBe(error);
      expect(said).toEqual(['3512010_b10.json: the run stopped while this tower was modelled']);
    });
  });

  describe('a city that changed', () => {
    let n: number;
    beforeAll(() => {
      n = beforeBuildings.length;
    });
    /** A copy of the mini and a folder of its own for what is kept. */
    function start() {
      const c = miniCopy();
      withoutEntry(c, FRONTS_ID);
      const shapesDir = join(c.dir, 'towers');
      /** One run with those files, held to a run that finds nothing kept. */
      async function run(files: ShapeFile[] = []) {
        rmSync(shapesDir, { recursive: true, force: true });
        mkdirSync(shapesDir);
        for (const f of files) writeFileSync(join(shapesDir, shapeFileName(f)), formatShapeFile(f));
        const once = async (keptDir: string) => {
          const said: string[] = [];
          const opts = { ...c, fixture: true, shapesDir, keptDir };
          const say = (l: string) => said.push(l);
          expect([await solidsCommand({ ...opts, out: say, err: say }), said]).toEqual([
            0,
            expect.anything()
          ]);
          return { said, entry: solidsEntry(c) };
        };
        const alone = await once(mkdtempSync(join(c.dir, 'nothing-')));
        const { said, entry } = await once(join(c.dir, 'kept'));
        expect(entry.files).toEqual(alone.entry.files);
        const buildings = await db.all<Row>(
          `SELECT * FROM read_parquet(${q(fileOf(c, entry, SOLIDS_FILES.buildings))})`
        );
        const made = said.filter((l) => /^solids(-models)?: /.test(l));
        return { made, entry, shas: shas(c), buildings };
      }
      return { c, run };
    }
    const line = (step: string, kept: number, made: number) =>
      `${step}: ${kept} kept, ${made} made, ${kept} checked again`;

    it('makes an outline cut, two joined, and not the one removed', async () => {
      const { c, run } = start();
      const first = await run();
      expect(first.made).toEqual([line('solids', 0, n)]);

      // cut b04 to its west half, join b13 to b02, take b01 out; then the boxes of what is left
      const entryOf = (id: string) => readLock(c.lockPath).sources.find((s) => s.id === id)!;
      const table = fileOf(c, entryOf(OUTLINES_ID), OUTLINES_FILES.outlines);
      const edited = join(c.dir, 'outlines.parquet');
      await city.run(`CREATE TEMP TABLE edited AS SELECT * FROM read_parquet(${q(table)})`);
      const shape = (bid: string) =>
        `(SELECT ST_GeomFromWKB(geom) FROM read_parquet(${q(table)}) WHERE bid = '${bid}')`;
      await city.run(`UPDATE edited SET geom = (
        SELECT ST_AsWKB(ST_Intersection(g, ST_MakeEnvelope(ST_XMin(g), ST_YMin(g),
          (ST_XMin(g) + ST_XMax(g)) / 2, ST_YMax(g))))::BLOB FROM (SELECT ${shape('b04')} AS g)
        ) WHERE bid = 'b04'`);
      await city.run(`UPDATE edited SET geom = (
        SELECT ST_AsWKB(ST_Multi(ST_Union(${shape('b02')}, ${shape('b13')})))::BLOB
        ) WHERE bid = 'b02'`);
      await city.run("UPDATE edited SET source = 'none', geom = NULL WHERE bid IN ('b01', 'b13')");
      await city.run(`COPY (SELECT * FROM edited ORDER BY bid) TO ${q(edited)} (FORMAT parquet)`);
      await city.run('DROP TABLE edited');
      const stored = await storeDerivedFile(c.rawDir, true, OUTLINES_FILES.outlines, edited);
      const lock = readLock(c.lockPath);
      const outlines = lock.sources.find((s) => s.id === OUTLINES_ID)!;
      outlines.files = outlines.files.map((f) => (f.name === stored.name ? stored : f));
      writeLock(c.lockPath, lock);
      const said: string[] = [];
      const say = (l: string) => said.push(l);
      const lidarLockPath = join(MINI, 'lidar.lock.json');
      const boxes = { ...c, code: undefined, lidarLockPath, fixture: true, keptDir: null };
      expect([await boxesCommand({ ...boxes, out: say, err: say }), said]).toEqual([
        0,
        expect.anything()
      ]);

      const second = await run();
      expect(second.made).toEqual([line('solids', n - 4, 2)]);
      const bids = second.buildings.map((b) => b.bid);
      expect(bids).toHaveLength(n - 2);
      expect(bids).not.toContain('b01');
      expect(second.shas).not.toEqual(first.shas);
    });

    it('makes one model that is added, and nothing when it goes', async () => {
      const { run } = start();
      const first = await run();
      const added = await run([await tower(replacing)]);
      expect(added.made).toEqual([
        line('solids', 2, 0),
        line('solids-models', 0, 1),
        line('solids', n, 0)
      ]);
      expect(own(added.buildings, 'b14')[0].method).toBe('modelled');
      expect(own(added.buildings, 'b13')[0].triangles).toBe(0);
      const last = await run();
      expect(last.made).toEqual([line('solids', n, 0)]);
      expect(last.shas).toEqual(first.shas);
    });

    it('makes a model again when the lot of a building it replaces changes', async () => {
      const { c, run } = start();
      const file = await tower(replacing);
      const first = await run([file]);

      // lot 3512013 loses a metre at its west side, which no building reaches
      const lock = readLock(c.lockPath);
      const parcels = lock.sources.find((s) => s.id === 'datasf-parcels')!;
      const was = solidsInputsOf(lock, null, '', '').sources['datasf-parcels'];
      const page = rawPath(c.rawDir, parcels.files[0], true);
      const lots = JSON.parse(readFileSync(page, 'utf8')) as {
        features: { properties: { blklot: string }; geometry: { coordinates: number[][][] } }[];
      };
      const { geometry } = lots.features.find((f) => f.properties.blklot === '3512013')!;
      const west = Math.min(...geometry.coordinates[0].map(([x]) => x));
      for (const point of geometry.coordinates[0]) if (point[0] < west + 1e-6) point[0] += 1e-5;
      writeFileSync(page, JSON.stringify(lots));
      parcels.files[0].sha256 = await sha256File(page);
      parcels.files[0].bytes = statSync(page).size;
      // the outlines and the boxes come out the same: only what they name of their sources is new
      const now = solidsInputsOf(lock, null, '', '').sources['datasf-parcels'];
      for (const id of [OUTLINES_ID, BOXES_ID]) {
        const entry = lock.sources.find((s) => s.id === id)!;
        entry.upstreamVersion = entry.upstreamVersion.replace(was.slice(0, 12), now.slice(0, 12));
      }
      writeLock(c.lockPath, lock);

      const second = await run([file]);
      expect(second.made.slice(0, 2)).toEqual([
        expect.stringMatching(/^solids: /),
        line('solids-models', 0, 1)
      ]);
      expect(second.buildings).toEqual(first.buildings);
    });

    it('makes one model again when a corner of it moves, and no plain shape', async () => {
      const { run } = start();
      const first = await run([await tower()]);
      const solids = [box(-3, -10, 0, 3, 10.2, 58), box(-1, -2, 0, 1, 2, 64)];
      const edited = await run([await tower({ shape: { solids } })]);
      expect(edited.made).toEqual([
        line('solids', 1, 0),
        line('solids-models', 0, 1),
        line('solids', n, 0)
      ]);
      expect(edited.shas).not.toEqual(first.shas);
    });

    it("makes nothing for a review: its words change nothing, a worse one draws today's", async () => {
      const { run } = start();
      const file = await tower(replacing);
      const nothing = [line('solids', 2, 0), line('solids-models', 1, 0), line('solids', n, 0)];
      const first = await run([{ ...file, review: review('draw') }]);
      const words = await run([{ ...file, review: review('draw', { why: 'other words' }) }]);
      expect(words.made).toEqual(nothing);
      expect(words.entry).toEqual(first.entry);

      const worse = await run([{ ...file, review: review('worse') }]);
      expect(worse.made).toEqual(nothing);
      expect(own(worse.buildings, 'b14')[0]).toMatchObject({ model_reason: 'worse' });
      const drawn = (rows: Row[], bid: string) =>
        own(rows, bid).map((b) => [b.method, b.vertices, b.indices]);
      for (const bid of ['b13', 'b14'])
        expect(drawn(worse.buildings, bid), bid).toEqual(drawn(beforeBuildings, bid));
      expect(worse.entry.upstreamVersion).not.toBe(first.entry.upstreamVersion);
    });
  });

  it('counts no replaced or modelled piece as drawn from its roof fit', async () => {
    const box13 = box(-3, -10, 0, 3, 10, 7);
    const fitted = async (files: ShapeFile[]) => {
      // with the fits today's shape is another
      const held = await Promise.all(files.map((file) => scored(file, mini)));
      const { code, err, out } = await solidsWith(held, {}, true);
      expect([code, err]).toEqual([0, '']);
      return ['pieces', 'buildings'].map((of) =>
        Number(out.find((l) => l.startsWith(`solids.${of}.fitted `))!.split(' ')[1])
      );
    };
    const all = await fitted([]);
    const less = all.map((n) => n - 1);
    expect(await fitted([await shapeOf('b13', ['3512013'], box13)])).toEqual(less);
    const solid = box(-3, -10, 0, 3, 10, 58);
    const replacer = await shapeOf('b14', ['3512014'], solid, replacing);
    expect(await fitted([replacer])).toEqual(less);
  });

  it('stops on a file whose building is gone, or whose lots differ from the data', async () => {
    const gone: ShapeFile = { ...(await tower()), bid: 'gone' };
    const { code, err } = await solidsWith([
      gone,
      await shapeOf('b10', ['3512010'], box(-5, -10, 0, 5, 10, 24))
    ]);
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_gone\.json/);
    expect(err).toMatch(/3512010_b10\.json.*3512010, 3512011/);
  });

  it('stops on a replaced building that stands on another lot unsaid', async () => {
    const { code, err } = await solidsWith([await tower({ replaces: [{ bid: 'b13' }] })]);
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_b14\.json: b13 also stands on 3512013/);
  });

  it('stops on a replaced building that is gone, twice replaced or modelled itself', async () => {
    const missing = await tower();
    missing.replaces = [{ bid: 'nobody' }];
    expect((await solidsWith([missing])).err).toMatch(/3512014_b14\.json.*nobody/);

    const taken = await shapeOf('b10', ['3512010', '3512011'], box(-5, -10, 0, 5, 10, 24), {
      replaces: [{ bid: 'b13', alsoOn: ['3512013'] }]
    });
    const second = await solidsWith([await tower(replacing), taken]);
    expect(second.code).toBe(1);
    expect(second.err).toMatch(/b13.*3512010_b10\.json.*3512014_b14\.json/);

    const itself = await shapeOf('b13', ['3512013'], box(-3, -10, 0, 3, 10, 7));
    expect((await solidsWith([await tower(replacing), itself])).err).toMatch(
      /3512014_b14\.json.*3512013_b13\.json/
    );
  });

  it('names a file it cannot read', async () => {
    const file = await tower();
    const { code, err } = await solidsWith([{ ...file, sources: [] }]);
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_b14\.json:\s+no sources/);
  });

  it('draws the same with its own last run in the lock', async () => {
    const first = await solidsWith([await tower(replacing)]);
    expect(own(first.rows, 'b14')[0].method).toBe('modelled');
    const drawn = shas(first.c);
    const said: string[] = [];
    const again = { ...first.opts, out: () => {}, err: (l: string) => said.push(l) };
    expect([await solidsCommand(again), said]).toEqual([0, []]);
    expect(shas(first.c)).toEqual(drawn);
  });

  it("holds a comparison to today's shape without the model: a run makes none old", async () => {
    const file = await tower(replacing);
    const was = ['b14', 'b13'].flatMap((bid) =>
      own(before, bid).map((r) => ({
        parcelId: r.parcel_id,
        ordinal: r.ordinal as number,
        mesh: solidFromBlobs(r.vertices, r.indices)
      }))
    );
    expect(file.comparison!.hashes.today).toBe(todayHash(was));
  });
});

describe('the house fronts of the mini', () => {
  interface FrontRow {
    parcel_id: string | null;
    bid: string;
    ordinal: number;
    type: string;
    fallback: string | null;
    why: string | null;
    added_triangles: number;
    body: string;
    body_vertices: Uint8Array | null;
    body_indices: Uint8Array | null;
    front_vertices: Uint8Array | null;
    front_indices: Uint8Array | null;
    front_faces: Uint8Array | null;
    door_lng: number | null;
    door_zero_m: number | null;
  }
  let own: Duck;
  let c: Copy;
  let rows: FrontRow[];
  const lines: string[] = [];
  const run = (copy: Copy, said: string[] = []) =>
    solidsCommand({
      ...copy,
      fixture: true,
      out: (l) => said.push(l),
      err: (l) => said.push(`err ${l}`)
    });
  const rowsOf = (copy: Copy) =>
    own.all<FrontRow>(
      `SELECT * FROM read_parquet(${q(fileOf(copy, solidsEntry(copy), SOLIDS_FILES.fronts))})`
    );
  const withoutFronts = (): Copy => {
    const copy = miniCopy(true);
    const { sources } = readLock(copy.lockPath);
    writeLock(copy.lockPath, { sources: sources.filter((s) => s.id !== FRONTS_ID) });
    return copy;
  };

  beforeAll(async () => {
    own = await openDuck();
    c = miniCopy(true);
    await run(c, lines);
    rows = await rowsOf(c);
  });
  afterAll(() => {
    own?.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('has a row for each piece of a building with a record, and none for a tower', () => {
    expect([...new Set(rows.map((r) => r.bid))].sort()).toEqual([
      'b01',
      'b02',
      'b03',
      'b04',
      'b06',
      'b10',
      'b13'
    ]);
    expect(rows.filter((r) => r.bid === 'b10')).toHaveLength(2);
    // in the order of pieces.parquet: by lot, those on no lot last
    const keys = rows.map((r) => `${r.parcel_id ?? '~'}|${r.bid}|${r.ordinal}`);
    expect(keys).toEqual([...keys].sort());
  });

  it('closes each front with its body, or says why there is none', () => {
    for (const r of rows) {
      expect(r.fallback ? ['today'] : ['clean', 'today']).toContain(r.body);
      if (r.fallback) {
        expect([r.why, r.body_vertices, r.front_faces, r.door_lng]).toEqual([
          expect.any(String),
          null,
          null,
          null
        ]);
        continue;
      }
      const body = solidFromBlobs(r.body_vertices!, r.body_indices!);
      const front = frontFromBlobs(r.front_vertices!, r.front_indices!, r.front_faces!);
      expect(solidEdgeUse(wholeOf({ body, front })).open, r.bid).toBe(0);
    }
    expect(rows.filter((r) => !r.fallback).length).toBeGreaterThan(0);
    expect(lines).toContainEqual(expect.stringMatching(/^solids\.fronts [1-9]\d*$/));
    expect(lines).toContainEqual('solids.fronts.fallback.failed 0');
  });

  it("takes the body the LiDAR allows, and today's without its tiles", async () => {
    const drawn = Number(lines.find((l) => /^solids\.fronts \d/.test(l))!.split(' ')[1]);
    const countOf = (said: string[], body: string) =>
      Number(said.find((l) => l.startsWith(`solids.fronts.body.${body} `))!.split(' ')[1]);
    expect(countOf(lines, 'clean')).toBeGreaterThan(0);
    expect(countOf(lines, 'clean') + countOf(lines, 'today') + countOf(lines, 'no_lidar')).toBe(
      drawn
    );
    expect(new Set(rows.map((r) => r.body))).toContain('clean');

    const blind = miniCopy(true);
    rmSync(join(blind.rawDir, 'usgs-lidar-sf'), { recursive: true });
    const said: string[] = [];
    expect(await run(blind, said)).toBe(0);
    expect(said).toContain(
      "LiDAR tiles missing or not as locked, 1 of 1 (fetch --restore --lidar gets them): every house's body is today's"
    );
    // so that a build that ships refuses it, and no later run takes these files for the LiDAR's
    expect(solidsEntry(c).upstreamVersion).toMatch(/ usgs-lidar-sf=[0-9a-f]{12}/);
    expect(solidsEntry(blind).upstreamVersion).toContain(' usgs-lidar-sf=-');
    expect(countOf(said, 'no_lidar')).toBe(
      Number(/\d+$/.exec(said.find((l) => /^solids\.fronts \d/.test(l))!)![0])
    );
    expect(new Set((await rowsOf(blind)).map((r) => r.body))).toEqual(new Set(['today']));
    // the bodies are chosen beside the pieces, never in them
    for (const name of [SOLIDS_FILES.pieces, SOLIDS_FILES.buildings])
      expect(readFileSync(fileOf(blind, solidsEntry(blind), name)), name).toEqual(
        readFileSync(fileOf(c, solidsEntry(c), name))
      );
  }, 60_000);

  describe('on the committed lock', () => {
    /** The mini's lock and files where a repository has its committed lock. */
    const committed = (): Copy => {
      const copy = miniCopy(true);
      mkdirSync(join(copy.dir, 'pipeline'));
      const lockPath = join(copy.dir, 'pipeline', 'sources.lock.json');
      cpSync(copy.lockPath, lockPath);
      return { ...copy, lockPath, repoRoot: copy.dir, code: NO_CODE };
    };
    const tileOf = (copy: Copy) =>
      join(copy.rawDir, readLock(join(MINI, 'lidar.lock.json')).sources[0].files[0].name);

    it.each([
      ['is missing', (path: string) => rmSync(path), /missing raw file usgs-lidar-sf\/\S+\.sfhl/],
      [
        'differs',
        (path: string) => writeFileSync(path, 'another'),
        /sha256 mismatch for usgs-lidar-sf\/\S+\.sfhl/
      ]
    ])('stops when a LiDAR tile %s, naming it and the command', async (_, spoil, fault) => {
      const copy = committed();
      spoil(tileOf(copy));
      const before = readFileSync(copy.lockPath, 'utf8');
      const said: string[] = [];
      expect(await run(copy, said)).toBe(1);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^err the LiDAR is not as locked/);
      expect(said[0]).toMatch(fault);
      expect(said[0]).toMatch(/\nrun npm run pipeline -- fetch --restore --lidar$/);
      expect(readFileSync(copy.lockPath, 'utf8')).toBe(before);
    });

    it('stops with no LiDAR lock', async () => {
      const copy = committed();
      const said: string[] = [];
      const lidarLockPath = join(copy.dir, 'none.lock.json');
      const code = await solidsCommand({
        ...copy,
        fixture: true,
        lidarLockPath,
        out: (l) => said.push(l),
        err: (l) => said.push(`err ${l}`)
      });
      expect([code, said]).toEqual([1, [expect.stringMatching(/^err .*no LiDAR lock/s)]]);
    });
  });

  it('leaves pieces.parquet and buildings.parquet as they are without fronts', async () => {
    const bare = withoutFronts();
    const said: string[] = [];
    expect(await run(bare, said)).toBe(0);
    expect(said).toContain(`no ${FRONTS_ID}: no house has a front`);
    expect(await rowsOf(bare)).toEqual([]);
    for (const name of [SOLIDS_FILES.pieces, SOLIDS_FILES.buildings])
      expect(readFileSync(fileOf(bare, solidsEntry(bare), name)), name).toEqual(
        readFileSync(fileOf(c, solidsEntry(c), name))
      );
    expect(solidsEntry(bare).upstreamVersion).toContain(' building-fronts=- ');
  });

  it('gives the same bytes again and names the fronts and the ground it was made on', async () => {
    const again = miniCopy(true);
    expect(await run(again)).toBe(0);
    expect(solidsEntry(again).files).toEqual(solidsEntry(c).files);
    expect(solidsEntry(c).upstreamVersion).toMatch(
      / building-fronts=\w{12} ground-surface=\w{12} /
    );
  });

  it('refuses fronts made on another ground', async () => {
    const moved = miniCopy(true);
    const { sources } = readLock(moved.lockPath);
    writeLock(moved.lockPath, { sources: sources.filter((s) => s.id !== 'ground-surface') });
    const said: string[] = [];
    expect(await run(moved, said)).toBe(1);
    expect(said).toEqual([
      expect.stringMatching(
        /^err building-fronts were derived from ground-surface .*: run npm run pipeline -- fronts$/
      )
    ]);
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

  it('is what solids writes from the roof fits: the same files', async () => {
    const d = miniCopy(true);
    const seen: string[] = [];
    const code = await solidsCommand({
      ...d,
      fixture: true,
      out: () => {},
      err: (l) => seen.push(l)
    });
    expect([code, seen]).toEqual([0, []]);
    const committed = readLock(join(MINI, 'sources.lock.json')).sources.find(
      (s) => s.id === SOLIDS_ID
    )!;
    expect(solidsEntry(d).files).toEqual(committed.files);
  });
});

describe("the mini's golden report", () => {
  const golden = (name: string) =>
    JSON.parse(readFileSync(join(MINI, 'golden', name), 'utf8')) as {
      counts: Record<string, number>;
    };

  it("counts the mini's fitted buildings and pieces", () => {
    const c = golden('report.json').counts;
    expect([
      c['solids.buildings.fitted'],
      c['solids.pieces.fitted'],
      c['solids.buildings.fit_fell_back']
    ]).toEqual([4, 4, 0]);
    // The part of b06 in its lot's hole: 0.1 m wide on one side of the courtyard, which the fit
    // loses in grid steps.
    for (const r of FIT_PIECE_FALLBACKS)
      expect(c[`solids.pieces.fit_fallback.${r}`], r).toBe(r === 'coverage' ? 1 : 0);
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
