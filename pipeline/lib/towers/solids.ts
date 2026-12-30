// A hand-made shape's solids as closed meshes in the file's own frame, before they are joined.
import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { fromPath, polygonsOfTree, ringArea, toPath } from '../../../src/lib/solids/rings.js';
import { earcutInPlane } from '../solids/repair.js';
import { everySolid, NEARLY_UPRIGHT } from './items/place.js';
import {
  rectOutline,
  type Point2,
  type Point3,
  type Shape,
  type ShapeLevel,
  type ShapeSolid
} from './shape.js';

/** Metres in the file's frame, z up, wound outward. */
export interface LocalMesh {
  positions: Float64Array;
  indices: Uint32Array;
  /** One number a triangle: 0 flat, else the curved wall it belongs to. */
  groups: Uint32Array;
}

type LevelSolid = Extract<ShapeSolid, { levels: ShapeLevel[] }>;
type BarSolid = Extract<ShapeSolid, { bar: unknown }>;
type FacesSolid = Extract<ShapeSolid, { faces: unknown }>;

/** Clipper works to this many decimals of a metre. */
const DECIMALS = 6;
/** Metres: a point this near a corner or an edge is on it. Ten of clipper's steps. */
const SAME_PLACE_M = 1e-5;
/** Far more triangles than a tower may have; a solid cut into this many is being cut for ever. */
const MOST_CUTS = 100_000;

/** The outline and holes at each height, outlines anticlockwise and holes clockwise. */
export interface Stage {
  z: number;
  rings: Point2[][];
}

/**
 * Each level with its rings; a level that carries on the one below has the same array. A corner in
 * the same place as one of the level below, but for rounding, is given that corner's numbers.
 */
export function stagesOf(levels: readonly ShapeLevel[]): Stage[] {
  let rings: Point2[][] = [];
  return levels.map((level) => {
    const outline = level.rect ? rectOutline(level.rect) : level.outline;
    if (outline) {
      const below = rings;
      rings = [
        outline,
        ...(level.holes ?? []).map((hole) => (ringArea(hole) > 0 ? hole.toReversed() : hole))
      ].map((ring) => ring.map((corner) => onCorner(corner, below)));
    }
    return { z: level.z, rings };
  });
}

/** Whether the point lies on the edge a to b, away from its ends. */
function onEdge(a: Point2, b: Point2, point: Point2): boolean {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const [x, y] = [point[0] - a[0], point[1] - a[1]];
  const length = Math.hypot(dx, dy);
  const along = (x * dx + y * dy) / length;
  const off = Math.abs(x * dy - y * dx) / length;
  return along > SAME_PLACE_M && along < length - SAME_PLACE_M && off < SAME_PLACE_M;
}

/**
 * The same ground with every place where its rings touch taken apart: ground that meets only at a
 * corner becomes two rings, and a hole that touches its outline becomes part of it, as earcut
 * needs. Each edge is followed by the next edge clockwise from it, so the ground stays on the left.
 */
function untouching(rings: Point2[][]): Point2[][] {
  const corners = rings.flat();
  const leaving = new Map<string, { to: Point2; angle: number }[]>();
  for (const ring of rings)
    ring.forEach((from, i) => {
      const to = ring[(i + 1) % ring.length];
      const reach = (p: Point2) => (p[0] - from[0]) ** 2 + (p[1] - from[1]) ** 2;
      const stops = corners.filter((c) => onEdge(from, to, c)).sort((p, q) => reach(p) - reach(q));
      let at = from;
      for (const next of [...stops, to]) {
        if (next[0] === at[0] && next[1] === at[1]) continue;
        const angle = Math.atan2(next[1] - at[1], next[0] - at[0]);
        const edges = leaving.get(at.join()) ?? [];
        leaving.set(at.join(), [...edges, { to: next, angle }]);
        at = next;
      }
    });
  const out: Point2[][] = [];
  for (const [start, edges] of leaving)
    while (edges.length) {
      const first = edges[0];
      const ring: Point2[] = [];
      let edge = first;
      let from = start;
      do {
        const here = leaving.get(from)!;
        here.splice(here.indexOf(edge), 1);
        ring.push(edge.to);
        from = edge.to.join();
        const back = edge.angle + Math.PI;
        const clockwise = (angle: number) => {
          const turn = (back - angle) % (2 * Math.PI);
          return turn <= 0 ? turn + 2 * Math.PI : turn;
        };
        const next = [...(leaving.get(from) ?? [])];
        if (from === start) next.push(first);
        edge = next.reduce((a, b) => (clockwise(b.angle) < clockwise(a.angle) ? b : a));
      } while (edge !== first);
      out.push(ring);
    }
  return out;
}

