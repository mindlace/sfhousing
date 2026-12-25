/**
 * Adds the overpass's road (mini-decks.ts) to the committed basemap extract,
 * `raw/protomaps-basemap.pmtiles`, in place: run once, by hand, with tippecanoe and tile-join.
 * Refuses a file that already has it.
 *
 *   npx tsx pipeline/test/fixtures/mini/make-overpass.ts
 */
import { VectorTile } from '@mapbox/vector-tile';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { run } from '../../../lib/exec';
import { NodeFileSource, archiveTiles } from '../../../lib/pmtiles-file';
import { lngLatAt, OVERPASS, ROAD_ENDS_X } from './mini-decks';

const here = path.dirname(fileURLToPath(import.meta.url));
const basemap = path.join(here, 'raw/protomaps-basemap.pmtiles');
const [MIN_ZOOM, MAX_ZOOM] = [12, 15];
/** The street goes on past the deck's landing, to here. */
const ROAD_TO_X = 160;

/** The bounds and centre in a PMTiles version 3 header. */
const PLACE_BYTES = { from: 102, to: 127 };

const ROAD = { kind: 'major_road', kind_detail: 'primary', min_zoom: MIN_ZOOM };

/** Whether a road of the overpass's kind is a bridge at MAX_ZOOM: the extract itself has none. */
async function hasOverpass(file: string): Promise<boolean> {
  const archive = new PMTiles(new NodeFileSource(file));
  for (const [z, x, y] of await archiveTiles(file)) {
    if (z !== MAX_ZOOM) continue;
    const tile = await archive.getZxy(z, x, y);
    const { roads } = new VectorTile(new Pbf(new Uint8Array(tile!.data))).layers;
    for (let i = 0; i < (roads?.length ?? 0); i++) {
      const { kind_detail, is_bridge } = roads.feature(i).properties;
      if (is_bridge && kind_detail === ROAD.kind_detail) return true;
    }
  }
  return false;
}

async function tool(cwd: string, name: string, args: string[]): Promise<void> {
  const r = await run(name, args, { cwd });
  if (r.code !== 0) throw new Error(`${name} failed (${r.code}): ${r.stderr}`);
}

if (await hasOverpass(basemap)) {
  console.error(`${basemap} already has the overpass`);
  process.exit(1);
}
const pieces: [from: number, to: number, isBridge: boolean][] = [
  [ROAD_ENDS_X, OVERPASS.fromX, false],
  [OVERPASS.fromX, OVERPASS.toX, true],
  [OVERPASS.toX, ROAD_TO_X, false]
];
const lines = pieces.map(([from, to, isBridge]) =>
  JSON.stringify({
    type: 'Feature',
    properties: isBridge ? { ...ROAD, is_bridge: true } : ROAD,
    geometry: {
      type: 'LineString',
      coordinates: [lngLatAt(from, OVERPASS.y), lngLatAt(to, OVERPASS.y)]
    }
  })
);
// Relative names: tippecanoe and tile-join record their paths in the archive.
const work = fs.mkdtempSync(path.join(tmpdir(), 'sfh-overpass-'));
try {
  fs.copyFileSync(basemap, path.join(work, 'basemap.pmtiles'));
  fs.writeFileSync(path.join(work, 'overpass.geojsonseq'), lines.join('\n') + '\n');
  const zooms = ['-Z', String(MIN_ZOOM), '-z', String(MAX_ZOOM)];
  await tool(work, 'tippecanoe', [
    ...['-o', 'overpass.pmtiles', '-l', 'roads', ...zooms],
    ...['-T', 'min_zoom:int', '-T', 'is_bridge:bool', 'overpass.geojsonseq']
  ]);
  // -pk: tile-join otherwise skips tiles over 500 KB.
  await tool(work, 'tile-join', [
    ...['-pk', '-n', 'Protomaps Basemap', '-o', 'joined.pmtiles'],
    ...['basemap.pmtiles', 'overpass.pmtiles']
  ]);
  // tile-join gives the archive the whole world for bounds, and the map would ask for tiles the
  // extract does not have.
  const joined = fs.readFileSync(path.join(work, 'joined.pmtiles'));
  fs.readFileSync(basemap).copy(joined, PLACE_BYTES.from, PLACE_BYTES.from, PLACE_BYTES.to);
  fs.writeFileSync(basemap, joined);
  console.log(`added the overpass to ${basemap}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
