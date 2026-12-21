// Plane tests on EPSG:7131 polygons, shared by the fit ladder and the roof error.

/** Polygons as rings of [x, y]: each polygon's first ring is its outer, the rest its holes. */
export type Polygons = [number, number][][][];

/** The distance from (x, y) to the nearest edge of the polygons. */
export function distanceToEdges(x: number, y: number, polygons: Polygons): number {
  let best = Infinity;
  for (const poly of polygons)
    for (const ring of poly)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const [bx, by] = ring[i];
        const [dx, dy] = [bx - ax, by - ay];
        const length2 = dx * dx + dy * dy;
        const t =
          length2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
        best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
  return best;
}

/** Even-odd over every ring: inside an outer ring and no hole. */
export function insidePolygons(x: number, y: number, polygons: Polygons): boolean {
  let inside = false;
  for (const poly of polygons)
    for (const ring of poly)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
  return inside;
}