/** The corner of `rings` in the same place as the point, which rounding moved; else the point. */
function onCorner(point: Point2, rings: readonly Point2[][]): Point2 {
  for (const ring of rings)
    for (const corner of ring)
      if (Math.hypot(corner[0] - point[0], corner[1] - point[1]) < SAME_PLACE_M) return corner;
  return point;
}

/** The ground of one level's rings that the other's do not cover, as polygons with their holes. */
function uncovered(one: Point2[][], other: Point2[][]): Point2[][][] {
  const corners = [...one, ...other];
  const ground = booleanOpD(
    ClipType.Difference,
    one.map(toPath),
    other.map(toPath),
    FillRule.NonZero,
    DECIMALS
  );
  const rings = ground.map((path) => fromPath(path).map((p) => onCorner(p, corners)));
  return polygonsOfTree(untouching(rings).map((ring) => ({ ring, children: [] })));
}

/** Triangles added by their corners; corners in one place become one. */
class MeshWriter {
  private readonly positions: number[] = [];
  private readonly at = new Map<string, number>();
  private triangles: [number, number, number][] = [];
  private groups: number[] = [];

  private vertex(p: Point3): number {
    const key = p.map((v) => v + 0).join();
    let v = this.at.get(key);
    if (v === undefined) {
      v = this.positions.length / 3;
      this.at.set(key, v);
      this.positions.push(...p);
    }
    return v;
  }

  triangle(a: Point3, b: Point3, c: Point3, group: number): void {
    this.triangles.push([this.vertex(a), this.vertex(b), this.vertex(c)]);
    this.groups.push(group);
  }

  /** A level face over the rings (outline, then holes), facing up or down. */
  face(rings: readonly Point2[][], z: number, up: boolean): void {
    const corners = rings.flat().map(([x, y]): Point3 => [x, y, z]);
    const holeStarts: number[] = [];
    let start = 0;
    for (const ring of rings.slice(0, -1)) holeStarts.push((start += ring.length));
    const cut = earcutInPlane(corners, holeStarts);
    for (let t = 0; t < cut.length; t += 3) {
      const [a, b, c] = [corners[cut[t]], corners[cut[t + 1]], corners[cut[t + 2]]];
      const facesUp = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
      if (facesUp === up) this.triangle(a, b, c, 0);
      else this.triangle(a, c, b, 0);
    }
  }

  /** A flat face of any slope, its ring anticlockwise from the side it faces. */
  flat(ring: readonly Point3[], group: number): void {
    const cut = earcutInPlane(ring, []);
    const facing = sumOf(ring.map((p, i) => cross(p, ring[(i + 1) % ring.length])));
    const triangles: Point3[][] = [];
    for (let t = 0; t < cut.length; t += 3)
      triangles.push([ring[cut[t]], ring[cut[t + 1]], ring[cut[t + 2]]]);
    // the cuts all run one way, and a sliver alone does not tell which
    const cutFacing = sumOf(triangles.flatMap(([a, b, c]) => [cross(a, b), cross(b, c), cross(c, a)])); // prettier-ignore
    const isSame = facing.reduce((sum, v, k) => sum + v * cutFacing[k], 0) > 0;
    for (const [a, b, c] of triangles)
      if (isSame) this.triangle(a, b, c, group);
      else this.triangle(a, c, b, group);
  }

