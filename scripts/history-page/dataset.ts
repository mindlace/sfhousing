/**
 * The dataset files the shapes read: the manifest, the parcel chunks and `buildings.pmtiles`.
 * From a directory (`pipeline/out/<v>`, a fixture), or from a published version over the network
 * by plain GETs of its public files, as `scripts/data-local.ts` does, into a cache outside the
 * repository; a file already in the cache is not fetched again (a version is immutable). The tile
 * file is checked against its header's length and each chunk against the manifest's count, so a
 * cut-short copy is refused rather than read as fewer buildings or lots.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ManifestSchema,
  manifestFiles,
  manifestUrl,
  type Manifest,
  type ManifestFile
} from '../../src/lib/data/manifest';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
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

/** The files the shapes need, by their place in the manifest. */
function neededFiles(manifest: Manifest): ManifestFile[] {
  return manifestFiles(manifest).filter(
    (f) => f.key === 'buildingsTiles' || f.key.startsWith('chunks.')
  );
}

async function fetchInto(base: string, url: string, name: string, dir: string): Promise<void> {
  const file = join(dir, name);
  if (existsSync(file)) return;
  const res = await fetch(`${base}${url}`);
  if (!res.ok) throw new Error(`fetch ${name} failed: ${res.status}`);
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
  const manifestIn = (folder: string): Manifest => {
    const m = ManifestSchema.parse(JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')));
    if (m.datasetVersion !== version)
      throw new Error(`the dataset at ${folder} is ${m.datasetVersion}, not ${version}`);
    return m;
  };
  let dir = opts.dir;
  if (dir === undefined) {
    if (!opts.from) throw new Error('datasetFiles: give a directory or an origin');
    const base = opts.from.replace(/\/$/, '');
    dir = join(opts.cache, version);
    await fetchInto(base, manifestUrl(version), 'manifest.json', dir);
    let fetched: Manifest;
    try {
      fetched = manifestIn(dir);
    } catch (e) {
      // Not kept in the cache, so that the next run asks again.
      rmSync(join(dir, 'manifest.json'));
      throw e;
    }
    for (const f of neededFiles(fetched)) await fetchInto(base, f.url, f.name, dir);
  }
  const root = dir;
  const manifest = manifestIn(root);
  const nameOf = new Map(neededFiles(manifest).map((f) => [f.key, f.name]));
  const chunkPath = new Map(
    manifest.chunks.map((c, i) => [c.cellId, nameOf.get(`chunks.${i}.url`)!])
  );
  const counts = new Map(manifest.chunks.map((c) => [c.cellId, c.parcelCount]));
  const tiles = join(root, nameOf.get('buildingsTiles')!);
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
