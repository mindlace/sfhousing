// Shapes on a plane by where they stand, and the reading of their rings from the database: what the
// front kit finds a house's neighbours with, and the check of its work, each in its own units.
import type { Pt, Ring } from '../../src/lib/solids/rings.js';

export type Bounds = [left: number, low: number, right: number, high: number];

/** The box round some points, `past` wider on every side. */
export function boundsOf(points: Iterable<Pt>, past = 0): Bounds {
  const at: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    at[0] = Math.min(at[0], x - past);
    at[1] = Math.min(at[1], y - past);
    at[2] = Math.max(at[2], x + past);
    at[3] = Math.max(at[3], y + past);
  }
  return at;
}

const isApart = (a: Bounds, b: Bounds): boolean =>
  a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1];

/** Values by the boxes they fill, in square cells of `cell` units. */
export class NearIndex<T> {
  private readonly cells = new Map<string, { id: string; value: T; bounds: Bounds }[]>();

  constructor(private readonly cell: number) {}

  add(id: string, bounds: Bounds, value: T): void {
    for (const cell of this.cellsOf(bounds)) {
      const held = this.cells.get(cell);
      if (held) held.push({ id, value, bounds });
      else this.cells.set(cell, [{ id, value, bounds }]);
    }
  }

  /** The values whose boxes meet any of these, each once, less those of the ids in `own`. */
  near(boxes: readonly Bounds[], own: readonly string[]): T[] {
    const found = new Set<T>();
    for (const box of boxes)
      for (const cell of this.cellsOf(box))
        for (const { id, value, bounds } of this.cells.get(cell) ?? [])
          if (!own.includes(id) && !isApart(bounds, box)) found.add(value);
    return [...found];
  }

  private cellsOf([left, low, right, high]: Bounds): string[] {
    const cells: string[] = [];
    for (let i = Math.floor(left / this.cell); i <= Math.floor(right / this.cell); i++)
      for (let k = Math.floor(low / this.cell); k <= Math.floor(high / this.cell); k++)
        cells.push(`${i},${k}`);
    return cells;
  }
}

/** The polygons of a GeoJSON shape, each its outer ring and its holes; null when it is of none. */
export function polygonsOf(geojson: string): Ring[][] | null {
  const shape = JSON.parse(geojson) as { type: string; coordinates: unknown };
  if (shape.type === 'Polygon') return [shape.coordinates as Ring[]];
  return shape.type === 'MultiPolygon' ? (shape.coordinates as Ring[][]) : null;
}
