import { execFile } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { GRID_EXTENT, lngLatToGrid } from '../../src/lib/data/mesh-grid';
import { BOXES } from '../boxes-config';
import { FONT_STACKS, type BBOX } from '../config/map';
import { BuildError } from '../lib/build-error';
import type { Duck } from '../lib/duck';
import { run } from '../lib/exec';
import { rawPath, type Lock } from '../lib/lock';
import { NodeFileSource } from '../lib/pmtiles-file';

export const BUILDINGS_PMTILES = 'buildings.pmtiles';
/** What tippecanoe is given for them (with `split`, for z12 and z13), in the work folder. */
export const BUILDINGS_INPUT = 'buildings.geojsonseq';

interface ExportRow {
  parcel_id: string | null;
  height_m: number;
  base_m: number;
  hs: number;
  geojson4326: string;
}

interface RenderExportRow extends ExportRow {
  src: string;
  ground_m: number | null;
  ground_min_m: number | null;
}

/** The buildings layer's attributes and tippecanoe types (`-y`, `-T`), in argument order. */
const TODAY_FIELDS: [string, string][] = [
  ['parcelId', 'string'],
  ['heightM', 'float'],
  ['baseM', 'float'],
  ['hs', 'int']
];
/** The z14+ render boxes' extra attributes. */
const SPLIT_FIELDS: [string, string][] = [
  ['src', 'string'],
  ['groundM', 'float'],
  ['groundMinM', 'float']
];

/** tippecanoe's tile-too-big reports: `tile z/x/y size is N …` or `… has N features, …`. */
const TILE_REPORT = /(?:^|\s)tile (\d+)\/\d+\/\d+ (?:size is \d+|has \d+ features)/;

/**
 * How many of tippecanoe's tile-too-big reports in `stderr` are at zoom `minZoom` or above. With
 * `--drop-smallest-as-needed` each such report means features of that tile were dropped to fit.
 */
export function tileDropReports(stderr: string, minZoom: number): number {
  let n = 0;
  for (const line of stderr.split(/[\r\n]/)) {
    const m = TILE_REPORT.exec(line);
    if (m && Number(m[1]) >= minZoom) n++;
  }
  return n;
}

/** tippecanoe's stored (gzip) tile limit for the buildings archive without the boxes artifact. */
const MAX_TILE_BYTES = 400_000;

/**
 * The limit of the second low_export run (z13) and of the z14+ render boxes run. The first live
 * build (2026-11-14) put 13 of 52 z14 tiles over 400 KB (largest 680 KB, downtown; z15 at most
 * 209 KB), so 400 KB dropped boxes there (V37); at 400 KB z13 also lost most of the small houses
 * (63,820 parcels of z14's 151,172). z12 needs its own run at MAX_TILE_BYTES: main's z12 tiles
 * already exceed 400 KB and drop their smallest buildings, and at 1 MB the z12 bytes doubled
 * (V11's first paint). A z14 tile over this limit still fails V37: the next step is
 * `BOXES.splitZoom` 15, not a higher limit.
 */
export const SPLIT_MAX_TILE_BYTES = 1_000_000;

/**
 * The SQL condition for a `low_export` row that is part, on no lot, of a building the solids
 * artifact draws from its shape file or of one such a building replaces, from the artifact's
 * pieces.parquet. A reader draws the tower at z12 and z13 and leaves its lots' old boxes out by
 * parcel id, which this part has not: `writeBuildingsTiles` leaves these rows out, and
 * mesh-tiles.ts looks for them in that input and in the archive.
 */
export function isTowerOnNoLot(solidPieces: string): string {
  const file = `'${solidPieces.replaceAll("'", "''")}'`;
  return `(parcel_id IS NULL AND bid IN (
    SELECT bid FROM read_parquet(${file}) WHERE method = 'modelled' OR replaced))`;
}

/**
 * Write buildings.geojsonseq (workDir) and tile it to outDir/buildings.pmtiles, one `buildings`
 * layer at z12–15.
 * - Without `split` (no building-boxes artifact): buildings_export only, exactly as before the
 *   boxes work (same input bytes and tippecanoe arguments).
 * - With `split`: three tippecanoe runs joined by tile-join. buildings.geojsonseq holds
 *   low_export below the split, z12–13 (a parts building as its render boxes, every other
 *   building as buildings_export; tippecanoe minzoom/maxzoom per feature, today's four
 *   properties), less the towers' parts on no lot when `solidPieces`, the solids artifact's
 *   pieces.parquet, is given (`isTowerOnNoLot`; the solids need the boxes, so never without
 *   `split`), tiled twice: z12 under MAX_TILE_BYTES, z13 up to the split under
 *   SPLIT_MAX_TILE_BYTES.
 *   boxes.geojsonseq holds render_export from the split (`splitZoom`, default `BOXES.splitZoom`)
 *   to z15, which adds `src`, `groundM` and `groundMinM` (each left out when null), tiled under
 *   `maxTileBytes` (default SPLIT_MAX_TILE_BYTES). Returns how many z14+ tiles the runs reported
 *   over their limits (they then drop their smallest features); 0 without split.
 */
