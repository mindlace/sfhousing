import type { Pt, Ring } from '../geom/frame';
import { rasterize, storiesOf } from '../geom/grid';
import { simplifyToDetail } from '../geom/massing';
import { area, boundsOf, difference, intersect, region, union } from '../geom/rings';
import { cutParts, isBuilt, PART_RULES } from '../parts/cut';
import { recipeOf } from '../parts/recipe';
import type { Change, PartKind } from '../parts/types';
import type { Lot, RealBuilding } from '../population/types';
import { extentsOf, warpRing, WARP_KEEP_M, type Extents } from './shared';

/**
 * A library building's parts as shapes: each part's own outline cut from its building, its place
 * on its lot, and the move and stretch that put it on another lot. The cut is the one its
 * measures were taken from (`DETAIL`, the 1 m raster, `cutParts`); the cells only say which
 * ground is whose, the outline is the building's own.
 */

export type Facing = 'front' | 'back' | 'left' | 'right';
export type Axis = 'x' | 'y';

/** A rectangle in a lot's frame. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Where a part goes on a lot: its box's low corner and size in the lot's frame. */
export interface Placement {
  x0: number;
  y0: number;
  w: number;
  d: number;
}

export interface SourcePart {
  /** Its place in the arrangement's parts. */
  index: number;
  kind: PartKind;
  fromStory: number;
  toStory: number;
  /** Its own stories: over the part it stands on, if any. */
  stories: number;
  change: Change;
  /** Its outline in its lot's frame; none for open ground. */
  shape: Ring[];
  /** Its shape's box; open ground's, its cells' box. */
  box: Rect;
  /** The street side it stands on (a street bar, deep block or base within 8 m of one). */
  facing: Facing | null;
  /** The axis it stretches along; null when it is kept (towers, courts, rear yards). */
  axis: Axis | null;
  /** The part it stands on, by index. */
  on: number | null;
}

export interface Arrangement {
  building: RealBuilding;
  mirrored: boolean;
  extents: Extents;
  /** The lot's street sides. */
  facings: Facing[];
  parts: SourcePart[];
  /** `recipeOf` its cut. */
  words: string;
}

/** A street side shorter than this (a jog in a front) is none, as `cornerSideOf`. */
const MIN_SIDE_M = 2;
/** Clipper's crumbs, not building. */
const CRUMB_M2 = 0.01;
/** As the shared warp: on a lot under twice the length kept, this share of the shorter. */
const KEEP_SHARE = 0.45;

/**
 * A lot's street sides by the way they face in its frame: consecutive street edges facing one
 * way (the edge's direction nearest +x is the front, −x the back, −y the left, +y the right, the
 * outer running counter-clockwise), each run at least 2 m long; the longest when none is.
 */
export function facingsOf(lot: Lot): Facing[] {
  const count = lot.outer.length;
  const lengths = new Map<Facing, number>();
  for (let i = 0; i < count; i++) {
    if (!lot.streetSides[i]) continue;
    const a = lot.outer[i];
    const b = lot.outer[(i + 1) % count];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const facing: Facing =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'front' : 'back') : dy < 0 ? 'left' : 'right';
    lengths.set(facing, (lengths.get(facing) ?? 0) + length);
  }
  const long = [...lengths].filter(([, length]) => length >= MIN_SIDE_M);
  const kept = long.length ? long : [...lengths].sort((a, b) => b[1] - a[1]).slice(0, 1);
  return kept.map(([facing]) => facing);
}

const rectRing = ({ x0, y0, x1, y1 }: Rect): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

const overlapOf = (a: Rect, b: Rect): Rect | null => {
  const o = {
    x0: Math.max(a.x0, b.x0),
    y0: Math.max(a.y0, b.y0),
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1)
  };
  return o.x1 > o.x0 && o.y1 > o.y0 ? o : null;
};

const longer = (box: Rect): Axis => (box.x1 - box.x0 >= box.y1 - box.y0 ? 'x' : 'y');

/** The axis a facing runs along. */
export const alongOf = (facing: Facing | null): Axis =>
  facing === 'left' || facing === 'right' ? 'y' : 'x';

