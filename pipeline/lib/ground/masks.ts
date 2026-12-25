/** Land, piers and lakes by tile, from the basemap: what the ground surface flattens by. */
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { landFeaturesFromTile } from '../../sources/land';
import { NodeFileSource } from '../pmtiles-file';

/** The zoom of the surface's own masks; the ground past its edge has coarser ones. */
const MASK_Z = 15;
/** The other kinds are the sea, pools, fountains, reefs and docks. */
const LAKE_KINDS = ['water', 'basin'];

/** One tile's polygons in lng/lat, outer ring first. They run a little past the tile. */
export interface MaskTile {
  x: number;
  y: number;
  land: number[][][][];
  piers: number[][][][];
  lakes: number[][][][];
}

type Polygons =
  { type: 'Polygon'; coordinates: number[][][] } | { type: string; coordinates: number[][][][] };

const polygonsOf = (g: Polygons) =>
  (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as number[][][][];

export function maskTile(
  tile: Pick<VectorTile, 'layers'>,
  x: number,
  y: number,
  z = MASK_Z
): MaskTile {
  const out: MaskTile = { x, y, land: [], piers: [], lakes: [] };
  for (const f of landFeaturesFromTile(tile, z, x, y)) {
    (f.layer === 'earth' ? out.land : out.piers).push(...polygonsOf(JSON.parse(f.geojson)));
  }
  const water = tile.layers.water;
  for (let i = 0; i < (water?.length ?? 0); i++) {
    const f = water.feature(i);
    if (f.type !== 3 || !LAKE_KINDS.includes(String(f.properties.kind))) continue;
    out.lakes.push(...polygonsOf(f.toGeoJSON(x, y, z).geometry as Polygons));
  }
  return out;
}

/** The masks of the tiles, of zoom `z`, in their order. One the basemap does not have is left out. */
export async function maskTiles(
  basemapPmtiles: string,
  tiles: { x: number; y: number }[],
  z = MASK_Z
): Promise<MaskTile[]> {
  const basemap = new PMTiles(new NodeFileSource(basemapPmtiles));
  const out: MaskTile[] = [];
  for (const { x, y } of tiles) {
    const t = await basemap.getZxy(z, x, y);
    if (t) out.push(maskTile(new VectorTile(new Pbf(new Uint8Array(t.data))), x, y, z));
  }
  return out;
}
