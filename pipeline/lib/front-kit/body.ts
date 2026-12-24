// Today's shape of a house, read in the frame of one of its street sides: the roof edge, the depth,
// the outline on the ground, and how far it passes the ends of the front.
import type { SolidMesh } from '../../../src/lib/solids/piece.js';
import { ringArea, union, type Pt, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { SideFrame } from './pavement.js';

type Corner = readonly [u: number, v: number, z: number];
type Span = [from: number, to: number];

const EPS = 1e-9;

/** Every triangle of the pieces that faces up, metres. */
function roofsOf(frame: SideFrame, meshes: readonly SolidMesh[]): [Corner, Corner, Corner][] {
  return meshes.flatMap((m) =>
    Array.from({ length: m.indices.length / 3 }, (_, t) =>
      [0, 1, 2].map((k): Corner => {
        const i = m.indices[3 * t + k];
        return [...frame.fromGrid(m.x[i], m.y[i]), m.zDm[i] / 10];
      })
    ).filter(([a, b, c]) => ringArea([a, b, c].map(([u, v]): Pt => [u, v])) > EPS)
  ) as [Corner, Corner, Corner][];
}

/** The height of a triangle over a place, or null beside it. */
function heightAt([a, b, c]: [Corner, Corner, Corner], u: number, v: number): number | null {
  const turn = (p: Corner, q: Corner): number =>
    (q[0] - p[0]) * (v - p[1]) - (q[1] - p[1]) * (u - p[0]);
  const [wc, wa, wb] = [turn(a, b), turn(b, c), turn(c, a)];
  if (Math.min(wa, wb, wc) < -EPS) return null;
  return (wa * a[2] + wb * b[2] + wc * c[2]) / (wa + wb + wc);
}

/** Where the triangles lie on the line where axis `k` is `at`, along the other axis, joined. */
function spansAt(roofs: readonly (readonly Corner[])[], k: 0 | 1, at: number): Span[] {
  const spans = roofs.flatMap((corners): Span[] => {
    const cut = corners.flatMap((p, i) => {
      const q = corners[(i + 1) % 3];
      if (p[k] > at === q[k] > at) return [];
      return [p[1 - k] + ((q[1 - k] - p[1 - k]) * (at - p[k])) / (q[k] - p[k])];
    });
    return cut.length === 2 ? [[Math.min(...cut), Math.max(...cut)]] : [];
  });
  spans.sort((p, q) => p[0] - q[0]);
  const joined: Span[] = [];
  for (const [from, to] of spans) {
    const last = joined.at(-1);
    if (last && from <= last[1] + 0.02) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((p, q) => p - q);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

export interface BodyAtSide {
  /**
   * The roof edge at the street, above the base: the middle one of the first roofs met behind the
   * front line. Null when there is none within reach.
   */
  roofM: number | null;
  /** The least the body runs back from the front line. */
  depthM: number;
  /** How far to go past each end so that no sliver of the body is left there. */
  pastLeftM: number;
  pastRightM: number;
  /**
   * Where the body's own walls end at a depth `v`, along the front: 0 and its length but for rounding,
   * and just those where the body goes on past an end or stops well short of it.
   */
  endsAt(v: number): [left: number, right: number];
  /** Its ground, in the side's (u, v). */
  plan(): Ring[];
}

export function bodyAt(frame: SideFrame, meshes: readonly SolidMesh[]): BodyAtSide {
  const roofs = roofsOf(frame, meshes);
  const { lengthM } = frame;
  const { edgeReachM, edgeStepM, pastEndM } = FRONT_KIT.join;
  const count = Math.max(1, Math.floor(lengthM));
  const edges: number[] = [];
  const depths: number[] = [];
  for (let k = 0; k < count; k++) {
    const u = ((k + 0.5) * lengthM) / count;
    for (let d = edgeStepM / 2; d < edgeReachM; d += edgeStepM) {
      const over = roofs.flatMap((r) => heightAt(r, u, -d) ?? []);
      if (!over.length) continue;
      edges.push(Math.max(...over));
      const span = spansAt(roofs, 0, u).find(([from, to]) => from <= -d && to >= -d);
      if (span) depths.push(-span[0]);
      break;
    }
  }
  /** The slivers of the body past an end within the front metre; 0 where a real part goes on. */
  const past = { left: 0, right: 0 };
  for (const v of [-0.1, -0.35, -0.6, -0.85])
    for (const [from, to] of spansAt(roofs, 1, v)) {
      if (from < 0 && to > 0) past.left = Math.max(past.left, -from);
      if (from < lengthM && to > lengthM) past.right = Math.max(past.right, to - lengthM);
    }
  const spare = 0.02;
  const clear = (m: number): number => (m < pastEndM ? m + spare : 0);
  return {
    roofM: edges.length ? median(edges) : null,
    depthM: Math.max(0.1, depths.length ? Math.min(...depths) : 0),
    pastLeftM: clear(past.left),
    pastRightM: clear(past.right),
    endsAt(v) {
      const spans = spansAt(roofs, 1, v);
      const near = (end: number, k: 0 | 1): number =>
        spans.map((s) => s[k]).find((u) => Math.abs(u - end) < pastEndM) ?? end;
      return [near(0, 0), near(lengthM, 1)];
    },
    plan: () => (roofs.length ? union(roofs.map((r) => r.map(([u, v]): Pt => [u, v]))) : [])
  };
}
