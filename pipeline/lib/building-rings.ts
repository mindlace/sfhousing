// The outlines of every building on the z15 grid, by where they stand: what the check of the house
// fronts holds a front clear of.
import { lngLatToGrid } from '../../src/lib/data/mesh-grid';
import type { SolidMesh } from '../../src/lib/solids/piece';
import type { Ring } from '../../src/lib/solids/rings';
import type { Duck } from './duck';

interface Piece {
  bid: string;
  mesh: Pick<SolidMesh, 'x' | 'y'>;
}

/** How far from a house its front could reach a neighbour, in z15 grid steps: over 5 m. */
const NEAR_STEPS = 48;
const CELL_STEPS = 256;

type Bounds = [west: number, north: number, east: number, south: number];

/** The outer rings of every building, on the z15 grid, by where they stand. */
export class BuildingRings {
  private readonly cells = new Map<string, { bid: string; ring: Ring; bounds: Bounds }[]>();

  static async read(db: Duck): Promise<BuildingRings> {
    const rows = await db.all<{ bid: string; geometry: string }>(`
      SELECT bid, ST_AsGeoJSON(ST_Transform(geom, 'EPSG:7131', 'EPSG:4326', always_xy := true))
                    ::VARCHAR AS geometry
      FROM buildings ORDER BY bid`);
    const all = new BuildingRings();
    for (const { bid, geometry } of rows) {
      const shape = JSON.parse(geometry) as { type: string; coordinates: unknown };
      const polygons = shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
      if (shape.type !== 'Polygon' && shape.type !== 'MultiPolygon') continue;
      for (const [outer] of polygons as [number, number][][][])
        if (outer)
          all.add(
            bid,
            outer.map(([lng, lat]) => lngLatToGrid(lng, lat))
          );
    }
    return all;
  }

  private add(bid: string, ring: Ring): void {
    const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
    const bounds: Bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    for (const cell of this.cellsOf(bounds)) {
      const held = this.cells.get(cell);
      if (held) held.push({ bid, ring, bounds });
      else this.cells.set(cell, [{ bid, ring, bounds }]);
    }
  }

  /** Those around each building, by its id: near any of its pieces, less its own. */
  around(pieces: Piece[]): Map<string, Ring[]> {
    const near = new Map<string, Set<Ring>>();
    for (const p of pieces) {
      const own = near.get(p.bid) ?? new Set<Ring>();
      for (const ring of this.near(p)) own.add(ring);
      near.set(p.bid, own);
    }
    return new Map([...near].map(([bid, rings]) => [bid, [...rings]]));
  }

  private near({ bid, mesh }: Piece): Ring[] {
    const at: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    mesh.x.forEach((x, v) => {
      at[0] = Math.min(at[0], x - NEAR_STEPS);
      at[1] = Math.min(at[1], mesh.y[v] - NEAR_STEPS);
      at[2] = Math.max(at[2], x + NEAR_STEPS);
      at[3] = Math.max(at[3], mesh.y[v] + NEAR_STEPS);
    });
    const found = new Set<Ring>();
    for (const cell of mesh.x.length ? this.cellsOf(at) : [])
      for (const { bid: other, ring, bounds } of this.cells.get(cell) ?? []) {
        const isApart =
          bounds[0] > at[2] || bounds[2] < at[0] || bounds[1] > at[3] || bounds[3] < at[1];
        if (other !== bid && !isApart) found.add(ring);
      }
    return [...found];
  }

  private cellsOf([west, north, east, south]: Bounds): string[] {
    const cells: string[] = [];
    for (let i = Math.floor(west / CELL_STEPS); i <= Math.floor(east / CELL_STEPS); i++)
      for (let k = Math.floor(north / CELL_STEPS); k <= Math.floor(south / CELL_STEPS); k++)
        cells.push(`${i},${k}`);
    return cells;
  }
}
