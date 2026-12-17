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

const smoothed = new WeakMap<Massing, Massing>();

/**
 * A height field as the pairs page draws it, the same for both sides and the neighbours: for each
 * roof height, from the lowest, the ground built at least that high as one region, smoothed at
 * 1 m and kept inside the smoothed region below it; a strip of the region below narrower than 1 m
 * beside it goes up with it, so no ledge or sliver is left between roofs, and a tail or fin no
 * metre-wide disc reaches stays at the roof below, so none stands alone. Each level's region less
 * the one above is a column at that height. Drawing only: the judge and the picks never see it.
 */
export function smoothForDrawing(m: Massing): Massing {
  const cached = smoothed.get(m);
  if (cached) return cached;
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
    levels.push(level);
  }
  const columns: Column[] = [];
  levels.forEach((level, k) => {
    const own = k + 1 < levels.length ? difference(level, levels[k + 1]) : level;
    for (const rings of polygons(dropCrumbs(own))) columns.push({ rings, topM: tops[k] });
  });
  const out = { columns };
  smoothed.set(m, out);
  return out;
}
