import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openDuck } from '../../pipeline/lib/duck';
import { fromFrame, toFrame, type Ring } from '../geom/frame';
import { populationDir } from '../population/build';
import { polygonsOfGeoJson } from '../population/sources';
import type { Lot } from '../population/types';
import { CannotRun } from './cannot-run';
import { massingCacheDir } from './paths';

/** How far past the lot's bounds, in metres, the parcels drawn beside it reach. */
export const NEARBY_M = 40;

/** One query for a lot: the numbers are the lot's own bounds, the id has its quotes doubled. */
export function nearbyParcelsSql(
  outlineId: string,
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
): string {
  const n = (v: number): string => String(Number(v));
  return (
    `SELECT id, ST_AsGeoJSON(geom) AS geom FROM parcels\n` +
    `WHERE id <> '${outlineId.replace(/'/g, "''")}'\n` +
    `  AND ST_Intersects(geom, ST_MakeEnvelope(${n(bounds.minX - NEARBY_M)}, ` +
    `${n(bounds.minY - NEARBY_M)}, ${n(bounds.maxX + NEARBY_M)}, ${n(bounds.maxY + NEARBY_M)}))`
  );
}

/** The parcels beside each lot, outer rings in the lot's frame, from the population's work database. */
export async function nearbyParcels(
  popKey: string,
  lots: readonly Lot[]
): Promise<Map<string, Ring[]>> {
  const path = join(populationDir(massingCacheDir(), popKey), 'work', 'population.duckdb');
  if (!existsSync(path))
    throw new CannotRun(`no work database for ${popKey}: run npx tsx massing/cli.ts build`);
  const db = await openDuck({ path });
  try {
    const out = new Map<string, Ring[]>();
    for (const lot of lots) {
      const points = lot.rings.flatMap((ring) => ring.map((p) => fromFrame(lot.frame, p)));
      const xs = points.map((p) => p[0]);
      const ys = points.map((p) => p[1]);
      const rows = await db.all<{ id: string; geom: string }>(
        nearbyParcelsSql(lot.outlineId, {
          minX: Math.min(...xs),
          minY: Math.min(...ys),
          maxX: Math.max(...xs),
          maxY: Math.max(...ys)
        })
      );
      out.set(
        lot.id,
        rows.flatMap((row) =>
          polygonsOfGeoJson(row.geom).map((rings) => rings[0].map((p) => toFrame(lot.frame, p)))
        )
      );
    }
    return out;
  } finally {
    db.close();
  }
}
