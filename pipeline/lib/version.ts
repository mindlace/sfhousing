import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATASET_VERSION_RE } from '../../src/lib/data/dataset-version.js';
import { run } from './exec.js';
import { fileHashes, groupFiles, groupKey } from './group-key.js';
import { importClosure, treeReader, type ReadFile } from './import-closure.js';
import { canonicalJson, readLock, type Lock } from './lock.js';
import { manifestSources } from './manifest-sources.js';

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** The module that writes the manifest, in neither group's key. */
const MANIFEST_ENTRIES = ['pipeline/steps/manifest.ts'];

/**
 * datasetVersion = `<UTC date of newest retrievedAt>-<first 8 hex of the sha256 of the canonical
 * JSON of the groups' keys, the manifest's code and the sources it prints>`.
 */
export function computeDatasetVersion(input: {
  lock: Lock;
  /** The simulation group's key (`groupKey`). */
  simulation: string;
  /** The map group's key. */
  map: string;
  /** A hash of the code that writes the manifest. */
  manifestCode: string;
}): string {
  const { lock, simulation, map, manifestCode } = input;
  const times = lock.sources.map((s) => Date.parse(s.retrievedAt));
  if (times.length === 0 || times.some(Number.isNaN)) {
    throw new Error('lock has no sources or an unparseable retrievedAt');
  }
  const date = new Date(Math.max(...times)).toISOString().slice(0, 10);
  const body = { simulation, map, manifestCode, sources: manifestSources(lock) };
  const v = `${date}-${sha256(canonicalJson(body)).slice(0, 8)}`;
  if (!DATASET_VERSION_RE.test(v)) throw new Error(`computed datasetVersion is invalid: ${v}`);
  return v;
}

/**
 * The derivation code of the `boxes` command, recorded in the building-boxes artifact (its stale
 * check warns when this hash moves): every module steps/boxes.ts runs to turn footprints, parts
 * and LiDAR tiles into boxes. That is lib/lidar, lib/boxes and what they read tiles and find streets
 * with, the thresholds, the cluster union-find, the
 * block expression (road-lots.ts `SQL_BLOCK_OF`), the polygon helpers and the SQL that gives each
 * building its outline and height. Not covered: the inputs the artifact records by their own
 * hashes (outlines, sources, tiles) and the model's shared code (normalisation, the other SQL
 * through 50_clip, the DuckDB, lock and raw-cache helpers).
 */
export const BOXES_CODE_PATHS = [
  'pipeline/lib/lidar',
  'pipeline/lib/boxes',
  'pipeline/lib/lidar-named.ts',
  'pipeline/lib/near-index.ts',
  'pipeline/steps/boxes.ts',
  'pipeline/boxes-config.ts',
  'pipeline/project-records/union-find.ts',
  'pipeline/lib/road-lots.ts',
  'pipeline/geom.ts',
  'pipeline/sql/30_buildings.sql',
  'pipeline/sql/35_outlines.sql',
  'pipeline/sql/40_heights.sql'
];

/**
 * The derivation code of the `solids` command, recorded in the building-solids artifact: the
 * step, the solid builders (`pipeline/lib/solids`, `src/lib/solids`), the code of the hand-made
 * towers (`pipeline/lib/towers`; their files are hashed apart, by what they say: `shapesHash`,
 * lib/towers/shapes-hash.ts), the house fronts' kit and its join
 * (`pipeline/lib/front-kit`, the places, the index of outlines and the face codec they import), the
 * roof error and the LiDAR reader that choose a house's body, the thresholds, the load and SQL that
 * render the boxes (render-boxes.ts `loadRenderBoxes`, 76) with that SQL's variables, the z15 grid
 * and the ring area the builders import (`src/lib/generator/poly.ts` and its constants).
 * version.test walks the builders' imports so a module outside `pipeline/` they run cannot be left
 * out.
 */
