// What stops a shape being drawn, in the lines `check` prints, and the pieces the map would draw.
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import type { Duck } from '../lib/duck.js';
import {
  countOf,
  oneFault,
  pastFootprint,
  roofedCourts,
  solidFindings
} from '../lib/towers/check.js';
import { endsTheRun } from '../lib/towers/draw.js';
import { cleaningFaults, onLots, pieceFaults } from '../lib/towers/faults.js';
import { fewestTriangles, joinSolids, openEdgeCount, shapeMesh } from '../lib/towers/join.js';
import { curvedFallback } from '../lib/towers/pieces.js';
import type { ShapeFile } from '../lib/towers/shape.js';
import type { TowerSite } from '../lib/towers/site.js';
import { solidMeshes } from '../lib/towers/solids.js';
import { TOWERS } from '../solids-config.js';
import { gridCorners, toFrame } from '../steps/towers-building.js';

/** A cleaned mesh is expected within this many times the fewest triangles its faces need. */
const MOST_OVER_FEWEST = 1.05;

/** Throws an error of the run on, a trap or memory running out: it is no fault of the shape. */
function throwOfRun(error: unknown): void {
  if (endsTheRun(error)) throw error;
}

/**
 * What is wrong with the shape, whether nothing stops it being drawn, and the finished pieces: cut
 * by lot and rounded to the map's grid, as triangle corners in the file's frame. They are null when
 * a fault left none. `twice` is what else draws the building.
 */
export async function checkShape(
  db: Duck,
  file: ShapeFile,
  site: TowerSite,
  twice: readonly string[]
): Promise<{ ok: boolean; lines: string[]; pieces: Float64Array | null }> {
  const { shape } = file;
  const lines: string[] = [];
  let drawn: SolidMesh[] | undefined;
  const { faults, notes } = solidFindings(shape);
  const fault = (line: string) => faults.push(oneFault(line));
  const mesh = faults.length
    ? null
    : await shapeMesh(file).catch((e: Error) => {
        throwOfRun(e);
        return e;
      });
  if (mesh instanceof Error) fault(mesh.message);
  else if (mesh) {
    const open = openEdgeCount(mesh);
    if (open) fault(`the joined mesh has ${open} open edges`);
    const count = mesh.indices.length / 3;
    lines.push(`${open ? 'OPEN' : 'closed'}, ${count} triangles of at most ${TOWERS.triangles}`);
    if (count > TOWERS.triangles) fault(`${count - TOWERS.triangles} triangles over the limit`);
    const tooCurved = curvedFallback(mesh);
    if (tooCurved) fault(tooCurved.why);
    if (!open && file.join !== false) {
      const solids = solidMeshes(shape);
      const joined = await joinSolids(solids.map((s) => s.mesh));
      faults.push(...(await cleaningFaults(solids, joined, mesh)));
      // cleaning can part what was one face, and the cleaned mesh then counts what it parted
      const fewest = Math.min(fewestTriangles(mesh), fewestTriangles(joined));
      const over = Math.round((count / fewest - 1) * 100);
      if (count > MOST_OVER_FEWEST * fewest)
        notes.push(`${over}% over the fewest triangles its faces need, ${fewest}`);
    }
    const lowest = mesh.positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), 1e9);
    if (lowest > 0.01) notes.push(`nothing touches the ground, the lowest z is ${lowest}`);
    const inFrame = site.footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)));
    const { corners, furthestM, at } = pastFootprint(mesh, inFrame);
    if (corners || furthestM > 0.5) {
      const [x, y, z] = at.map((v) => v.toFixed(1));
      const past =
        `${corners} corner(s) over 0.5 m past the footprint, the furthest ` +
        `${furthestM.toFixed(1)} m at x ${x}, y ${y}, z ${z} (the file says ${file.pastFootprintM} m)`;
      if (furthestM > TOWERS.pastFootprintM)
        fault(`${past}; ${TOWERS.pastFootprintM} m is the most`);
      else notes.push(past);
    }
    for (const { areaM2, furthestM: into, at: place } of roofedCourts(mesh, inFrame)) {
      const [x, y] = place.map((v) => v.toFixed(1));
      notes.push(
        `the shape covers ${areaM2.toFixed(1)} m2 of a court in the footprint, up to ` +
          `${into.toFixed(1)} m from its walls at x ${x}, y ${y}: look at the points there, ` +
          'nothing else tells a roof over an open court'
      );
    }
    if (!faults.length)
      try {
        const cut = await onLots(db, file, mesh, site);
        if (!('fallback' in cut.built)) drawn = [...cut.built.pieces.values()];
        faults.push(...pieceFaults(file.lots, solidMeshes(shape), mesh, cut));
      } catch (error) {
        throwOfRun(error);
        fault((error as Error).message);
      }
  } else lines.push('not joined');
  faults.push(...twice.map(oneFault));
  for (const note of notes) lines.push(`  note  ${note}`);
  for (const { line } of faults) lines.push(`  FAULT ${line}`);
  lines.push(faults.length ? `check: ${countOf(faults)} fault(s)` : 'check: ok');
  const pieces = drawn ? await gridCorners(db, drawn, file.frame) : null;
  return { ok: faults.length === 0, lines, pieces };
}
