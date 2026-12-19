import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Ring } from '../geom/frame';
import { CELL_M } from '../geom/grid';
import { STORY_M, type Column, type Solid } from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  intersect,
  pointInRing,
  pointInside,
  polygons,
  region,
  ringArea,
  union
} from '../geom/rings';
import { LIKE_BUILDINGS } from '../judge/fitted';
import type { Library } from '../judge/library';
import { rngFor } from '../lib/rng';
import { fitPartRanges } from '../parts/ranges';
import type { PartKind, PartRanges } from '../parts/types';
import { bandOf, type BandIndex, type Lot, type RealBuilding } from '../population/types';
import {
  alongOf,
  arrangementOf,
  facingsOf,
  mirrored,
  placePart,
  shapeAt,
  type Arrangement,
  type Axis,
  type Facing,
  type Placement,
  type Rect,
  type SourcePart
} from './part-shapes';
import { mirrorFor } from './refit';
import { extentsOf, floorWanted, nearestLibrary, type Extents } from './shared';
import type { Strategy, StrategyInput } from './types';

/**
 * Growth from parts: a library building near the lot and homes, its parts laid with their own
 * outlines where its arrangement puts them (part-shapes.ts), then grown or cut back part by part
 * until the floor the homes take has a place. Stories are set part by part in the order of the
 * rules below, which settleFloors' scaling of every level at once cannot follow.
 */

/** As the refit: the seed picks one of the 5 nearest. */
const PICK_FROM = 5;
/** Clipper's crumbs, not building. */
const CRUMB_M2 = 0.01;
/** No loop of the laying runs longer than this. */
const MAX_ROUNDS = 400;
/** A part this close to a yard, a court or another part touches it: the cut's cell. */
const TOUCH_M = CELL_M;
/** A stretch shorter than this is none. */
const MIN_STRETCH_M = 0.1;

/** Too little room: the steps in order (rule 8). */
export const GROWTH = ['stretch', 'repeat', 'yard', 'stories', 'tower', 'past'] as const;
/** Too much room: the steps in order (rule 10). */
export const SHRINK = ['shorten', 'lower', 'drop-repeats', 'drop-rear-bar', 'drop-wings'] as const;
/** After growth, what the floor does not need: bars and wings shorter, then stories off. */
export const TAKE_BACK = ['shorten-back', 'stories-back'] as const;
export type Step = (typeof GROWTH)[number] | (typeof SHRINK)[number] | (typeof TAKE_BACK)[number];

/** Bars and wings: what stretches, repeats and is shortened. */
const STRETCHED: readonly PartKind[] = ['street-bar', 'rear-bar', 'side-wing'];
/** What rises a story at a time: bars, wings, blocks and the rest. */
const RAISED: readonly PartKind[] = ['street-bar', 'deep-block', 'side-wing', 'rear-bar', 'other'];

export type KindRange = PartRanges['byKind'][PartKind];

/** A part as laid on the lot. */
export interface Laid {
  kind: PartKind;
  /** The real part it is, with its outline. */
  part: SourcePart;
  /** The library building it is from; empty for a rectangle. */
  from: string;
  facing: Facing | null;
  at: Placement;
  /** Its own stories, over its parent's top. */
  own: number;
  /** What it stands on: its ground is within its parent's. */
  parent: Laid | null;
  /** A copy of another at the source's spacing, or one of a part split to its range. */
  repeated: boolean;
  /** From another library building than the source: a side street's bar, a base or a tower. */
  added: boolean;
  /** The last resort: no real part of its kind fitted. */
  rectangle: boolean;
}

export interface PartsPlan {
  source: string;
  mirror: boolean;
  /** The source's recipe (`recipeOf`). */
  recipe: string;
  band: BandIndex;
  floorWantedM2: number;
  /** Ground times stories of the laid parts, the taller taking shared ground. */
  floorHeldM2: number;
  /** The ground of the parts at the highest top. */
  topPlateM2: number;
  /** The growth or shrink steps that changed the building, in the order taken. */
  steps: Step[];
  laid: Laid[];
  /** Kinds a part of which passed its range, the last resort. */
  passed: PartKind[];
  /** Parts laid as rectangles, the last resort. */
  rectangles: number;
  /** The floor held is under the floor wanted: no part could add floor. */
  short: boolean;
}

/**
 * Whole stories within a range: from its low rounded up to its high rounded down; when no whole
 * story lies inside, the one nearest its middle.
 */
export function storyLimits([low, high]: [number, number]): [number, number] {
  const from = Math.max(1, Math.ceil(low - 1e-9));
  const to = Math.floor(high + 1e-9);
  if (to >= from) return [from, to];
  const middle = Math.max(1, Math.round((low + high) / 2));
  return [middle, middle];
}

const shows = (range: KindRange): boolean => range.widthM[1] > 0;

const rangesByLibrary = new WeakMap<Library, Map<BandIndex, Record<PartKind, KindRange>>>();

/**
 * Each kind's ranges for a size band, fitted on the library's parts of that band; a kind the band
 * never shows takes the library's pooled range, and one the library never shows stays [0, 0].
 */
export function partRangesFor(library: Library, band: BandIndex): Record<PartKind, KindRange> {
  let byBand = rangesByLibrary.get(library);
  if (!byBand) rangesByLibrary.set(library, (byBand = new Map()));
  let ranges = byBand.get(band);
  if (!ranges) {
    const own = fitPartRanges(library.parts.filter((p) => p.band === band)).byKind;
    ranges = {} as Record<PartKind, KindRange>;
    for (const kind of Object.keys(own) as PartKind[])
      ranges[kind] = shows(own[kind]) ? own[kind] : library.partRanges.byKind[kind];
    byBand.set(band, ranges);
  }
  return ranges;
}

/**
 * The range a part's length along its axis is held to: its width (along its street side) when it
 * runs along its street side (the front when it has none), else its depth. Null for a part that
 * is kept, or a kind the library never shows.
 */