export const SOLIDS_CODE_PATHS = [
  'pipeline/steps/solids.ts',
  'pipeline/lib/solids',
  'pipeline/lib/towers',
  'pipeline/solids-config.ts',
  'pipeline/lib/front-kit',
  'pipeline/front-kit-config.ts',
  'pipeline/lib/fronts/place.ts',
  'pipeline/lib/near-index.ts',
  'pipeline/lib/lidar/derive.ts',
  'pipeline/lib/lidar/mosaic.ts',
  'pipeline/lib/lidar/raster.ts',
  'pipeline/lib/lidar/tile.ts',
  'pipeline/boxes-config.ts',
  'pipeline/lib/roofs/roof-error.ts',
  'pipeline/lib/roofs/polygons.ts',
  'pipeline/steps/render-boxes.ts',
  'pipeline/sql/76_render_boxes.sql',
  'pipeline/config/map-sql-vars.ts',
  'src/lib/solids',
  'src/lib/data/mesh-grid.ts',
  'src/lib/data/front-faces.ts',
  'src/lib/generator/poly.ts',
  'src/lib/generator/constants.ts'
];

/**
 * The derivation code of the `roofs` command, recorded in the building-roof-fits artifact: the
 * step and its reuse, the roof-fit library (candidates, the fit ladder, the roof error, the photo
 * codec, the roofer pin's reader), the thresholds and the roofer pin, the hole fill and its
 * limits, the raster thresholds and the LiDAR mosaic and vegetation test the roof error reads, the
 * candidates' load (render-boxes.ts), the solid code the fill's edge use comes from and the
 * shader's wall threshold, and the Python point stream and decoder with their lock. Not covered:
 * roofs-grade.ts, which writes nothing to the artifact. version.test walks the step's imports so a
 * module outside `pipeline/` it runs cannot be left out.
 */
export const ROOF_FITS_CODE_PATHS = [
  'pipeline/steps/roofs.ts',
  'pipeline/steps/roofs-reuse.ts',
  'pipeline/lib/roofs',
  'pipeline/roof-fits-config.ts',
  'pipeline/roofer.json',
  'pipeline/solids-config.ts',
  'pipeline/lib/solids/repair.ts',
  'pipeline/boxes-config.ts',
  'pipeline/lib/lidar',
  'pipeline/steps/render-boxes.ts',
  'src/lib/solids',
  'src/lib/data/mesh-tile.ts',
  'pipeline/lidar-raster/sfh_lidar',
  'pipeline/lidar-raster/pyproject.toml',
  'pipeline/lidar-raster/uv.lock'
];

/**
 * The derivation code of the `ground` command, recorded in the ground-surface artifact: the step
 * and its reuse, the extent and thresholds, the inputs' record, the land, pier and lake masks and
 * the land read they share with the clip, the grid's codec, and the Python composer with the
 * decoder it reads the point cloud through and their lock. version.test walks the step's imports
 * so a module outside `pipeline/` it runs cannot be left out.
 */
export const GROUND_CODE_PATHS: string[] = [
  'pipeline/steps/ground.ts',
  'pipeline/steps/ground-reuse.ts',
  'pipeline/ground-config.ts',
  'pipeline/lib/ground/artifact.ts',
  'pipeline/lib/ground/masks.ts',
  'pipeline/sources/land.ts',
  'src/lib/data/ground-codec.ts',
  'pipeline/lidar-raster/sfh_ground',
  'pipeline/lidar-raster/sfh_lidar',
  'pipeline/lidar-raster/pyproject.toml',
  'pipeline/lidar-raster/uv.lock'
];

/**
 * The derivation code of the `decks` command, recorded in the bridge-decks artifact: the step and
 * its reuse, the thresholds, the runs and lines (`pipeline/lib/decks` less land.ts and sides.ts,
 * which `build` runs), the roads' read, the named structures, the tile bounds, the codec's lists,
 * and the Python that reads the heights with the decoder it reads the point cloud through and their
 * lock. Not covered: the grid's extent, which is hashed with DECKS. Nothing of the ground surface
 * is here: that is mended with these decks. version.test walks the step's imports so a module
 * outside `pipeline/` it runs cannot be left out.
 */
