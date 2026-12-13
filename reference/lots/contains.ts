import type { Outline } from './file';

/** 'edge' when the point lies on a segment of the ring, else whether a ray from it crosses oddly. */
function inRing(ring: number[], x: number, y: number): boolean | 'edge' {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[2 * i];
    const yi = ring[2 * i + 1];
    const xj = ring[2 * j];
    const yj = ring[2 * j + 1];
    const cross = (x - xi) * (yj - yi) - (y - yi) * (xj - xi);
    if (
      cross === 0 &&
      x >= Math.min(xi, xj) &&
      x <= Math.max(xi, xj) &&
      y >= Math.min(yi, yj) &&
      y <= Math.max(yi, yj)
    )
      return 'edge';
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Even-odd over each polygon's rings; a point on an edge or a corner is inside. */
export function contains(o: Outline, lon: number, lat: number): boolean {
  const [x0, y0, x1, y1] = o.bbox;
  if (lon < x0 || lon > x1 || lat < y0 || lat > y1) return false;
  for (const poly of o.polygons) {
    let odd = false;
    for (const ring of poly) {
      const r = inRing(ring, lon, lat);
      if (r === 'edge') return true;
      if (r) odd = !odd;
    }
    if (odd) return true;
  }
  return false;
}