export function lengthRangeOf(
  l: Laid,
  ranges: Record<PartKind, KindRange>
): [number, number] | null {
  const axis = l.part.axis;
  if (!axis) return null;
  const range = ranges[l.kind];
  if (!shows(range)) return null;
  return axis === alongOf(l.facing) ? range.widthM : range.depthM;
}

/** A part's top, in stories from the ground. */
export const topOf = (l: Laid): number => (l.parent ? topOf(l.parent) : 0) + l.own;

/** Linear interpolation between order statistics, as the judge's fits. */
function quantile(sorted: readonly number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
}

/** The open depth of a lot's box behind its building. */
const yardBehind = (b: RealBuilding): number => {
  const lot = extentsOf(b.lot);
  const rings = b.massing.columns.flatMap((c) => c.rings);
  return rings.length ? Math.max(0, lot.minY + lot.depth - boundsOf(rings).maxY) : 0;
};

const yardsByLibrary = new WeakMap<Library, { id: string; logDepth: number; yardM: number }[]>();

/**
 * The shallowest a rear yard may become on a lot this deep: the 5th percentile of the open depth
 * behind the building of the 40 library buildings with a yard on lots nearest in depth (by log).
 * Null when no library building has one. Ties go by id.
 */
export function rearYardLow(library: Library, lotDepthM: number): number | null {
  let yards = yardsByLibrary.get(library);
  if (!yards) {
    yards = library.buildings
      .map((b) => ({ id: b.id, logDepth: Math.log(extentsOf(b.lot).depth), yardM: yardBehind(b) }))
      .filter((y) => y.yardM > 0);
    yardsByLibrary.set(library, yards);
  }
  if (!yards.length) return null;
  const key = Math.log(lotDepthM);
  const near = [...yards]
    .sort(
      (a, b) =>
        Math.abs(a.logDepth - key) - Math.abs(b.logDepth - key) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .slice(0, LIKE_BUILDINGS)
    .map((y) => y.yardM)
    .sort((a, b) => a - b);
  return quantile(near, 0.05);
}

const rectOfPlacement = (at: Placement): Rect => ({
  x0: at.x0,
  y0: at.y0,
  x1: at.x0 + at.w,
  y1: at.y0 + at.d
});

const overlaps = (a: Rect, b: Rect, slackM = 0.05): boolean =>
  Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > slackM &&
  Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > slackM;

/** What the laying of one lot shares. */
interface Laying {
  input: StrategyInput;
  lot: Lot;
  lotRegion: Ring[];
  to: Extents;
  band: BandIndex;
  ranges: Record<PartKind, KindRange>;
  wanted: number;
  laid: Laid[];
  courts: Placement[];
  /** Where the rear yard starts, across the lot; null when the source has none. */
  yardFront: number | null;
  passed: Set<PartKind>;
  steps: Step[];
  /** The arrangement each laid real part is from, for its spacing. */
  arrangements: Map<SourcePart, Arrangement>;
}

const grounds = new WeakMap<Laid, { key: string; rings: Ring[] }>();

const keyOf = (l: Laid): string =>
  `${l.at.x0},${l.at.y0},${l.at.w},${l.at.d}${l.parent ? `>${keyOf(l.parent)}` : ''}`;

/** A laid part's ground: its outline at its placement, on the lot, within its parent's. */
function groundOf(lay: Laying, l: Laid): Ring[] {
  const key = keyOf(l);
  const known = grounds.get(l);
  if (known && known.key === key) return known.rings;
  let rings = intersect(region(shapeAt(l.part, l.at)), lay.lotRegion);
  if (l.parent) rings = intersect(rings, groundOf(lay, l.parent));
  grounds.set(l, { key, rings });
  return rings;
}

interface Field {
  columns: Column[];
  held: number;
  topPlate: number;
  ground: Map<Laid, number>;
}

const fields = new WeakMap<Laying, { key: string; field: Field }>();

/** The height field: the taller part takes shared ground, the one laid first on a tie. */
function fieldOf(lay: Laying): Field {
  const key = lay.laid.map((l) => `${keyOf(l)}:${topOf(l)}`).join('|');
  const known = fields.get(lay);
  if (known && known.key === key) return known.field;
  const field = freshField(lay);
  fields.set(lay, { key, field });
  return field;
}

function freshField(lay: Laying): Field {
  const order = lay.laid
    .map((_, i) => i)
    .sort((a, b) => topOf(lay.laid[b]) - topOf(lay.laid[a]) || a - b);
  const columns: Column[] = [];
  const ground = new Map<Laid, number>();
  let claimed: Ring[] = [];
  let held = 0;
  let topPlate = 0;
  let highest = 0;
  for (const i of order) {
    const l = lay.laid[i];
    const own = groundOf(lay, l);
    if (!own.length) continue;
    const shape = claimed.length ? difference(own, claimed) : own;
    const pieces = groundPolygons(shape).filter((rings) => area(rings) >= CRUMB_M2);
    const a = pieces.reduce((s, rings) => s + area(rings), 0);
    if (a < CRUMB_M2) continue;
    const top = topOf(l);
    ground.set(l, a);
    held += a * top;
    if (top > highest) {
      highest = top;
      topPlate = 0;
    }
    if (top === highest) topPlate += a;
    claimed = union(claimed, shape);
    for (const rings of pieces) columns.push({ rings, topM: Number((top * STORY_M).toFixed(3)) });
  }
  return { columns, held, topPlate, ground };
}

/**
 * A region's polygons (`polygons`). Clipper can leave a ring in a part laid over others' ground
 * that `polygons` cannot place, a sliver crossing itself: only then is a ring it cannot make whole
 * alone dropped, each hole placed by a point inside it and one no outline holds dropped, and every
 * hole when that is still not enough.
 */
export function groundPolygons(shape: Ring[]): Ring[][] {
  const attempt = (rings: Ring[]): Ring[][] | null => {
    try {
      return polygons(rings);
    } catch {
      return null;
    }
  };
  const whole = attempt(shape);
  if (whole) return whole;
  const outers = shape.filter((r) => ringArea(r) > 0 && attempt([r]) !== null);
  const held = (hole: Ring): boolean => {
    const inside = pointInside(hole, []);
    return outers.some((outer) => pointInRing(inside, outer));
  };
  const holes = shape.filter((r) => ringArea(r) < 0 && held(r));
  return attempt([...outers, ...holes]) ?? attempt(outers) ?? [];
}

const heldOf = (lay: Laying): number => fieldOf(lay).held;

/** Whether a laid part has ground of its own on the lot, within what it stands on. */
const grounded = (lay: Laying, l: Laid): boolean => area(groundOf(lay, l)) >= CRUMB_M2;

/** Parts with no ground of their own dropped, with what stands on them. */
function dropGroundless(lay: Laying): void {
  const gone = new Set<Laid>();
  for (const l of lay.laid)
    if (!gone.has(l) && !grounded(lay, l))
      for (const d of [l, ...descendantsOf(lay, l)]) gone.add(d);
  if (gone.size) lay.laid = lay.laid.filter((l) => !gone.has(l));
}

const descendantsOf = (lay: Laying, l: Laid): Laid[] => {
  const out: Laid[] = [];
  const walk = (p: Laid) => {
    for (const c of lay.laid)
      if (c.parent === p) {
        out.push(c);
        walk(c);
      }
  };
  walk(l);
  return out;
};

const ancestorsOf = (l: Laid): Laid[] => (l.parent ? [l.parent, ...ancestorsOf(l.parent)] : []);

/** Stories held to the kind's range in the band. */
function storiesIn(lay: Laying, kind: PartKind, stories: number): number {
  const range = lay.ranges[kind];
  if (!shows(range)) return Math.max(1, stories);
  const [low, high] = storyLimits(range.stories);
  return Math.min(high, Math.max(low, stories));
}

/**
 * A real part laid at its place, held to the band's stories. One whose place along its axis passes
 * the band's longest and its own length in the source is laid as like copies at its gap in the
 * source (`sourceGap`) filling that place: the fewest within the longest, all of one length, one
 * fewer when they would fall under the shortest. A part no longer than in its source stays whole,
 * and so does one that `carries` others: stretched whole, past its range, and counted `passed`.
 */
function layPart(
  lay: Laying,
  part: SourcePart,
  at: Placement,
  from: string,
  parentOf: (at: Placement) => Laid | null,
  flags: { added: boolean; rectangle: boolean },
  carries = false
): Laid[] {
  const own = storiesIn(lay, part.kind, part.stories);
  const draft: Laid = {
    kind: part.kind,
    part,
    from,
    facing: part.facing,
    at,
    own,
    parent: null,
    repeated: false,
    ...flags
  };
  const range = lengthRangeOf(draft, lay.ranges);
  const axis = part.axis;
  let pieces: Placement[] = [at];
  if (range && axis) {
    const length = axis === 'x' ? at.w : at.d;
    const real = axis === 'x' ? part.box.x1 - part.box.x0 : part.box.y1 - part.box.y0;
    if (length > range[1] + 1e-9 && length > real + 1e-9 && carries) {
      // what stands on it stands on it whole: stretched whole, past its range
      lay.passed.add(part.kind);
    } else if (length > range[1] + 1e-9 && length > real + 1e-9) {
      const gap = sourceGap(lay, part, axis);
      let count = Math.ceil((length + gap) / (range[1] + gap) - 1e-9);
      const pieceOf = (n: number): number => (length - (n - 1) * gap) / n;
      while (count > 1 && pieceOf(count) < range[0] - 1e-9) count--;
      const piece = pieceOf(count);
      pieces = Array.from({ length: count }, (_, k) =>
        axis === 'x'
          ? { ...at, x0: at.x0 + k * (piece + gap), w: piece }
          : { ...at, y0: at.y0 + k * (piece + gap), d: piece }
      );
    }
  }
  return pieces.map((piece) => {
    const laid: Laid = {
      ...draft,
      at: piece,
      repeated: pieces.length > 1,
      parent: parentOf(piece)
    };
    lay.laid.push(laid);
    return laid;
  });
}

/** The one of `candidates` whose box shares most with `at`; null when none does. */
function parentAmong(candidates: Laid[], at: Placement): Laid | null {
  let best: Laid | null = null;
  let bestShared = 0;
  const box = rectOfPlacement(at);
  for (const c of candidates) {
    const r = rectOfPlacement(c.at);
    const shared =
      Math.max(0, Math.min(box.x1, r.x1) - Math.max(box.x0, r.x0)) *
      Math.max(0, Math.min(box.y1, r.y1) - Math.max(box.y0, r.y0));
    if (shared > bestShared) {
      bestShared = shared;
      best = c;
    }
  }
  return best;
}

/**
 * Every part of an arrangement laid where it goes on the lot (`placePart`), lowest first, each
 * on the laid part its own stood on; open ground kept: the courts, and the rear yard as the
 * open depth behind the building.
 */
function layArrangement(lay: Laying, a: Arrangement): void {
  const byIndex = new Map<number, Laid[]>();
  const order = [...a.parts].sort((p, q) => p.fromStory - q.fromStory || p.index - q.index);
  for (const part of order) {
    const at = placePart(part, a.extents, lay.to);
    if (!part.shape.length) {
      if (part.kind === 'court') lay.courts.push(at);
      continue;
    }
    const under = part.on !== null ? (byIndex.get(part.on) ?? []) : [];
    lay.arrangements.set(part, a);
    const laid = layPart(
      lay,
      part,
      at,
      a.building.id,
      (piece) => (under.length ? (parentAmong(under, piece) ?? under[0]) : null),
      { added: false, rectangle: false },
      a.parts.some((q) => q.on === part.index && q.shape.length > 0)
    );
    byIndex.set(part.index, laid);
  }
}

/** A rectangle street bar along a side street: the band's median bar depth and stories. */
function rectangleBar(lay: Laying, facing: Facing): void {
  const records = lay.input.library.parts.filter((p) => p.kind === 'street-bar' && p.stories > 0);
  const inBand = records.filter((p) => p.band === lay.band);
  const used = inBand.length ? inBand : records;
  if (!used.length) return;
  const middle = (values: number[]): number =>
    quantile(
      [...values].sort((a, b) => a - b),
      0.5
    );
  const depth = middle(used.map((r) => r.depthM));
  const stories = Math.round(middle(used.map((r) => r.stories)));
  const { minX, minY, width, depth: lotDepth } = lay.to;
  const at: Placement =
    facing === 'left'
      ? { x0: minX, y0: minY, w: depth, d: lotDepth }
      : facing === 'right'
        ? { x0: minX + width - depth, y0: minY, w: depth, d: lotDepth }
        : facing === 'back'
          ? { x0: minX, y0: minY + lotDepth - depth, w: width, d: depth }
          : { x0: minX, y0: minY, w: width, d: depth };
  const ring: Ring = [
    [at.x0, at.y0],
    [at.x0 + at.w, at.y0],
    [at.x0 + at.w, at.y0 + at.d],
    [at.x0, at.y0 + at.d]
  ];
  const part: SourcePart = {
    index: -1,
    kind: 'street-bar',
    fromStory: 1,
    toStory: stories,
    stories,
    change: 'stretched',
    shape: [ring],
    box: rectOfPlacement(at),
    facing,
    axis: alongOf(facing),
    on: null
  };
  layPart(lay, part, at, '', () => null, { added: true, rectangle: true });
}

/**
 * A street side the source has no counterpart for: the longest street bar facing it of the
 * nearest library building that has one (by `nearestLibrary`, 40 deep, turned over when its
 * side is the other one), laid where its own arrangement puts it; a rectangle when none has.
 */
function laySideStreet(lay: Laying, facing: Facing, source: RealBuilding): void {
  const { lot, homes, library } = lay.input;
  for (const b of nearestLibrary(library, lot, homes, LIKE_BUILDINGS)) {
    if (b.id === source.id) continue;
    const own = arrangementOf(b);
    const turns = facing === 'left' || facing === 'right' ? [own, mirrored(own)] : [own];
    for (const a of turns) {
      const bars = a.parts.filter(
        (p) => p.kind === 'street-bar' && p.facing === facing && p.on === null
      );
      if (!bars.length) continue;
      const along = (p: SourcePart): number =>
        p.axis === 'y' ? p.box.y1 - p.box.y0 : p.box.x1 - p.box.x0;
      const bar = [...bars].sort((p, q) => along(q) - along(p) || p.index - q.index)[0];
      lay.arrangements.set(bar, a);
      layPart(lay, bar, placePart(bar, a.extents, lay.to), b.id, () => null, {
        added: true,
        rectangle: false
      });
      return;
    }
  }
  rectangleBar(lay, facing);
}

/** What a part may not grow or be copied into: other parts, the rear yard, faced courts. */
function obstaclesFor(lay: Laying, self: Laid | null): Rect[] {
  const skip = new Set<Laid>(self ? [self, ...descendantsOf(lay, self), ...ancestorsOf(self)] : []);
  const out = lay.laid.filter((l) => !skip.has(l)).map((l) => rectOfPlacement(l.at));
  if (lay.yardFront !== null)
    out.push({
      x0: lay.to.minX,
      y0: lay.yardFront,
      x1: lay.to.minX + lay.to.width,
      y1: lay.to.minY + lay.to.depth
    });
  // a court stays while two parts still face it
  for (const court of lay.courts) {
    const r = rectOfPlacement(court);
    const near = { x0: r.x0 - TOUCH_M, y0: r.y0 - TOUCH_M, x1: r.x1 + TOUCH_M, y1: r.y1 + TOUCH_M };
    const facing = lay.laid.filter((l) => !l.parent && overlaps(rectOfPlacement(l.at), near));
    if (facing.length >= 2) out.push(r);
  }
  return out;
}

/** Whether a part runs towards the high end of its axis: it stands nearer the low side. */
function growsHigh(lay: Laying, at: Placement, axis: Axis): boolean {
  return axis === 'x'
    ? at.x0 - lay.to.minX <= lay.to.minX + lay.to.width - (at.x0 + at.w)
    : at.y0 - lay.to.minY <= lay.to.minY + lay.to.depth - (at.y0 + at.d);
}

/** Open ground ahead of a part's free end along its axis, to the lot's box or an obstacle. */
function roomAhead(lay: Laying, l: Laid, axis: Axis, high: boolean): number {
  const box = rectOfPlacement(l.at);
  const [a0, a1, c0, c1] = axis === 'x' ? ['x0', 'x1', 'y0', 'y1'] : ['y0', 'y1', 'x0', 'x1'];
  const k = (r: Rect, key: string): number => r[key as keyof Rect];
  const lotLow = axis === 'x' ? lay.to.minX : lay.to.minY;
  const lotHigh = lotLow + (axis === 'x' ? lay.to.width : lay.to.depth);
  const end = high ? k(box, a1) : k(box, a0);
  let room = high ? lotHigh - end : end - lotLow;
  for (const r of obstaclesFor(lay, l)) {
    if (Math.min(k(box, c1), k(r, c1)) - Math.max(k(box, c0), k(r, c0)) <= 0.05) continue;
    if (high) {
      if (k(r, a1) <= end + 0.05) continue;
      room = Math.min(room, Math.max(0, k(r, a0) - end));
    } else {
      if (k(r, a0) >= end - 0.05) continue;
      room = Math.min(room, Math.max(0, end - k(r, a1)));
    }
  }
  return Math.max(0, room);
}

/** Whether another part of its kind starts where this one's free end is. */
function touchesLike(lay: Laying, l: Laid, axis: Axis, high: boolean): boolean {
  const box = rectOfPlacement(l.at);
  return lay.laid.some((o) => {
    if (o === l || o.kind !== l.kind) return false;
    const r = rectOfPlacement(o.at);
    const gap =
      axis === 'x' ? (high ? r.x0 - box.x1 : box.x0 - r.x1) : high ? r.y0 - box.y1 : box.y0 - r.y1;
    const across =
      axis === 'x'
        ? Math.min(box.y1, r.y1) - Math.max(box.y0, r.y0)
        : Math.min(box.x1, r.x1) - Math.max(box.x0, r.x0);
    return Math.abs(gap) < TOUCH_M && across > 0.05;
  });
}

const lengthOf = (l: Laid): number => (l.part.axis === 'x' ? l.at.w : l.at.d);

/** A part's length set along its axis, its anchored end kept. */
function setLength(l: Laid, length: number, high: boolean): void {
  if (l.part.axis === 'x') {
    if (!high) l.at = { ...l.at, x0: l.at.x0 + l.at.w - length, w: length };
    else l.at = { ...l.at, w: length };
  } else {
    if (!high) l.at = { ...l.at, y0: l.at.y0 + l.at.d - length, d: length };
    else l.at = { ...l.at, d: length };
  }
}

const roots = (lay: Laying, kinds: readonly PartKind[]): Laid[] =>
  lay.laid.filter((l) => !l.parent && kinds.includes(l.kind));

/** Bars, wings, blocks and the rest on the ground or on a base: what rises and falls a story. */
const storied = (lay: Laying): Laid[] =>
  lay.laid.filter((l) => RAISED.includes(l.kind) && (!l.parent || l.parent.kind === 'base'));

/** 1. Bars and wings stretched along their axis within their ranges, into open ground. */
function stretch(lay: Laying): boolean {
  let changed = false;
  for (let pass = 0; pass < 4; pass++) {
    let grew = false;
    for (const l of roots(lay, STRETCHED)) {
      const held = heldOf(lay);
      if (held >= lay.wanted) return changed;
      const range = lengthRangeOf(l, lay.ranges);
      const axis = l.part.axis;
      if (!range || !axis) continue;
      const high = growsHigh(lay, l.at, axis);
      const across = axis === 'x' ? l.at.d : l.at.w;
      const need = (lay.wanted - held) / (across * topOf(l));
      const grow = Math.min(
        range[1] - lengthOf(l),
        roomAhead(lay, l, axis, high),
        Math.max(need, MIN_STRETCH_M)
      );
      if (grow < MIN_STRETCH_M) continue;
      setLength(l, lengthOf(l) + grow, high);
      changed = grew = true;
    }
    if (!grew) break;
  }
  return changed;
}

/** The axis like parts repeat along: a side street's bars back, the rest across. */
const repeatAxisOf = (l: Laid): Axis => (l.kind === 'street-bar' ? alongOf(l.facing) : 'x');

/**
 * The source's own gap beside a part along `axis`: to the nearest part beside it on the same
 * line in its arrangement, or with none, twice its smaller gap to its side lines there. Nothing
 * for a rectangle, whose copies abut.
 */
function sourceGap(lay: Laying, part: SourcePart, axis: Axis): number {
  const a = lay.arrangements.get(part);
  if (!a) return 0;
  const [a0, a1, c0, c1] = axis === 'x' ? ['x0', 'x1', 'y0', 'y1'] : ['y0', 'y1', 'x0', 'x1'];
  const k = (r: Rect, key: string): number => r[key as keyof Rect];
  let nearest = Infinity;
  for (const q of a.parts) {
    if (q === part || !q.shape.length) continue;
    if (Math.min(k(part.box, c1), k(q.box, c1)) - Math.max(k(part.box, c0), k(q.box, c0)) <= 0.05)
      continue;
    if (k(q.box, a1) <= k(part.box, a0) + 0.05)
      nearest = Math.min(nearest, k(part.box, a0) - k(q.box, a1));
    else if (k(q.box, a0) >= k(part.box, a1) - 0.05)
      nearest = Math.min(nearest, k(q.box, a0) - k(part.box, a1));
  }
  if (nearest < Infinity) return Math.max(0, nearest);
  const low = axis === 'x' ? a.extents.minX : a.extents.minY;
  const high = low + (axis === 'x' ? a.extents.width : a.extents.depth);
  return 2 * Math.max(0, Math.min(k(part.box, a0) - low, high - k(part.box, a1)));
}

/** Whether a copy at `at` stays on the lot. */
function onLot(lay: Laying, part: SourcePart, at: Placement): boolean {
  const shape = region(shapeAt(part, at));
  return area(shape) - area(intersect(shape, lay.lotRegion)) <= 0.01 * area(shape) + CRUMB_M2;
}

/**
 * 2. A wing or bar repeated at the source's spacing, its size and its own gap beside it there
 * (`sourceGap`); copies go on past its run's far end, away from the side it stands nearer, while
 * the floor is short. No copy overlaps a part, a court or the yard, or leaves the lot.
 */
function repeat(lay: Laying): boolean {
  let changed = false;
  for (const kind of ['side-wing', 'street-bar', 'rear-bar'] as const) {
    const own = lay.laid.filter((l) => l.kind === kind && !l.parent && !l.repeated);
    const runs = new Map<string, Laid[]>();
    for (const l of own) {
      const key = `${l.facing}:${repeatAxisOf(l)}:${l.added}`;
      runs.set(key, [...(runs.get(key) ?? []), l]);
    }
    for (const run of runs.values()) {
      const axis = repeatAxisOf(run[0]);
      const start = (l: Laid): number => (axis === 'x' ? l.at.x0 : l.at.y0);
      const size = (l: Laid): number => (axis === 'x' ? l.at.w : l.at.d);
      run.sort((a, b) => start(a) - start(b));
      const high = growsHigh(lay, run[0].at, axis);
      const last = high ? run[run.length - 1] : run[0];
      const spacing = size(last) + sourceGap(lay, last.part, axis);
      if (spacing <= MIN_STRETCH_M) continue;
      const blocked = [...obstaclesFor(lay, null), ...lay.courts.map(rectOfPlacement)];
      for (let k = 1; k < MAX_ROUNDS; k++) {
        if (heldOf(lay) >= lay.wanted) return changed;
        const shift = (high ? 1 : -1) * k * spacing;
        const at: Placement =
          axis === 'x'
            ? { ...last.at, x0: last.at.x0 + shift }
            : { ...last.at, y0: last.at.y0 + shift };
        const box = rectOfPlacement(at);
        if (blocked.some((r) => overlaps(r, box)) || !onLot(lay, last.part, at)) break;
        const copy: Laid = { ...last, at, repeated: true, parent: null };
        lay.laid.push(copy);
        blocked.push(box);
        changed = true;
      }
    }
  }
  return changed;
}

/** Lengths are searched to this: under the least stretch. */
const SEARCH_M = MIN_STRETCH_M / 2;

/**
 * The least of `low` to `high` at which `apply` holds the floor, searched to 5 cm; `high` when
 * even that does not. `apply` sets the laying for a value from where it started.
 */
function leastHolding(
  lay: Laying,
  low: number,
  high: number,
  apply: (value: number) => void
): number {
  apply(high);
  if (heldOf(lay) < lay.wanted) return high;
  let holds = high;
  let short = low;
  apply(low);
  if (heldOf(lay) >= lay.wanted) return low;
  while (holds - short > SEARCH_M) {
    const middle = (short + holds) / 2;
    apply(middle);
    if (heldOf(lay) >= lay.wanted) holds = middle;
    else short = middle;
  }
  apply(holds);
  return holds;
}

/**
 * 3. The rear yard shallower, as far as the floor needs and no shallower than the 5th
 * percentile of the yards of lots about as deep (`rearYardLow`): a rear bar at its front moves
 * back with it, and the wings and the rest that run back to it (or to that rear bar) run on,
 * within their ranges.
 */
function shallowerYard(lay: Laying): boolean {
  if (lay.yardFront === null) return false;
  const low = rearYardLow(lay.input.library, lay.to.depth);
  if (low === null) return false;
  const back = lay.to.minY + lay.to.depth;
  const most = back - lay.yardFront - low;
  if (most <= MIN_STRETCH_M) return false;
  const front = lay.yardFront;
  const touches = (y: number, line: number): boolean => Math.abs(y - line) <= TOUCH_M;
  const movers: Laid[] = [];
  const movedFronts: number[] = [];
  for (const l of roots(lay, ['rear-bar'])) {
    if (!touches(l.at.y0 + l.at.d, front)) continue;
    movedFronts.push(l.at.y0);
    movers.push(l, ...descendantsOf(lay, l));
  }
  const runners: { l: Laid; room: number }[] = [];
  for (const l of lay.laid) {
    if (l.parent || l.part.axis !== 'y' || l.kind === 'rear-bar') continue;
    const end = l.at.y0 + l.at.d;
    if (!touches(end, front) && !movedFronts.some((f) => touches(end, f))) continue;
    const range = lengthRangeOf(l, lay.ranges);
    const room = range ? range[1] - l.at.d : most;
    if (room >= MIN_STRETCH_M) runners.push({ l, room });
  }
  if (!movers.length && !runners.length) return false;
  const start = new Map([...movers, ...runners.map((r) => r.l)].map((l) => [l, l.at]));
  const apply = (delta: number): void => {
    for (const l of movers) l.at = { ...start.get(l)!, y0: start.get(l)!.y0 + delta };
    for (const { l, room } of runners)
      l.at = { ...start.get(l)!, d: start.get(l)!.d + Math.min(delta, room) };
  };
  const delta = leastHolding(lay, 0, most, apply);
  lay.yardFront = front + delta;
  return true;
}

/**
 * Every one of `parts` a story more per round (`limit` says how high each may go), all together
 * while a whole round is still short, the last round the largest first until the floor is held.
 */
function raiseTogether(lay: Laying, parts: Laid[], limit: (l: Laid) => number): boolean {
  let changed = false;
  const withGround = parts.filter((l) => grounded(lay, l));
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const field = fieldOf(lay);
    if (field.held >= lay.wanted) break;
    const rising = withGround.filter((l) => l.own + 1 <= limit(l));
    if (!rising.length) break;
    for (const l of rising) l.own++;
    const held = heldOf(lay);
    if (held <= field.held) {
      // no part adds floor: growth stops here
      for (const l of rising) l.own--;
      break;
    }
    changed = true;
    if (held < lay.wanted) continue;
    // the last round: back down, then up the largest first until the floor is held
    for (const l of rising) l.own--;
    const bySize = [...rising].sort(
      (a, b) => (field.ground.get(b) ?? 0) - (field.ground.get(a) ?? 0)
    );
    for (const l of bySize) {
      l.own++;
      if (heldOf(lay) >= lay.wanted) break;
    }
    break;
  }
  return changed;
}

