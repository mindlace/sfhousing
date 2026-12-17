import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M, type Column } from '../geom/massing';
import { area, boundsOf, intersect, polygons, region } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import type { Library } from '../judge/library';
import { rngFor } from '../lib/rng';
import type { Lot, RealBuilding } from '../population/types';
import type { StrategyInput } from './types';

/**
 * What the strategies that draw on real buildings share: the library buildings most like a lot,
 * the warp that moves one onto another lot, and whole floors added or removed to the floor
 * wanted. Each keeps the trial's logic and values (massing-learned.html: `nearest`, `warp`,
 * `settle`), on vector columns in place of its cells.
 */

/** The warp keeps this much from each edge of the lot true, as the trial did. */
export const WARP_KEEP_M = 20;
/** On a lot under twice the length kept, the warp keeps this share of the shorter length. */
const KEEP_SHARE = 0.45;
/** Side street shorter than this (a jog in a front) makes no corner. */
const CORNER_STREET_M = 2;
/** The trial's weights: homes per lot area, lot area, lot aspect, a corner unlike. */
const HOMES_WEIGHT = 1.3;
const ASPECT_WEIGHT = 0.6;
const CORNER_UNLIKE = 0.35;
/** The trial's settle: scaled up to 8 times, until within 4%; then a level at a time. */
const SCALE_ROUNDS = 8;
const SCALE_CLOSE = 0.04;
const LEVEL_ROUNDS = 60;
/** Pieces under this are clipper's crumbs, not building. */
const CRUMB_M2 = 0.01;

/**
 * The floor the homes take in whole stories, the only floor a strategy builds: homes times the
 * floor per home, in whole stories, of a library building like them (`forHomesInWholeStories`),
 * drawn by the lot, homes and seed. Every strategy on the same lot, homes and seed wants the same.
 */
export function floorWanted({ lot, homes, seed, library }: StrategyInput): number {
  return (
    homes *
    library.floorPerHome.forHomesInWholeStories(homes, rngFor('floor-wanted', lot.id, homes, seed))
  );
}

/** A lot's bounding box in its frame. */
export interface Extents {
  minX: number;
  minY: number;
  width: number;
  depth: number;
}

export function extentsOf(lot: Lot): Extents {
  const b = boundsOf(lot.rings);
  return { minX: b.minX, minY: b.minY, width: b.maxX - b.minX, depth: b.maxY - b.minY };
}

export type CornerSide = 'left' | 'right' | 'both';

/**
 * Where a lot's second street is: street sides running more across the front than along it
 * (more v than u), on the left or right half of the lot, at least 2 m of them. Null when none:
 * a mid-block lot, or a through lot with a street at the back.
 */
export function cornerSideOf(lot: Lot): CornerSide | null {
  const { minX, width } = extentsOf(lot);
  const middle = minX + width / 2;
  let left = 0;
  let right = 0;
  const count = lot.outer.length;
  for (let i = 0; i < count; i++) {
    if (!lot.streetSides[i]) continue;
    const a = lot.outer[i];
    const b = lot.outer[(i + 1) % count];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (Math.abs(dy) <= Math.abs(dx)) continue;
    const length = Math.hypot(dx, dy);
    if ((a[0] + b[0]) / 2 < middle) left += length;
    else right += length;
  }
  const onLeft = left >= CORNER_STREET_M;
  const onRight = right >= CORNER_STREET_M;
  return onLeft && onRight ? 'both' : onLeft ? 'left' : onRight ? 'right' : null;
}

interface Likeness {
  building: RealBuilding;
  logHomesPerArea: number;
  logArea: number;
  logAspect: number;
  corner: boolean;
}

const likenessByLibrary = new WeakMap<Library, Likeness[]>();

/** Each library building's lot and homes (those its library wants for it), once per library. */
function likenessOf(library: Library): Likeness[] {
  let known = likenessByLibrary.get(library);
  if (!known) {
    known = library.buildings.map((b) => {
      const e = extentsOf(b.lot);
      const homes = homesWanted(b, library.floorPerHome);
      return {
        building: b,
        logHomesPerArea: Math.log(homes / b.lot.areaM2),
        logArea: Math.log(b.lot.areaM2),
        logAspect: Math.log(e.width / e.depth),
        corner: cornerSideOf(b.lot) !== null
      };
    });
    likenessByLibrary.set(library, known);
  }
  return known;
}

/**
 * The `k` library buildings on lots most like this one with homes most like these, by the
 * trial's score: |log(homes / area) − theirs| × 1.3 + |log of the area ratio| + 0.6 |log of the
 * aspect ratio| + 0.35 when one is a corner and the other not. Aspect is the lot's width over its
 * depth in its frame; a library building's homes are those its library wants for it
 * (`homesWanted`). Ties go by id.
 */