const arrangements = new WeakMap<RealBuilding, Arrangement>();

/**
 * A building's parts with their outlines. Each built part's ground is its cells' box grown by a
 * cell each way (so the building's own sides between cells are inside it), less the overlap with
 * another part on any of the same stories where that part has more cells; its shape is that
 * ground over the building's columns as tall as its first story. So the parts on the ground
 * cover the footprint, its sides are the building's own and its seams straight lines of the
 * frame. Open ground keeps its cells' box. Cached by building; the building is never written to.
 */
export function arrangementOf(b: RealBuilding): Arrangement {
  const known = arrangements.get(b);
  if (known) return known;
  const massing = simplifyToDetail(b.massing);
  const grid = rasterize(massing, b.lot.outer, b.lot.streetSides);
  const cut = cutParts(grid, b.lot);
  const cell = grid.cellM;
  const centres = (cells: Uint32Array): Pt[] =>
    [...cells].map((k) => {
      const i = k % grid.nx;
      return [(i + 0.5) * cell, ((k - i) / grid.nx + 0.5) * cell];
    });
  const cellBoxes = cut.parts.map((p): Rect => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const k of p.cells) {
      const i = k % grid.nx;
      const j = (k - i) / grid.nx;
      x0 = Math.min(x0, i * cell);
      y0 = Math.min(y0, j * cell);
      x1 = Math.max(x1, (i + 1) * cell);
      y1 = Math.max(y1, (j + 1) * cell);
    }
    return { x0, y0, x1, y1 };
  });
  const grown = cellBoxes.map((r) => ({
    x0: r.x0 - cell,
    y0: r.y0 - cell,
    x1: r.x1 + cell,
    y1: r.y1 + cell
  }));
  const points = cut.parts.map((p) => centres(p.cells));
  const inside = (pts: Pt[], r: Rect): number =>
    pts.filter(([x, y]) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1).length;
  const built = cut.parts.map((p) => isBuilt(p) && p.cells.length > 0);
  const lost: Rect[][] = cut.parts.map(() => []);
  for (let p = 0; p < cut.parts.length; p++)
    for (let q = p + 1; q < cut.parts.length; q++) {
      if (!built[p] || !built[q]) continue;
      const a = cut.parts[p];
      const c = cut.parts[q];
      if (a.fromStory > c.toStory || c.fromStory > a.toStory) continue;
      const o = overlapOf(grown[p], grown[q]);
      if (!o) continue;
      // the overlap goes to the part with more cells in it, the first on a tie
      if (inside(points[q], o) > inside(points[p], o)) lost[p].push(o);
      else lost[q].push(o);
    }
  const tallFrom = new Map<number, Ring[]>();
  const columnsFrom = (story: number): Ring[] => {
    let rings = tallFrom.get(story);
    if (!rings) {
      const tall = massing.columns.filter((c) => storiesOf(c.topM) >= story);
      rings = tall.length ? union(...tall.map((c) => region(c.rings))) : [];
      tallFrom.set(story, rings);
    }
    return rings;
  };
  const extents = extentsOf(b.lot);
  const facings = facingsOf(b.lot);
  const parts: SourcePart[] = [];
  cut.parts.forEach((p, index) => {
    if (!p.cells.length) return;
    let shape: Ring[] = [];
    let box = cellBoxes[index];
    if (built[index]) {
      const own = lost[index].length
        ? difference(
            region([rectRing(grown[index])]),
            union(...lost[index].map((r) => [rectRing(r)]))
          )
        : region([rectRing(grown[index])]);
      shape = intersect(columnsFrom(p.fromStory), own);
      if (area(shape) < CRUMB_M2) return;
      const bounds = boundsOf(shape);
      box = { x0: bounds.minX, y0: bounds.minY, x1: bounds.maxX, y1: bounds.maxY };
    }
    parts.push({
      index: parts.length,
      kind: p.kind,
      fromStory: p.fromStory,
      toStory: p.toStory,
      stories: built[index] ? p.toStory - p.fromStory + 1 : 0,
      change: p.change,
      shape,
      box,
      facing: built[index] ? facingOf(p.kind, box, extents, facings) : null,
      axis: null,
      on: null
    });
  });
  // what each upper part stands on: the part whose top is the story under it and whose box
  // overlaps it most
  for (const p of parts) {
    if (!p.shape.length || p.fromStory <= 1) continue;
    let best = 0;
    for (const q of parts) {
      if (!q.shape.length || q.toStory !== p.fromStory - 1) continue;
      const o = overlapOf(p.box, q.box);
      const shared = o ? (o.x1 - o.x0) * (o.y1 - o.y0) : 0;
      if (shared > best) {
        best = shared;
        p.on = q.index;
      }
    }
    if (p.on !== null) p.stories = p.toStory - parts[p.on].toStory;
    else p.stories = p.toStory;
  }
  for (const p of parts) p.axis = axisOf(p, parts);
  const arrangement: Arrangement = {
    building: b,
    mirrored: false,
    extents,
    facings,
    parts,
    words: recipeOf(cut)
  };
  arrangements.set(b, arrangement);
  return arrangement;
}

