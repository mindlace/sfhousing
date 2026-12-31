// What the assembly reads of a range of buildings: their render pieces, the lots those name and
// their roof fits, from the tables `loadSolidsDb` makes and the locked fits.
import { lngLatToGrid } from '../../../src/lib/data/mesh-grid.js';
import type { Duck } from '../duck.js';
import type { RoofFitReason } from '../roofs/fit-solid.js';
import type { RenderPieceRow } from './assemble.js';
import { SOLIDS_ID } from './artifact.js';
import { fitRowFromBlobs, type FitRow } from './fitted.js';

/** The transform render_export uses: EPSG:7131 to lng/lat. */
const LNG_LAT = (g: string) =>
  `ST_AsGeoJSON(ST_Transform(${g}, 'EPSG:7131', 'EPSG:4326', always_xy := true))`;

type Pt = [number, number];

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/**
 * GeoJSON Polygon or MultiPolygon as polygons of rings (outer, then holes). A local reader, not
 * pipeline/geom.ts: SOLIDS_CODE_PATHS records this folder, not geom.ts.
 */
function polygonsOf(geojson: string): Pt[][][] {
  const g = JSON.parse(geojson) as { type: string; coordinates: unknown };
  const ring = (r: number[][]): Pt[] => r.map((p): Pt => [p[0], p[1]]);
  if (g.type === 'Polygon') return [(g.coordinates as number[][][]).map(ring)];
  if (g.type === 'MultiPolygon')
    return (g.coordinates as number[][][][]).map((polygon) => polygon.map(ring));
  if (g.type === 'GeometryCollection') return [];
  throw new Error(`${SOLIDS_ID}: unsupported geometry ${g.type}`);
}

interface RenderRow {
  bid: string;
  k: number;
  src: string;
  parcel_id: string | null;
  base_m: number | null;
  height_m: number | null;
  hs: number | null;
  ground_m: number | null;
  ground_min_m: number | null;
  g: string;
}

/** Several texts as a table of one column. In one literal: the parser keeps 16 KB for each. */
const textsOf = (texts: readonly string[]): string =>
  `(SELECT unnest(from_json(${q(JSON.stringify(texts))}, '["VARCHAR"]')))`;

/** The buildings in [first, last], or only those of them in `among`. */
const isWithin = (first: string, last: string, among?: readonly string[]): string =>
  `bid BETWEEN ${q(first)} AND ${q(last)}${among ? ` AND bid IN ${textsOf(among)}` : ''}`;

/**
 * The render pieces of the buildings in [first, last], or of those of them in `among`, as the
 * assembly reads them.
 */
export async function renderRows(
  db: Duck,
  first: string,
  last: string,
  among?: readonly string[]
): Promise<RenderPieceRow[]> {
  const rows = await db.all<RenderRow>(`
    SELECT bid, k, src, parcel_id, base_m, height_m, hs, ground_m, ground_min_m,
           ${LNG_LAT('geom')} AS g
    FROM render_pieces WHERE ${isWithin(first, last, among)}
    ORDER BY bid, k, parcel_id NULLS LAST`);
  return rows.map((r) => ({
    bid: r.bid,
    k: r.k,
    src: r.src,
    parcelId: r.parcel_id,
    baseM: r.base_m,
    heightM: r.height_m,
    hs: r.hs,
    groundM: r.ground_m,
    groundMinM: r.ground_min_m,
    polygons: polygonsOf(r.g)
  }));
}

/**
 * The lots those pieces name, by parcel id, on the grid (unrounded) as the assembly checks them.
 */
export async function lotsOf(
  db: Duck,
  first: string,
  last: string,
  among?: readonly string[]
): Promise<Map<string, Pt[][][]>> {
  const rows = await db.all<{ id: string; g: string }>(`
    SELECT id, ${LNG_LAT('geom')} AS g FROM parcels
    WHERE id IN (SELECT parcel_id FROM render_pieces WHERE ${isWithin(first, last, among)})
    ORDER BY id`);
  const toGrid = (polygons: Pt[][][]): Pt[][][] =>
    polygons.map((polygon) =>
      polygon.map((ring) => ring.map(([lng, lat]) => lngLatToGrid(lng, lat)))
    );
  return new Map(rows.map((r) => [r.id, toGrid(polygonsOf(r.g))]));
}

interface FitParquetRow {
  bid: string;
  status: string;
  reason: string | null;
  lng_lat: Uint8Array | null;
  z_m: Uint8Array | null;
  indices: Uint8Array | null;
  surfaces: Uint8Array | null;
}

/**
 * The roof-fit rows of the buildings in [first, last], or of those of them in `among`, from
 * fits.parquet: the accepted fits by bid and the reasons the others were refused.
 */
export async function fitsOf(
  db: Duck,
  fitsParquet: string,
  first: string,
  last: string,
  among?: readonly string[]
): Promise<{ fits: Map<string, FitRow>; reasons: Map<string, RoofFitReason> }> {
  const rows = await db.all<FitParquetRow>(`
    SELECT bid, status, reason, lng_lat, z_m, indices, surfaces
    FROM read_parquet(${q(fitsParquet)}) WHERE ${isWithin(first, last, among)}
    ORDER BY bid`);
  const fits = new Map<string, FitRow>();
  const reasons = new Map<string, RoofFitReason>();
  for (const r of rows) {
    if (r.status === 'fitted') {
      const { lng_lat: lngLat, z_m: zM, indices, surfaces } = r;
      if (!lngLat || !zM || !indices || !surfaces)
        throw new Error(`fits.parquet row ${r.bid} is fitted with a missing blob`);
      fits.set(r.bid, fitRowFromBlobs(r.bid, { lngLat, zM, indices, surfaces }));
    } else if (r.reason !== null) reasons.set(r.bid, r.reason as RoofFitReason);
  }
  return { fits, reasons };
}
