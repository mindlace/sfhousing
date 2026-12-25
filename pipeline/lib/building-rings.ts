// The outlines of every building on the z15 grid, by where they stand: what the check of the house
// fronts holds a front clear of.
import { lngLatToGrid } from '../../src/lib/data/mesh-grid';
import type { SolidMesh } from '../../src/lib/solids/piece';
import type { Pt, Ring } from '../../src/lib/solids/rings';
import type { Duck } from './duck';
import { boundsOf, NearIndex, polygonsOf } from './near-index';

interface Piece {
  bid: string;
  mesh: Pick<SolidMesh, 'x' | 'y'>;
}

/** How far from a house its front could reach a neighbour, in z15 grid steps: over 5 m. */
const NEAR_STEPS = 48;
const CELL_STEPS = 256;

/** The outer rings of every building, on the z15 grid, by where they stand. */
export class BuildingRings {
  /** The buildings whose shape is no polygon: nothing is held clear of them. */
  notPolygons = 0;
  private readonly rings = new NearIndex<Ring>(CELL_STEPS);

  static async read(db: Duck): Promise<BuildingRings> {
    const rows = await db.all<{ bid: string; geometry: string }>(`
      SELECT bid, ST_AsGeoJSON(ST_Transform(geom, 'EPSG:7131', 'EPSG:4326', always_xy := true))
                    ::VARCHAR AS geometry
      FROM buildings ORDER BY bid`);
    const all = new BuildingRings();
    for (const { bid, geometry } of rows) {
      const polygons = polygonsOf(geometry);
      if (!polygons) all.notPolygons++;
      for (const [outer] of polygons ?? []) {
        if (!outer) continue;
        const ring = outer.map(([lng, lat]) => lngLatToGrid(lng, lat));
        all.rings.add(bid, boundsOf(ring), ring);
      }
    }
    return all;
  }

  /** Those around each building, by its id: near any of its pieces, less its own. */
  around(pieces: readonly Piece[]): Map<string, Ring[]> {
    return new Map(
      [...Map.groupBy(pieces, (p) => p.bid)].map(([bid, own]) => {
        const boxes = own
          .filter(({ mesh }) => mesh.x.length > 0)
          .map(({ mesh }) =>
            boundsOf(
              Array.from(mesh.x, (x, v): Pt => [x, mesh.y[v]]),
              NEAR_STEPS
            )
          );
        return [bid, this.rings.near(boxes, [bid])];
      })
    );
  }
}
