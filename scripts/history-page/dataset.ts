/**
 * The dataset files the shapes read: the manifest, the parcel chunks and `buildings.pmtiles`.
 * From a directory (`pipeline/out/<v>`, a fixture), or from a published version over the network
 * by plain GETs of its public files, as `scripts/data-local.ts` does, into a cache outside the
 * repository; a file already in the cache is not fetched again (a version is immutable). The tile
 * file is checked against its header's length and each chunk against the manifest's count, so a
 * cut-short copy is refused rather than read as fewer buildings or lots.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ManifestSchema, type Manifest } from '../../src/lib/data/manifest';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import { collectDataPaths } from '../data-local';
import { checkWholeTiles } from './tiles';

export interface DatasetFiles {
  manifest: Manifest;
  /** A parcel chunk's JSON, by cell id. */
  chunk(cellId: string): unknown;
  /** A chunk's lot records; throws when they are not as many as the manifest says. */
  records(cellId: string): ParcelRecord[];
  /** The path of `buildings.pmtiles`. */
  tiles: string;
}

/** The path under `/data/<version>/` of a manifest URL. */
function relOf(url: string, version: string): string {
  const prefix = `/data/${version}/`;
  if (!url.startsWith(prefix)) throw new Error(`URL ${url} is outside version ${version}`);
  return url.slice(prefix.length);
}

/** The paths the shapes need, from the dataset's own list of its files. */
function neededPaths(manifest: Manifest, version: string): string[] {
  const wanted = new Set([
    relOf(manifest.buildingsTiles, version),
    ...manifest.chunks.map((c) => relOf(c.url, version))
  ]);
  return collectDataPaths(manifest, version).filter((rel) => wanted.has(rel));
}

async function fetchInto(base: string, version: string, rel: string, dir: string): Promise<void> {
  const file = join(dir, rel);
  if (existsSync(file)) return;
  const res = await fetch(`${base}/data/${version}/${rel}`);
  if (!res.ok) throw new Error(`fetch ${rel} failed: ${res.status}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
  renameSync(`${file}.part`, file);
}

/**
 * The dataset `version`, from `opts.dir` when given, else fetched from `opts.from` into
 * `<opts.cache>/<version>/`. Throws when the manifest names another version.
 */
export async function datasetFiles(
  version: string,
  opts: { from?: string; dir?: string; cache: string }
): Promise<DatasetFiles> {
  let dir = opts.dir;
  if (dir === undefined) {
    if (!opts.from) throw new Error('datasetFiles: give a directory or an origin');
    const base = opts.from.replace(/\/$/, '');
    dir = join(opts.cache, version);
    await fetchInto(base, version, 'manifest.json', dir);
    const manifest = ManifestSchema.parse(
      JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    );
    for (const rel of neededPaths(manifest, version)) await fetchInto(base, version, rel, dir);
  }
  const root = dir;
  const manifest = ManifestSchema.parse(
    JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
  );
  if (manifest.datasetVersion !== version)
    throw new Error(`the dataset at ${root} is ${manifest.datasetVersion}, not ${version}`);
  const chunkPath = new Map(manifest.chunks.map((c) => [c.cellId, relOf(c.url, version)]));
  const counts = new Map(manifest.chunks.map((c) => [c.cellId, c.parcelCount]));
  const tiles = join(root, relOf(manifest.buildingsTiles, version));
  await checkWholeTiles(tiles);
  const chunk = (cellId: string): unknown => {
    const rel = chunkPath.get(cellId);
    if (rel === undefined) throw new Error(`the manifest names no chunk ${cellId}`);
    return JSON.parse(readFileSync(join(root, rel), 'utf8'));
  };
  return {
    manifest,
    chunk,
    records(cellId) {
      const records = decodeParcelChunk(chunk(cellId));
      if (records.length !== counts.get(cellId))
        throw new Error(
          `chunk ${cellId} holds ${records.length} lots, the manifest says ${counts.get(cellId)}`
        );
      return records;
    },
    tiles
  };
}

/** The version a dataset directory holds, from its manifest. */
export function versionOfDir(dir: string): string {
  return ManifestSchema.parse(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')))
    .datasetVersion;
}
