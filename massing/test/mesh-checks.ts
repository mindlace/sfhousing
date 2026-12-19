import type { Prism } from '../layout/build';
import type { Ring } from '../geom/frame';
import { STORY_M, type Solid } from '../geom/massing';
import { area, intersect, region, union } from '../geom/rings';
import { MESH_TOLERANCE_M } from '../mesh/make';
import type { ModelMesh } from '../mesh/types';
import { courtBuilding } from './fixtures';

/** Positions closer than the mesh's tolerance are one point: each face has vertices of its own. */
const key = (x: number, y: number, z: number): string =>
  [x, y, z].map((v) => Math.round(v / MESH_TOLERANCE_M)).join(',');

/** The mesh's triangles as welded corner keys and positions. */
function trianglesOf(mesh: ModelMesh): { keys: string[]; at: number[][] }[] {
  const out: { keys: string[]; at: number[][] }[] = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const at = [0, 1, 2].map((c) => {
      const v = mesh.indices[t + c] * 3;
      return [mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]];
    });
    out.push({ keys: at.map(([x, y, z]) => key(x, y, z)), at });
  }
  return out;
}

/**
 * The edges (welded by position, since flat normals give each face its own vertices) not used by
 * exactly two triangles: 0 for a closed mesh.
 */
export function openEdges(mesh: ModelMesh): number {
  const uses = new Map<string, number>();
  for (const { keys } of trianglesOf(mesh))
    for (let c = 0; c < 3; c++) {
      const a = keys[c];
      const b = keys[(c + 1) % 3];
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  return [...uses.values()].filter((n) => n !== 2).length;
}

/**
 * The edges with more triangles running one way along them than the other (welded by position):
 * 0 for a mesh with no gap, even where two solids touch along a line and an edge has four uses.
 */
export function unmatchedEdges(mesh: ModelMesh): number {
  const uses = new Map<string, [number, number]>();
  for (const { keys } of trianglesOf(mesh))
    for (let c = 0; c < 3; c++) {
      const a = keys[c];
      const b = keys[(c + 1) % 3];
      const counts = uses.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? [0, 0];
      counts[a < b ? 0 : 1]++;
      uses.set(a < b ? `${a}|${b}` : `${b}|${a}`, counts);
    }
  return [...uses.values()].filter(([forward, back]) => forward !== back).length;
}

/**
 * Pairs of triangles on one plane that overlap in more than 1 cm²: a face lying on another.
 * By default two facing opposite ways count too (one part's wall inside another's face, each
 * closed on its own, which the edge counts miss). With `oppositeFacing: false` only pairs
 * facing the same way count: a mesh made again from a flattened one carries zero-width fins where
 * a slit pinches it, facing opposite ways and counted by `pinched` instead.
 */
export function coplanarOverlaps(
  mesh: ModelMesh,
  { oppositeFacing = true }: { oppositeFacing?: boolean } = {}
): number {
  const planes = new Map<string, { flat: Ring; box: number[] }[]>();
  for (const { at } of trianglesOf(mesh)) {
    const [a, b, c] = at;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0]
    ];
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length < 1e-9) continue;
    // one orientation per plane: the first non-zero component positive
    const lead = n.find((v) => Math.abs(v) > 1e-9 * length) ?? 1;
    const sign = lead < 0 ? -1 : 1;
    const unit = n.map((v) => (sign * v) / length);
    const offset = unit[0] * a[0] + unit[1] * a[1] + unit[2] * a[2];
    const normalKey = unit.map((v) => Math.round(v * 1000)).join(',');
    const planeKey = `${normalKey}|${Math.round(offset * 100)}${oppositeFacing ? '' : `|${sign}`}`;
    // project along the dominant axis
    const drop = unit.map(Math.abs).indexOf(Math.max(...unit.map(Math.abs)));
    const keep = [0, 1, 2].filter((k) => k !== drop);
    const flat: Ring = at.map((p) => [p[keep[0]], p[keep[1]]]);
    const xs = flat.map((p) => p[0]);
    const ys = flat.map((p) => p[1]);
    const list = planes.get(planeKey) ?? [];
    list.push({ flat, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    planes.set(planeKey, list);
  }
  let overlaps = 0;
  for (const list of planes.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const p = list[i].box;
        const q = list[j].box;
        if (p[0] >= q[2] || q[0] >= p[2] || p[1] >= q[3] || q[1] >= p[3]) continue;
        if (area(intersect(region([list[i].flat]), region([list[j].flat]))) > 0.01) overlaps++;
      }
  return overlaps;
}

/** `courtBuilding()`'s four boxes as prisms. */
export const courtPrisms = (): Prism[] =>
  courtBuilding().map((b, partIndex) => ({
    rings: b.ring ? [b.ring] : [],
    bottomM: b.baseM,
    topM: b.topM,
    partIndex
  }));

/** The ground the solids cover. */
export const groundOf = (solids: readonly Solid[]): Ring[] =>
  union(...solids.map((s) => region([s.ring])));

/** The ground the prisms cover. */
export const groundOfPrisms = (prisms: readonly Prism[]): Ring[] =>
  union(...prisms.map((p) => region(p.rings)));

/** Floor area: each solid's ground times its stories. */
export const floorOf = (solids: readonly Solid[]): number =>
  solids.reduce((sum, s) => sum + area([s.ring]) * s.stories, 0);

/** Floor area of prisms standing from the ground: ground times height over a story, whole. */
export const floorOfPrisms = (prisms: readonly Prism[]): number =>
  prisms.reduce((sum, p) => sum + area(p.rings) * Math.max(1, Math.round(p.topM / STORY_M)), 0);
