import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseManifest, type Manifest } from '../../src/lib/data/manifest';
import { addressFiles, contentUrls, namesUnder } from '../lib/content-address';
import type { Lock } from '../lib/lock';
import {
  CARS_BIN,
  CAR_ZONES_JSON,
  OPTIONS_BIN,
  PARCELS_BIN,
  POLICY_BIN
} from '../lib/scenario-files';
import type { ChunkOut } from './chunks';

/** Overture contributing datasets (spec §4.8, §4.12) -> SPDX licence. */
const OVERTURE_LICENSES: Record<string, string> = {
  OpenStreetMap: 'ODbL-1.0',
  'USGS Lidar': 'ODbL-1.0',
  'Microsoft ML Buildings': 'ODbL-1.0',
  'Esri Community Maps': 'CC-BY-4.0'
};
const OVERTURE_ATTRIBUTION = 'https://docs.overturemaps.org/attribution';
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Readable paths under the version: `/data/<v>/<name>`. */
export function versionAddress(v: string): (name: string) => string {
  return (name) => `/data/${v}/${name}`;
}

/**
 * The address by content of each file now under `outDir`, the dataset of version `v`. A file that
 * is not there (the tiles of a build that skipped them) has its readable path.
 */
export async function contentAddress(outDir: string, v: string): Promise<(name: string) => string> {
  const urls = contentUrls(await addressFiles(outDir, namesUnder(outDir)));
  const readable = versionAddress(v);
  return (name) => urls.get(name) ?? readable(name);
}

/** I12 manifest from the build outputs; validated with parseManifest before it is returned. */
export function buildManifest(a: {
  datasetVersion: string;
  /** The URL of a file by its name in the build's folder. */
  address: (name: string) => string;
  builtAt: string;
  lock: Lock;
  chunks: ChunkOut[];
  overtureContrib: { dataset: string; n: number }[];
  /** The build wrote `mesh-tiles.pmtiles`. */
  meshTiles?: boolean;
  /** The build wrote `terrain.pmtiles` and `ground.bin`. */
  ground?: boolean;
  /** The bounds of the ground grid, when the build wrote `decks.bin`. */
  decks?: [west: number, south: number, east: number, north: number] | null;
  /** The build wrote `transit.json`. */
  transit?: boolean;
  /** The build wrote all of `scenarios/fzp/{parcels.bin,projects.json,calibration.json}`. */
  scenarios?: boolean;
  /** The build wrote `scenarios/fzp/policy.bin`; only emitted with `scenarios`. */
  policy?: boolean;
  /** The build wrote `scenarios/fzp/options.bin`; only emitted with `scenarios`. */
  options?: boolean;
  /** The build wrote `scenarios/fzp/cars.bin` and `car-zones.json`; only emitted with `scenarios`. */
  cars?: boolean;
  warn?: (msg: string) => void;
}): Manifest {
  const { address } = a;
  const lockSources = [...a.lock.sources].sort((x, y) => cmp(x.id, y.id));
  const overture = a.lock.sources.find((s) => s.id === 'overture-buildings');
  const sources: Manifest['sources'] = lockSources.map((s) => ({
    id: s.id,
    ...(s.label !== undefined ? { label: s.label } : {}),
    url: s.homepage,
    retrievedAt: s.retrievedAt,
    license: s.license
  }));
  for (const { dataset } of [...a.overtureContrib].sort((x, y) => cmp(x.dataset, y.dataset))) {
    let license = OVERTURE_LICENSES[dataset];
    if (license === undefined) {
      license = 'ODbL-1.0';
      a.warn?.(`unknown Overture dataset '${dataset}': licence assumed ODbL-1.0`);
    }
    if (!overture)
      throw new Error('overture_contrib present but the lock has no overture-buildings');
    sources.push({
      id: `overture:${dataset}`,
      label: `${dataset} via Overture Maps`,
      url: OVERTURE_ATTRIBUTION,
      retrievedAt: overture.retrievedAt,
      license
    });
  }
  return parseManifest({
    datasetVersion: a.datasetVersion,
    builtAt: a.builtAt,
    sources,
    chunks: a.chunks.map((c) => ({
      cellId: c.cellId,
      bbox: c.bbox,
      url: address(c.path),
      parcelCount: c.parcelCount
    })),
    buildingsTiles: address('buildings.pmtiles'),
    ...(a.meshTiles ? { meshTiles: address('mesh-tiles.pmtiles') } : {}),
    ...(a.ground ? { terrain: address('terrain.pmtiles'), ground: address('ground.bin') } : {}),
    ...(a.decks ? { decks: { file: address('decks.bin'), bounds: a.decks } } : {}),
    basemapTiles: address('basemap.pmtiles'),
    glyphs: address('fonts/{fontstack}/{range}.pbf'),
    neighborhoods: address('neighborhoods.geojson'),
    ...(a.transit ? { transit: address('transit.json') } : {}),
    ...(a.scenarios
      ? {
          scenarios: {
            fzp: {
              parcels: address(PARCELS_BIN),
              projects: address('scenarios/fzp/projects.json'),
              calibration: address('scenarios/fzp/calibration.json'),
              ...(a.policy ? { policy: address(POLICY_BIN) } : {}),
              ...(a.options ? { options: address(OPTIONS_BIN) } : {}),
              ...(a.cars ? { cars: address(CARS_BIN), carZones: address(CAR_ZONES_JSON) } : {})
            }
          }
        }
      : {})
  });
}

/**
 * Write `<outDir>/manifest.json` with no whitespace; returns its size in bytes. `scratch` marks a
 * dataset built from a lock other than pipeline/sources.lock.json, which `upload` sends only to
 * local R2.
 */
export function writeManifest(
  outDir: string,
  m: Manifest,
  opts: { scratch?: boolean } = {}
): number {
  const buf = Buffer.from(JSON.stringify(opts.scratch ? { ...m, scratch: true } : m, null, 0));
  writeFileSync(join(outDir, 'manifest.json'), buf);
  return buf.length;
}