  /**
   * Splits each triangle with a level edge that another corner lies on, until none has one: a
   * corner of the wall above in the middle of the wall below's edge, or a corner on a straight
   * line that earcut leaves out. A triangle of three corners on one line splits away to nothing.
   * Corners a hair's breadth off one line can each be on an edge to the others: that never ends,
   * and throws.
   */
  private splitLevelEdges(name: string): void {
    const position = (v: number): Point3 => this.positions.slice(3 * v, 3 * v + 3) as Point3;
    const byHeight = new Map<number, number[]>();
    for (let v = 0; v < this.positions.length / 3; v++) {
      const z = this.positions[3 * v + 2];
      byHeight.set(z, [...(byHeight.get(z) ?? []), v]);
    }
    const cornerOn = (a: number, b: number): number | undefined => {
      const [p, q] = [position(a), position(b)];
      if (p[2] !== q[2]) return undefined;
      const [from, to]: Point2[] = [
        [p[0], p[1]],
        [q[0], q[1]]
      ];
      return byHeight
        .get(p[2])
        ?.find((v) => onEdge(from, to, [this.positions[3 * v], this.positions[3 * v + 1]]));
    };
    for (let t = 0; t < this.triangles.length; t++) {
      for (let side = 0; side < 3; side++) {
        const [a, b, c] = [0, 1, 2].map((k) => this.triangles[t][(side + k) % 3]);
        const middle = cornerOn(a, b);
        if (middle === undefined) continue;
        if (this.triangles.length > MOST_CUTS)
          throw new Error(
            `${name}: its ledge at ${position(a)[2]} m is too thin to close: ` +
              'give the outlines there the same corners, or move them further apart'
          );
        this.triangles[t] = [a, middle, c];
        this.triangles.push([middle, b, c]);
        this.groups.push(this.groups[t]);
        t--;
        break;
      }
    }
    const whole = this.triangles.map(([a, b, c]) => a !== b && b !== c && c !== a);
    this.triangles = this.triangles.filter((_, t) => whole[t]);
    this.groups = this.groups.filter((_, t) => whole[t]);
  }

  /** The mesh; throws when an edge of it is left open. */
  build(name: string): LocalMesh {
    this.splitLevelEdges(name);
    const open = new Map<string, number>();
    for (const [a, b, c] of this.triangles)
      for (const [from, to] of [
        [a, b],
        [b, c],
        [c, a]
      ]) {
        const [edge, step] = from < to ? [`${from},${to}`, 1] : [`${to},${from}`, -1];
        const balance = (open.get(edge) ?? 0) + step;
        if (balance) open.set(edge, balance);
        else open.delete(edge);
      }
    if (open.size) throw new Error(`${name}: the solid does not close, ${open.size} open edges`);
    return {
      positions: Float64Array.from(this.positions),
      indices: Uint32Array.from(this.triangles.flat()),
      groups: Uint32Array.from(this.groups)
    };
  }
}

/** The curved wall each wall of the outline belongs to, from its first corner; 0 for none. */
function wallGroup(curved: LevelSolid['curved'], corners: number, wall: number): number {
  if (!curved) return 0;
  if (curved === true) return 1;
  const pair = curved.findIndex(([first, last]) => {
    const along = (corner: number) => (corner - first + corners) % corners;
    return along(wall) < along(last);
  });
  return pair + 1;
}

/** The walls between two heights, ring for ring and corner for corner. */
function addWalls(out: MeshWriter, below: Stage, above: Stage, curved: LevelSolid['curved']) {
  below.rings.forEach((lower, r) => {
    const upper = above.rings[r];
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      const a: Point3 = [...lower[i], below.z];
      const b: Point3 = [...lower[j], below.z];
      const c: Point3 = [...upper[j], above.z];
      const d: Point3 = [...upper[i], above.z];
      // a pair names corners of the outline; a hole's walls are curved only with all of them
      const group = r === 0 || curved === true ? wallGroup(curved, lower.length, i) : 0;
      out.triangle(a, b, c, group);
      out.triangle(a, c, d, group);
    }
  });
}

/** The level faces where the outline changes at one height: roof left bare, and undersides. */
function addLedge(out: MeshWriter, below: Point2[][], above: Point2[][], z: number): void {
  for (const polygon of uncovered(below, above)) out.face(polygon, z, true);
  for (const polygon of uncovered(above, below)) out.face(polygon, z, false);
}