/** A street bar, deep block or base faces the street side its box is nearest, within 8 m. */
function facingOf(kind: PartKind, box: Rect, lot: Extents, facings: Facing[]): Facing | null {
  if (kind !== 'street-bar' && kind !== 'deep-block' && kind !== 'base') return null;
  const gaps: Record<Facing, number> = {
    front: box.y0 - lot.minY,
    back: lot.minY + lot.depth - box.y1,
    left: box.x0 - lot.minX,
    right: lot.minX + lot.width - box.x1
  };
  let best: Facing | null = null;
  for (const facing of facings)
    if (gaps[facing] <= PART_RULES.barMaxSetbackM && (best === null || gaps[facing] < gaps[best]))
      best = facing;
  return best;
}

/**
 * The axis a part stretches along: a street bar, deep block or base along its street side, a
 * side wing back (y), a rear bar across (x), a stepped top or the rest as what it stands on, else
 * its longer side. Towers, courts and rear yards keep their size.
 */
function axisOf(p: SourcePart, parts: SourcePart[]): Axis | null {
  switch (p.kind) {
    case 'tower':
    case 'court':
    case 'rear-yard':
      return null;
    case 'street-bar':
    case 'deep-block':
    case 'base':
      return p.facing ? alongOf(p.facing) : longer(p.box);
    case 'side-wing':
      return 'y';
    case 'rear-bar':
      return 'x';
    default: {
      const under = p.on !== null ? parts[p.on] : null;
      return under ? axisOf(under, parts) : longer(p.box);
    }
  }
}

const mirrors = new WeakMap<Arrangement, Arrangement>();

/** The arrangement turned over across its lot's width, left for right; cached both ways. */
export function mirrored(a: Arrangement): Arrangement {
  const known = mirrors.get(a);
  if (known) return known;
  const sum = 2 * a.extents.minX + a.extents.width;
  const flipX = (ring: Ring): Ring => ring.map(([x, y]): Pt => [sum - x, y]).reverse();
  const flipFacing = (f: Facing | null): Facing | null =>
    f === 'left' ? 'right' : f === 'right' ? 'left' : f;
  const turned: Arrangement = {
    ...a,
    mirrored: !a.mirrored,
    facings: a.facings.map((f) => flipFacing(f)!),
    parts: a.parts.map((p) => ({
      ...p,
      shape: p.shape.map(flipX),
      box: { x0: sum - p.box.x1, y0: p.box.y0, x1: sum - p.box.x0, y1: p.box.y1 },
      facing: flipFacing(p.facing)
    }))
  };
  mirrors.set(a, turned);
  mirrors.set(turned, a);
  return turned;
}

/** One axis of the shared warp: the first and last `keepM` (45% of the shorter) kept true. */
const keptOf = (from: number, to: number): number =>
  Math.min(WARP_KEEP_M, from * KEEP_SHARE, to * KEEP_SHARE);