export const DECKS_CODE_PATHS: string[] = [
  'pipeline/steps/decks.ts',
  'pipeline/steps/decks-reuse.ts',
  'pipeline/decks-config.ts',
  'pipeline/lib/decks',
  'pipeline/sources/overture-roads.ts',
  'pipeline/sources/land.ts',
  'pipeline/structures.ts',
  'src/lib/data/decks-codec.ts',
  'pipeline/lidar-raster/sfh_decks',
  'pipeline/lidar-raster/sfh_lidar',
  'pipeline/lidar-raster/pyproject.toml',
  'pipeline/lidar-raster/uv.lock'
];

/**
 * The derivation code of the `fronts` command, recorded in the building-fronts artifact: the step
 * and its reuse, the fronts library, the thresholds, the photo readings, the guess model with its
 * lock, the towers' files and their reader (a building one draws or replaces has no front), the
 * boxes' rendering the roof heights come from, the addresses it alone reads, the shapes and blocks
 * it uses, and the ground's codec and ring test. FRONTS_NOT_CODE is left out. version.test walks
 * the step's imports and names the shared infrastructure that is not here, so no other module can
 * be left out.
 */
export const FRONTS_CODE_PATHS = [
  'pipeline/steps/fronts.ts',
  'pipeline/steps/fronts-reuse.ts',
  'pipeline/lib/fronts',
  'pipeline/fronts',
  'pipeline/fronts-model',
  'pipeline/fronts-config.ts',
  'pipeline/towers',
  'pipeline/lib/towers/drawn.ts',
  'pipeline/lib/towers/review-form.ts',
  'pipeline/lib/towers/shape.ts',
  'pipeline/lib/towers/items',
  'pipeline/steps/render-boxes.ts',
  'pipeline/sql/76_render_boxes.sql',
  'pipeline/config/map-sql-vars.ts',
  'pipeline/sources/normalise-addresses.ts',
  'pipeline/geom.ts',
  'pipeline/lib/road-lots.ts',
  'src/lib/data/ground-codec.ts',
  'src/lib/solids/rings.ts',
  'src/lib/generator/poly.ts',
  'src/lib/generator/constants.ts'
];
/** Texts and tests under FRONTS_CODE_PATHS: no record depends on them. */
const FRONTS_NOT_CODE = [
  'pipeline/fronts/README.md',
  'pipeline/fronts/guide.md',
  'pipeline/fronts-model/tests',
  'pipeline/towers/README.md'
];

/**
 * The derivation code of the `outlines` command, recorded in the building-outlines artifact: the
 * step and its reuse, the outlines' library, the thresholds, the LiDAR reader and the fit it shares
 * with `boxes`, the shapes and the points inside them, the reading of the sources and the land, and
 * the SQL up to the clip with its settings, which makes the mapped outlines, their pieces and the
 * lots. The answers and the moves are hashed apart, by what they say. version.test walks the step's
 * imports and names what is not here.
 */
export const OUTLINES_CODE_PATHS = [
  'pipeline/steps/outlines.ts',
  'pipeline/steps/outlines-reuse.ts',
  'pipeline/lib/outlines',
  'pipeline/outlines-config.ts',
  'pipeline/lib/lidar',
  'pipeline/lib/lidar-named.ts',
  'pipeline/boxes-config.ts',
  'pipeline/geom.ts',
  'pipeline/project-records/union-find.ts',
  'pipeline/lib/road-lots.ts',
  'pipeline/lib/fronts/place.ts',
  'pipeline/config/shared.ts',
  'pipeline/lib/roofs/polygons.ts',
  'pipeline/sources/normalise.ts',
  'pipeline/sources/land.ts',
  'pipeline/sql/05_macros.sql',
  'pipeline/sql/10_parcels.sql',
  'pipeline/sql/30_buildings.sql',
  'pipeline/sql/35_outlines.sql',
  'pipeline/sql/40_heights.sql',
  'pipeline/sql/45_land.sql',
  'pipeline/sql/50_clip.sql'
];

