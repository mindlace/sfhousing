// `npm run pipeline -- boxes [--fixture]`: derive the per-building boxes from the locked outlines,
// Overture building parts and LiDAR tiles, and lock them as the `building-boxes` artifact (plan
// Decisions: derivation in TypeScript, in the boxes command). `build` only reads the artifact.
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { boxesInputs } from '../lib/boxes/inputs.js';
import {
  BOXES_WORK_CODE,
  boxesWork,
  clampH,
  deriveBuilding,
  type BoxesInput,
  type BoxesResult
} from '../lib/boxes/work.js';
import { withKeptDay } from '../lib/derived-entry.js';
import { openDuck, type Duck } from '../lib/duck.js';
import { keptCodeHash } from '../lib/kept-code.js';
import { keepEach, keeperFor, type Keeper } from '../lib/kept.js';
import {
  BOXES_FILES,
  BOXES_HOMEPAGE,
  BOXES_ID,
  BOXES_LABEL,
  BOXES_LICENSE,
  BX_BOXES_GEOM,
  boxesCounts,
  boxesInputsOf,
  boxesUpstreamVersion,
  outsideFootprint
} from '../lib/lidar/artifact.js';
import type { PartVerdict } from '../lib/lidar/dispute.js';
import { namedLidar, type NamedLidar } from '../lib/lidar-named.js';
import {
  archiveKeyFor,
  canonicalJson,
  rawPath,
  readLock,
  sha256File,
  verifyRaw,
  writeLock,
  type LockEntry,
  type LockFile
} from '../lib/lock.js';
import { loadOutlines } from '../lib/outlines/artifact.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { storeFile } from '../lib/raw.js';
import { runSql } from '../lib/sql.js';
import { boxesCodeHash } from '../lib/version.js';
import { lidarFilesOf, readLidarLock } from '../sources/lidar.js';
import { STEP_SOURCE_IDS, loadNormalised, normaliseAll } from '../sources/normalise.js';
import { overtureReleaseProblem } from '../sources/overture.js';

/** The mini fixture's fixed retrieval date (make-fixture.ts); `boxes --fixture` stamps it (F1). */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Line-by-line NDJSON writer. */
class Ndjson {
  private fd: number;
  constructor(readonly path: string) {
    this.fd = openSync(path, 'w');
  }
  push(row: Record<string, unknown>): void {
    writeSync(this.fd, JSON.stringify(row) + '\n');
  }
  close(): void {
    closeSync(this.fd);
  }
}

const BOX_COLUMNS = `{bid: 'VARCHAR', k: 'INTEGER', src: 'VARCHAR', base_m: 'DOUBLE',
  height_m: 'DOUBLE', g: 'VARCHAR'}`;
const ROOF_COLUMNS = `{bid: 'VARCHAR', roof: 'VARCHAR', eave_m: 'DOUBLE', ridge_m: 'DOUBLE',
  ridge_deg: 'DOUBLE', ground_m: 'DOUBLE', ground_min_m: 'DOUBLE', shift_dx: 'DOUBLE',
  shift_dy: 'DOUBLE', shift_source: 'VARCHAR', reg_score: 'DOUBLE', reg_ratio: 'DOUBLE',
  reg_sharp_x: 'DOUBLE', reg_sharp_y: 'DOUBLE', reg_flagged: 'BOOLEAN', cluster_id: 'VARCHAR',
  fallback: 'VARCHAR', n_front: 'INTEGER', n_step: 'INTEGER', steps_capped: 'BOOLEAN',
  n_parts: 'INTEGER', parts_coverage: 'DOUBLE', uncovered_dropped: 'DOUBLE',
  parts_checked: 'INTEGER', parts_disputed: 'INTEGER', parts_rejected: 'BOOLEAN',
  sliced: 'BOOLEAN', step_cap: 'INTEGER'}`;

/**
 * Reads buildings, pieces, src_overture_parts, src_streets of a db where
 * runSql(db, '50_clip.sql') ran on the chosen outlines (src_outlines); leaves bx_boxes and
 * bx_roofs. The outlines stand at the survey, so nothing is fitted, and each part moves as its
 * Overture outline did. Each building's result is taken from the keeper or made (boxesWork).
 *
 * - bx_boxes(bid, k, src, base_m, height_m, geom): geom is WKB in EPSG:7131, NULL for a base box
 *   over the whole footprint. Ordered by bid, k.
 * - bx_roofs: one row per `buildings` row (see roofRow, lib/boxes/work.ts), plus lng/lat, the
 *   EPSG:4326 point on surface of the footprint.
 *
 * Per building: with counted parts, the part boxes, then the LiDAR derivation of the area no
 * counted part covers. A fallback there drops that area (`uncovered_dropped`, m2, and the
 * fallback recorded) and emits nothing for it: it is never drawn at height_m. Without counted
 * parts, the LiDAR derivation; its fallback box is not stored (`build` draws today's box from its
 * own buildings table), so the artifact holds no fallback geometry and nothing to clamp there.
 * The ground reference is always the whole footprint's (F3), also where no derivation runs.
 */
