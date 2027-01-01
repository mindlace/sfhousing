// What stops a shape being drawn, in the lines `check` prints, and the pieces the map would draw.
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import type { Duck } from '../lib/duck.js';
import { boundaryFindings, pastFallback, spaceOf } from '../lib/towers/boundary.js';
import {
  countOf,
  fewOf,
  oneFault,
  pastFootprint,
  pastRings,
  placeOf,
  roofedCourts,
  solidFindings,
  type Fault
} from '../lib/towers/check.js';
import { endsTheRun } from '../lib/towers/made.js';
import { cleaningFaults, onLots, pieceFaults } from '../lib/towers/faults.js';
import { everySolid } from '../lib/towers/items/place.js';
import type { Described } from '../lib/towers/items/types.js';
import { entriesOf } from '../lib/towers/items/write-out.js';
import {
  BadCuts,
  fewestTriangles,
  joinSolids,
  openEdgeCount,
  shapeMesh,
  type BadCut
} from '../lib/towers/join.js';
import { curvedFallback } from '../lib/towers/pieces.js';
import {
  lotsOfReplaced,
  toFrame,
  type DrawnBy,
  type Point2,
  type Shape,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape.js';
import type { TowerSite } from '../lib/towers/site.js';
import {
  allMeshes,
  cutMeshes,
  solidMeshes,
  type LocalMesh,
  type NamedMesh
} from '../lib/towers/solids.js';
import { TOWERS } from '../solids-config.js';
import { FAR_ZOOMS, higherOf, isCutShort, NO_TOPS, onFarGrid } from '../steps/mesh-tile-checks.js';
import { gridCorners } from '../steps/towers-building.js';
import { sunkFaces, tellSunk } from './under-ground.js';

/** A cleaned mesh is expected within this many times the fewest triangles its faces need. */
const MOST_OVER_FEWEST = 1.05;

/** Throws an error of the run on, a trap or memory running out: it is no fault of the shape. */
function throwOfRun(error: unknown): void {
  if (endsTheRun(error)) throw error;
}

/** The least a frame is off by, in metres, to be told of. */
const FRAME_OFF_M = 3;
/** How much larger than the footprint a shape may be that is taken for one laid in the wrong place. */
const LARGER_M = 4;

/** x0, y0, x1, y1 of the places. */
function boundsOf(places: Iterable<readonly number[]>): [number, number, number, number] {
  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of places) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }
  return bounds;
}

function* placesOf({ positions }: LocalMesh): Generator<number[]> {
  for (let v = 0; v < positions.length; v += 3) yield [positions[v], positions[v + 1]];
}

/**
 * Why the frame's origin is likely wrong: each part has half of its corners or more outside the
 * space, and the whole shape would stand in it with its middle at the footprint's. Null otherwise.
 */
function originOff(
  { frame }: ShapeFile,
  mesh: LocalMesh,
  solids: readonly NamedMesh[],
  footprint: Point2[][],
  space: Point2[][]
): string | null {
  const isOff = ({ mesh: part }: NamedMesh) =>
    2 * pastRings(part, space).corners >= part.positions.length / 3;
  if (!solids.every(isOff)) return null;
  const [own, right] = [boundsOf(placesOf(mesh)), boundsOf(footprint.flat())];
  if ([0, 1].some((k) => own[k + 2] - own[k] > right[k + 2] - right[k] + LARGER_M)) return null;
  const [dx, dy] = [0, 1].map((k) => (right[k] + right[k + 2] - own[k] - own[k + 2]) / 2);
  if (Math.hypot(dx, dy) < FRAME_OFF_M) return null;
  const positions = mesh.positions.map((v, i) => v + [dx, dy, 0][i % 3]);
  if (pastRings({ ...mesh, positions }, space).furthestM > 0.5) return null;
  const turn = (frame.angle * Math.PI) / 180;
  const east = frame.origin[0] + dx * Math.cos(turn) - dy * Math.sin(turn);
  const north = frame.origin[1] + dx * Math.sin(turn) + dy * Math.cos(turn);
  return (
    `the frame's origin is likely wrong: every part is off by about ${Math.hypot(dx, dy).toFixed(1)} m ` +
    `the same way. With the origin [${east.toFixed(2)}, ${north.toFixed(2)}] the shape would stand ` +
    'at the middle of the footprint: change it before any part'
  );
}

/** The building whose row draws the file's piece on the lot, as `partsOnReplaced` (draw.ts) has it. */
const rowOf = ({ bid, lots, replaces = [] }: DrawnBy, lot: string): string =>
  (!lots.includes(lot) && replaces.find(({ alsoOn }) => alsoOn?.includes(lot))?.bid) || bid;

