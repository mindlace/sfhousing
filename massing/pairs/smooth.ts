import type { Ring } from '../geom/frame';
import type { Column, Massing } from '../geom/massing';
import { area, difference, inflate, intersect, polygons, simplify, union } from '../geom/rings';

/**
 * The detail the pairs are drawn at: the judge's 1 m raster. Anything narrower, a tooth, a notch,
 * a ledge or a sliver of the scan, goes; walls, real corners and courts of a few square metres stay.
 */
export const DRAW_DETAIL_M = 1;
/** Vertices this close to the line through their neighbours go after the opening and closing. */
const STRAIGHTEN_M = 0.25;
/** Pieces and holes smaller than this are crumbs of the clipping. */
const CRUMB_M2 = 0.5;
/** Holes smaller than this are filled: a court the judge's raster sees is about 4 m² or more. */
const SMALL_HOLE_M2 = 1;

const half = DRAW_DETAIL_M / 2;

/** Gaps narrower than the detail filled, then pieces narrower than it taken off, then straightened. */
function smoothRegion(rings: Ring[]): Ring[] {
  if (!rings.length) return [];
  const closed = inflate(inflate(rings, half), -half);
  return dropCrumbs(simplify(opening(closed), STRAIGHTEN_M));
}

/** `rings` less every part a disc the detail wide cannot reach: tails, fins and teeth. */
const opening = (rings: Ring[]): Ring[] => inflate(inflate(rings, -half), half);

const dropCrumbs = (rings: Ring[]): Ring[] =>
  polygons(rings)
    .filter((p) => area(p) >= CRUMB_M2)
    .flatMap(([outer, ...holes]) => [outer, ...holes.filter((h) => -area([h]) >= CRUMB_M2)]);

/** The pieces of `rings` with a core the detail wide; a piece narrower everywhere goes. */
export const withCores = (rings: Ring[]): Ring[] =>
  polygons(rings)
    .filter((p) => area(inflate(p, -half)) > 0)
    .flat();

/** What of `band` is narrower than the detail. */
const thinPart = (band: Ring[]): Ring[] => (band.length ? difference(band, opening(band)) : []);

/** Whether `part` shares more than a point of its edge with `region`. */
const touches = (part: Ring[], region: Ring[]): boolean =>
  area(intersect(inflate(part, TOUCH_M), region)) > TOUCH_M * TOUCH_M * 10;
const TOUCH_M = 0.002;

/** Each level's holes under a square metre filled; courts of more stay open. */
export const fillSmallHoles = (rings: Ring[]): Ring[] =>
  polygons(rings).flatMap(([outer, ...holes]) => [
    outer,
    ...holes.filter((h) => -area([h]) >= SMALL_HOLE_M2)
  ]);

/** Where a drawing may stand: a building inside its lot, a neighbour outside it. */
export type DrawBounds = { inside: Ring[] } | { outside: Ring[] };

const smoothed = new WeakMap<Massing, { bounds?: DrawBounds; out: Massing }[]>();

const sameBounds = (a?: DrawBounds, b?: DrawBounds): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    ('inside' in a
      ? 'inside' in b && a.inside === b.inside
      : 'outside' in b && a.outside === b.outside));

/**
 * A height field as the pairs page draws it, the same for both sides and the neighbours: for each
 * roof height, from the lowest, the ground built at least that high as one region, smoothed at
 * 1 m and kept inside the smoothed region below it; a strip of the region below narrower than 1 m
 * beside it goes up with it, so no ledge or sliver is left between roofs, and a tail or fin no
 * metre-wide disc reaches stays at the roof below, so none stands alone. A hole under 1 m² is
 * filled. Every level is then kept to `bounds` (a building to its lot, a neighbour off it), and each
 * level's region less the one above is a column at that height; a crumb of it joins the roof it
 * touches, so no spot of drawn ground is left to neither roof and none stands as a sliver. Drawing only: the judge and the picks never see it.
 */
export function smoothForDrawing(m: Massing, bounds?: DrawBounds): Massing {
  const seen = smoothed.get(m) ?? [];
  const cached = seen.find((entry) => sameBounds(entry.bounds, bounds));
  if (cached) return cached.out;
  const tops = [...new Set(m.columns.map((c) => c.topM))].sort((a, b) => a - b);
  const levels: Ring[][] = [];
  for (const topM of tops) {
    const built = union(...m.columns.filter((c) => c.topM >= topM).map((c) => c.rings));
    let level = smoothRegion(built);
    const below = levels[levels.length - 1];
    if (below) {
      level = intersect(level, below);
      // a ledge goes up with the roof beside it; a tail or fin the ledge or the clipping left, which
      // no metre-wide disc reaches, stays at the roof below
      const widened = union(level, thinPart(difference(below, level)));
      level = withCores(dropCrumbs(intersect(simplify(opening(widened), STRAIGHTEN_M), below)));
    }
    levels.push(fillSmallHoles(level));
  }
  const kept: Ring[][] = [];
  for (const level of levels) {
    let inBounds = !bounds
      ? level
      : 'inside' in bounds
        ? intersect(level, bounds.inside)
        : difference(level, bounds.outside);
    inBounds = dropCrumbs(inBounds);
    // a crumb dropped below takes the same spot off every roof above it
    if (kept.length) inBounds = intersect(inBounds, kept[kept.length - 1]);
    kept.push(inBounds);
  }
  // a crumb of a roof (a sliver the clipping leaves between two levels) joins the roof above it
  // when it touches that roof, else the nearest roof below it touches, else goes: no spot of drawn
  // ground is left to neither roof, and no crumb is drawn as a column of its own
  const own: Ring[][][] = kept.map(() => []);
  const sinking: Ring[][][] = kept.map(() => []);
  kept.forEach((level, k) => {
    const parts = polygons(k + 1 < kept.length ? difference(level, kept[k + 1]) : level);
    for (const part of parts) {
      if (area(part) >= CRUMB_M2) own[k].push(part);
      else if (k + 1 < kept.length && touches(part, kept[k + 1]))
        kept[k + 1] = union(kept[k + 1], part);
      else sinking[k].push(part);
    }
  });
  for (let k = kept.length - 1; k > 0; k--)
    for (const crumb of sinking[k]) {
      for (let j = k - 1; j >= 0; j--)
        if (own[j].length && touches(crumb, union(...own[j]))) {
          own[j].push(crumb);
          break;
        }
    }
  const columns: Column[] = [];
  own.forEach((parts, k) => {
    if (parts.length)
      for (const rings of polygons(union(...parts))) columns.push({ rings, topM: tops[k] });
  });
  const out = { columns };
  smoothed.set(m, [...seen, { bounds, out }]);
  return out;
}
