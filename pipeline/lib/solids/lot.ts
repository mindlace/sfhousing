// A piece's lot on the grid: whether a point is inside it and how far a point is from its edges.

type Pt = [number, number];

/** Even-odd ray cast; a point on an edge counts either way, and is 0 from the edge anyway. */
function ringHolds(ring: Pt[], [px, py]: Pt): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether the point is inside one of the lot's polygons (inside its outer, outside its holes). */
export function insideLot(p: Pt, lot: Pt[][][]): boolean {
  return lot.some(
    (polygon) =>
      polygon.length > 0 &&
      ringHolds(polygon[0], p) &&
      !polygon.slice(1).some((hole) => ringHolds(hole, p))
  );
}

/** The distance from the point to the nearest edge of any of the lot's rings. */
export function distanceToEdges([px, py]: Pt, lot: Pt[][][]): number {
  let best = Infinity;
  for (const polygon of lot)
    for (const ring of polygon)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const [bx, by] = ring[i];
        const dx = bx - ax;
        const dy = by - ay;
        const length2 = dx * dx + dy * dy;
        const t =
          length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
        best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
      }
  return best;
}