export async function writeBuildingsTiles(
  db: Duck,
  outDir: string,
  workDir: string,
  opts: {
    split?: boolean;
    maxTileBytes?: number;
    solidPieces?: string;
    splitZoom?: number;
  } = {},
  deps: { run: typeof run } = { run }
): Promise<{ dropsAtSplit: number }> {
  const split = opts.split ?? false;
  const splitZoom: number = opts.splitZoom ?? BOXES.splitZoom;
  const kept = opts.solidPieces ? `WHERE NOT ${isTowerOnNoLot(opts.solidPieces)}` : '';
  const rows = await db.all<ExportRow>(
    split
      ? `SELECT parcel_id, height_m, base_m, hs, geojson4326 FROM low_export ${kept} ORDER BY parcel_id NULLS LAST, bid, k`
      : 'SELECT parcel_id, height_m, base_m, hs, geojson4326 FROM buildings_export ORDER BY parcel_id NULLS LAST, bid'
  );
  const lines = rows.map((r) => {
    const properties: Record<string, unknown> = {};
    if (r.parcel_id !== null) properties.parcelId = r.parcel_id;
    properties.heightM = r.height_m;
    properties.baseM = r.base_m;
    properties.hs = r.hs;
    const geometry = JSON.parse(r.geojson4326);
    return JSON.stringify(
      split
        ? {
            type: 'Feature',
            tippecanoe: { minzoom: 12, maxzoom: splitZoom - 1 },
            properties,
            geometry
          }
        : { type: 'Feature', properties, geometry }
    );
  });
  const boxLines: string[] = [];
  if (split) {
    const boxes = await db.all<RenderExportRow>(
      `SELECT parcel_id, height_m, base_m, hs, src, ground_m, ground_min_m, geojson4326
       FROM render_export ORDER BY parcel_id NULLS LAST, bid, k`
    );
    for (const r of boxes) {
      const properties: Record<string, unknown> = {};
      if (r.parcel_id !== null) properties.parcelId = r.parcel_id;
      properties.heightM = r.height_m;
      properties.baseM = r.base_m;
      properties.hs = r.hs;
      properties.src = r.src;
      if (r.ground_m !== null) properties.groundM = r.ground_m;
      if (r.ground_min_m !== null) properties.groundMinM = r.ground_min_m;
      boxLines.push(
        JSON.stringify({
          type: 'Feature',
          tippecanoe: { minzoom: splitZoom, maxzoom: 15 },
          properties,
          geometry: JSON.parse(r.geojson4326)
        })
      );
    }
  }
  mkdirSync(outDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, BUILDINGS_INPUT), lines.join('\n') + '\n');
  // tippecanoe records its output/input paths in the metadata (name, description,
  // generator_options): run it in workDir with relative names so the archive is reproducible.
  const fields = split ? [...TODAY_FIELDS, ...SPLIT_FIELDS] : TODAY_FIELDS;
  const tile = async (
    output: string,
    input: string,
    maxBytes: number,
    [minZoom, maxZoom]: [number, number] = [12, 15]
  ) => {
    const r = await deps.run(
      'tippecanoe',
      [
        '-o',
        output,
        '-l',
        'buildings',
        '-Z',
        String(minZoom),
        '-z',
        String(maxZoom),
        ...fields.flatMap(([name]) => ['-y', name]),
        ...fields.flatMap(([name, type]) => ['-T', `${name}:${type}`]),
        '--drop-smallest-as-needed',
        `--maximum-tile-bytes=${maxBytes}`,
        '--no-simplification-of-shared-nodes',
        '--force',
        input
      ],
      { cwd: workDir, input: '' }
    );
    if (r.code !== 0) throw new Error(`tippecanoe failed (${r.code}): ${r.stderr}`);
    return r;
  };
  let dropsAtSplit = 0;
  if (!split) {
    await tile(BUILDINGS_PMTILES, BUILDINGS_INPUT, opts.maxTileBytes ?? MAX_TILE_BYTES);
  } else {
    writeFileSync(join(workDir, 'boxes.geojsonseq'), boxLines.join('\n') + '\n');
    const parts = ['buildings-z12.pmtiles', 'buildings-z13.pmtiles', 'buildings-high.pmtiles'];
    const [z12, z13, boxes] = parts;
    await tile(z12, BUILDINGS_INPUT, MAX_TILE_BYTES, [12, 12]);
    const low = await tile(z13, BUILDINGS_INPUT, SPLIT_MAX_TILE_BYTES, [13, splitZoom - 1]);
    const high = await tile(boxes, 'boxes.geojsonseq', opts.maxTileBytes ?? SPLIT_MAX_TILE_BYTES, [
      splitZoom,
      15
    ]);
    dropsAtSplit = tileDropReports(low.stderr, 14) + tileDropReports(high.stderr, 14);
    // -pk: tile-join otherwise skips tiles over 500 KB.
    const j = await deps.run('tile-join', ['-pk', '-f', '-o', 'buildings.pmtiles', ...parts], {
      cwd: workDir,
      input: ''
    });
    if (j.code !== 0) throw new Error(`tile-join failed (${j.code}): ${j.stderr}`);
    for (const f of parts) rmSync(join(workDir, f), { force: true });
  }
  if (resolve(workDir) !== resolve(outDir)) {
    const built = join(workDir, 'buildings.pmtiles');
    copyFileSync(built, join(outDir, 'buildings.pmtiles'));
    rmSync(built);
  }
  return { dropsAtSplit };
}