export function nearestLibrary(lib: Library, lot: Lot, homes: number, k: number): RealBuilding[] {
  const e = extentsOf(lot);
  const logHomesPerArea = Math.log(homes / lot.areaM2);
  const logArea = Math.log(lot.areaM2);
  const logAspect = Math.log(e.width / e.depth);
  const corner = cornerSideOf(lot) !== null;
  return likenessOf(lib)
    .map((like) => ({
      building: like.building,
      score:
        Math.abs(like.logHomesPerArea - logHomesPerArea) * HOMES_WEIGHT +
        Math.abs(like.logArea - logArea) +
        ASPECT_WEIGHT * Math.abs(like.logAspect - logAspect) +
        (like.corner === corner ? 0 : CORNER_UNLIKE)
    }))
    .sort(
      (a, b) =>
        a.score - b.score ||
        (a.building.id < b.building.id ? -1 : a.building.id > b.building.id ? 1 : 0)
    )
    .slice(0, k)
    .map((s) => s.building);
}

/** One axis of the warp: the length kept true at each end, `keepM` or 45% of the shorter. */
const keptOf = (from: number, to: number, keepM: number): number =>
  Math.min(keepM, from * KEEP_SHARE, to * KEEP_SHARE);

function warpAxis(value: number, from: number, to: number, kept: number): number {
  if (value <= kept) return value;
  if (value >= from - kept) return to - (from - value);
  return kept + ((value - kept) * (to - 2 * kept)) / (from - 2 * kept);
}

/**
 * A ring from a lot `from` = [width, depth] onto one `to` = [width, depth], both measured from
 * their frame's origin: on each axis the first and last `keepM` stay true (45% of the shorter
 * length when either lot is under twice `keepM`, as the trial did) and the middle stretches or
 * shrinks to fit. The warp is linear between its break lines, which are inserted as vertices
 * first, so every straight edge stays straight in each piece and a ring stays a ring: courts and
 * separate buildings keep their shape and number.
 */
export function warpRing(
  ring: Ring,
  from: [number, number],
  to: [number, number],
  keepM: number
): Ring {
  if (!(from[0] > 0 && from[1] > 0 && to[0] > 0 && to[1] > 0))
    throw new Error(`warpRing: lengths must be positive, got ${from} onto ${to}`);
  const kept = [keptOf(from[0], to[0], keepM), keptOf(from[1], to[1], keepM)];
  const breaks = [
    [kept[0], from[0] - kept[0]],
    [kept[1], from[1] - kept[1]]
  ];
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const along: number[] = [];
    for (const axis of [0, 1])
      for (const line of breaks[axis]) {
        const span = b[axis] - a[axis];
        if (span === 0) continue;
        const t = (line - a[axis]) / span;
        if (t > 0 && t < 1) along.push(t);
      }
    along.sort((p, q) => p - q);
    out.push(a);
    for (const t of along) out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
  }
  return out.map(([x, y]): Pt => [
    warpAxis(x, from[0], to[0], kept[0]),
    warpAxis(y, from[1], to[1], kept[1])
  ]);
}

/**
 * Columns standing on `fromLot` warped onto `toLot` (`warpRing` between the lots' bounding boxes
 * in their frames), mirrored across `toLot`'s width when asked, clipped to it. Copies: the
 * columns given are not changed. A column the lot cuts in two gives two columns of its top.
 */
export function warpColumns(
  columns: readonly Column[],
  fromLot: Lot,
  toLot: Lot,
  keepM: number,
  mirror: boolean
): Column[] {
  const from = extentsOf(fromLot);
  const to = extentsOf(toLot);
  const lotRegion = region(toLot.rings);
  const move = (ring: Ring): Ring => {
    const local = ring.map(([x, y]): Pt => [x - from.minX, y - from.minY]);
    const warped = warpRing(local, [from.width, from.depth], [to.width, to.depth], keepM);
    const placed = warped.map(([x, y]): Pt => [(mirror ? to.width - x : x) + to.minX, y + to.minY]);
    // a mirror turns the winding round: turned back, outers stay counter-clockwise
    return mirror ? placed.reverse() : placed;
  };
  const out: Column[] = [];
  for (const column of columns) {
    const shape = intersect(region(column.rings.map(move)), lotRegion);
    for (const rings of polygons(shape))
      if (area(rings) >= CRUMB_M2) out.push({ rings, topM: column.topM });
  }
  return out;
}

/** Whole stories, kept to the millimetre so 6 × 3.1 is 18.6. */
const storiesHigh = (stories: number): number => Number((stories * STORY_M).toFixed(3));

interface Level {
  stories: number;
  areaM2: number;
  /** Moved a floor in the level step already. */
  moved: boolean;
}

