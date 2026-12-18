/** A point in metres: EPSG:7131, or a lot's frame. */
export type Pt = [number, number];
/** Open (last point not repeated); CCW for outers, CW for holes. */
export type Ring = Pt[];

/** EPSG:7131 origin; u along the front, v into the lot. Always a turn, never a mirror. */
export interface Frame {
  origin: Pt;
  u: Pt;
  v: Pt;
}

export function toFrame(frame: Frame, p: Pt): Pt {
  const dx = p[0] - frame.origin[0];
  const dy = p[1] - frame.origin[1];
  return [dx * frame.u[0] + dy * frame.u[1], dx * frame.v[0] + dy * frame.v[1]];
}

export function fromFrame(frame: Frame, p: Pt): Pt {
  return [
    frame.origin[0] + p[0] * frame.u[0] + p[1] * frame.v[0],
    frame.origin[1] + p[0] * frame.u[1] + p[1] * frame.v[1]
  ];
}

function signedArea(ring: Ring): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    twice += ax * by - bx * ay;
  }
  return twice / 2;
}

/**
 * The frame of a lot whose front is edge `frontEdge` (outer[frontEdge] to the next distinct
 * point): v is the inward normal of that edge and u = v turned 90° clockwise, so u runs along the
 * edge and (u, v) keeps the ring's winding. The origin puts the lot's vertices on x >= 0, y >= 0;
 * on a lot convex at its front the front edge lies on y = 0.
 */
export function frameFromFront(outer: Ring, frontEdge: number): Frame {
  const count = outer.length;
  if (count < 3) throw new Error(`frameFromFront: a lot needs 3 points, got ${count}`);
  const start = outer[((frontEdge % count) + count) % count];
  let end: Pt | null = null;
  for (let step = 1; step < count; step++) {
    const q = outer[(frontEdge + step) % count];
    if (Math.hypot(q[0] - start[0], q[1] - start[1]) > 1e-9) {
      end = q;
      break;
    }
  }
  if (!end) throw new Error('frameFromFront: the lot has a single point');
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const along: Pt = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
  // the left normal points inward on a CCW ring, the right normal on a CW one
  const inward: Pt = signedArea(outer) >= 0 ? [-along[1], along[0]] : [along[1], -along[0]];
  const u: Pt = [inward[1], -inward[0]];
  const v = inward;
  const provisional: Frame = { origin: start, u, v };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const p of outer) {
    const [x, y] = toFrame(provisional, p);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
  }
  return { origin: fromFrame(provisional, [minX, minY]), u, v };
}