/**
 * What the grids of the far zooms lose of a building's finished pieces, as V43 judges it once the
 * city's tiles are built: its top, or all of a lot's piece. V43 goes by the building of each row, so
 * what a replaced building's rows draw has a top of its own.
 */
export function farFaults(file: DrawnBy, pieces: ReadonlyMap<string, SolidMesh>): Fault[] {
  const drawn = [...pieces].filter(([, piece]) => piece.indices.length);
  return FAR_ZOOMS.toReversed().flatMap((z) => {
    const kept = drawn.map(([lot, piece]) => ({ lot, ...onFarGrid(piece, z) }));
    const rows = Map.groupBy(kept, ({ lot }) => rowOf(file, lot));
    const short = [...rows].flatMap(([bid, own]) => {
      const tops = own.reduce((most, piece) => higherOf(most, piece.tops), NO_TOPS);
      if (!isCutShort(tops)) return [];
      const [where, what] =
        bid === file.bid
          ? ['', 'shape']
          : [` of the part on lot ${own.map(({ lot }) => lot).join(', ')}`, 'part'];
      return [
        oneFault(
          `the top at ${tops.near / 10} m${where} is lost at zoom ${z}: the map would draw the ` +
            `${what} ${tops.far / 10} m high there (make the part wider, or leave it out)`
        )
      ];
    });
    const lost = kept.filter(({ isLost }) => isLost);
    return [
      ...short,
      ...fewOf(
        lost,
        ({ lot }) =>
          `the piece on lot ${lot} is lost at zoom ${z}: nothing of it is wide enough to draw`
      )
    ];
  });
}

/** Every bad cut; of one that is repeated the first few copies, and how many more there are. */
function badCutFaults(cuts: readonly BadCut[]): Fault[] {
  const copies = new Map<string, BadCut[]>();
  for (const cut of cuts) {
    const key = JSON.stringify(cut.items);
    const same = copies.get(key);
    if (same) same.push(cut);
    else copies.set(key, [cut]);
  }
  return [...copies.values()].flatMap((same) => fewOf(same, ({ line }) => line));
}

/** How many solids a version 3 file comes to, as the limit counts them, and from how many entries. */
function describeSize(shape: Shape, described: Described): string {
  const entries = entriesOf(described);
  const count = everySolid(shape).length;
  const away = count - shape.solids.length;
  return (
    `${count} solid${count === 1 ? '' : 's'}${away ? `, ${away} of them cut away,` : ''} from ` +
    `${entries} entr${entries === 1 ? 'y' : 'ies'}`
  );
}

type Extent = [low: number, high: number][];

/** From where to where the solid goes along x, y and z. */
function extentOf(solid: ShapeSolid): Extent {
  const { positions } = solidMeshes({ solids: [solid] })[0].mesh;
  const extent: Extent = [0, 1, 2].map(() => [Infinity, -Infinity]);
  positions.forEach((v, i) => {
    const along = extent[i % 3];
    along[0] = Math.min(along[0], v);
    along[1] = Math.max(along[1], v);
  });
  return extent;
}

/** The solids cut away whose bounds touch those of none that they are cut from, by name. */
function idleCutters({ solids, cuts = [] }: Shape): string[] {
  const isCut = new Set(cuts.flatMap(({ first, count }) => solids.slice(first, first + count)));
  const extents = new Map([...isCut].map((solid) => [solid, extentOf(solid)]));
  return cuts.flatMap(({ first, count, away }) => {
    const from = solids.slice(first, first + count).map((solid) => extents.get(solid)!);
    const isIdle = (cutter: ShapeSolid): boolean => {
      const own = extentOf(cutter);
      return !from.some((extent) =>
        extent.every(([low, high], k) => low <= own[k][1] && own[k][0] <= high)
      );
    };
    return [...away.solids.filter(isIdle).map(({ name }) => name), ...idleCutters(away)];
  });
}

/**
 * What is wrong with the shape, whether nothing stops it being drawn, and the finished pieces: cut
 * by lot and rounded to the map's grid, as triangle corners in the file's frame. `mesh` is the shape
 * they were cut from, joined and cleaned. Both are null when a fault left no pieces. `twice` is
 * what else draws the building.
 */
