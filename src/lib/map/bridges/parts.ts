// The closed shapes a bridge model is built of. Local metres, z up; faces are counter-clockwise
// seen from outside.
import earcut from 'earcut';
import type { ModelMesh, ThinParts } from '../mesh/lot-control';

export type Point = readonly [x: number, y: number, z: number];
export type Pair = readonly [a: number, b: number];
export type PartKind = 'solid' | 'cable' | 'brace' | 'rope' | 'truss';
/** The least width on the screen, device pixels, of the kinds that are widened. */
export const LEAST_PX = { cable: 1.5, brace: 1, rope: 1, truss: 1 } as const;
/** The kinds that grow fainter as they are widened. */
export const FAINT: readonly PartKind[] = ['rope', 'truss'];

export interface BridgePart {
  name: string;
  kind: PartKind;
  from: number;
  count: number;
}

export interface BridgeMesh extends ModelMesh {
  thin: ThinParts;
  parts: readonly BridgePart[];
}

/** A part as it is built; indices are into its own vertices. */
interface Draft {
  name: string;
  kind: PartKind;
  positions: number[];
  normals: number[];
  axis: number[];
  leastPx: number[];
  indices: number[];
}

const NONE: Point = [0, 0, 0];
const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Point, k: number): Point => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const unit = (a: Point): Point => scale(a, 1 / (Math.hypot(...a) || 1));

/** Twice the area an outline encloses; over 0 when it runs counter-clockwise. */
const signedArea = (outline: readonly Pair[]): number =>
  outline.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = outline[(i + 1) % outline.length];
    return sum + x * nextY - nextX * y;
  }, 0);

const flatten = (loop: readonly Point[]): Pair[] => loop.map(([x, y]) => [x, y]);
const ordered = ([a, b]: Pair): Pair => (a <= b ? [a, b] : [b, a]);
const rectangle = (x: Pair, y: Pair, z: number): Point[] => {
  const [x0, x1] = ordered(x);
  const [y0, y1] = ordered(y);
  return [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z]
  ];
};

export class BridgeBuilder {
  readonly #parts: Draft[] = [];

