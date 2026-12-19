import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Ring } from '../geom/frame';
import type { Solid } from '../geom/massing';
import { area, difference, region, union } from '../geom/rings';
import type { Lot } from '../population/types';
import { toLotFrame } from './make';
import type { ModelMesh } from './types';

/** A face whose normal's z is above this counts as upward (a slope under about 78°). */
const UPWARD_NORMAL_Z = 0.2;
/**
 * Roofs within this of the highest of a run stand at that highest: a 4 cm step is raised, not
 * averaged.
 */
const HEIGHT_TOLERANCE_M = 0.05;
const CRUMB_M2 = 0.01;
/** Float32 keeps 7.4 as 7.400000095: heights and corners go back to the millimetre. */
const mm = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * The mesh as the plain form's solids: the highest surface over each point, down to the ground.
 * A builder's call: the faces that look up (normal z above 0.2, by their winding) are the roofs;
 * each stands at the mean height of its corners; roofs within 0.05 m of the highest of a run
 * stand at that highest (raised, not averaged); and each point takes the highest roof over it.
 * Heights and corners are rounded to the millimetre (float32 would give 7.4 as 7.400000095, and
 * the judge's level counts would drift one way). So an overhang or a bay is solid down to the
 * ground, an
 * arch or an open ground floor is solid, and a court open to the sky stays open. Walls and
 * undersides are not read.
 */
export function flattenMesh(mesh: ModelMesh): Solid[] {
  const roofs: { ring: Ring; z: number }[] = [];
  const p = mesh.positions;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[t + k] * 3);
    const cross = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const normal = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], cross];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length < 1e-12 || normal[2] / length <= UPWARD_NORMAL_Z) continue;
    const ring: Ring =
      cross > 0
        ? [
            [mm(p[a]), mm(p[a + 1])],
            [mm(p[b]), mm(p[b + 1])],
            [mm(p[c]), mm(p[c + 1])]
          ]
        : [
            [mm(p[a]), mm(p[a + 1])],
            [mm(p[c]), mm(p[c + 1])],
            [mm(p[b]), mm(p[b + 1])]
          ];
    roofs.push({ ring, z: mm((p[a + 2] + p[b + 2] + p[c + 2]) / 3) });
  }
  roofs.sort((x, y) => y.z - x.z);
  // roofs of one height, highest first
  const levels: { z: number; rings: Ring[] }[] = [];
  for (const roof of roofs) {
    const last = levels[levels.length - 1];
    if (last && last.z - roof.z <= HEIGHT_TOLERANCE_M) last.rings.push(roof.ring);
    else levels.push({ z: roof.z, rings: [roof.ring] });
  }
  const solids: Solid[] = [];
  let held: Ring[] = [];
  for (const level of levels) {
    const shape = union(...level.rings.map((ring) => region([ring])));
    const own = held.length ? difference(shape, held) : shape;
    held = held.length ? union(held, shape) : shape;
    if (area(own) < CRUMB_M2) continue;
    solids.push(...columnsToSolids({ columns: [{ rings: own, topM: level.z }] }));
  }
  return solids;
}

/** `flattenMesh` of the mesh in the lot's frame, cleaned: what `runStrategy` judges. */
export function meshSolids(mesh: ModelMesh, lot: Lot): Solid[] {
  return cleanSolids(flattenMesh(toLotFrame(mesh, lot)), lot.rings);
}
