// Today's shape of a house, read in the frame of one of its street sides: the roof edge, the depth,
// the outline on the ground, and how far it passes the ends of the front.
import type { SolidMesh } from '../../../src/lib/solids/piece.js';
import {
  area,
  difference,
  inflate,
  polygons,
  region,
  ringArea,
  union,
  type Pt,
  type Ring
} from '../../../src/lib/solids/rings.js';
import { earcutTriangles } from '../../../src/lib/solids/union-mesh.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { TodaysRoof } from './frame.js';
import { overlap, type SideFrame } from './pavement.js';

type Corner = readonly [u: number, v: number, z: number];
type Roof = readonly [Corner, Corner, Corner];
type Span = [from: number, to: number];

const EPS = 1e-9;

/** What is left of roofs beside some ground, in the side's (u, v). */
function besideGround(roofs: readonly Roof[], ground: Ring[]): Roof[] {
  const [us, vs] = [0, 1].map((k) => ground.flatMap((ring) => ring.map((p) => p[k])));
  const isNear = (roof: Roof): boolean =>
    [us, vs].every((of, k) => {
      const own = roof.map((corner) => corner[k]);
      return Math.min(...own) < Math.max(...of) && Math.max(...own) > Math.min(...of);
    });
  return roofs.flatMap((roof) => {
    if (!isNear(roof)) return [roof];
    const flat: Ring = roof.map(([u, v]) => [u, v]);
    if (area(overlap([flat], ground)) < EPS) return [roof];
    return polygons(difference([flat], ground)).flatMap((left) =>
      earcutTriangles(left).flatMap((triangle): Roof[] => {
        const turned = ringArea(triangle) < 0 ? [...triangle].reverse() : triangle;
        if (ringArea(turned) <= EPS) return [];
        const [a, b, c] = turned.map(([u, v]): Corner => [u, v, planeAt(roof, u, v)]);
        return [[a, b, c]];
      })
    );
  });
}

/** Every triangle of the pieces that faces up, metres. */
function roofsOf(frame: SideFrame, meshes: readonly SolidMesh[]): Roof[] {
  return meshes.flatMap((m) => {
    const cornerOf = (at: number): Corner => {
      const i = m.indices[at];
      return [...frame.fromGrid(m.x[i], m.y[i]), m.zDm[i] / 10];
    };
    return Array.from(
      { length: m.indices.length / 3 },
      (_, t) => [cornerOf(3 * t), cornerOf(3 * t + 1), cornerOf(3 * t + 2)] as const
    ).filter((corners) => ringArea(corners.map(([u, v]): Pt => [u, v])) > EPS);
  });
}

/** Twice the areas of the triangles a place makes with each side of another, opposite a, b, c. */
function weightsAt([a, b, c]: Roof, u: number, v: number): [number, number, number] {
  const turn = (p: Corner, q: Corner): number =>
    (q[0] - p[0]) * (v - p[1]) - (q[1] - p[1]) * (u - p[0]);
  return [turn(b, c), turn(c, a), turn(a, b)];
}
/** The height of a triangle's plane at a place. */
function planeAt(roof: Roof, u: number, v: number): number {
  const [wa, wb, wc] = weightsAt(roof, u, v);
  const [a, b, c] = roof;
  return (wa * a[2] + wb * b[2] + wc * c[2]) / (wa + wb + wc);
}
/** The height of a triangle over a place, or null beside it. */
const heightAt = (roof: Roof, u: number, v: number): number | null =>
  Math.min(...weightsAt(roof, u, v)) < -EPS ? null : planeAt(roof, u, v);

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

/** A block that stands on the foot. */
export interface Fill {
  rings: Ring[];
  topM: number;
}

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
   * Where the body's own walls end at a depth `v`, along the front: 0 and its length but for
   * rounding, and just those where the body goes on past an end or stops well short of it. An end
   * where the body lies further back is measured there.
   */
  endsAt(v: number): [left: number, right: number];
  /**
   * What stands between the front line and the body's wall wherever that wall lies further back
   * than `backM`: blocks up to the roof edge there, a little into the body. On a clean body, whose
   * edge may be a false front, up to the roof behind it.
   */
  fill(backM: number, isClean: boolean): Fill[];
  /** The share of the front with no wall of the body within `bentOverM` behind it. */
  openShare(): number;
  /**
   * How far in from each end the body's wall first comes within `backM` of the front line: the
   * whole length at both where it never does.
   */
  setBack(backM: number): [left: number, right: number];
  /**
   * How far the body's own side lies past each end, up to `runOn.mostM`; 0 where it does not, or
   * where the wall there slants or steps and the end is at a street corner.
   */
  runOn(isCorner: readonly [left: boolean, right: boolean]): [left: number, right: number];
  /** The top of the body, for what the front puts on it. */
  roof: TodaysRoof;
  /** Its ground, in the side's (u, v). */
  plan(): Ring[];
}