/** outDir/basemap.pmtiles: the locked protomaps archive, copied byte for byte. */
export function writeBasemap(rawFile: string, outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  copyFileSync(rawFile, join(outDir, 'basemap.pmtiles'));
}

/**
 * Lay the font sources out as `<dir>/<Stack Name>/<range>.pbf` + `OFL.txt` for installFonts.
 * The fixture lists the files individually (`protomaps-fonts/<path>`); the live lock has one
 * `protomaps-fonts.tar.gz` (basemaps-assets at the pinned commit) whose `fonts/` is extracted.
 */
export async function materialiseFonts(
  lock: Lock,
  rawDir: string,
  byName: boolean,
  dir: string
): Promise<void> {
  const entry = lock.sources.find((s) => s.id === 'protomaps-fonts');
  if (!entry) throw new BuildError('lock has no protomaps-fonts entry');
  const tarball = entry.files.find((f) => f.name.endsWith('.tar.gz'));
  if (tarball) {
    const extract = join(dir, '.extract');
    mkdirSync(extract, { recursive: true });
    const r = await run('tar', ['-xzf', rawPath(rawDir, tarball, byName), '-C', extract]);
    if (r.code !== 0) throw new BuildError(`tar extraction of ${tarball.name} failed: ${r.stderr}`);
    const [root] = readdirSync(extract);
    const fonts = root ? join(extract, root, 'fonts') : '';
    if (!root || !existsSync(fonts))
      throw new BuildError(`${tarball.name} has no fonts/ directory`);
    cpSync(fonts, dir, { recursive: true });
    rmSync(extract, { recursive: true, force: true });
    return;
  }
  for (const f of entry.files) {
    const dst = join(dir, f.name.replace(/^protomaps-fonts\//, ''));
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(rawPath(rawDir, f, byName), dst);
  }
}

/**
 * Copy <root>/<Stack Name>/*.pbf to outDir/fonts/<NoSpaceName>/ and <root>/OFL.txt to
 * outDir/fonts/OFL.txt (the OFL travels with the glyphs); returns the stack names written.
 */
export function installFonts(fontsRoot: string, outDir: string): string[] {
  const ofl = join(fontsRoot, 'OFL.txt');
  if (!existsSync(ofl)) throw new Error(`font licence missing: ${ofl}`);
  mkdirSync(join(outDir, 'fonts'), { recursive: true });
  copyFileSync(ofl, join(outDir, 'fonts', 'OFL.txt'));
  const written: string[] = [];
  for (const [src, dst] of Object.entries(FONT_STACKS)) {
    const srcDir = join(fontsRoot, src);
    if (!existsSync(srcDir)) throw new Error(`font stack missing: ${srcDir}`);
    const dstDir = join(outDir, 'fonts', dst);
    mkdirSync(dstDir, { recursive: true });
    for (const f of readdirSync(srcDir).filter((n) => n.endsWith('.pbf'))) {
      copyFileSync(join(srcDir, f), join(dstDir, f));
    }
    written.push(dst);
  }
  return written;
}

function tileBytes(file: string, z: number, x: number, y: number): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(
      'pmtiles',
      ['tile', file, String(z), String(x), String(y)],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => {
        // An absent tile exits 0 with empty stdout; a real failure rejects.
        if (err) reject(new Error(`pmtiles tile ${z}/${x}/${y} failed: ${err.message}`));
        else resolve(stdout.length);
      }
    );
  });
}