const highOf = (lay: Laying, l: Laid): number =>
  shows(lay.ranges[l.kind]) ? storyLimits(lay.ranges[l.kind].stories)[1] : l.own;

/**
 * 4. Bars, wings, blocks and the rest a story more together, those on a base too (their own
 * stories over it), up to the band's p95; a base keeps its height.
 */
const moreStories = (lay: Laying): boolean =>
  raiseTogether(lay, storied(lay), (l) => highOf(lay, l));

/**
 * 5. A tower: the source's own up to the band's p95; else, when the band's library parts include
 * towers, a real one (a band record by the seed) laid as its building places it, with the base
 * under it if it has one, the fewest stories that hold the floor. Never in a band whose library
 * shows no tower.
 */
function tower(lay: Laying): boolean {
  const own = lay.laid.filter((l) => l.kind === 'tower');
  if (own.length) return raiseTogether(lay, own, (l) => highOf(lay, l));
  const { lot, homes, seed, library } = lay.input;
  const records = library.parts.filter(
    (p) => p.kind === 'tower' && p.band === lay.band && p.stories > 0
  );
  if (!records.length) return false;
  const record = records[Math.floor(rngFor('parts-tower', lot.id, homes, seed)() * records.length)];
  const building = library.buildings.find((b) => b.id === record.buildingId);
  if (!building) return false;
  const a = arrangementOf(building);
  const towers = a.parts.filter((p) => p.kind === 'tower');
  if (!towers.length) return false;
  const miss = (p: SourcePart): number =>
    Math.abs(p.box.x1 - p.box.x0 - record.widthM) + Math.abs(p.box.y1 - p.box.y0 - record.depthM);
  const real = [...towers].sort((p, q) => miss(p) - miss(q) || p.index - q.index)[0];
  const base = real.on !== null ? a.parts[real.on] : null;
  const bases = base
    ? layPart(
        lay,
        base,
        placePart(base, a.extents, lay.to),
        building.id,
        () => null,
        { added: true, rectangle: false },
        true
      )
    : [];
  const at = placePart(real, a.extents, lay.to);
  const under = bases.length ? bases : lay.laid.filter((l) => !l.parent && l.kind !== 'tower');
  const [laid] = layPart(lay, real, at, building.id, (piece) => parentAmong(under, piece), {
    added: true,
    rectangle: false
  });
  // the fewest stories within the range that hold the floor; its p95 when none does
  const [low, high] = storyLimits(lay.ranges.tower.stories);
  laid.own = high;
  if (heldOf(lay) >= lay.wanted) {
    let fewest = low;
    let most = high;
    while (fewest < most) {
      const middle = Math.floor((fewest + most) / 2);
      laid.own = middle;
      if (heldOf(lay) >= lay.wanted) most = middle;
      else fewest = middle + 1;
    }
    laid.own = most;
  }
  return true;
}

