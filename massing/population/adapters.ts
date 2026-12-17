import { createTableFromRows, type Duck } from '../../pipeline/lib/duck';
import { toFrame, type Frame, type Ring } from '../geom/frame';
import type { Column, Massing } from '../geom/massing';
import { area, difference, intersect, polygons, region, union } from '../geom/rings';
import { polygonsOfGeoJson } from './sources';
import type { Lot, ShapeSource } from './types';

/** A source of real building shapes, so a better one can replace the LiDAR boxes. */
export interface ShapeAdapter {
  source: ShapeSource;
  licence: string;
  /** The building over the lot in its frame, before DETAIL; null when it has no shape. */
  massingOf(lotId: string): Massing | null;
  /** The source's ids of the buildings that gave the lot its shape. */
  shapeIdsOf(lotId: string): string[];
}

/** What the adapter needs of a lot: its frame, its rings in that frame and the map lot it takes. */
export type AdapterLot = Pick<Lot, 'frame' | 'rings'> & { outlineId?: string };

/** A building counts on a lot when it shares more than this with it (2-extract.mjs). */
export const MIN_SHARED_M2 = 15;
/** ... and more than this share of the building lies on the lot. */
export const MIN_SHARE_OF_BUILDING = 0.3;
/** Pieces under this are clipper's crumbs (as in massing.ts). */
const CRUMB_M2 = 0.01;

const BOXES_LICENCE = 'ODbL-1.0';

interface BoxRow {
  bid: string;
  k: number;
  base_m: number;
  height_m: number;
  box: string | null;
}

/** Claims of ground with a top: tallest first, each keeps only ground no taller one holds. */
export function stackClaims(claims: { shape: Ring[]; topM: number }[]): Massing {
  const order = claims
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.topM > 0 && c.shape.length > 0)
    .sort((a, b) => b.topM - a.topM || a.index - b.index);
  let held: Ring[] = [];
  const columns: Column[] = [];
  for (const claim of order) {
    const own = held.length ? difference(claim.shape, held) : claim.shape;
    for (const rings of polygons(own))
      if (area(rings) >= CRUMB_M2) columns.push({ rings, topM: claim.topM });
    held = union(held, claim.shape);
  }
  return { columns };
}

/**
 * A neighbour's building cut back to what stands outside the lot, pieces under 15 m² dropped: a
 * container lot drawn over this one carries this lot's own building too, and it is never its own
 * neighbour.
 */
export function besideLot(m: Massing, lotRings: Ring[]): Massing {
  const lotRegion = region(lotRings);
  const columns: Column[] = [];
  for (const column of m.columns)
    for (const rings of polygons(difference(column.rings, lotRegion)))
      if (area(rings) >= MIN_SHARED_M2) columns.push({ rings, topM: column.topM });
  return { columns };
}

const inFrame = (frame: Frame, polygonsOf: Ring[][]): Ring[] =>
  region(polygonsOf.flat().map((ring) => ring.map((p) => toFrame(frame, p))));

/**
 * The LiDAR building boxes (`building-boxes`, false fronts left out) as a shape adapter for the
 * given lots, all read at once. A lot's buildings are the Overture buildings sharing more than
 * 15 m² and more than 30% of themselves with it; each box (the whole footprint when its geometry
 * is NULL) is clipped to the lot, and boxes become columns tallest first. A lot none of whose
 * buildings has a box row has no shape. A lot is read from the map lot `outlineId` (itself when
 * unset). Needs `parcels`, `footprints` and `boxes` (sources.ts).
 */
export async function boxesAdapter(
  db: Duck,
  lots: Map<string, AdapterLot>,
  faults: Record<string, number> = {}
): Promise<ShapeAdapter> {
  await createTableFromRows(
    db,
    'adapter_lots',
    [
      ['id', 'VARCHAR'],
      ['outline_id', 'VARCHAR']
    ],
    [...lots].map(([id, lot]) => [id, lot.outlineId ?? id])
  );
  await db.run(`CREATE OR REPLACE TABLE adapter_hits AS
    SELECT id, bid, footprint FROM (
      SELECT w.id, f.bid, f.geom AS footprint, ST_Area(f.geom) AS building_m2,
        ST_Area(ST_Intersection(f.geom, p.geom)) AS shared_m2
      FROM adapter_lots w JOIN parcels p ON p.id = w.outline_id
        JOIN footprints f ON ST_Intersects(p.geom, f.geom))
    WHERE shared_m2 > ${MIN_SHARED_M2} AND shared_m2 / building_m2 > ${MIN_SHARE_OF_BUILDING}`);
  const hits = await db.all<{ id: string; bid: string; footprint: string }>(
    `SELECT id, bid, ST_AsGeoJSON(footprint) AS footprint FROM adapter_hits ORDER BY id, bid`
  );
  const boxRows = await db.all<BoxRow>(`SELECT b.bid, b.k, b.base_m, b.height_m,
      CASE WHEN b.geom IS NULL THEN NULL ELSE ST_AsGeoJSON(ST_GeomFromWKB(b.geom)) END AS box
    FROM boxes b WHERE b.bid IN (SELECT DISTINCT bid FROM adapter_hits) ORDER BY b.bid, b.k`);
  const boxesOf = new Map<string, BoxRow[]>();
  for (const row of boxRows) {
    const list = boxesOf.get(row.bid) ?? [];
    list.push(row);
    boxesOf.set(row.bid, list);
  }
  const hitsOf = new Map<string, { bid: string; footprint: string }[]>();
  for (const hit of hits) {
    const list = hitsOf.get(hit.id) ?? [];
    list.push(hit);
    hitsOf.set(hit.id, list);
  }

  const shapeIdsOf = (lotId: string): string[] =>
    (hitsOf.get(lotId) ?? []).filter((h) => boxesOf.has(h.bid)).map((h) => h.bid);

  return {
    source: 'building-boxes',
    licence: BOXES_LICENCE,
    shapeIdsOf,
    massingOf(lotId) {
      const lot = lots.get(lotId);
      if (!lot) throw new Error(`boxesAdapter: ${lotId} was not read`);
      const shaped = (hitsOf.get(lotId) ?? []).filter((h) => boxesOf.has(h.bid));
      if (shaped.length === 0) return null;
      const lotRegion = region(lot.rings);
      const claims: { shape: Ring[]; topM: number }[] = [];
      for (const hit of shaped) {
        const footprint = intersect(
          inFrame(lot.frame, polygonsOfGeoJson(hit.footprint, faults)),
          lotRegion
        );
        for (const row of boxesOf.get(hit.bid)!) {
          const shape =
            row.box === null
              ? footprint
              : intersect(inFrame(lot.frame, polygonsOfGeoJson(row.box, faults)), lotRegion);
          claims.push({ shape, topM: row.height_m });
        }
      }
      return stackClaims(claims);
    }
  };
}