function levelsMesh({ name, levels, curved }: LevelSolid): LocalMesh {
  const out = new MeshWriter();
  const stages = stagesOf(levels);
  const top = stages.length - 1;
  out.face(stages[0].rings, stages[0].z, false);
  let ledge: Stage | null = null;
  for (let i = 0; i < top; i++) {
    const [below, above] = [stages[i], stages[i + 1]];
    if (above.z === below.z) {
      // of several outlines at one height only the first and the last have a wall
      ledge ??= below;
      continue;
    }
    if (ledge) addLedge(out, ledge.rings, below.rings, below.z);
    ledge = null;
    addWalls(out, below, above, curved);
  }
  out.face(stages[top].rings, stages[top].z, true);
  return out.build(name);
}

const cross = (a: Point3, b: Point3): Point3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

const sumOf = (vectors: readonly Point3[]): Point3 =>
  vectors.reduce(([x, y, z], [dx, dy, dz]) => [x + dx, y + dy, z + dz], [0, 0, 0]);

function unit(a: Point3): Point3 {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
}

/**
 * A square beam from point to point, its ends cut square to it. Two of its sides are upright
 * planes; a bar that stands nearly upright has no such direction, so two of its sides face its
 * `side`, or x.
 */
function barMesh({ name, bar: { from, to, width, side } }: BarSolid): LocalMesh {
  const out = new MeshWriter();
  const axis = unit([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);
  const guess: Point3 = Math.abs(axis[2]) > NEARLY_UPRIGHT ? [1, 0, 0] : [0, 0, 1];
  const across = unit(cross(axis, side ?? guess));
  const upward = cross(across, axis);
  // anticlockwise seen from `from`, looking along the bar
  const section: Point2[] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
  ];
  const cornersAt = (end: Point3): Point3[] =>
    section.map(([a, u]) => {
      const along = (k: 0 | 1 | 2) => end[k] + ((across[k] * a + upward[k] * u) * width) / 2;
      return [along(0), along(1), along(2)];
    });
  const [start, end] = [cornersAt(from), cornersAt(to)];
  const quad = (a: Point3, b: Point3, c: Point3, d: Point3) => {
    out.triangle(a, b, c, 0);
    out.triangle(a, c, d, 0);
  };
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    quad(start[j], start[i], end[i], end[j]);
  }
  quad(start[0], start[1], start[2], start[3]);
  quad(end[3], end[2], end[1], end[0]);
  return out.build(name);
}

function facesMesh({ name, faces }: FacesSolid): LocalMesh {
  const out = new MeshWriter();
  for (const { ring, curved } of faces) out.flat(ring, curved ? 1 : 0);
  return out.build(name);
}

function solidMesh(solid: ShapeSolid): LocalMesh {
  if ('faces' in solid) return facesMesh(solid);
  if ('levels' in solid) return levelsMesh(solid);
  if ('bar' in solid) return barMesh(solid);
  const [x0, y0, z0, x1, y1, z1] = solid.box;
  return levelsMesh({ name: solid.name, levels: [{ z: z0, rect: [x0, y0, x1, y1] }, { z: z1 }] });
}

export interface NamedMesh {
  name: string;
  /** The names of the items it is in, its own last, when the file has items. */
  items?: string[];
  mesh: LocalMesh;
}

/** Each of the shape's solids as a closed mesh, in the file's order; they may overlap. */
export function solidMeshes(shape: Shape): NamedMesh[] {
  return shape.solids.map((solid) => ({
    name: solid.name,
    ...(solid.items && { items: solid.items }),
    mesh: solidMesh(solid)
  }));
}

/** A cut with its meshes: `count` solids from `first` on are joined, less `away`. */
export interface CutMesh {
  /** The path of the item that is taken away. */
  name: string;
  first: number;
  count: number;
  away: NamedMesh[];
  /** The cuts in what is taken away. */
  cuts: CutMesh[];
}

/** The shape's cuts, inner ones before outer ones. */
export const cutMeshes = ({ cuts = [] }: Shape): CutMesh[] =>
  cuts.map(({ away, ...cut }) => ({ ...cut, away: solidMeshes(away), cuts: cutMeshes(away) }));

/** The shape's solids, then those its cuts take away: what any face of it may come from. */
export const allMeshes = (shape: Shape): NamedMesh[] => solidMeshes({ solids: everySolid(shape) });