/** One stretch of the front with nothing between its corners in the body's own outline. */
interface Stretch {
  u0: number;
  u1: number;
  /** Where the wall is at each end, and the least roof edge along it. */
  v0: number;
  v1: number;
  roofM: number;
}

function stretchesOf(
  roofs: readonly Roof[],
  [left, right]: readonly [number, number],
  reachM: number,
  otherwiseM: number,
  isClean: boolean
): Stretch[] {
  const near = roofs.filter((r) => r.some(([, v]) => v > -reachM - 1));
  const corners = near.flatMap((r) => r.map(([u]) => u)).filter((u) => u > left && u < right);
  const at = [...corners.sort((p, q) => p - q), right];
  const wallAt = (u: number): number =>
    Math.max(-reachM, Math.min(0, spansAt(near, 0, u).at(-1)?.[1] ?? -reachM));
  const out: (Omit<Stretch, 'roofM'> & { roofM: number | null })[] = [];
  let u0 = left;
  for (const u1 of at) {
    if (u1 - u0 < 0.002) continue;
    const inside = Math.min(0.005, (u1 - u0) / 4);
    const [v0, v1] = [wallAt(u0 + inside), wallAt(u1 - inside)];
    const heights = [0, 0.5, 1].flatMap((share) => {
      const u = u0 + inside + share * (u1 - u0 - 2 * inside);
      // of a clean body the roof behind a parapet, and that of a wall just out of reach
      const over = (isClean ? [0.1, 0.6, 1.1] : [0.1]).flatMap((backM) => {
        const tops = near.flatMap((r) => heightAt(r, u, v0 + share * (v1 - v0) - backM) ?? []);
        return tops.length ? [Math.max(...tops)] : [];
      });
      return over.length ? [Math.min(...over.slice(0, 2))] : [];
    });
    out.push({ u0, u1, v0, v1, roofM: heights.length ? Math.min(...heights) : null });
    u0 = u1;
  }
  if (!isClean) return out.map((s) => ({ ...s, roofM: s.roofM ?? otherwiseM }));
  // one with no roof behind it, as past the end of a body rounded inwards, is as low as any: its
  // neighbour may be the end of a parapet
  const edges = out.flatMap((s) => s.roofM ?? []);
  const lowestM = edges.length ? Math.min(...edges) : otherwiseM;
  return out.map((s) => ({ ...s, roofM: s.roofM ?? lowestM }));
}

function fillOf(
  roofs: readonly Roof[],
  ends: readonly [number, number],
  backM: number,
  otherwiseM: number,
  isClean: boolean
): Fill[] {
  const { edgeReachM, fill } = FRONT_KIT.join;
  const stretches = stretchesOf(roofs, ends, edgeReachM, otherwiseM, isClean);
  const isBack = (s: Stretch): boolean => Math.min(s.v0, s.v1) < -backM;
  const groups: { from: number; to: number; low: number; high: number }[] = [];
  stretches.forEach((s, k) => {
    if (!isBack(s)) return;
    const last = groups.at(-1);
    const [low, high] = last
      ? [Math.min(last.low, s.roofM), Math.max(last.high, s.roofM)]
      : [s.roofM, s.roofM];
    if (last && last.to === k - 1 && high - low <= fill.levelM)
      Object.assign(last, { to: k, low, high });
    else groups.push({ from: k, to: k, low: s.roofM, high: s.roofM });
  });
  return groups.flatMap(({ from, to, low }): Fill[] => {
    const own = stretches.slice(from, to + 1);
    const ground = union(
      ...own.map((s) => [
        [
          [s.u0, 0],
          [s.u0, s.v0],
          [s.u1, s.v1],
          [s.u1, 0]
        ] as Ring
      ])
    );
    // into the body beside it, but not over a lower roof
    const topM = low - fill.underRoofM;
    const past = (beside: Stretch | undefined): number =>
      beside && beside.roofM >= topM ? fill.inBodyM : 0;
    // nor past the body's end, where the front's cut would leave a sheet of it
    const [u0, u1] = [
      Math.max(ends[0], own[0].u0 - past(stretches[from - 1])),
      Math.min(ends[1], own.at(-1)!.u1 + past(stretches[to + 1]))
    ];
    const within: Ring = [
      [u0, -edgeReachM - fill.inBodyM],
      [u1, -edgeReachM - fill.inBodyM],
      [u1, 0],
      [u0, 0]
    ];
    const rings = overlap(inflate(region(ground), fill.inBodyM), [within]);
    return topM > 0 && area(rings) > 0 ? [{ rings, topM }] : [];
  });
}

/**
 * How far the body's side lies past an end at `end`, to the right for `way` 1, to the left for -1.
 */