/**
 * Whole floors of 3.1 m added or removed until the floor area (ground times stories) is the
 * floor wanted, the trial's settle. Each column is read as whole stories (`storiesOf`: none
 * under 2.4 m, which are left out) and a roof level is the ground of every column of one story
 * count. First, up to 8 times while more than 4% off, every level is scaled by wanted over held,
 * rounded, at least one story. Then one floor at a time, to the level whose ground best matches
 * the gap among those under twice it (never taking the last story).
 *
 * The trial passed a `peak` to its settle and never read it; three guards stand in for it. A
 * building is never flattened: scaling keeps its levels apart and in order (each at least one
 * story over the one below) and a floor is never moved onto another level's count. A tall thin
 * column is never made a spike: in the level step each level moves one floor at most. And no
 * level rises past `peakStories` (the levels below it kept apart under it), so ground the warp
 * crushed is not made up in height. With more roof levels than the peak has stories, the two
 * closest in height are merged first, into the one with more ground, until they fit: the peak
 * comes before keeping every level, and a building with few levels keeps them all. The floor
 * reached is within 4% of the floor wanted, or one floor of a level off it, unless coming nearer
 * would pass the peak or merge levels the peak leaves room for.
 */
export function settleFloors(
  columns: Column[],
  floorAreaWanted: number,
  peakStories = Infinity
): Column[] {
  const built = columns
    .map((c) => ({ rings: c.rings, areaM2: area(c.rings), stories: storiesOf(c.topM) }))
    .filter((c) => c.stories > 0 && c.areaM2 > 0);
  const counts = [...new Set(built.map((c) => c.stories))].sort((a, b) => a - b);
  const levels: Level[] = counts.map((stories) => ({
    stories,
    areaM2: built.filter((c) => c.stories === stories).reduce((s, c) => s + c.areaM2, 0),
    moved: false
  }));
  const levelOf = built.map((c) => levels[counts.indexOf(c.stories)]);
  // more roof levels than the peak has stories: the two closest in height (the lower pair on a
  // tie) become one at the height of the one with more ground (the lower on a tie), until they fit
  const fits = Math.max(1, Math.floor(peakStories));
  while (levels.length > fits) {
    let at = 0;
    for (let i = 1; i + 1 < levels.length; i++)
      if (levels[i + 1].stories - levels[i].stories < levels[at + 1].stories - levels[at].stories)
        at = i;
    const [lower, upper] = [levels[at], levels[at + 1]];
    const kept = lower.areaM2 >= upper.areaM2 ? lower : upper;
    const merged: Level = {
      stories: kept.stories,
      areaM2: lower.areaM2 + upper.areaM2,
      moved: false
    };
    levels.splice(at, 2, merged);
    for (let k = 0; k < levelOf.length; k++)
      if (levelOf[k] === lower || levelOf[k] === upper) levelOf[k] = merged;
  }
  // each level's highest: the peak for the top one, a story less for each level over it
  const roof = Math.max(peakStories, levels.length);
  const highest = (i: number): number => roof - (levels.length - 1 - i);
  levels.forEach((level, i) => (level.stories = Math.min(level.stories, highest(i))));
  const held = (): number => levels.reduce((s, l) => s + l.areaM2 * l.stories, 0);

  if (levels.length && floorAreaWanted > 0) {
    for (let round = 0; round < SCALE_ROUNDS; round++) {
      const ratio = floorAreaWanted / held();
      if (Math.abs(ratio - 1) < SCALE_CLOSE) break;
      let changed = false;
      let below = 0;
      for (const [i, level] of levels.entries()) {
        const scaled = Math.min(highest(i), Math.max(below + 1, Math.round(level.stories * ratio)));
        if (scaled !== level.stories) changed = true;
        level.stories = scaled;
        below = scaled;
      }
      if (!changed) break;
    }
    for (let round = 0; round < LEVEL_ROUNDS; round++) {
      const gap = floorAreaWanted - held();
      if (gap === 0) break;
      const step = Math.sign(gap);
      let pick = -1;
      let pickMiss = Infinity;
      levels.forEach((level, i) => {
        if (level.moved || level.areaM2 >= 2 * Math.abs(gap)) return;
        const next = level.stories + step;
        if (next < 1 || next > highest(i)) return;
        if (i > 0 && next === levels[i - 1].stories) return;
        if (i + 1 < levels.length && next === levels[i + 1].stories) return;
        const miss = Math.abs(Math.abs(gap) - level.areaM2);
        if (miss < pickMiss) {
          pick = i;
          pickMiss = miss;
        }
      });
      if (pick < 0) break;
      levels[pick].stories += step;
      levels[pick].moved = true;
    }
  }
  return built.map((c, i) => ({ rings: c.rings, topM: storiesHigh(levelOf[i].stories) }));
}