  /** What follows belongs to this part; a name comes once. */
  part(name: string, kind: PartKind): this {
    if (this.#parts.some((p) => p.name === name)) throw new Error(`bridge part ${name}: twice`);
    this.#parts.push({
      name,
      kind,
      positions: [],
      normals: [],
      axis: [],
      leastPx: [],
      indices: []
    });
    return this;
  }

  /** Two outlines of as many points, one over the other; either way round. */
  loft(bottom: readonly Point[], top: readonly Point[]): void {
    const turned = signedArea(flatten(bottom)) < 0;
    const lower = turned ? [...bottom].reverse() : bottom;
    const upper = turned ? [...top].reverse() : top;
    this.#wall(lower, upper);
    this.#cap(upper, flatten(upper), false);
    this.#cap(lower, flatten(lower), true);
  }

  prism(outline: readonly Pair[], z0: number, z1: number): void {
    const [low, high] = ordered([z0, z1]);
    this.loft(
      outline.map(([x, y]): Point => [x, y, low]),
      outline.map(([x, y]): Point => [x, y, high])
    );
  }

  box(x: Pair, y: Pair, z: Pair): void {
    const [low, high] = ordered(z);
    this.loft(rectangle(x, y, low), rectangle(x, y, high));
  }

  taper(foot: { x: Pair; y: Pair }, z0: number, head: { x: Pair; y: Pair }, z1: number): void {
    const below = rectangle(foot.x, foot.y, z0);
    const above = rectangle(head.x, head.y, z1);
    if (z0 <= z1) this.loft(below, above);
    else this.loft(above, below);
  }

  /** A (y, z) outline, hollows allowed, from x0 to x1. */
  extrude(profile: readonly Pair[], x0: number, x1: number): void {
    const outline = signedArea(profile) < 0 ? [...profile].reverse() : profile;
    const [near, far] = ordered([x0, x1]);
    const lower = outline.map(([y, z]): Point => [near, y, z]);
    const upper = outline.map(([y, z]): Point => [far, y, z]);
    this.#wall(lower, upper);
    this.#cap(upper, outline, false);
    this.#cap(lower, outline, true);
  }

  /** A wall between two outlines of as many points. */
  ring(outer: readonly Pair[], inner: readonly Pair[], z0: number, z1: number): void {
    const turned = signedArea(outer) < 0;
    const [low, high] = ordered([z0, z1]);
    const loop = (outline: readonly Pair[], z: number): Point[] =>
      (turned ? [...outline].reverse() : outline).map(([x, y]): Point => [x, y, z]);
    const outerLow = loop(outer, low);
    const outerHigh = loop(outer, high);
    const innerLow = loop(inner, low);
    const innerHigh = loop(inner, high);
    this.#wall(outerLow, outerHigh);
    this.#wall(innerHigh, innerLow);
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      this.#face([outerHigh[i], outerHigh[j], innerHigh[j], innerHigh[i]]);
      this.#face([innerLow[i], innerLow[j], outerLow[j], outerLow[i]]);
    }
  }

  /** One bar along a path: `acrossM` level, `deepM` the other way; mitred at the bends. */
  bar(path: readonly Point[], acrossM: number, deepM: number, up: Point = [0, 0, 1]): void {
    const rings = this.#rings(path, up, (across, deep) =>
      [
        [-1, -1],
        [-1, 1],
        [1, 1],
        [1, -1]
      ].map(([a, d]) => add(scale(across, (a * acrossM) / 2), scale(deep, (d * deepM) / 2)))
    );
    const half = Math.min(acrossM, deepM) / 2;
    for (let k = 1; k < path.length; k++)
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        const offsets = [rings[k - 1][i], rings[k - 1][j], rings[k][j], rings[k][i]];
        const nodes = [path[k - 1], path[k - 1], path[k], path[k]];
        this.#face(
          offsets.map((offset, c) => add(nodes[c], offset)),
          offsets,
          half
        );
      }
    this.#ends(path, rings, half);
  }

  /** Smooth normals round it, flat ends. */
  tube(path: readonly Point[], radiusM: number, sides = 6): void {
    const rings = this.#rings(path, [0, 0, 1], (across, deep) =>
      Array.from({ length: sides }, (_, i) => {
        const turn = (2 * Math.PI * i) / sides;
        return add(scale(across, radiusM * Math.cos(turn)), scale(deep, -radiusM * Math.sin(turn)));
      })
    );
    const part = this.#current();
    const first = part.positions.length / 3;
    path.forEach((node, k) => {
      // a mitred ring is stretched along its path: the normal is what is left across it
      const along = unit(sub(path[Math.max(k, 1)], path[Math.max(k, 1) - 1]));
      for (const offset of rings[k]) {
        const normal = unit(sub(offset, scale(along, dot(offset, along))));
        this.#vertex(add(node, offset), normal, offset, radiusM);
      }
    });
    for (let k = 1; k < path.length; k++)
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        const a = first + (k - 1) * sides;
        const b = first + k * sides;
        part.indices.push(a + i, a + j, b + j, a + i, b + j, b + i);
      }
    this.#ends(path, rings, radiusM);
  }

  /** The parts in order, faint ones last. */
  finish(): BridgeMesh {
    const faint = (part: Draft): boolean => FAINT.includes(part.kind);
    const inOrder = [...this.#parts.filter((p) => !faint(p)), ...this.#parts.filter(faint)];
    const vertices = inOrder.reduce((n, p) => n + p.leastPx.length, 0);
    const indices = new Uint32Array(inOrder.reduce((n, p) => n + p.indices.length, 0));
    const positions = new Float32Array(vertices * 3);
    const normals = new Float32Array(vertices * 3);
    const axis = new Float32Array(vertices * 4);
    const leastPx = new Float32Array(vertices);
    const parts: BridgePart[] = [];
    let vertex = 0;
    let from = 0;
    let faintFrom = indices.length;
    for (const part of inOrder) {
      if (faint(part)) faintFrom = Math.min(faintFrom, from);
      positions.set(part.positions, vertex * 3);
      normals.set(part.normals, vertex * 3);
      axis.set(part.axis, vertex * 4);
      leastPx.set(part.leastPx, vertex);
      part.indices.forEach((index, i) => (indices[from + i] = index + vertex));
      parts.push({ name: part.name, kind: part.kind, from, count: part.indices.length });
      vertex += part.leastPx.length;
      from += part.indices.length;
    }
    return { positions, normals, indices, thin: { axis, leastPx, faintFrom }, parts };
  }

  #current(): Draft {
    const part = this.#parts.at(-1);
    if (!part) throw new Error('bridge shape before any part');
    return part;
  }

  /** A vertex; `halfM` is the half width of the thin thing it is `offset` from the axis of. */
  #vertex(at: Point, normal: Point, offset: Point, halfM: number): void {
    const part = this.#current();
    const thin = part.kind !== 'solid' && halfM > 0;
    part.positions.push(...at);
    part.normals.push(...normal);
    part.axis.push(...(thin ? offset : NONE), thin ? halfM : 0);
    part.leastPx.push(thin ? LEAST_PX[part.kind as keyof typeof LEAST_PX] : 0);
  }

  /** One flat face with vertices and a normal of its own. */
  #face(
    corners: readonly Point[],
    offsets?: readonly Point[],
    halfM = 0,
    triangles: readonly number[] = corners.slice(2).flatMap((_, i) => [0, i + 1, i + 2])
  ): void {
    // Newell's sum: sound for a concave outline too
    let normal: Point = NONE;
    corners.forEach((corner, i) => {
      const next = corners[(i + 1) % corners.length];
      normal = add(normal, cross(sub(corner, corners[0]), sub(next, corners[0])));
    });
    normal = unit(normal);
    const part = this.#current();
    const first = part.positions.length / 3;
    corners.forEach((corner, i) =>
      this.#vertex(corner, normal, offsets?.[i] ?? NONE, offsets ? halfM : 0)
    );
    part.indices.push(...triangles.map((i) => first + i));
  }

  /** The sides between two loops, counter-clockwise seen from the upper one. */
  #wall(lower: readonly Point[], upper: readonly Point[]): void {
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      this.#face([lower[i], lower[j], upper[j], upper[i]]);
    }
  }

  /** An end of a loft: `outline` is the loop as seen along the axis, counter-clockwise. */
  #cap(loop: readonly Point[], outline: readonly Pair[], under: boolean): void {
    const found = earcut(outline.flat());
    const triangles: number[] = [];
    for (let t = 0; t < found.length; t += 3) {
      const [a, b, c] = found.slice(t, t + 3);
      const ccw = signedArea([outline[a], outline[b], outline[c]]) > 0;
      triangles.push(a, ...(ccw !== under ? [b, c] : [c, b]));
    }
    const corners = under ? [...loop].reverse() : loop;
    const at = (i: number): number => (under ? loop.length - 1 - i : i);
    this.#face(corners, undefined, 0, triangles.map(at));
  }

  /**
   * The offsets of a section at each node of a path: the section square to the segment arriving
   * there (leaving, at the first), slid along it onto the plane that halves the bend.
   */
  #rings(
    path: readonly Point[],
    up: Point,
    section: (across: Point, deep: Point) => Point[]
  ): Point[][] {
    const along = path.slice(1).map((node, k) => unit(sub(node, path[k])));
    return path.map((_, k) => {
      const arriving = along[Math.max(k - 1, 0)];
      const leaving = along[Math.min(k, along.length - 1)];
      let level = cross(arriving, up);
      // a bar along `up` has no level side of its own
      if (Math.hypot(...level) < 1e-6)
        level = cross(arriving, Math.abs(arriving[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
      const across = unit(level);
      const mitre = unit(add(arriving, leaving));
      const slope = dot(arriving, mitre);
      return section(across, cross(across, arriving)).map((offset) =>
        slope > 1e-6 ? sub(offset, scale(arriving, dot(offset, mitre) / slope)) : offset
      );
    });
  }

  /** The flat ends of a bar or a tube. */
  #ends(path: readonly Point[], rings: readonly Point[][], halfM: number): void {
    const last = path.length - 1;
    const end = (k: number, offsets: readonly Point[]) =>
      this.#face(
        offsets.map((offset) => add(path[k], offset)),
        offsets,
        halfM
      );
    end(0, [...rings[0]].reverse());
    end(last, rings[last]);
  }
}