/** 6. The last resort: bars, wings, blocks, the rest and towers past their range, together. */
function pastRange(lay: Laying): boolean {
  const parts = [...storied(lay), ...lay.laid.filter((l) => l.kind === 'tower')].filter((l) =>
    grounded(lay, l)
  );
  if (!parts.length) return false;
  // whole rounds at once while far short: each adds at least the building's ground
  const field = fieldOf(lay);
  const groundAll = [...field.ground.values()].reduce((s, a) => s + a, 0);
  const rounds = groundAll > 0 ? Math.floor((lay.wanted - field.held) / groundAll) - 1 : 0;
  if (rounds > 0) for (const l of parts) l.own += rounds;
  raiseTogether(lay, parts, () => Infinity);
  for (const l of parts) if (l.own > highOf(lay, l)) lay.passed.add(l.kind);
  return true;
}

/** Over the floor wanted by no more than half the top level's plate (rule 11). */
function settled(lay: Laying): boolean {
  const field = fieldOf(lay);
  return field.held >= lay.wanted && field.held - lay.wanted <= field.topPlate / 2;
}

/**
 * 1. The longest bars and wings shortened from their free end, not under their range, each to
 * the shortest that still holds the floor; until settled (rule 11), or with `all` as far as each
 * goes.
 */
