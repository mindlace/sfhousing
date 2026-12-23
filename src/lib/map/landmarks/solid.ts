// Closed solids in local metres (x east, y north, z up) for the landmark models: every face is
// wound counter-clockwise from outside and carries its own normals.
import type { ModelMesh } from '../mesh/lot-control';

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t
];

/** A ring at one height: counter-clockwise from above. */
export interface Level {
  z: number;
  ring: readonly Vec2[];
}

export class SolidBuilder {
  readonly #positions: number[] = [];
  readonly #normals: number[] = [];
  readonly #indices: number[] = [];

  #vertex(p: Vec3, n: Vec3): number {
    this.#positions.push(...p);
    this.#normals.push(...n);
    return this.#positions.length / 3 - 1;
  }

  triangle(a: Vec3, b: Vec3, c: Vec3, normals?: readonly [Vec3, Vec3, Vec3]): void {
    const face = cross(sub(b, a), sub(c, a));
    if (Math.hypot(...face) < 1e-9) return;
    const n = unit(face);
    const [na, nb, nc] = normals ?? [n, n, n];
    this.#indices.push(this.#vertex(a, na), this.#vertex(b, nb), this.#vertex(c, nc));
  }

  /** A quad, its corners counter-clockwise from outside. */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }

  /** Closes a ring that is star-shaped about its mean: `up` for a roof, false for an underside. */
  cap({ z, ring }: Level, up: boolean): void {
    const n = ring.length;
    const centre: Vec3 = [
      ring.reduce((s, p) => s + p[0], 0) / n,
      ring.reduce((s, p) => s + p[1], 0) / n,
      z
    ];
    for (let i = 0; i < n; i++) {
      const a: Vec3 = [...ring[i], z];
      const b: Vec3 = [...ring[(i + 1) % n], z];
      if (up) this.triangle(centre, a, b);
      else this.triangle(centre, b, a);
    }
  }

  /**
   * A solid through rings of equal length, bottom first. `smooth` shades the wall as one
   * curved surface; otherwise each face is flat.
   */
  loft(levels: readonly Level[], { smooth = false } = {}): void {
    const at = (l: number, i: number): Vec3 => {
      const { ring, z } = levels[l];
      return [...ring[(i + ring.length) % ring.length], z];
    };
    const top = levels.length - 1;
    const normal = (l: number, i: number): Vec3 =>
      unit(
        cross(
          sub(at(l, i + 1), at(l, i - 1)),
          sub(at(Math.min(l + 1, top), i), at(Math.max(l - 1, 0), i))
        )
      );
    for (let l = 0; l < top; l++) {
      for (let i = 0; i < levels[l].ring.length; i++) {
        const [a, b, c, d] = [at(l, i), at(l, i + 1), at(l + 1, i + 1), at(l + 1, i)];
        if (!smooth) {
          this.quad(a, b, c, d);
          continue;
        }
        const [na, nb] = [normal(l, i), normal(l, i + 1)];
        const [nc, nd] = [normal(l + 1, i + 1), normal(l + 1, i)];
        this.triangle(a, b, c, [na, nb, nc]);
        this.triangle(a, c, d, [na, nc, nd]);
      }
    }
    this.cap(levels[0], false);
    this.cap(levels[top], true);
  }

  /** An axis-aligned box. */
  box(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): void {
    const ring: Vec2[] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1]
    ];
    this.loft([
      { z: z0, ring },
      { z: z1, ring }
    ]);
  }

  /** A square bar from `a` to `b`, `width` across. */
  bar(a: Vec3, b: Vec3, width: number): void {
    const axis = unit(sub(b, a));
    const side = unit(cross(axis, Math.abs(axis[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1]));
    const up = cross(side, axis);
    const h = width / 2;
    const corner = (p: Vec3, s: number, u: number): Vec3 => [
      p[0] + (side[0] * s + up[0] * u) * h,
      p[1] + (side[1] * s + up[1] * u) * h,
      p[2] + (side[2] * s + up[2] * u) * h
    ];
    const signs: readonly Vec2[] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1]
    ];
    const start = signs.map(([s, u]) => corner(a, s, u));
    const end = signs.map(([s, u]) => corner(b, s, u));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(start[j], start[i], end[i], end[j]);
    }
    this.quad(start[0], start[1], start[2], start[3]);
    this.quad(end[3], end[2], end[1], end[0]);
  }

  build(): ModelMesh {
    const vertices = this.#positions.length / 3;
    return {
      positions: new Float32Array(this.#positions),
      normals: new Float32Array(this.#normals),
      indices: vertices < 65_536 ? new Uint16Array(this.#indices) : new Uint32Array(this.#indices)
    };
  }
}
