// How close a bridge's model and the laser scan lie, both ways: the scan's points to the nearest
// surface of the whole model, and the surface of a check's parts to the nearest point. Both are
// taken by cells, so that a dense place counts no more than a thin one.
import type { BridgeMesh, BridgePart, Pair } from '../../src/lib/map/bridges/parts';

export interface PartCheck {
  name: string;
  parts: readonly string[];
  limitM: number;
  /** The least share of the part's cells that must be seen: a little under what was measured. */
  leastSeen: number;
  /** Its own `ON_FACE_M` and `SPACING_M`, where those are wrong for it. */
  onFaceM?: number;
  spacingM?: number;
  /**
   * Where the parts are one shape for several like it, as a bar is for a group of ropes: how far
   * each of those lies from it, by u and v. The scan is held to the shape at each of them, and
   * not to the shape itself, both ways; which faces are looked at stays with the model's own.
   */
  standsFor?: readonly Pair[];
  /**
   * Each box is to hold a piece of each of the check's parts, as `strays` goes part by part:
   * it tells a box that holds none of one.
   */
  everyBox?: boolean;
  /** Fixed boxes, typed from GG and never worked out from the model: u, |v| or v, z. */
  boxes: readonly Box[];
}

export interface Box {
  u: Pair;
  v: Pair;
  z: Pair;
  /** `v` is |v|: the box and its mirror. */
  eachSide?: boolean;
}

/** Points to leave out, and the model's surface with them; `overRoad` is a height over the road. */
export interface Mask {
  why: string;
  u: Pair;
  v: Pair;
  z?: Pair;
  overRoad?: Pair;
  eachSide?: boolean;
}

/** Where a part's own faces are not looked for, so that `strays` lets them be. */
export interface Unlooked extends Mask {
  parts: readonly string[];
}

export interface PartResult {
  name: string;
  limitM: number;
  leastSeen: number;
  /**
   * Shares within the limit, by cells: points to model, model to points (of its cells that are
   * seen); and of the model's cells, those with a point within 2 m.
   */
  toModel: number;
  toPoints: number;
  seen: number;
  /** How many cells: of points, of the model. */
  cells: [points: number, model: number];
}

/** Metres past which a point's distance to the model is no longer worked out. */
const REACH_M = 1;
const SEEN_M = 2;
const SAMPLE_M = 0.5;
const SPACING_M = 0.7;
/** A cell of fewer points, or samples, is left out. */
const LEAST_IN_CELL = 3;
const CABLE_CELL_M = 5;
/** How near a face a point lies that shows it: the scan's scatter on open steelwork. */
const ON_FACE_M = 0.1;
/** How far off its face a sample is asked whether it is inside something. */
const OFF_FACE_M = 0.01;
/** Two faces that look away from each other, or another way, by the cosine between them. */
const LOOKS_AWAY = -0.9;
const LOOKS_ASIDE = 0.7;
/** A face and an edge that look the same way. */
const SAME_WAY = 0.9;
/** Faces that look down past this are left out both ways: the laser is above them. */
const LOOKS_DOWN = -0.5;
/** A cable is looked for by its upper faces, each in cells of its own: a beam blurs the sides. */
const LOOKS_UP = 0.2;

export const passes = (r: PartResult): boolean =>
  r.toModel >= 0.95 && r.toPoints >= 0.95 && r.seen >= r.leastSeen;

const within = ([low, high]: Pair, x: number): boolean => x >= low && x <= high;

function inBox(box: Box, u: number, v: number, z: number): boolean {
  return within(box.u, u) && within(box.v, box.eachSide ? Math.abs(v) : v) && within(box.z, z);
}

/** A cell of a 1 m grid as one number; the bridge lies in u ±2000, v ±500, z -60 to 960. */
const keyOf = (i: number, j: number, k: number): number =>
  ((i + 2048) * 1024 + (j + 512)) * 1024 + (k + 64);
const cellOf = (u: number, v: number, z: number): number =>
  keyOf(Math.floor(u), Math.floor(v), Math.floor(z));