function shorten(lay: Laying, all = false): boolean {
  let changed = false;
  const parts = roots(lay, STRETCHED).sort((a, b) => lengthOf(b) - lengthOf(a));
  for (const l of parts) {
    if (!all && settled(lay)) break;
    if (heldOf(lay) <= lay.wanted) break;
    const range = lengthRangeOf(l, lay.ranges);
    const axis = l.part.axis;
    if (!range || !axis) continue;
    const length = lengthOf(l);
    if (length <= range[0] + MIN_STRETCH_M) continue;
    const high = growsHigh(lay, l.at, axis);
    // a free end only: one of a run of like bars end to end shortens at the run's end
    if (roomAhead(lay, l, axis, high) < TOUCH_M && touchesLike(lay, l, axis, high)) continue;
    if (leastHolding(lay, range[0], length, (value) => setLength(l, value, high)) < length)
      changed = true;
  }
  return changed;
}

const lowOf = (lay: Laying, l: Laid): number =>
  shows(lay.ranges[l.kind]) ? storyLimits(lay.ranges[l.kind].stories)[0] : 1;

/**
 * 2. Bars, wings, blocks and the rest (those on a base too) and towers a story less together, not
 * under the band's p5; the smallest first at the last. A base keeps its height.
 */
function lower(lay: Laying): boolean {
  let changed = false;
  for (let round = 0; round < MAX_ROUNDS && !settled(lay); round++) {
    const field = fieldOf(lay);
    const falling = [...storied(lay), ...lay.laid.filter((l) => l.kind === 'tower')].filter(
      (l) => l.own - 1 >= Math.max(1, lowOf(lay, l))
    );
    if (!falling.length) break;
    for (const l of falling) l.own--;
    if (heldOf(lay) >= lay.wanted) {
      changed = true;
      continue;
    }
    for (const l of falling) l.own++;
    const bySize = [...falling].sort(
      (a, b) => (field.ground.get(a) ?? 0) - (field.ground.get(b) ?? 0)
    );
    for (const l of bySize) {
      if (settled(lay)) break;
      l.own--;
      if (heldOf(lay) < lay.wanted) l.own++;
      else changed = true;
    }
    break;
  }
  return changed;
}