export async function checkShape(
  db: Duck,
  file: ShapeFile,
  site: TowerSite,
  twice: readonly string[]
): Promise<{
  ok: boolean;
  lines: string[];
  pieces: Float64Array | null;
  mesh: LocalMesh | null;
}> {
  const { shape, described } = file;
  const lines = described ? [describeSize(shape, described)] : [];
  let drawn: { pieces: SolidMesh[]; mesh: LocalMesh } | undefined;
  const { faults, notes } = solidFindings(shape);
  const fault = (line: string) => faults.push(oneFault(line));
  const mesh = faults.length
    ? null
    : await shapeMesh(file).catch((e: Error) => {
        throwOfRun(e);
        return e;
      });
  if (mesh instanceof BadCuts) faults.push(...badCutFaults(mesh.cuts));
  else if (mesh instanceof Error) fault(mesh.message);
  else if (mesh) {
    const open = openEdgeCount(mesh);
    if (open) fault(`the joined mesh has ${open} open edges`);
    const count = mesh.indices.length / 3;
    lines.push(`${open ? 'OPEN' : 'closed'}, ${count} triangles of at most ${TOWERS.triangles}`);
    if (count > TOWERS.triangles) fault(`${count - TOWERS.triangles} triangles over the limit`);
    const tooCurved = curvedFallback(mesh);
    if (tooCurved) fault(tooCurved.why);
    if (!open && file.join !== false) {
      const solids = solidMeshes(shape).map((s) => s.mesh);
      const joined = await joinSolids(solids, cutMeshes(shape));
      faults.push(...(await cleaningFaults(allMeshes(shape), joined, mesh)));
      // cleaning can part what was one face, and the cleaned mesh then counts what it parted
      const fewest = Math.min(fewestTriangles(mesh), fewestTriangles(joined));
      const over = Math.round((count / fewest - 1) * 100);
      if (count > MOST_OVER_FEWEST * fewest)
        notes.push(`${over}% over the fewest triangles its faces need, ${fewest}`);
    }
    const idle = fewOf(idleCutters(shape), (name) => `${name} cuts nothing`);
    notes.push(...idle.map(({ line }) => line));
    const lowest = mesh.positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), 1e9);
    if (lowest > 0.01) notes.push(`nothing touches the ground, the lowest z is ${lowest}`);
    const inFrame = site.footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)));
    const { corners, furthestM, at } = pastFootprint(mesh, inFrame);
    if (corners || furthestM > 0.5) {
      const [x, y, z] = at.map((v) => v.toFixed(1));
      notes.push(
        `${corners} corner(s) over 0.5 m past the footprint, the furthest ` +
          `${furthestM.toFixed(1)} m at x ${x}, y ${y}, z ${z}`
      );
    }
    const space = spaceOf(site, file.frame);
    const past = boundaryFindings(file, solidMeshes(shape), space);
    const off = past.faults.length && originOff(file, mesh, solidMeshes(shape), inFrame, space);
    if (off) faults.unshift(oneFault(off));
    faults.push(...past.faults);
    // a wall may be past the 8 m between two corners that are not
    const beyond = past.faults.length ? null : pastFallback(mesh, space);
    if (beyond)
      fault(
        `a wall stands ${beyond.why}, furthest at ${placeOf(pastRings(mesh, space).at)}: ` +
          'move the wall in there'
      );
    notes.push(...past.notes);
    for (const { areaM2, furthestM: into, at: place } of roofedCourts(mesh, inFrame)) {
      const [x, y] = place.map((v) => v.toFixed(1));
      notes.push(
        `the shape covers ${areaM2.toFixed(1)} m2 of a court in the footprint, up to ` +
          `${into.toFixed(1)} m from its walls at x ${x}, y ${y}: look at the points there, ` +
          'nothing else tells a roof over an open court'
      );
    }
    const sunk = sunkFaces(mesh, allMeshes(shape));
    let ofPieces: Fault[] = [];
    if (!faults.length)
      try {
        const cut = await onLots(db, file, mesh, site);
        if (!('fallback' in cut.built)) drawn = { pieces: [...cut.built.pieces.values()], mesh };
        ofPieces = pieceFaults(
          [...file.lots, ...lotsOfReplaced(file)],
          allMeshes(shape),
          mesh,
          cut
        );
        if (!('fallback' in cut.built)) ofPieces.push(...farFaults(file, cut.built.pieces));
      } catch (error) {
        throwOfRun(error);
        fault((error as Error).message);
      }
    const told = tellSunk(sunk, ofPieces);
    faults.push(...told.faults);
    notes.push(...told.notes);
  } else lines.push('not joined');
  faults.push(...twice.map(oneFault));
  for (const note of notes) lines.push(`  note  ${note}`);
  for (const { line } of faults) lines.push(`  FAULT ${line}`);
  lines.push(faults.length ? `check: ${countOf(faults)} fault(s)` : 'check: ok');
  const pieces = drawn ? await gridCorners(db, drawn.pieces, file.frame) : null;
  return { ok: faults.length === 0, lines, pieces, mesh: drawn?.mesh ?? null };
}
