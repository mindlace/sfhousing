// The objects that the work of the `boxes` step gets, one a building, read from the database: all of
// the city that a building's boxes depend on is in its object.
import { BOXES } from '../../boxes-config.js';
import { fromGeoJson, type Ring } from '../../geom.js';
import type { Duck } from '../duck.js';
import type { NamedLidar } from '../lidar-named.js';
import { clusterBuildings } from '../lidar/clusters.js';
import type { Part } from '../lidar/parts.js';
import type { Footprint } from '../lidar/register.js';
import { tileIndexOf } from '../lidar/tile.js';
import { boundsOf, NearIndex } from '../near-index.js';
import { windowOf, type BoxesInput } from './work.js';

/** 31 m: the street-facing test looks frontStreetM from a wall of the building. */
const STREETS_WITHIN_M = BOXES.frontStreetM + 1;
/** The cells of the index of streets. */
const STREET_CELL_M = 64;

/**
 * Public centrelines, the street-facing test's streets: the R2s layer exclusions of
 * 55_road_lots.sql (docs/dev/pipeline.md, Road-like lots).
 */
const PUBLIC_STREETS = `SELECT ST_AsGeoJSON(geom) AS g FROM src_streets
  WHERE geom IS NOT NULL
    AND coalesce(layer, '') NOT IN ('FREEWAYS', 'PRIVATE', 'PRIVATE_PARKING', 'PAPER_WATER')
    AND coalesce(layer, '') NOT LIKE 'PARKS%'
  ORDER BY cnn, ST_AsHEXWKB(geom)`;

function linesOf(g: string): Ring[] {
  const j = JSON.parse(g) as { type: string; coordinates: number[][] | number[][][] };
  const ring = (c: number[][]): Ring => c.map(([x, y]): [number, number] => [x, y]);
  if (j.type === 'LineString') return [ring(j.coordinates as number[][])];
  if (j.type === 'MultiLineString') return (j.coordinates as number[][][]).map(ring);
  return [];
}

export interface CityBoxes {
  /** By laser tile, then id. */
  items: { id: string; input: BoxesInput }[];
  /** Each building's group (`clusterBuildings`). */
  clusterOf: ReadonlyMap<string, string>;
}

/** Each building's parts, moved as its Overture outline was, whichever outline it has now. */
async function loadParts(db: Duck): Promise<Map<string, Part[]>> {
  const rows = await db.all<{
    id: string;
    building_id: string;
    height: number | null;
    min_height: number | null;
    roof_shape: string | null;
    roof_height: number | null;
    g: string;
  }>(`
    SELECT id, building_id, height, min_height, roof_shape, roof_height, ST_AsGeoJSON(g) AS g
    FROM (
      SELECT p.*, CASE WHEN m.dx IS NULL OR m.dy IS NULL
               THEN error('no move for the parts of ' || p.building_id)
               ELSE ST_CollectionExtract(ST_MakeValid(ST_Affine(
                 ST_Transform(p.geom::GEOMETRY, 'EPSG:4326', 'EPSG:7131', always_xy := true),
                 1, 0, 0, 1, m.dx, m.dy)), 3) END AS g
      FROM src_overture_parts p LEFT JOIN src_outlines m ON m.bid = p.building_id
      WHERE p.building_id IN (SELECT bid FROM buildings)
    )
    WHERE NOT ST_IsEmpty(g)
    ORDER BY building_id, id`);
  const partsOf = new Map<string, Part[]>();
  for (const p of rows) {
    const list = partsOf.get(p.building_id) ?? [];
    list.push({
      id: p.id,
      buildingId: p.building_id,
      shape: fromGeoJson(p.g),
      heightM: p.height,
      minHeightM: p.min_height,
      roofShape: p.roof_shape,
      roofHeightM: p.roof_height
    });
    partsOf.set(p.building_id, list);
  }
  return partsOf;
}

/** The public lines whose box is within STREETS_WITHIN_M of a building's extent. */
async function streetsNear(db: Duck): Promise<(fp: Footprint) => Ring[]> {
  const rows = await db.all<{ g: string }>(PUBLIC_STREETS);
  const lines = rows.flatMap((r) => linesOf(r.g));
  const index = new NearIndex<number>(STREET_CELL_M);
  lines.forEach((line, i) => index.add(String(i), boundsOf(line), i));
  return ({ shape }) =>
    index
      .near([boundsOf(shape.flat(2), STREETS_WITHIN_M)], [])
      .sort((a, b) => a - b)
      .map((i) => lines[i]);
}

/**
 * Every building of a database where 50_clip.sql ran on the outlines that the `outlines` command
 * placed at the survey (`src_outlines`).
 */
export async function boxesInputs(db: Duck, lidar: NamedLidar | null): Promise<CityBoxes> {
  const placed = await db.all("SELECT 1 FROM duckdb_tables() WHERE table_name = 'src_outlines'");
  if (placed.length === 0)
    throw new Error('no outlines placed at the survey: run npm run pipeline -- outlines');
  const buildings = await db.all<{ bid: string; g: string; h: number; b: number; hs: number }>(
    `SELECT bid, ST_AsGeoJSON(geom) AS g, height_m AS h, base_m AS b, hs FROM buildings
     ORDER BY bid`
  );
  const partsOf = await loadParts(db);
  const nearTo = await streetsNear(db);
  const items = buildings.map(({ bid, g, h, b, hs }) => {
    const footprint = { bid, shape: fromGeoJson(g), heightM: h, baseM: b, hs };
    const parts = partsOf.get(bid) ?? [];
    const window = windowOf(footprint, parts);
    const input: BoxesInput = {
      footprint,
      groupHasHeights: false,
      parts,
      streets: nearTo(footprint),
      tiles: lidar?.touched(window) ?? []
    };
    return { id: bid, input, at: tileIndexOf(window.x0, window.y0) };
  });
  // A stable sort: the ids stay in order in a tile. Each tile is then decoded once or so.
  items.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  return {
    items: items.map(({ id, input }) => ({ id, input })),
    clusterOf: await clusterBuildings(db)
  };
}
