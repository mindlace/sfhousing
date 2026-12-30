// The space a hand-made building may stand in: its own lots and its mapped footprint, and
// `TOWERS.boundaryM` round them for bays, cornices and the like. A part that has to stand further
// out is named in the file's `outside`, with why.
import { region, union } from '../../../src/lib/solids/rings.js';
import { TOWERS } from '../../solids-config.js';
import { distancePast, fewOf, filled, pastRings, placeOf, type Findings } from './check.js';
import type { Fallback } from './review.js';
import { toFrame, type Point2, type Point3, type ShapeFile } from './shape.js';
import type { TowerSite } from './site.js';
import type { LocalMesh, NamedMesh } from './solids.js';

type Ring = Point2[];

/** Metres: a corner this little over `TOWERS.boundaryM` is at it, as the space's own are to 1 mm. */
const SPARE_M = 0.005;

/**
 * Metres: a shape this little over `TOWERS.pastFootprintM` is at it. The build measures the shape
 * rounded to the map's grid, a step of about 0.118 m, and all who ask allow the same.
 */
const FURTHEST_SPARE_M = 0.12;
const FURTHEST_M = TOWERS.pastFootprintM + FURTHEST_SPARE_M;

/**
 * The footprint and the lots, each read even-odd, as one region. The footprint's own courts are
 * filled. Ground that the lots run round is not: a common lot runs round its neighbours' lots.
 */
export const joinedSpace = (footprint: Ring[], lots: readonly Ring[][]): Ring[] =>
  union(region(filled(footprint)), ...lots.map(region));

/**
 * The building's space in the file's frame, without the metres allowed past it. It can be several
 * rings, in no order: an outline runs counter-clockwise, and a hole, which is ground outside the
 * space, is a ring of its own that runs clockwise inside an outline. Fill them even-odd or non-zero,
 * together; `polygons` (`rings.ts`) gives each outline with its holes.
 */
export function spaceOf(
  { footprint, lots }: Pick<TowerSite, 'footprint' | 'lots'>,
  frame: ShapeFile['frame']
): Ring[] {
  const inFrame = (rings: Ring[]) => rings.map((ring) => ring.map((p) => toFrame(frame, p)));
  return joinedSpace(
    inFrame(footprint),
    lots.map((lot) => inFrame(lot.rings))
  );
}

/**
 * What the file's `outside` may call a solid, the nearest first: its name, and each item it is in,
 * by the item's name or by its path without copies' numbers.
 */
const namesOf = ({ name, items = [] }: Pick<NamedMesh, 'name' | 'items'>): string[] => [
  name,
  ...items.flatMap((item, i) => [item, items.slice(0, i + 1).join(' / ')]).toReversed()
];

/** A part past the space: every solid of one name in the same items. */
export interface PartOutside {
  part: string;
  items?: string[];
  /** Corners over `TOWERS.boundaryM` past. */
  corners: number;
  furthestM: number;
  at: Point3;
}

/** The parts with a corner over `TOWERS.boundaryM` from the space, the furthest first. */
export function partsOutside(solids: readonly NamedMesh[], space: Ring[]): PartOutside[] {
  const parts = new Map<string, PartOutside>();
  for (const { name, items, mesh } of solids)
    for (let v = 0; v < mesh.positions.length; v += 3) {
      const [x, y, z] = mesh.positions.subarray(v, v + 3);
      const past = distancePast(space, [x, y]);
      if (past <= TOWERS.boundaryM + SPARE_M) continue;
      // a solid named `a / b` is no part of the b in group a
      const key = JSON.stringify([name, items]);
      const part = parts.get(key) ?? {
        part: name,
        ...(items && { items }),
        corners: 0,
        furthestM: 0,
        at: [x, y, z]
      };
      part.corners++;
      if (past > part.furthestM) [part.furthestM, part.at] = [past, [x, y, z]];
      parts.set(key, part);
    }
  return [...parts.values()].sort((a, b) => b.furthestM - a.furthestM);
}

/**
 * Why a shape stands too far past its space to be drawn, named parts and all: null when it does not.
 * `check`, `score` and the build all ask this. `check` measures the finished pieces as the build does,
 * so what it lets through neither refuses; a shape scored without it can be let through here and be
 * rounded past the limit in the build.
 */
export function pastFallback(mesh: LocalMesh, space: Ring[]): Fallback | null {
  const { furthestM } = pastRings(mesh, space);
  if (furthestM <= FURTHEST_M) return null;
  const why = `${furthestM.toFixed(2)} m past its lots and footprint, ${TOWERS.pastFootprintM} m at most`;
  return { fallback: 'past', why };
}

/** What stands past the space and may not, what the file says may, and what it says for nothing. */
export function boundaryFindings(
  { outside = [], shape }: Pick<ShapeFile, 'outside' | 'shape'>,
  solids: readonly NamedMesh[],
  space: Ring[]
): Findings {
  const entries = new Map(outside.map((entry) => [entry.part, entry.why]));
  /** Why the part may stand past the space, by the nearest entry for it; undefined with none. */
  const whyOf = ({ part, items }: PartOutside): string | undefined => {
    const named = namesOf({ name: part, items }).find((name) => entries.has(name));
    return named === undefined ? undefined : entries.get(named);
  };
  const past = partsOutside(solids, space);
  const mayStand = (p: PartOutside) => whyOf(p) !== undefined && p.furthestM <= FURTHEST_M;
  const faults = fewOf(
    past.filter((p) => !mayStand(p)),
    (p) =>
      `${p.part}: ${p.corners} corner(s) outside the building's space, the furthest ` +
      `${p.furthestM.toFixed(2)} m past its lots and footprint at ${placeOf(p.at)} (` +
      (whyOf(p) !== undefined
        ? `${TOWERS.pastFootprintM} m is the most for a part named in "outside")`
        : `${TOWERS.boundaryM} m is the most; name the part in "outside" and say why, ` +
          `up to ${TOWERS.pastFootprintM} m)`)
  );
  const standing = fewOf(
    past.filter(mayStand),
    (p) => `${p.part} stands ${p.furthestM.toFixed(2)} m past the building's space: ${whyOf(p)}`,
    (more) => `${more} more stand past the building's space`
  );
  const isPast = new Set(past.flatMap(({ part, items }) => namesOf({ name: part, items })));
  const names = new Set(shape.solids.flatMap(namesOf));
  const forNothing = fewOf(
    outside.filter(({ part }) => !isPast.has(part)),
    ({ part }) =>
      `"outside" names ${part}, which ${names.has(part) ? 'stands inside' : 'the shape does not have'}`
  );
  return { faults, notes: [...standing, ...forNothing].map(({ line }) => line) };
}