/** The masks by the metres of u they cover. */
class Masked {
  readonly #byU = new Map<number, Mask[]>();
  readonly #roadZ: (u: number) => number;

  constructor(masks: readonly Mask[], roadZ: (u: number) => number) {
    this.#roadZ = roadZ;
    for (const mask of masks)
      for (let i = Math.floor(mask.u[0]); i <= Math.floor(mask.u[1]); i++) {
        const here = this.#byU.get(i);
        if (here) here.push(mask);
        else this.#byU.set(i, [mask]);
      }
  }

  /** The first mask over a place. */
  over(u: number, v: number, z: number): Mask | undefined {
    return this.#byU.get(Math.floor(u))?.find((mask) => {
      if (!within(mask.u, u) || !within(mask.v, mask.eachSide ? Math.abs(v) : v)) return false;
      if (mask.z && !within(mask.z, z)) return false;
      return !mask.overRoad || within(mask.overRoad, z - this.#roadZ(u));
    });
  }
}

/** The points of a cloud by the metre of u, so that a box looks at its own only. */
class Cloud {
  readonly points: Float32Array;
  readonly #from: number;
  readonly #starts: Uint32Array;
  readonly #order: Uint32Array;

  constructor(points: Float32Array) {
    this.points = points;
    const n = points.length / 3;
    let [low, high] = [Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      low = Math.min(low, points[i * 3]);
      high = Math.max(high, points[i * 3]);
    }
    this.#from = n ? Math.floor(low) : 0;
    this.#starts = new Uint32Array((n ? Math.floor(high) - this.#from : 0) + 2);
    for (let i = 0; i < n; i++) this.#starts[Math.floor(points[i * 3]) - this.#from + 1]++;
    for (let b = 1; b < this.#starts.length; b++) this.#starts[b] += this.#starts[b - 1];
    const next = this.#starts.slice();
    this.#order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.#order[next[Math.floor(points[i * 3]) - this.#from]++] = i;
  }

  /** Calls `take` once for each point in any of the boxes. */
  each(boxes: readonly Box[], take: (u: number, v: number, z: number) => void): void {
    const byBin = new Map<number, Box[]>();
    for (const box of boxes) {
      const first = Math.max(0, Math.floor(box.u[0]) - this.#from);
      const last = Math.min(this.#starts.length - 2, Math.floor(box.u[1]) - this.#from);
      for (let bin = first; bin <= last; bin++) {
        const here = byBin.get(bin);
        if (here) here.push(box);
        else byBin.set(bin, [box]);
      }
    }
    for (const [bin, here] of byBin)
      for (let o = this.#starts[bin]; o < this.#starts[bin + 1]; o++) {
        const i = this.#order[o] * 3;
        const [u, v, z] = [this.points[i], this.points[i + 1], this.points[i + 2]];
        if (here.some((box) => inBox(box, u, v, z))) take(u, v, z);
      }
  }
}

/** Distances gathered by cell; the share of cells whose median is within a limit. */
class Cells {
  readonly #byCell = new Map<number, number[]>();

  add(cell: number, distance: number): void {
    const here = this.#byCell.get(cell);
    if (here) here.push(distance);
    else this.#byCell.set(cell, [distance]);
  }

  medians(): Map<number, number> {
    const medians = new Map<number, number>();
    for (const [cell, distances] of this.#byCell) {
      if (distances.length < LEAST_IN_CELL) continue;
      distances.sort((a, b) => a - b);
      medians.set(cell, distances[distances.length >> 1]);
    }
    return medians;
  }
}

const share = (medians: readonly number[], limit: number): number =>
  medians.length ? medians.filter((m) => m <= limit).length / medians.length : 0;

/** Square of the distance from a point to a triangle, `t` its nine numbers from `at`. */
function squareToTriangle(t: Float64Array, at: number, u: number, v: number, z: number): number {
  // Ericson, Real-Time Collision Detection, 5.1.5
  const [ax, ay, az] = [t[at], t[at + 1], t[at + 2]];
  const [abx, aby, abz] = [t[at + 3] - ax, t[at + 4] - ay, t[at + 5] - az];
  const [acx, acy, acz] = [t[at + 6] - ax, t[at + 7] - ay, t[at + 8] - az];
  const [apx, apy, apz] = [u - ax, v - ay, z - az];
  const square = (s: number, r: number): number =>
    (apx - s * abx - r * acx) ** 2 +
    (apy - s * aby - r * acy) ** 2 +
    (apz - s * abz - r * acz) ** 2;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return square(0, 0);
  const [bb, cc] = [abx * abx + aby * aby + abz * abz, acx * acx + acy * acy + acz * acz];
  const bc = abx * acx + aby * acy + abz * acz;
  const [d3, d4] = [d1 - bb, d2 - bc];
  if (d3 >= 0 && d4 <= d3) return square(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return square(d1 / (d1 - d3), 0);
  const [d5, d6] = [d1 - bc, d2 - cc];
  if (d6 >= 0 && d5 <= d6) return square(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return square(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return square(1 - w, w);
  }
  const whole = va + vb + vc;
  return square(vb / whole, vc / whole);
}

/** A model's triangles, by the 1 m cells they come within reach of. */
export class Surface {
  readonly #corners: Float64Array;
  readonly #near = new Map<number, number[]>();
  /** Those not upright, by the metre of u and v under them. */
  readonly #over = new Map<number, number[]>();

  constructor(mesh: BridgeMesh) {
    this.#corners = Float64Array.from({ length: mesh.indices.length * 3 }, (_, i) => {
      return mesh.positions[mesh.indices[Math.floor(i / 3)] * 3 + (i % 3)];
    });
    // from the middle of a cell to its farthest place in reach
    const apart = (REACH_M + Math.sqrt(3) / 2) ** 2;
    const put = (into: Map<number, number[]>, key: number, at: number) => {
      const here = into.get(key);
      if (here) here.push(at);
      else into.set(key, [at]);
    };
    for (let at = 0; at < this.#corners.length; at += 9) {
      const reach = [0, 1, 2].map((axis): Pair => {
        const values = [0, 3, 6].map((corner) => this.#corners[at + corner + axis]);
        return [
          Math.floor(Math.min(...values) - REACH_M),
          Math.floor(Math.max(...values) + REACH_M)
        ];
      });
      const [us, vs, zs] = reach;
      const upright = Math.abs(this.#area(at)) < 1e-9;
      for (let i = us[0]; i <= us[1]; i++)
        for (let j = vs[0]; j <= vs[1]; j++) {
          if (!upright) put(this.#over, keyOf(i, j, 0), at);
          for (let k = zs[0]; k <= zs[1]; k++)
            if (squareToTriangle(this.#corners, at, i + 0.5, j + 0.5, k + 0.5) <= apart)
              put(this.#near, keyOf(i, j, k), at);
        }
    }
  }

  /** Twice the area of a triangle seen from above; over 0 when it faces up. */
  #area(at: number): number {
    const t = this.#corners;
    return (
      (t[at + 3] - t[at]) * (t[at + 7] - t[at + 1]) - (t[at + 6] - t[at]) * (t[at + 4] - t[at + 1])
    );
  }

  /** Metres to the nearest face that a laser above can see; infinite past the reach. */
  distance(u: number, v: number, z: number): number {
    let least = REACH_M ** 2;
    let found = false;
    for (const at of this.#near.get(cellOf(u, v, z)) ?? []) {
      const square = squareToTriangle(this.#corners, at, u, v, z);
      if (square > least || this.#normal(at)[2] < LOOKS_DOWN) continue;
      least = square;
      found = true;
    }
    return found ? Math.sqrt(least) : Infinity;
  }

  /** Inside any part: more faces over the place face up than down. */
  inside(u: number, v: number, z: number): boolean {
    const t = this.#corners;
    // a little aside, so that no edge is counted twice
    const [x, y] = [u + 0.00137, v + 0.00211];
    let out = 0;
    for (const at of this.#over.get(keyOf(Math.floor(u), Math.floor(v), 0)) ?? []) {
      const area = this.#area(at);
      const [bu, bv] = [t[at + 3] - t[at], t[at + 4] - t[at + 1]];
      const [cu, cv] = [t[at + 6] - t[at], t[at + 7] - t[at + 1]];
      const s = ((x - t[at]) * cv - cu * (y - t[at + 1])) / area;
      const r = (bu * (y - t[at + 1]) - (x - t[at]) * bv) / area;
      if (s < 0 || r < 0 || s + r > 1) continue;
      const height = t[at + 2] + s * (t[at + 5] - t[at + 2]) + r * (t[at + 8] - t[at + 2]);
      if (height > z) out += Math.sign(area);
    }
    return out > 0;
  }

  /** Whether a place on a face that looks along `normal` is outside every part. */
  open([u, v, z]: readonly number[], [x, y, h]: readonly number[]): boolean {
    return !this.inside(u + OFF_FACE_M * x, v + OFF_FACE_M * y, z + OFF_FACE_M * h);
  }

  /**
   * Metres from a place to the nearest open face straight on or back along the level way `out`, of
   * those that look that way and `counts` takes; infinite where there is none within reach.
   */
  facing(place: readonly number[], out: Pair, counts: (index: number) => boolean): number {
    const [u, v, z] = place;
    const t = this.#corners;
    let least = Infinity;
    for (const at of this.#near.get(cellOf(u, v, z)) ?? []) {
      if (!counts(at / 3)) continue;
      const normal = this.#normal(at);
      const square = normal[0] * out[0] + normal[1] * out[1];
      if (square < SAME_WAY) continue;
      const [du, dv, dz] = [t[at] - u, t[at + 1] - v, t[at + 2] - z];
      const far = (du * normal[0] + dv * normal[1] + dz * normal[2]) / square;
      const hit = [u + far * out[0], v + far * out[1], z];
      if (Math.abs(far) >= Math.min(least, REACH_M)) continue;
      if (squareToTriangle(t, at, hit[0], hit[1], z) > 1e-9 || !this.open(hit, normal)) continue;
      least = Math.abs(far);
    }
    return least;
  }

  /**
   * Whether a place lies on an open face, within `limitM`, of those `counts` takes by the first
   * of its indices and the way it looks.
   */
  onFace(
    place: readonly number[],
    limitM: number,
    counts: (index: number, normal: readonly number[]) => boolean
  ): boolean {
    const [u, v, z] = place;
    const t = this.#corners;
    for (const at of this.#near.get(cellOf(u, v, z)) ?? []) {
      const normal = this.#normal(at);
      if (!counts(at / 3, normal)) continue;
      const [x, y, h] = normal;
      if (squareToTriangle(t, at, u, v, z) > limitM ** 2) continue;
      const back = (t[at] - u) * x + (t[at + 1] - v) * y + (t[at + 2] - z) * h;
      if (this.open([u + back * x, v + back * y, z + back * h], normal)) return true;
    }
    return false;
  }

  #normal(at: number): readonly [number, number, number] {
    const t = this.#corners;
    const [au, av, az] = [t[at + 3] - t[at], t[at + 4] - t[at + 1], t[at + 5] - t[at + 2]];
    const [bu, bv, bz] = [t[at + 6] - t[at], t[at + 7] - t[at + 1], t[at + 8] - t[at + 2]];
    const [x, y, h] = [av * bz - az * bv, az * bu - au * bz, au * bv - av * bu];
    const length = Math.hypot(x, y, h) || 1;
    return [x / length, y / length, h / length];
  }

  /** Places half a metre apart on a run of triangles, with the way each faces. */
  samples(
    from: number,
    count: number,
    take: (u: number, v: number, z: number, normal: number[]) => void
  ): void {
    const t = this.#corners;
    for (let at = from * 3; at < (from + count) * 3; at += 9) {
      const corners = [0, 3, 6].map((c) => [t[at + c], t[at + c + 1], t[at + c + 2]]);
      const side = (i: number): number[] => {
        const [a, b] = [corners[i], corners[(i + 1) % 3]];
        return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      };
      const [e, f] = [side(0), side(1)];
      const normal = [
        e[1] * f[2] - e[2] * f[1],
        e[2] * f[0] - e[0] * f[2],
        e[0] * f[1] - e[1] * f[0]
      ];
      const area = Math.hypot(...normal);
      if (area < 1e-9) continue;
      // rows along the longest side
      const lengths = [0, 1, 2].map((i) => Math.hypot(...side(i)));
      const long = lengths.indexOf(Math.max(...lengths));
      const [a, b, tip] = [corners[long], corners[(long + 1) % 3], corners[(long + 2) % 3]];
      const rows = Math.ceil(area / lengths[long] / SAMPLE_M);
      for (let r = 0; r < rows; r++) {
        const up = (r + 0.5) / rows;
        const places = Math.ceil((lengths[long] * (1 - up)) / SAMPLE_M);
        for (let p = 0; p < places; p++) {
          const along = ((p + 0.5) / places) * (1 - up);
          const place = a.map((x, i) => x + along * (b[i] - x) + up * (tip[i] - x));
          take(place[0], place[1], place[2], [
            normal[0] / area,
            normal[1] / area,
            normal[2] / area
          ]);
        }
      }
    }
  }
}

/** Points by 1 m cells, to find the nearest one to a place. */
class Near {
  readonly #cells = new Map<number, number[]>();

  add(u: number, v: number, z: number): void {
    const key = cellOf(u, v, z);
    const here = this.#cells.get(key);
    if (here) here.push(u, v, z);
    else this.#cells.set(key, [u, v, z]);
  }

  /**
   * Metres the nearest point lies off a face, from a place on it. The scan has 1 to 9 points a
   * square metre on most faces, so the nearest one is 0.2 to 0.5 m along even where the face is
   * right: how far along it is does not count. Under 0 behind the face; infinite where the place
   * is not seen: no point within `SEEN_M`, or the nearest over `spacingM` along, at the edge of
   * what is hidden.
   */
  offFace(
    u: number,
    v: number,
    z: number,
    normal: readonly number[],
    spacingM: number
  ): { off: number; point?: readonly number[] } {
    const [i0, j0, k0] = [Math.floor(u), Math.floor(v), Math.floor(z)];
    let least = SEEN_M ** 2;
    let off = Infinity;
    let point: readonly number[] | undefined;
    // shell by shell: what lies in shell r is at least r - 1 away
    for (let r = 0; r <= SEEN_M && Math.max(r - 1, 0) ** 2 <= least; r++)
      for (let i = -r; i <= r; i++)
        for (let j = -r; j <= r; j++) {
          const step = Math.max(Math.abs(i), Math.abs(j)) === r ? 1 : 2 * r;
          for (let k = -r; k <= r; k += step) {
            const here = this.#cells.get(keyOf(i0 + i, j0 + j, k0 + k));
            if (!here) continue;
            for (let p = 0; p < here.length; p += 3) {
              const [du, dv, dz] = [here[p] - u, here[p + 1] - v, here[p + 2] - z];
              const square = du ** 2 + dv ** 2 + dz ** 2;
              if (square > least) continue;
              least = square;
              off = du * normal[0] + dv * normal[1] + dz * normal[2];
              point = [here[p], here[p + 1], here[p + 2]];
            }
          }
        }
    const along = point ? Math.sqrt(Math.max(least - off ** 2, 0)) : Infinity;
    return along <= spacingM ? { off, point } : { off: Infinity };
  }
}

const grown = (box: Box, by: number): Box => ({
  ...box,
  u: [box.u[0] - by, box.u[1] + by],
  v: [box.v[0] - by, box.v[1] + by],
  z: [box.z[0] - by, box.z[1] + by]
});

const partOf = (mesh: BridgeMesh, name: string): BridgePart => {
  const part = mesh.parts.find((p) => p.name === name);
  if (!part) throw new Error(`no bridge part ${name}`);
  return part;
};

/** A model with some parts put at each of `offsets` from where they are, in place of them. */
function repeated(mesh: BridgeMesh, names: readonly string[], offsets: readonly Pair[]) {
  const positions = Array.from(mesh.positions);
  const indices: number[] = [];
  const parts = mesh.parts.map((part): BridgePart => {
    const own = mesh.indices.subarray(part.from, part.from + part.count);
    const from = indices.length;
    if (!names.includes(part.name)) for (const corner of own) indices.push(corner);
    else
      for (const [du, dv] of offsets)
        for (const corner of own) {
          const [u, v, z] = mesh.positions.subarray(corner * 3, corner * 3 + 3);
          indices.push(positions.length / 3);
          positions.push(u + du, v + dv, z);
        }
    return { ...part, from, count: indices.length - from };
  });
  return {
    ...mesh,
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    parts
  };
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1];

export function fit(
  mesh: BridgeMesh,
  points: Float32Array,
  checks: readonly PartCheck[],
  masks: readonly Mask[],
  roadZ: (u: number) => number
): PartResult[] {
  const surface = new Surface(mesh);
  const cloud = new Cloud(points);
  const masked = new Masked(masks, roadZ);
  return checks.map((check) => {
    const { name, limitM, leastSeen, onFaceM = ON_FACE_M, spacingM = SPACING_M } = check;
    const { standsFor = [[0, 0]] } = check;
    const parts = check.parts.map((part) => partOf(mesh, part));
    // what the scan is held to
    const drawn = check.standsFor ? repeated(mesh, check.parts, standsFor) : mesh;
    const held = check.standsFor ? new Surface(drawn) : surface;
    const heldParts = check.parts.map((part) => partOf(drawn, part));
    const cable = parts.every((part) => part.kind === 'cable');
    const cell = (
      u: number,
      v: number,
      z: number,
      normal: readonly number[] = [0, 0, 1]
    ): number =>
      cable
        ? keyOf(Math.floor(u / CABLE_CELL_M), v < 0 ? -1 : 1, Math.round(normal[1]))
        : cellOf(u, v, z);

    const ofPoints = new Cells();
    const across = new Map<number, number[]>();
    cloud.each(check.boxes, (u, v, z) => {
      if (masked.over(u, v, z)) return;
      const key = cell(u, v, z);
      ofPoints.add(key, held.distance(u, v, z));
      if (!cable) return;
      const here = across.get(key);
      if (here) here.push(v);
      else across.set(key, [v]);
    });
    const toModel = ofPoints.medians();
    // both sides of a cable are in one cell, so its place across is held by itself
    if (cable) {
      const axis = middleAcross(mesh, parts, check.boxes);
      for (const [key, distance] of toModel)
        toModel.set(key, Math.max(distance, Math.abs(median(across.get(key)!) - axis)));
    }

    // the nearest point may lie just outside the boxes
    const near = new Near();
    cloud.each(
      check.boxes.map((box) => grown(box, SEEN_M)),
      (u, v, z) => {
        if (!masked.over(u, v, z)) near.add(u, v, z);
      }
    );
    const ofModel = new Cells();
    const against = (u: number, v: number, z: number, normal: readonly number[]): void => {
      const key = cell(u, v, z, normal);
      const { off, point } = near.offFace(u, v, z, normal, spacingM);
      if (point && Math.abs(off) > limitM) {
        const alike = (way: readonly number[]): number =>
          way[0] * normal[0] + way[1] * normal[1] + way[2] * normal[2];
        // the point shows the other side of what is thin: this side is hidden behind it
        if (off < 0 && held.onFace(point, onFaceM, (_, way) => alike(way) < LOOKS_AWAY)) return;
        // or it shows another part, or a face that looks another way, and nothing of this one
        const another = (index: number, way: readonly number[]): boolean =>
          alike(way) < LOOKS_ASIDE ||
          !heldParts.some(({ from, count }) => index >= from && index < from + count);
        if (held.onFace(point, onFaceM, another)) {
          ofModel.add(key, Infinity);
          return;
        }
      }
      ofModel.add(key, Math.abs(off));
    };
    for (const part of parts)
      surface.samples(part.from, part.count, (u, v, z, normal) => {
        if (normal[2] < (cable ? LOOKS_UP : LOOKS_DOWN)) return;
        if (!check.boxes.some((box) => inBox(box, u, v, z)) || masked.over(u, v, z)) return;
        if (!surface.open([u, v, z], normal)) return;
        for (const [du, dv] of standsFor) against(u + du, v + dv, z, normal);
      });

    const [medians, all] = [[...toModel.values()], [...ofModel.medians().values()]];
    const seen = all.filter((m) => m <= SEEN_M);
    return {
      name,
      limitM,
      leastSeen,
      toModel: share(medians, limitM),
      toPoints: share(seen, limitM),
      seen: all.length ? seen.length / all.length : 0,
      cells: [medians.length, all.length]
    };
  });
}

/** The middle of some parts across the bridge, as far along it as the boxes go. */
function middleAcross(
  mesh: BridgeMesh,
  parts: readonly BridgePart[],
  boxes: readonly Box[]
): number {
  const [low, high] = [
    Math.min(...boxes.map(({ u }) => u[0])),
    Math.max(...boxes.map(({ u }) => u[1]))
  ];
  const corners = parts.flatMap(({ from, count }) => [
    ...mesh.indices.subarray(from, from + count)
  ]);
  const inside = corners.filter((i) => within([low, high], mesh.positions[i * 3]));
  // a straight piece may have its ends outside the boxes
  const vs = (inside.length ? inside : corners).map((i) => mesh.positions[i * 3 + 1]);
  return (Math.min(...vs) + Math.max(...vs)) / 2;
}

/**
 * The checked parts with open faces in no box of their checks, under no mask and not in `unlooked`:
 * a part built too tall or too long would else be looked at no further than its boxes. And the
 * boxes with no such face in them, where each is to hold one: 0 places, `at` its middle.
 */
export function strays(
  mesh: BridgeMesh,
  checks: readonly PartCheck[],
  masks: readonly Mask[],
  unlooked: readonly Unlooked[],
  roadZ: (u: number) => number
): { part: string; places: number; at: number[] }[] {
  const surface = new Surface(mesh);
  const masked = new Masked(masks, roadZ);
  return [...new Set(checks.flatMap((check) => check.parts))].flatMap((name) => {
    const own = checks.filter((check) => check.parts.includes(name));
    const boxes = own.flatMap((check) => check.boxes);
    const named = new Masked(
      unlooked.filter(({ parts }) => parts.includes(name)),
      roadZ
    );
    const part = mesh.parts.find((p) => p.name === name);
    if (!part) return [];
    let places = 0;
    let at: number[] = [];
    const empty = new Set(own.flatMap((check) => (check.everyBox ? check.boxes : [])));
    surface.samples(part.from, part.count, (u, v, z, normal) => {
      if (normal[2] < LOOKS_DOWN) return;
      for (const box of empty) if (inBox(box, u, v, z)) empty.delete(box);
      if (boxes.some((box) => inBox(box, u, v, z))) return;
      if (masked.over(u, v, z) || named.over(u, v, z)) return;
      if (!surface.open([u, v, z], normal)) return;
      places++;
      at = [u, v, z];
    });
    const bare = [...empty].map(({ u, v, z }) => ({
      part: name,
      places: 0,
      at: [u, v, z].map(([low, high]) => (low + high) / 2)
    }));
    return places ? [{ part: name, places, at }, ...bare] : bare;
  });
}

/** How many points of the checks' boxes each mask takes out, by why; a point counts once. */
export function takenOut(
  points: Float32Array,
  checks: readonly PartCheck[],
  masks: readonly Mask[],
  roadZ: (u: number) => number
): { why: string; points: number }[] {
  const counts = new Map(masks.map((mask) => [mask.why, 0]));
  const masked = new Masked(masks, roadZ);
  new Cloud(points).each(
    checks.flatMap((check) => check.boxes),
    (u, v, z) => {
      const mask = masked.over(u, v, z);
      if (mask) counts.set(mask.why, counts.get(mask.why)! + 1);
    }
  );
  return [...counts].map(([why, count]) => ({ why, points: count }));
}