function runOnAt(roofs: readonly Roof[], end: number, way: 1 | -1, isCorner: boolean): number {
  const { bentOverM, pastEndM, runOn } = FRONT_KIT.join;
  /** The foremost wall this far past the end; null for none within reach. */
  const wallAt = (far: number): number | null => {
    const wall = spansAt(roofs, 0, end + way * far).at(-1)?.[1];
    return wall === undefined || wall < -bentOverM ? null : Math.min(0, wall);
  };
  /** How far past the end the body goes on at a depth; null where it is not on both sides of it. */
  const sideAt = (v: number): number | null => {
    const span = spansAt(roofs, 1, v).find(
      ([from, to]) =>
        from <= end + (way === 1 ? -0.05 : 0.1) && to >= end + (way === 1 ? 0.1 : -0.05)
    );
    if (!span) return null;
    return way === 1 ? span[1] - end : end - span[0];
  };
  const isNear = (farM: number | null): farM is number =>
    farM !== null && farM >= pastEndM && farM <= runOn.mostM + 0.02;

  const first = wallAt(0.1);
  if (first === null) return 0;
  const farM = sideAt(first - 0.1);
  if (isNear(farM)) {
    const walls = [0, 0.25, 0.5, 0.75, 1].map((share) => wallAt(0.1 + share * (farM - 0.2)) ?? -99);
    if (Math.max(...walls) - Math.min(...walls) <= runOn.slantM) return farM;
  }
  if (isCorner) return 0;
  const [near, deep] = [runOn.sideFromM, runOn.sideToM].map((depthM) => sideAt(-depthM));
  const isStraight = near !== null && deep !== null && Math.abs(near - deep) <= runOn.slantM;
  return isStraight && isNear(near) && wallAt(near - 0.1) !== null ? near : 0;
}

/**
 * How far in from both ends a wall within `backM` first stands, by a place every few centimetres.
 */
function setBackOf(
  roofs: readonly Roof[],
  lengthM: number,
  backM: number
): [left: number, right: number] {
  const near = roofs.filter((r) => r.some(([, v]) => v > -backM));
  const count = Math.max(1, Math.ceil(lengthM / 0.05));
  const isNear = (k: number): boolean =>
    (spansAt(near, 0, ((k + 0.5) * lengthM) / count).at(-1)?.[1] ?? -Infinity) >= -backM;
  let [first, last] = [0, count - 1];
  while (first < count && !isNear(first)) first++;
  while (last > first && !isNear(last)) last--;
  if (first === count) return [lengthM, lengthM];
  return [(first * lengthM) / count, ((count - 1 - last) * lengthM) / count];
}

/** The share of the front, by a place every tenth of a metre, with no wall within reach. */
function openShareOf(roofs: readonly Roof[], lengthM: number): number {
  const { bentOverM, gridStepM } = FRONT_KIT.join;
  const near = roofs.filter((r) => r.some(([, v]) => v > -bentOverM - gridStepM));
  const count = Math.max(1, Math.round(lengthM * 10));
  const open = Array.from({ length: count }, (_, k) => ((k + 0.5) * lengthM) / count).filter(
    (u) => !((spansAt(near, 0, u).at(-1)?.[1] ?? -Infinity) >= -bentOverM - gridStepM)
  );
  return open.length / count;
}

/** @param cleared ground that the body has given up, EPSG:7131 */
export function bodyAt(
  frame: SideFrame,
  meshes: readonly SolidMesh[],
  cleared: readonly Ring[] = []
): BodyAtSide {
  const all = roofsOf(frame, meshes);
  const roofs = cleared.length
    ? besideGround(all, region(cleared.map((ring) => ring.map(frame.fromCity))))
    : all;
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
  const endsAt = (v: number): [number, number] => {
    const spans = [v, -(edgeReachM + v) / 2, -edgeReachM].flatMap((at) => spansAt(roofs, 1, at));
    const near = (end: number, k: 0 | 1): number =>
      spans.map((s) => s[k]).find((u) => Math.abs(u - end) < pastEndM) ?? end;
    return [near(0, 0), near(lengthM, 1)];
  };
  const spare = 0.02;
  const clear = (m: number): number => (m < pastEndM ? m + spare : 0);
  return {
    roofM: edges.length ? median(edges) : null,
    depthM: Math.max(0.1, depths.length ? Math.min(...depths) : 0),
    pastLeftM: clear(past.left),
    pastRightM: clear(past.right),
    endsAt,
    fill: (backM, isClean) =>
      fillOf(roofs, endsAt(-backM), backM, edges.length ? median(edges) : 0, isClean),
    setBack: (backM) => setBackOf(roofs, lengthM, backM),
    openShare: () => openShareOf(roofs, lengthM),
    runOn: ([left, right]) => [runOnAt(roofs, 0, -1, left), runOnAt(roofs, lengthM, 1, right)],
    roof: {
      heightAt(u, backM) {
        const over = roofs.flatMap((r) => heightAt(r, u, -backM) ?? []);
        return over.length ? Math.max(...over) : null;
      },
      endsAt: (backM) =>
        spansAt(roofs, 1, -backM).find(([from, to]) => from < lengthM / 2 && to > lengthM / 2) ??
        null
    },
    plan: () => (roofs.length ? union(roofs.map((r) => r.map(([u, v]): Pt => [u, v]))) : [])
  };
}