/** Σ stored (gzip) bytes of the z12 tiles covering bbox (spec §4.9 V11). Absent tiles count 0. */
export async function z12TileBytes(pmtilesFile: string, bbox: typeof BBOX): Promise<number> {
  const z = 12;
  const n = 2 ** z;
  const tx = (lng: number) => Math.floor(((lng + 180) / 360) * n);
  const ty = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  };
  const [x0, x1, y0, y1] = [tx(bbox.w), tx(bbox.e), ty(bbox.n), ty(bbox.s)];
  let total = 0;
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) total += await tileBytes(pmtilesFile, z, x, y);
  }
  return total;
}

/** The decoded `buildings` layer of each z tile over bbox that has one, by `z/x/y`. */
async function* buildingsLayers(pmtilesFile: string, z: number, bbox: typeof BBOX) {
  const n = 2 ** z;
  const tx = (lng: number) => Math.floor(((lng + 180) / 360) * n);
  const ty = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  };
  const archive = new PMTiles(new NodeFileSource(pmtilesFile));
  for (let x = tx(bbox.w); x <= tx(bbox.e); x++) {
    for (let y = ty(bbox.n); y <= ty(bbox.s); y++) {
      const t = await archive.getZxy(z, x, y);
      const layer = t && new VectorTile(new Pbf(new Uint8Array(t.data))).layers.buildings;
      if (layer) yield { address: `${z}/${x}/${y}`, x, y, layer };
    }
  }
}

const hasParcel = (id: unknown): boolean => id !== undefined && id !== null;

/**
 * The parcelId values of the decoded `buildings` features of each z tile over bbox, by `z/x/y`: a
 * tile's own and those whose polygons reach over its edge. A tile with none is not listed.
 */
export async function parcelIdsByTile(
  pmtilesFile: string,
  z: number,
  bbox: typeof BBOX
): Promise<Map<string, Set<string>>> {
  const tiles = new Map<string, Set<string>>();
  for await (const { address, layer } of buildingsLayers(pmtilesFile, z, bbox)) {
    const ids = new Set<string>();
    for (let i = 0; i < layer.length; i++) {
      const id = layer.feature(i).properties.parcelId;
      if (hasParcel(id)) ids.add(String(id));
    }
    if (ids.size) tiles.set(address, ids);
  }
  return tiles;
}

/** A shape of the buildings tiles or their input that has no parcel id. */
export interface NoLotShape {
  heightM: number;
  baseM: number;
  /** In z15 grid steps. */
  rings: [number, number][][];
}

export interface NoLotPolygon extends NoLotShape {
  /** Its tile, `z/x/y`. */
  address: string;
}

/** The rings of a GeoJSON polygon or multipolygon, in z15 grid steps. */
export function gridRings(geojson: string): [number, number][][] {
  const { type, coordinates } = JSON.parse(geojson) as
    | { type: 'Polygon'; coordinates: [number, number][][] }
    | { type: 'MultiPolygon'; coordinates: [number, number][][][] };
  const rings = type === 'Polygon' ? coordinates : coordinates.flat();
  return rings.map((ring) => ring.map(([lng, lat]) => lngLatToGrid(lng, lat)));
}

/** The shapes on no lot in BUILDINGS_INPUT, as `writeBuildingsTiles` left it in its work folder. */
export function noLotShapes(inputFile: string): NoLotShape[] {
  const shapes: NoLotShape[] = [];
  for (const line of readFileSync(inputFile, 'utf8').trimEnd().split('\n')) {
    const { properties, geometry } = JSON.parse(line);
    if (hasParcel(properties.parcelId)) continue;
    const { heightM, baseM } = properties;
    shapes.push({ heightM, baseM, rings: gridRings(JSON.stringify(geometry)) });
  }
  return shapes;
}

/** The polygons on no lot in the z tiles over bbox, each tile's own copy where one is in two. */
export async function noLotPolygons(
  pmtilesFile: string,
  z: number,
  bbox: typeof BBOX
): Promise<NoLotPolygon[]> {
  const polygons: NoLotPolygon[] = [];
  const across = 2 ** (15 - z) * GRID_EXTENT;
  for await (const { address, x, y, layer } of buildingsLayers(pmtilesFile, z, bbox)) {
    const steps = across / layer.extent;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      const { parcelId, heightM, baseM } = feature.properties;
      if (hasParcel(parcelId)) continue;
      const rings = feature
        .loadGeometry()
        .map((ring) =>
          ring.map((p): [number, number] => [x * across + p.x * steps, y * across + p.y * steps])
        );
      polygons.push({ address, heightM: Number(heightM), baseM: Number(baseM), rings });
    }
  }
  return polygons;
}

/** Distinct parcelId values over every z tile of bbox: how many parcels the zoom still draws. */
export async function parcelIdsAtZoom(
  pmtilesFile: string,
  z: number,
  bbox: typeof BBOX
): Promise<number> {
  const tiles = await parcelIdsByTile(pmtilesFile, z, bbox);
  return new Set([...tiles.values()].flatMap((ids) => [...ids])).size;
}
