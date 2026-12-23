import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDuck, type Duck } from '../lib/duck';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { boxesKey, reusableEntry, SOLIDS_INDEXED, writeArtifactIndex } from '../lib/boxes-index';
import { canonicalJson, rawPath, readLock, writeLock, type LockEntry } from '../lib/lock';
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
import { solidsCodeHash } from '../lib/version';
import { loadRenderBoxes } from '../steps/render-boxes';
import {
  holedRepairLines,
  roofFitsProblem,
  solidsCommand,
  type SolidsCommandOpts
} from '../steps/solids';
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
  return { ...d, lockPath, repoRoot: d.dir };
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
    const inputs = solidsInputsOf(readLock(d.lockPath), await solidsCodeHash(d.dir));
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
    ]).toEqual([4, 5, 0]);
    for (const r of FIT_PIECE_FALLBACKS) expect(c[`solids.pieces.fit_fallback.${r}`]).toBe(0);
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