function warpAxis(value: number, from: number, to: number): number {
  const kept = keptOf(from, to);
  if (value <= kept) return value;
  if (value >= from - kept) return to - (from - value);
  return kept + ((value - kept) * (to - 2 * kept)) / (from - 2 * kept);
}

/**
 * Where a part goes on another lot. Across the front (x) every place moves by its share of the
 * lot's width, so a part over 70% of its street side is over 70% here; back from the front (y)
 * by the shared warp, so the front and the rear 20 m (45% of the shorter depth) stay true and
 * the middle stretches, as the refit's. A part stretches along its axis to its places there;
 * across it keeps its size: a part on a street side keeps its setback from that side's line,
 * any other is held to the end nearer the lot's side. A tower or a court keeps its size, its
 * middle where its middle goes.
 */
export function placePart(part: SourcePart, from: Extents, to: Extents): Placement {
  const X = (x: number): number => to.minX + ((x - from.minX) * to.width) / from.width;
  const Y = (y: number): number => to.minY + warpAxis(y - from.minY, from.depth, to.depth);
  const { box, facing } = part;
  const kept = part.kind === 'tower' || part.kind === 'court';
  // across its street side, the setback from that side's line: 'low' from the low side
  const setbackX = facing === 'left' ? 'low' : facing === 'right' ? 'high' : null;
  const setbackY = facing === 'front' ? 'low' : facing === 'back' ? 'high' : null;
  const place = (
    a0: number,
    a1: number,
    [s0, s1]: [number, number],
    [low, high]: [number, number],
    [fromLow, fromHigh]: [number, number],
    stretched: boolean,
    setback: 'low' | 'high' | null
  ): [number, number] => {
    const size = s1 - s0;
    if (stretched) return [a0, a1 - a0];
    if (kept) return [(a0 + a1) / 2 - size / 2, size];
    if (setback === 'low') return [low + (s0 - fromLow), size];
    if (setback === 'high') return [high - (fromHigh - s1) - size, size];
    return [a0 - low <= high - a1 ? a0 : a1 - size, size];
  };
  const [x0, w] = place(
    X(box.x0),
    X(box.x1),
    [box.x0, box.x1],
    [to.minX, to.minX + to.width],
    [from.minX, from.minX + from.width],
    part.axis === 'x',
    setbackX
  );
  const [y0, d] = place(
    Y(box.y0),
    Y(box.y1),
    [box.y0, box.y1],
    [to.minY, to.minY + to.depth],
    [from.minY, from.minY + from.depth],
    part.axis === 'y',
    setbackY
  );
  return { x0, y0, w, d };
}

/**
 * A part's outline at a placement: its own shape moved there, stretched or shrunk to the
 * placement's size by the shared warp (the first and last 20 m, or 45% of the shorter length,
 * true; the middle stretched), so a bay near an end keeps its size. Not clipped to any lot.
 * Open ground and a part with no outline give the placement's rectangle.
 */
export function shapeAt(part: SourcePart, at: Placement): Ring[] {
  const { box } = part;
  const w = box.x1 - box.x0;
  const d = box.y1 - box.y0;
  if (!part.shape.length || !(w > 0 && d > 0 && at.w > 0 && at.d > 0))
    return at.w > 0 && at.d > 0
      ? [rectRing({ x0: at.x0, y0: at.y0, x1: at.x0 + at.w, y1: at.y0 + at.d })]
      : [];
  const same = Math.abs(w - at.w) < 1e-9 && Math.abs(d - at.d) < 1e-9;
  return part.shape.map((ring) => {
    const local = ring.map(([x, y]): Pt => [x - box.x0, y - box.y0]);
    const moved = same ? local : warpRing(local, [w, d], [at.w, at.d], WARP_KEEP_M);
    return moved.map(([x, y]): Pt => [x + at.x0, y + at.y0]);
  });
}

/** A rectangle as a part's placement and shape. */
export const rectOf = (at: Placement): Ring =>
  rectRing({ x0: at.x0, y0: at.y0, x1: at.x0 + at.w, y1: at.y0 + at.d });