/** Drops each of `parts` in turn (with what stands on it) while the rest holds the floor. */
function dropWhileHeld(lay: Laying, parts: Laid[]): boolean {
  let changed = false;
  for (const l of parts) {
    if (settled(lay)) break;
    const before = lay.laid;
    const gone = new Set([l, ...descendantsOf(lay, l)]);
    lay.laid = lay.laid.filter((p) => !gone.has(p));
    if (heldOf(lay) < lay.wanted) lay.laid = before;
    else changed = true;
  }
  return changed;
}

/** 3. Repeated wings, the last first, one kept. */
const dropRepeats = (lay: Laying): boolean => {
  const wings = roots(lay, ['side-wing']).filter((l) => l.repeated || l.part.change === 'repeated');
  return dropWhileHeld(lay, wings.slice(1).reverse());
};

/** 4. Rear bars. */
const dropRearBar = (lay: Laying): boolean => dropWhileHeld(lay, roots(lay, ['rear-bar']));

/** 5. Wings, the smallest first; the last only when the rest still holds the floor. */
function dropWings(lay: Laying): boolean {
  const field = fieldOf(lay);
  const wings = roots(lay, ['side-wing']).sort(
    (a, b) => (field.ground.get(a) ?? 0) - (field.ground.get(b) ?? 0)
  );
  return dropWhileHeld(lay, wings);
}