export async function deriveBuildingBoxes(a: {
  db: Duck;
  lidar: NamedLidar | null;
  workDir: string;
  keeper: Keeper;
  /** `keptCodeHash` of BOXES_WORK_CODE, taken when the command started. */
  code: string;
}): Promise<void> {
  const { db, lidar, keeper, code } = a;
  const { items, clusterOf } = await boxesInputs(db, lidar);
  const resultsOf = (of: { id: string; input: BoxesInput }[]) =>
    keepEach<BoxesInput, BoxesResult>(keeper, {
      ...{ step: 'boxes', code, items: of, work: boxesWork(lidar) }
    });
  const own = await resultsOf(items);
  // A building with no heights takes the shift of its group, which only the others' results tell.
  const bare = new Set(items.flatMap(({ id }) => (own.read(id).hasHeights ? [] : [id])));
  const withHeights = new Set(items.flatMap(({ id }) => (bare.has(id) ? [] : [clusterOf.get(id)])));
  const grouped = items
    .filter(({ id }) => bare.has(id) && withHeights.has(clusterOf.get(id)))
    .map(({ id, input }) => ({ id, input: { ...input, groupHasHeights: true } }));
  const second = grouped.length > 0 ? await resultsOf(grouped) : null;
  const inGroup = new Set(grouped.map(({ id }) => id));

  mkdirSync(a.workDir, { recursive: true });
  const boxOut = new Ndjson(join(a.workDir, 'bx_boxes.ndjson'));
  const roofOut = new Ndjson(join(a.workDir, 'bx_roofs.ndjson'));
  try {
    const rows = items
      .map(({ id }) => ({ bid: id, cluster_id: clusterOf.get(id) ?? id }))
      .sort((x, y) => byText(x.cluster_id, y.cluster_id) || byText(x.bid, y.bid));
    for (const { bid, cluster_id } of rows) {
      const { boxes, roof } = (second && inGroup.has(bid) ? second : own).read(bid);
      for (const box of boxes) boxOut.push({ bid, ...box });
      roofOut.push({ bid, cluster_id, ...roof });
    }
  } finally {
    boxOut.close();
    roofOut.close();
  }

  await loadBoxRows(db, boxOut.path, 'bx_boxes');
  await db.run(`
    CREATE OR REPLACE TABLE bx_roofs AS
    SELECT r.bid, roof, eave_m, ridge_m, ridge_deg, ground_m, ground_min_m, shift_dx, shift_dy,
           shift_source, reg_score, reg_ratio, reg_sharp_x, reg_sharp_y, reg_flagged, cluster_id,
           fallback, n_front, n_step, steps_capped, n_parts, parts_coverage, uncovered_dropped,
           parts_checked, parts_disputed, parts_rejected, sliced, step_cap,
           round(ST_X(p.pt), 7) AS lng, round(ST_Y(p.pt), 7) AS lat
    FROM read_json(${q(roofOut.path)}, format = 'newline_delimited', columns = ${ROOF_COLUMNS}) r
    JOIN (
      SELECT bid, ST_Transform(ST_PointOnSurface(geom), 'EPSG:7131', 'EPSG:4326',
                               always_xy := true) AS pt
      FROM buildings
    ) p USING (bid)
    ORDER BY r.bid`);
}

/**
 * Load the box NDJSON rows into `table` (bid, k, src, base_m, height_m, geom WKB or NULL), ordered
 * by bid, k. clipper's mm rounding can leave a spike whose edges cross (an OGC-invalid ring, on
 * which GEOS overlay throws); such a geometry is made valid (its polygons kept), a valid one is
 * stored untouched.
 */
export async function loadBoxRows(db: Duck, path: string, table: string): Promise<void> {
  await db.run(`
    CREATE OR REPLACE TABLE ${table} AS
    SELECT bid, k, src, base_m, height_m,
           CASE WHEN g IS NULL THEN NULL
                WHEN ST_IsValid(g) THEN ST_AsWKB(g)::BLOB
                ELSE ST_AsWKB(ST_CollectionExtract(ST_MakeValid(g), 3))::BLOB END AS geom
    FROM (
      SELECT bid, k, src, base_m, height_m,
             CASE WHEN g IS NULL THEN NULL ELSE ST_GeomFromGeoJSON(g) END AS g
      FROM read_json(${q(path)}, format = 'newline_delimited', columns = ${BOX_COLUMNS})
    )
    ORDER BY bid, k`);
}

