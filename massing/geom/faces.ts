// The face finder: bays, notches, jogs and small roof parts read off a building's outline in
// its lot's frame (x along the front, y into the lot). A port of the research's feat.ts.
import type { Pt, Ring } from './frame';
import { storiesOf } from './grid';
import type { Massing } from './massing';
import { area, inflate, intersect, union } from './rings';
import type { Lot } from '../population/types';

export type FaceDirection = 'front' | 'rear' | 'left' | 'right';
export const FACE_DIRECTIONS: readonly FaceDirection[] = ['front', 'rear', 'left', 'right'];

/**
 * Sampled every 0.1 m; planes agree within 0.3 m; planes under 0.5 m wide are absorbed;
 * a boundary is a jog only where the wall moves 0.15 m or more within 0.25 m either side
 * (17° off the face).
 */
export const FACES = {
  sampleM: 0.1,
  planeToleranceM: 0.3,
  minPlaneM: 0.5,
  jogProbeM: 0.25,
  jogMinStepM: 0.15
} as const;

export interface WallPlane {
  fromM: number;
  toM: number;
  depthM: number;
}
export type FaceFeatureKind = 'projection' | 'recess' | 'jog';
export interface FaceFeature {
  direction: FaceDirection;
  street: boolean;
  kind: FaceFeatureKind;
  widthM: number;
  depthM: number;
  atM: number;
  behindFaceM: number;
}
export interface FaceProfile {
  direction: FaceDirection;
  street: boolean;
  spanM: number;
  planes: WallPlane[];
  features: FaceFeature[];
  /** The angle the outline was turned by (about the lot's origin) before this face was read. */
  tiltRad: number;
}

/** Each direction's transform, so that the ray runs +y' from -infinity; s = x'. */
const toRay: Record<FaceDirection, (p: Pt) => Pt> = {
  front: ([x, y]) => [x, y],
  rear: ([x, y]) => [-x, -y],
  left: ([x, y]) => [-y, x],
  right: ([x, y]) => [y, -x]
};
const outwardNormal: Record<FaceDirection, Pt> = {
  front: [0, -1],
  rear: [0, 1],
  left: [-1, 0],
  right: [1, 0]
};

/** Columns of one story or more, unioned. */
export function footprintOf(m: Massing): Ring[] {
  const columns = m.columns.filter((c) => storiesOf(c.topM) >= 1);
  return columns.length ? union(...columns.map((c) => c.rings)) : [];
}

/** Length-weighted median deviation of the face's edges from the frame direction, in radians. */
function faceTilt(rings: Ring[], direction: FaceDirection): number {
  const n = outwardNormal[direction];
  const deviations: [number, number][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      if (length < 1) continue;
      const outward: Pt = [dy / length, -dx / length];
      const dot = outward[0] * n[0] + outward[1] * n[1];
      if (dot < Math.SQRT1_2) continue;
      deviations.push([Math.atan2(n[0] * outward[1] - n[1] * outward[0], dot), length]);
    }
  }
  if (!deviations.length) return 0;
  deviations.sort((p, q) => p[0] - q[0]);
  const half = deviations.reduce((total, d) => total + d[1], 0) / 2;
  let accumulated = 0;
  for (const [deviation, length] of deviations) {
    accumulated += length;
    if (accumulated >= half) return deviation;
  }
  return 0;
}

const turn =
  (angle: number) =>
  (p: Pt): Pt => [
    p[0] * Math.cos(angle) + p[1] * Math.sin(angle),
    -p[0] * Math.sin(angle) + p[1] * Math.cos(angle)
  ];

interface Sample {
  s: number;
  d: number | null;
}
interface Hit {
  s: number;
  d: number;
}