/**
 * After growth: single stories off the parts growth raised, the largest first, while the floor
 * still holds, until none can come off.
 */
function storiesBack(lay: Laying, before: Map<Laid, number>): boolean {
  let changed = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const field = fieldOf(lay);
    if (field.held <= lay.wanted) break;
    const raised = lay.laid
      .filter((l) => l.own > (before.get(l) ?? l.own))
      .sort((a, b) => (field.ground.get(b) ?? 0) - (field.ground.get(a) ?? 0));
    let fell = false;
    for (const l of raised) {
      l.own--;
      if (heldOf(lay) >= lay.wanted) fell = changed = true;
      else l.own++;
    }
    if (!fell) break;
  }
  return changed;
}

const GROW_STEPS: Record<(typeof GROWTH)[number], (lay: Laying) => boolean> = {
  stretch,
  repeat,
  yard: shallowerYard,
  stories: moreStories,
  tower,
  past: pastRange
};
const SHRINK_STEPS: Record<(typeof SHRINK)[number], (lay: Laying) => boolean> = {
  shorten,
  lower,
  'drop-repeats': dropRepeats,
  'drop-rear-bar': dropRearBar,
  'drop-wings': dropWings
};

/**
 * The plan for a lot from one source: its parts laid as its arrangement puts them (turned over
 * when `mirror`), a bar from another building on each street side it lacks, then the growth
 * steps in order while the floor wanted has no place, or the shrink steps while there is too
 * much room.
 */
