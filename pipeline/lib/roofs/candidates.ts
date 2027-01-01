// The buildings that get a roof fit, and the file the point stream reads them from.
import { writeFileSync } from 'node:fs';
import { BOXES } from '../../boxes-config.js';
import { ROOF_FITS, ROOF_SAMPLE_AREAS } from '../../roof-fits-config.js';
import type { Duck } from '../duck.js';
import { tileIndexOf } from '../lidar/tile.js';

type MultiPolygon = [number, number][][][];

/** The grid cell the neighbour search joins footprints through (an engineering size). */
const NEIGHBOUR_CELL_M = 50;

export interface RoofCandidate {
  bid: string;
  /** The LiDAR tile holding the footprint's centroid. */
  tx: number;
  ty: number;
  /** The registration shift (a row with no shift is read where it stands: 0). */
  shiftDx: number;
  shiftDy: number;
  groundM: number;
  eaveM: number | null;
  ridgeM: number | null;
  areaM2: number;
  lng: number;
  lat: number;
  polygons7131: MultiPolygon;
  /** Other footprints within 1 m. */
  neighbours7131: MultiPolygon[];
}

interface Row {
  bid: string;
  cx: number;
  cy: number;
  shift_dx: number;
  shift_dy: number;
  ground_m: number;
  eave_m: number | null;
  ridge_m: number | null;
  area_m2: number;
  lng: number;
  lat: number;
  g: string;
}

interface NeighbourRow {
  bid: string;
  g: string;
}

function multiPolygon(geoJson: string): MultiPolygon {
  const g = JSON.parse(geoJson) as { type: string; coordinates: unknown };
  if (g.type === 'Polygon') return [g.coordinates as [number, number][][]];
  if (g.type === 'MultiPolygon') return g.coordinates as MultiPolygon;
  throw new Error(`roof candidates: unexpected footprint geometry ${g.type}`);
}

/**
 * The buildings to fit: no boxes fallback, not sliced, no counted parts (or parts rejected) and a
 * footprint under maxFootprintM2, ordered by bid. `sample` keeps those inside ROOF_SAMPLE_AREAS.
 * Reads buildings and bx_roofs (a db from loadSolidsDb).
 */
export async function roofCandidates(
  db: Duck,
  opts: { sample: boolean; maxFootprintM2?: number }
): Promise<RoofCandidate[]> {
  const maxArea = opts.maxFootprintM2 ?? ROOF_FITS.maxFootprintM2;
  const inSample = opts.sample
    ? ROOF_SAMPLE_AREAS.map(
        (a) =>
          `(r.lng >= ${a.bounds[0]} AND r.lng <= ${a.bounds[2]} AND r.lat >= ${a.bounds[1]}
            AND r.lat <= ${a.bounds[3]})`
      ).join(' OR ')
    : 'true';
  const rows = await db.all<Row>(`
    SELECT b.bid, ST_X(ST_Centroid(b.geom)) AS cx, ST_Y(ST_Centroid(b.geom)) AS cy,
           coalesce(r.shift_dx, 0) AS shift_dx, coalesce(r.shift_dy, 0) AS shift_dy,
           r.ground_m, r.eave_m, r.ridge_m, ST_Area(b.geom) AS area_m2, r.lng, r.lat,
           ST_AsGeoJSON(b.geom)::VARCHAR AS g
    FROM buildings b JOIN bx_roofs r USING (bid)
    WHERE r.fallback IS NULL AND NOT r.sliced AND (r.n_parts = 0 OR r.parts_rejected)
      AND ST_Area(b.geom) < ${maxArea} AND (${inSample})
    ORDER BY b.bid`);
  if (rows.length === 0) return [];
  // The candidates' neighbours, joined through a grid of NEIGHBOUR_CELL_M cells on the footprints'
  // grown bounding boxes: a plain ST_DWithin join is a nested loop over every pair in the city.
  await db.run('CREATE OR REPLACE TEMP TABLE rc_candidates (bid VARCHAR)');
  for (let at = 0; at < rows.length; at += 1000)
    await db.run(
      `INSERT INTO rc_candidates VALUES ${rows
        .slice(at, at + 1000)
        .map((r) => `('${r.bid.replaceAll("'", "''")}')`)
        .join(',')}`
    );
  const near = await db.all<NeighbourRow>(`
    WITH box AS (
      SELECT bid, geom, ST_XMin(geom) - 1 AS x0, ST_YMin(geom) - 1 AS y0,
             ST_XMax(geom) + 1 AS x1, ST_YMax(geom) + 1 AS y1
      FROM buildings
    ), cell AS (
      SELECT bid, cx, cy FROM box,
        unnest(range(floor(x0 / ${NEIGHBOUR_CELL_M})::BIGINT,
                     floor(x1 / ${NEIGHBOUR_CELL_M})::BIGINT + 1)) AS t(cx),
        unnest(range(floor(y0 / ${NEIGHBOUR_CELL_M})::BIGINT,
                     floor(y1 / ${NEIGHBOUR_CELL_M})::BIGINT + 1)) AS u(cy)
    ), pairs AS (
      SELECT DISTINCT ca.bid AS a, cn.bid AS n
      FROM cell ca JOIN cell cn ON cn.cx = ca.cx AND cn.cy = ca.cy AND cn.bid <> ca.bid
      WHERE ca.bid IN (SELECT bid FROM rc_candidates)
    )
    SELECT p.a AS bid, ST_AsGeoJSON(bn.geom)::VARCHAR AS g
    FROM pairs p JOIN box ba ON ba.bid = p.a JOIN box bn ON bn.bid = p.n
    WHERE bn.x0 <= ba.x1 AND bn.x1 >= ba.x0 AND bn.y0 <= ba.y1 AND bn.y1 >= ba.y0
      AND ST_DWithin(ba.geom, bn.geom, 1)
    ORDER BY p.a, p.n`);
  const neighbours = new Map<string, MultiPolygon[]>();
  for (const n of near) {
    const list = neighbours.get(n.bid) ?? [];
    list.push(multiPolygon(n.g));
    neighbours.set(n.bid, list);
  }
  return rows.map((r) => {
    const [tx, ty] = tileIndexOf(r.cx, r.cy, BOXES.tileSizeM);
    return {
      bid: r.bid,
      tx,
      ty,
      shiftDx: r.shift_dx,
      shiftDy: r.shift_dy,
      groundM: r.ground_m,
      eaveM: r.eave_m,
      ridgeM: r.ridge_m,
      areaM2: r.area_m2,
      lng: r.lng,
      lat: r.lat,
      polygons7131: multiPolygon(r.g),
      neighbours7131: neighbours.get(r.bid) ?? []
    };
  });
}

/** One JSON line per candidate. */
export const candidatesNdjson = (c: readonly RoofCandidate[]): string =>
  c.map((x) => JSON.stringify(x) + '\n').join('');

/** `candidatesNdjson` as a file, for the point stream and the decode. */
export function writeCandidatesNdjson(path: string, c: readonly RoofCandidate[]): void {
  writeFileSync(path, candidatesNdjson(c));
}