/** First-hit profile along a direction: the distance to the first wall at each sample. */
function profile(rings: Ring[], direction: FaceDirection): Sample[] {
  const rotate = turn(faceTilt(rings, direction));
  const turned = rings.map((r) => r.map((p) => toRay[direction](rotate(p))));
  let low = Infinity;
  let high = -Infinity;
  for (const ring of turned) {
    for (const p of ring) {
      low = Math.min(low, p[0]);
      high = Math.max(high, p[0]);
    }
  }
  const step = FACES.sampleM;
  const out: Sample[] = [];
  for (let s = Math.ceil(low / step) * step + step / 2; s < high; s += step) {
    const crossings: number[] = [];
    for (const ring of turned) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (a[0] <= s !== b[0] <= s) {
          crossings.push(a[1] + ((s - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
        }
      }
    }
    out.push({ s, d: crossings.length ? Math.min(...crossings) : null });
  }
  return out;
}

interface Run extends WallPlane {
  values: number[];
}

const medianOf = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

/** Cuts one unbroken run of samples into planes. */
function planesOf(samples: Hit[]): WallPlane[] {
  const step = FACES.sampleM;
  const runs: Run[] = [];
  for (const { s, d } of samples) {
    const current = runs[runs.length - 1];
    if (current && Math.abs(d - current.depthM) <= FACES.planeToleranceM) {
      current.values.push(d);
      current.toM = s + step / 2;
      current.depthM = medianOf(current.values);
    } else runs.push({ fromM: s - step / 2, toM: s + step / 2, depthM: d, values: [d] });
  }
  // absorb narrow planes into the neighbour closest in depth
  for (let changed = true; changed;) {
    changed = false;
    let narrowest = -1;
    let narrowestWidth = Infinity;
    runs.forEach((g, i) => {
      const width = g.toM - g.fromM;
      if (width < FACES.minPlaneM && width < narrowestWidth && runs.length > 1) {
        narrowest = i;
        narrowestWidth = width;
      }
    });
    if (narrowest < 0) continue;
    const g = runs[narrowest];
    const left = runs[narrowest - 1];
    const right = runs[narrowest + 1];
    const into = !left
      ? right
      : !right
        ? left
        : Math.abs(left.depthM - g.depthM) <= Math.abs(right.depthM - g.depthM)
          ? left
          : right;
    into.values.push(...g.values);
    into.fromM = Math.min(into.fromM, g.fromM);
    into.toM = Math.max(into.toM, g.toM);
    runs.splice(narrowest, 1);
    changed = true;
    // merge equal neighbours
    for (let i = 1; i < runs.length; i++) {
      if (Math.abs(runs[i].depthM - runs[i - 1].depthM) <= FACES.planeToleranceM) {
        runs[i - 1].values.push(...runs[i].values);
        runs[i - 1].toM = runs[i].toM;
        runs.splice(i, 1);
        i--;
      }
    }
  }
  // a boundary is a jog only where the wall turns steeply (17° or more off the face) within
  // jogProbeM either side of it; a gentle ramp is one plane
  const depthAt = (x: number): number => {
    let best = samples[0];
    for (const p of samples) if (Math.abs(p.s - x) < Math.abs(best.s - x)) best = p;
    return best.d;
  };
  for (let i = 1; i < runs.length; i++) {
    const boundary = runs[i].fromM;
    const local = Math.abs(
      depthAt(boundary + FACES.jogProbeM) - depthAt(boundary - FACES.jogProbeM)
    );
    if (local < FACES.jogMinStepM) {
      runs[i - 1].values.push(...runs[i].values);
      runs[i - 1].toM = runs[i].toM;
      runs[i - 1].depthM = medianOf(runs[i - 1].values);
      runs.splice(i, 1);
      i--;
    }
  }
  return runs.map(({ fromM, toM, depthM }) => ({ fromM, toM, depthM }));
}

/**
 * 'front' always, and each direction a street side of 3 m or more faces (outward normal
 * within 45°).
 */
export function streetDirections(lot: Pick<Lot, 'outer' | 'streetSides'>): Set<FaceDirection> {
  const out = new Set<FaceDirection>(['front']);
  const outer = lot.outer;
  // outer is CCW, so the outward normal is the right normal (dy, -dx)
  outer.forEach((a, i) => {
    if (!lot.streetSides[i]) return;
    const b = outer[(i + 1) % outer.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length < 3) return;
    const n: Pt = [dy / length, -dx / length];
    for (const direction of FACE_DIRECTIONS) {
      const m = outwardNormal[direction];
      if (n[0] * m[0] + n[1] * m[1] > Math.SQRT1_2) out.add(direction);
    }
  });
  return out;
}

/**
 * Each frame direction's first-hit profile, turned by its edges' length-weighted median tilt,
 * split at gaps, cut into planes, with projections, recesses and jogs.
 */
export function faceProfiles(footprint: Ring[], street: ReadonlySet<FaceDirection>): FaceProfile[] {
  const profiles: FaceProfile[] = [];
  if (!footprint.length) return profiles;
  for (const direction of FACE_DIRECTIONS) {
    const tiltRad = faceTilt(footprint, direction);
    const samples = profile(footprint, direction);
    const hits = samples.filter((p): p is Hit => p.d !== null);
    if (!hits.length) continue;
    const front = Math.min(...hits.map((h) => h.d));
    // split at gaps (no hit)
    const runs: Hit[][] = [];
    let current: Hit[] = [];
    for (const p of samples) {
      if (p.d === null) {
        if (current.length) runs.push(current);
        current = [];
      } else current.push({ s: p.s, d: p.d });
    }
    if (current.length) runs.push(current);
    const planes: WallPlane[] = [];
    const features: FaceFeature[] = [];
    const isStreet = street.has(direction);
    let spanM = 0;
    for (const run of runs) {
      spanM += run.length * FACES.sampleM;
      const cut = planesOf(run);
      planes.push(...cut);
      for (let i = 0; i < cut.length; i++) {
        const g = cut[i];
        if (i > 0) {
          features.push({
            direction,
            street: isStreet,
            kind: 'jog',
            widthM: 0,
            depthM: Math.abs(g.depthM - cut[i - 1].depthM),
            atM: g.fromM,
            behindFaceM: Math.min(g.depthM, cut[i - 1].depthM) - front
          });
        }
        if (i === 0 || i === cut.length - 1) continue;
        const before = cut[i - 1].depthM - g.depthM;
        const after = cut[i + 1].depthM - g.depthM;
        if (before > 0 && after > 0) {
          features.push({
            direction,
            street: isStreet,
            kind: 'projection',
            widthM: g.toM - g.fromM,
            depthM: Math.min(before, after),
            atM: (g.fromM + g.toM) / 2,
            behindFaceM: g.depthM - front
          });
        } else if (before < 0 && after < 0) {
          features.push({
            direction,
            street: isStreet,
            kind: 'recess',
            widthM: g.toM - g.fromM,
            depthM: Math.min(-before, -after),
            atM: (g.fromM + g.toM) / 2,
            behindFaceM: g.depthM - front
          });
        }
      }
    }
    profiles.push({ direction, street: isStreet, spanM, planes, features, tiltRad });
  }
  return profiles;
}

/**
 * A feature: kind 'projection' or 'recess' (never 'jog'), 1 to 6 m wide, 0.3 to 2 m proud of
 * or back from the planes on both sides.
 */
export const isFlair = (f: FaceFeature): boolean =>
  f.kind !== 'jog' && f.depthM >= 0.3 && f.depthM <= 2 && f.widthM >= 1 && f.widthM <= 6;

/**
 * The research's strict bay (feat.ts isBay): kind 'projection' or 'recess', 1.5 to 5 m wide,
 * 0.5 to 2 m deep. A strict recess counts, as it did in the research's table.
 */
export const isStrictBay = (f: FaceFeature): boolean =>
  f.kind !== 'jog' && f.depthM >= 0.5 && f.depthM <= 2 && f.widthM >= 1.5 && f.widthM <= 5;

/** Kind 'jog', a step of 0.3 to 2 m between planes. */
export const isEdgeJog = (f: FaceFeature): boolean =>
  f.kind === 'jog' && f.depthM >= 0.3 && f.depthM <= 2;

export interface RoofPart {
  areaM2: number;
  topM: number;
  underTopM: number;
  riseStories: number;
  sharedShare: number;
}

/** Columns standing on a lower column they share edge with. */
export function roofParts(m: Massing): RoofPart[] {
  const columns = m.columns.map((c) => ({
    ...c,
    areaM2: area(c.rings),
    grown: inflate(c.rings, 0.05)
  }));
  const out: RoofPart[] = [];
  for (const c of columns) {
    let perimeter = 0;
    for (const ring of c.rings) {
      for (let i = 0; i < ring.length; i++) {
        const q = ring[(i + 1) % ring.length];
        perimeter += Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
      }
    }
    let sharedLower = 0;
    let best = 0;
    let underTopM = 0;
    for (const o of columns) {
      if (o === c || o.topM >= c.topM - 0.05) continue;
      // the grown columns overlap in a strip 0.1 m wide along the shared edge
      const shared = area(intersect(c.grown, o.grown)) / 0.1;
      if (shared < 0.5) continue;
      sharedLower += shared;
      if (shared > best) {
        best = shared;
        underTopM = o.topM;
      }
    }
    if (!best) continue;
    out.push({
      areaM2: c.areaM2,
      topM: c.topM,
      underTopM,
      riseStories: storiesOf(c.topM) - storiesOf(underTopM),
      sharedShare: sharedLower / perimeter
    });
  }
  return out;
}

/**
 * Under 40 m², rising one or two stories, sharing 40% or more of its perimeter with lower
 * columns.
 */
export const isSmallRoofPart = (r: RoofPart): boolean =>
  r.areaM2 < 40 && r.riseStories >= 1 && r.riseStories <= 2 && r.sharedShare >= 0.4;