/** bx_boxes and bx_roofs as parquet. */
export async function writeBoxFiles(db: Duck, to: { boxes: string; roofs: string }): Promise<void> {
  // One thread and an ORDER BY: the same inputs give the same bytes.
  await db.run('SET threads = 1');
  await db.run(
    `COPY (SELECT * FROM bx_boxes ORDER BY bid, k) TO ${q(to.boxes)}
     (FORMAT parquet, COMPRESSION zstd)`
  );
  await db.run(
    `COPY (SELECT * FROM bx_roofs ORDER BY bid) TO ${q(to.roofs)}
     (FORMAT parquet, COMPRESSION zstd)`
  );
}

export interface ProbeRow {
  bid: string;
  fallback: string | null;
  nParts: number;
  partsChecked: number;
  partsDisputed: number;
  partsRejected: boolean;
  sliced: boolean;
  nStep: number;
  /** The tallest stored box (clamped); null without rows. */
  topM: number | null;
  /** [] without counted parts. */
  parts: PartVerdict[];
}

/** Derive only `bids`, with no store (unknown bids are skipped and named on stderr). */
export async function probeBoxes(a: {
  db: Duck;
  lidar: NamedLidar | null;
  bids: string[];
  err?: (line: string) => void;
}): Promise<ProbeRow[]> {
  const err = a.err ?? ((l: string) => console.error(l));
  const { items, clusterOf } = await boxesInputs(a.db, a.lidar);
  const inputs = new Map(items.map(({ id, input }) => [id, input]));
  const unknown = a.bids.filter((b) => !inputs.has(b));
  if (unknown.length > 0) err(`unknown building ids skipped: ${unknown.join(', ')}`);
  return a.bids.flatMap((bid) => {
    const input = inputs.get(bid);
    if (!input) return [];
    let r = deriveBuilding(a.lidar, input);
    const groupHasHeights = (): boolean =>
      items.some(
        (i) =>
          i.id !== bid &&
          clusterOf.get(i.id) === clusterOf.get(bid) &&
          deriveBuilding(a.lidar, i.input).hasHeights
      );
    if (!r.hasHeights && groupHasHeights())
      r = deriveBuilding(a.lidar, { ...input, groupHasHeights: true });
    return [
      {
        bid,
        fallback: r.roof.fallback,
        nParts: r.nParts,
        partsChecked: r.check?.checked ?? 0,
        partsDisputed: r.check?.disputed ?? 0,
        partsRejected: r.check?.rejected ?? false,
        sliced: r.roof.sliced,
        nStep: r.roof.nStep,
        topM: r.boxes.length > 0 ? Math.max(...r.boxes.map((b) => clampH(b.heightM))) : null,
        parts: r.check?.parts ?? []
      }
    ];
  });
}

/** `--probe` values: ids, or `@path` for a file of one id per line (blank lines ignored). */
export function probeBids(items: string[]): string[] {
  return items.flatMap((i) =>
    i.startsWith('@')
      ? readFileSync(i.slice(1), 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l !== '')
      : [i.trim()]
  );
}