/**
 * The Python that decides a tile's points and footprints, and the packages it runs with: what a
 * tile's folder under roofs-work is keyed on. The decode (roofjson.py) is not here: a tile's kept
 * rows are keyed on ROOF_FITS_CODE_PATHS, which has it. version.test follows the imports.
 */
export const ROOF_POINTS_CODE_PATHS = [
  'pipeline/lidar-raster/sfh_lidar/__init__.py',
  'pipeline/lidar-raster/sfh_lidar/roofpoints.py',
  'pipeline/lidar-raster/sfh_lidar/rasterize.py',
  'pipeline/lidar-raster/sfh_lidar/ept.py',
  'pipeline/lidar-raster/sfh_lidar/canopy.py',
  'pipeline/lidar-raster/pyproject.toml',
  'pipeline/lidar-raster/uv.lock'
];

/** The Python of `roofs grade`: the whole package, as the grade reads its own module too. */
const ROOF_GRADE_CODE_PATHS = [
  'pipeline/lidar-raster/sfh_lidar',
  'pipeline/lidar-raster/pyproject.toml',
  'pipeline/lidar-raster/uv.lock'
];

const exclusions = (excludes: string[]): string[] => excludes.map((e) => `:(exclude)${e}`);

/** Reads only: `git status` else takes the index's lock to refresh it, and a commit then fails. */
async function git(root: string, args: string[]): Promise<string> {
  const r = await run('git', ['--no-optional-locks', ...args], { cwd: root, input: '' });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

export async function dirtyLines(
  repoRoot: string,
  paths: readonly string[],
  specs: string[]
): Promise<string[]> {
  const status = await git(repoRoot, ['status', '--porcelain', '--', ...paths, ...specs]);
  return status.split('\n').filter((l) => l.trim() !== '');
}

/**
 * sha256 of the `git ls-tree -r HEAD` listing (mode, type, blob hash, path) of `paths`, minus
 * `excludes` (each a path and everything under it). When those paths have uncommitted changes
 * (same excludes), the sha256 of `git diff HEAD` and of each untracked file is appended, so
 * uncommitted code hashes differently from the committed tree.
 */
export async function treeHash(
  repoRoot: string,
  paths: readonly string[],
  excludes: string[]
): Promise<string> {
  const notCode = (f: string): boolean => excludes.some((e) => f === e || f.startsWith(`${e}/`));
  const specs = exclusions(excludes);
  const listing = (await git(repoRoot, ['ls-tree', '-r', '-z', 'HEAD', '--', ...paths]))
    .split('\0')
    .filter((line) => line !== '' && !notCode(line.slice(line.indexOf('\t') + 1)))
    .sort();
  let out = sha256(listing.join('\n'));
  if ((await dirtyLines(repoRoot, paths, specs)).length === 0) return out;
  const diff = await git(repoRoot, ['diff', 'HEAD', '--', ...paths, ...specs]);
  out += sha256(diff);
  const untracked = (
    await git(repoRoot, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...paths,
      ...specs
    ])
  )
    .split('\0')
    .filter(Boolean)
    .sort();
  for (const f of untracked) out += sha256(fs.readFileSync(path.join(repoRoot, f)));
  return out;
}

/**
 * The boxes derivation code: a full sha256 hex of the `treeHash` of BOXES_CODE_PATHS,
 * uncommitted changes included (ruling F5). Recorded in the building-boxes artifact.
 */
export async function boxesCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, BOXES_CODE_PATHS, []));
}

/**
 * The solids derivation code: a full sha256 hex of the `treeHash` of SOLIDS_CODE_PATHS,
 * uncommitted changes included. Recorded in the building-solids artifact.
 */
export async function solidsCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, SOLIDS_CODE_PATHS, []));
}