/** The parts as laid on the lot from one source, before growth or cutting back. */
export const layOut = (input: StrategyInput, source: RealBuilding, mirror: boolean): Laid[] =>
  laidFrom(input, source, mirror).lay.laid;

function laidFrom(
  input: StrategyInput,
  source: RealBuilding,
  mirror: boolean
): { lay: Laying; a: Arrangement } {
  const { lot, library } = input;
  const wanted = floorWanted(input);
  const band = bandOf(wanted);
  const lay: Laying = {
    input,
    lot,
    lotRegion: region(lot.rings),
    to: extentsOf(lot),
    band,
    ranges: partRangesFor(library, band),
    wanted,
    laid: [],
    courts: [],
    yardFront: null,
    passed: new Set(),
    steps: [],
    arrangements: new Map()
  };
  const own = arrangementOf(source);
  const a = mirror ? mirrored(own) : own;
  layArrangement(lay, a);
  // the rear yard keeps its depth (rule 6)
  const behind = yardBehind(source);
  if (behind > 0) lay.yardFront = Math.max(lay.to.minY, lay.to.minY + lay.to.depth - behind);
  const lacking = facingsOf(lot).filter((f) => !a.facings.includes(f));
  for (const facing of lacking) laySideStreet(lay, facing, source);
  dropGroundless(lay);
  return { lay, a };
}

export function planFrom(input: StrategyInput, source: RealBuilding, mirror: boolean): PartsPlan {
  const { lay, a } = laidFrom(input, source, mirror);
  const { wanted, band } = lay;

  if (heldOf(lay) < wanted) {
    // each part's stories before growth raised it; a part growth laid, as it was laid
    const before = new Map<Laid, number>();
    for (const step of GROWTH) {
      if (heldOf(lay) >= wanted) break;
      dropGroundless(lay);
      for (const l of lay.laid) if (!before.has(l)) before.set(l, l.own);
      if (GROW_STEPS[step](lay)) lay.steps.push(step);
      dropGroundless(lay);
      for (const l of lay.laid) if (!before.has(l)) before.set(l, l.own);
    }
    if (shorten(lay, true)) lay.steps.push('shorten-back');
    if (storiesBack(lay, before)) lay.steps.push('stories-back');
  } else if (!settled(lay)) {
    for (const step of SHRINK) {
      if (settled(lay)) break;
      if (SHRINK_STEPS[step](lay)) lay.steps.push(step);
    }
  }
  // a part cut back off its ground holds nothing: dropped with what stands on it
  dropGroundless(lay);
  const field = fieldOf(lay);
  return {
    source: source.id,
    mirror,
    recipe: a.words,
    band,
    floorWantedM2: wanted,
    floorHeldM2: field.held,
    topPlateM2: field.topPlate,
    steps: lay.steps,
    laid: lay.laid,
    passed: [...lay.passed].sort(),
    rectangles: lay.laid.filter((l) => l.rectangle).length,
    short: field.held < wanted
  };
}

/**
 * The plan for a lot: one of the 5 library buildings nearest the lot and homes, by the seed,
 * turned over as the refit turns its source (`mirrorFor`). Null with an empty library.
 */
export function planParts(input: StrategyInput): PartsPlan | null {
  const near = nearestLibrary(input.library, input.lot, input.homes, PICK_FROM);
  if (!near.length) return null;
  const pick = rngFor('parts-pick', input.lot.id, input.homes, input.seed)();
  const source = near[Math.floor(pick * near.length)];
  return planFrom(input, source, mirrorFor(source, input));
}

/** The floor laid parts hold on a lot, and the plate of their highest top. */
export function floorOf(laid: Laid[], lot: Lot): { held: number; topPlate: number } {
  const { held, topPlate } = fieldOf({ lot, lotRegion: region(lot.rings), laid } as Laying);
  return { held, topPlate };
}

/** A plan's height field as solids, one from the ground per column, tidied. */
export function solidsOf(plan: PartsPlan, lot: Lot): Solid[] {
  const lay = { lot, lotRegion: region(lot.rings), laid: plan.laid } as Laying;
  const { columns } = fieldOf(lay);
  return columns.length ? cleanSolids(columnsToSolids({ columns }), lot.rings) : [];
}

/**
 * Growth from parts (`planParts`): the source's parts with their own outlines where its
 * arrangement puts them, grown or cut back to the floor the homes take. Its sources are the
 * source and every building a part came from.
 */
export const partsGrowth: Strategy = {
  id: 'parts',
  version: 1,
  name: 'Growth from parts',
  run(input) {
    const plan = planParts(input);
    if (!plan) return null;
    const solids = solidsOf(plan, input.lot);
    if (!solids.length) return null;
    const sources = [plan.source, ...plan.laid.map((l) => l.from).filter((id) => id !== '')];
    return { solids, sources: [...new Set(sources)].sort() };
  }
};