export interface BoxesCommandOpts {
  lockPath: string;
  lidarLockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>` (the mini fixture), and the artifact is stored by name. */
  byName: boolean;
  repoRoot: string;
  /**
   * The lock entry's retrievedAt (default now; with `fixture`, the mini fixture's date), unless its
   * products are the locked ones (`withKeptDay`).
   */
  now?: Date;
  /** The mini fixture: its SB 79 exemption transcription (F8) and fixed retrievedAt (F1). */
  fixture?: boolean;
  /** Probe mode: derive only these buildings, print one JSON line each, write nothing. */
  probe?: string[];
  /** Where each building's result is kept (`sharedCache().kept`); null: nothing outlives the run. */
  keptDir: string | null;
  /** Make every building again, and write over what was kept. */
  force?: boolean;
  /** `keptCodeHash` of BOXES_WORK_CODE, from a caller that reads or waits before this starts. */
  code?: string;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * Refuse without the chosen outlines, current (`outlinesRefusal`). Verify the raw cache (main lock
 * minus building-boxes, and the LiDAR lock), normalise, load the outlines, run the SQL through
 * 50_clip, derive the boxes, write boxes.parquet, roofs.parquet and inputs.json, store
 * them and replace the lock's building-boxes entry. Prints the boxes.* counts, the outside-footprint
 * count (must be 0, else nothing is written) and the artifact's bytes. Returns the exit code.
 */
export async function boxesCommand(o: BoxesCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  const code = o.code ?? keptCodeHash(o.repoRoot, BOXES_WORK_CODE);
  if (!existsSync(o.lockPath)) {
    err(`no ${o.lockPath}: run npm run pipeline -- fetch first`);
    return 1;
  }
  const lock = readLock(o.lockPath);
  const refused = outlinesRefusal(lock, o.byName);
  if (refused) {
    err(refused);
    return 1;
  }
  const lidarLock = readLidarLock(o.lidarLockPath);
  const main = { sources: lock.sources.filter((s) => s.id !== BOXES_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  const badLidar = lidarLock ? await verifyRaw(lidarLock, o.rawDir, { byName: o.byName }) : [];
  if (bad.length + badLidar.length > 0) {
    err(`raw files do not match the locks:\n  ${[...bad, ...badLidar].join('\n  ')}`);
    const missing = (m: string) => m.includes(': missing raw file ');
    if (bad.some(missing)) err('run npm run pipeline -- fetch --restore');
    if (badLidar.some(missing)) err('run npm run pipeline -- fetch --restore --lidar');
    return 1;
  }
  const release = overtureReleaseProblem(lock);
  if (release) {
    err(release);
    return 1;
  }
  if (!lidarLock)
    (o.probe ? err : out)(
      `no ${o.lidarLockPath}: every building without parts falls back (no_lidar)`
    );

  const work = mkdtempSync(join(tmpdir(), 'sfh-boxes-'));
  const db = await openDuck();
  const keeper = keeperFor({ keptDir: o.keptDir, force: o.force, out });
  try {
    const norm = join(work, 'norm');
    await normaliseAll(db, main, o.rawDir, norm, { byName: o.byName, ids: STEP_SOURCE_IDS });
    await loadNormalised(db, norm, STEP_SOURCE_IDS);
    await loadOutlines(db, lock, o.rawDir, o.byName);
    await runSql(db, '50_clip.sql');
    const tiles = lidarFilesOf(lidarLock, o.rawDir, o.byName);
    const lidar = tiles.size > 0 ? namedLidar(tiles) : null;
    if (o.probe) {
      for (const r of await probeBoxes({ db, lidar, bids: probeBids(o.probe), err }))
        out(JSON.stringify(r));
      return 0;
    }
    await deriveBuildingBoxes({ db, lidar, workDir: work, keeper, code });

    const counts = await boxesCounts(db);
    for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
    const outside = await outsideFootprint(db, BX_BOXES_GEOM);
    out(`boxes.outside_footprint ${outside}`);
    if (outside > 0) {
      err(`${outside} LiDAR boxes lie outside their footprint: ${BOXES_ID} not written`);
      return 1;
    }

    const inputs = boxesInputsOf(lock, lidarLock, await boxesCodeHash(o.repoRoot));
    const art = join(work, 'artifact');
    mkdirSync(art, { recursive: true });
    const local = {
      boxes: join(art, 'boxes.parquet'),
      roofs: join(art, 'roofs.parquet'),
      inputs: join(art, 'inputs.json')
    };
    await writeBoxFiles(db, local);
    writeFileSync(local.inputs, canonicalJson(inputs) + '\n');
    const [{ n }] = await db.all<{ n: number }>('SELECT count(*)::INTEGER AS n FROM bx_roofs');

    const files: LockFile[] = [];
    for (const key of ['boxes', 'roofs', 'inputs'] as const) {
      const name = BOXES_FILES[key];
      const url = `derived:${name}`;
      if (o.byName) {
        const sha256 = await sha256File(local[key]);
        const f: LockFile = {
          url,
          sha256,
          bytes: statSync(local[key]).size,
          archiveKey: archiveKeyFor(sha256, name),
          name
        };
        const dest = rawPath(o.rawDir, f, true);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(local[key], dest);
        files.push(f);
      } else files.push(await storeFile(o.rawDir, name, url, local[key]));
    }
    const retrievedAt = o.now ?? new Date(o.fixture ? FIXTURE_RETRIEVED_AT : Date.now());
    const entry: LockEntry = {
      id: BOXES_ID,
      files,
      retrievedAt: retrievedAt.toISOString(),
      upstreamVersion: boxesUpstreamVersion(inputs),
      rowCount: n,
      license: BOXES_LICENSE,
      label: BOXES_LABEL,
      homepage: BOXES_HOMEPAGE
    };
    writeLock(o.lockPath, { sources: [...main.sources, withKeptDay(lock, entry)] });
    const bytes = files.reduce((s, f) => s + f.bytes, 0);
    out(
      `${BOXES_ID} ${bytes} B (${files.map((f) => `${f.name} ${f.bytes}`).join(', ')}), ` +
        `${((Date.now() - t0) / 1000).toFixed(1)} s`
    );
    out(`wrote the ${BOXES_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    keeper.close();
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}