/**
 * The roofs derivation code: a full sha256 hex of the `treeHash` of ROOF_FITS_CODE_PATHS,
 * uncommitted changes included. Recorded in the building-roof-fits artifact.
 */
export async function roofFitsCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, ROOF_FITS_CODE_PATHS, []));
}

/** The point stream's Python: a full sha256 hex of the `treeHash` of ROOF_POINTS_CODE_PATHS. */
export async function roofPointsCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, ROOF_POINTS_CODE_PATHS, []));
}

/** The Python of `roofs grade`: a full sha256 hex of the `treeHash` of ROOF_GRADE_CODE_PATHS. */
export async function roofGradeCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, ROOF_GRADE_CODE_PATHS, []));
}

/**
 * The ground derivation code: a full sha256 hex of the `treeHash` of GROUND_CODE_PATHS,
 * uncommitted changes included. Recorded in the ground-surface artifact.
 */
export async function groundCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, GROUND_CODE_PATHS, []));
}

/**
 * The decks' derivation code: a full sha256 hex of the `treeHash` of DECKS_CODE_PATHS less
 * land.ts and sides.ts, which only a build runs, uncommitted changes included. Recorded in the
 * bridge-decks artifact.
 */
export async function decksCodeHash(repoRoot: string): Promise<string> {
  const drawing = ['pipeline/lib/decks/land.ts', 'pipeline/lib/decks/sides.ts'];
  return sha256(await treeHash(repoRoot, DECKS_CODE_PATHS, drawing));
}

/**
 * The fronts derivation code: a full sha256 hex of the `treeHash` of FRONTS_CODE_PATHS less
 * FRONTS_NOT_CODE, uncommitted changes included. Recorded in the building-fronts artifact.
 */
export async function frontsCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, FRONTS_CODE_PATHS, FRONTS_NOT_CODE));
}

/**
 * The outlines derivation code: a full sha256 hex of the `treeHash` of OUTLINES_CODE_PATHS,
 * uncommitted changes included. Recorded in the building-outlines artifact.
 */
export async function outlinesCodeHash(repoRoot: string): Promise<string> {
  return sha256(await treeHash(repoRoot, OUTLINES_CODE_PATHS, []));
}

/**
 * The datasetVersion of `lock` with the code and hand-made files of the tree at `repoRoot`, read
 * as they are, committed or not: the same bytes give the same version.
 */
export function datasetVersion(
  repoRoot: string,
  lock: Lock,
  read: ReadFile = treeReader(repoRoot)
): string {
  return computeDatasetVersion({
    lock,
    simulation: groupKey(repoRoot, 'simulation', lock, read).key,
    map: groupKey(repoRoot, 'map', lock, read).key,
    manifestCode: sha256(
      canonicalJson(fileHashes(importClosure(repoRoot, MANIFEST_ENTRIES, read), read))
    )
  });
}

/** The datasetVersion this tree computes with its own lock. */
export async function treeDatasetVersion(repoRoot: string): Promise<string> {
  const lockPath = path.join(repoRoot, 'pipeline/sources.lock.json');
  if (!fs.existsSync(lockPath)) throw new Error(`no pipeline/sources.lock.json under ${repoRoot}`);
  return datasetVersion(repoRoot, readLock(lockPath));
}

/**
 * Every file but the lock whose bytes the dataset version covers: both groups' and the manifest's
 * code, sorted. A declared file may not be there.
 */
export function keyFiles(repoRoot: string): string[] {
  const read = treeReader(repoRoot);
  return [
    ...new Set([
      ...groupFiles(repoRoot, 'simulation', read),
      ...groupFiles(repoRoot, 'map', read),
      ...importClosure(repoRoot, MANIFEST_ENTRIES, read)
    ])
  ].sort();
}

/** Porcelain status lines of the files the version covers, the lock aside; empty = clean. */
export async function keyFilesDirty(repoRoot: string): Promise<string[]> {
  return dirtyLines(repoRoot, keyFiles(repoRoot), []);
}
