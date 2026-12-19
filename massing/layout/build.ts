import type { Ring } from '../geom/frame';
import { STORY_M, type Solid } from '../geom/massing';
import { area, difference, intersect, polygons, union } from '../geom/rings';
import { sidePoint } from '../sides/coords';
import type { LabelledLot, Side, SideLabel, SideRole } from '../sides/types';
import { band, innerRect, repeatAlong, setBack } from './operators';
import type { BandPart, BasePart, Layout, LayoutPart, PlatePart, SideRef } from './types';

/**
 * A layout (`layoutOf`: a real building read against its own lot's sides) built on another lot:
 * each part goes to the side of the lot that its reference names, and keeps its sizes in metres
 * where the lot differs. Lengths along a side stretch with the side; depths, set-backs and the
 * sizes of towers stay.
 */

export interface BuildOptions {
  mirror: boolean;
  /** A part for a side the layout has no counterpart for, from a near library building. */
  borrow?: (side: Side) => LayoutPart | null;
}
export interface Prism {
  rings: Ring[];
  bottomM: number;
  topM: number;
  /** Index in `Layout.parts`; a borrowed part's is past the end of them. */
  partIndex: number;
}
export interface Built {
  prisms: Prism[];
  /** Indices (as `Prism.partIndex`) of parts that found no ground, with those standing on them. */
  dropped: number[];
  floorM2: number;
}

/** A part's ground under this is no ground. */
const MIN_GROUND_M2 = 1;
/** Pieces under this are clipper's crumbs. */
const CRUMB_M2 = 0.01;
/** A gap of at most this between a band's end and its side's end stays in metres. */
export const KEPT_END_GAP_M = 3;

const ROLE_CYCLE: readonly SideRole[] = ['front', 'right', 'back', 'left'];
const LABEL_LINE: readonly SideLabel[] = ['street', 'side', 'rear'];
const MIRRORED: Record<SideRole, SideRole> = {
  front: 'front',
  back: 'back',
  left: 'right',
  right: 'left'
};

/** The roles by nearness to `role` round the lot (itself first; a tie goes to the next clockwise). */
function rolesNear(role: SideRole): SideRole[] {
  const at = ROLE_CYCLE.indexOf(role);
  return [0, 1, 3, 2].map((step) => ROLE_CYCLE[(at + step) % 4]);
}
/** The labels by nearness to `label` along street, side, rear (itself first; a tie goes to the later). */
function labelsNear(label: SideLabel): SideLabel[] {
  const at = LABEL_LINE.indexOf(label);
  return [...LABEL_LINE].sort(
    (a, b) =>
      Math.abs(LABEL_LINE.indexOf(a) - at) - Math.abs(LABEL_LINE.indexOf(b) - at) ||
      LABEL_LINE.indexOf(b) - LABEL_LINE.indexOf(a)
  );
}

const orders = new WeakMap<LabelledLot, Side[]>();
/** The lot's sides round the ring from the first of role front (as `nth` counts them). */
function fromFront(lot: LabelledLot): Side[] {
  let known = orders.get(lot);
  if (!known) {
    const count = lot.sides.length;
    const start = Math.max(
      0,
      lot.sides.findIndex((s) => s.role === 'front')
    );
    known = Array.from({ length: count }, (_, k) => lot.sides[(start + k) % count]);
    orders.set(lot, known);
  }
  return known;
}

/**
 * The side a reference names on a lot (`role` swapped left for right under a mirror): the side
 * with the same label, role and `nth`, or the last one when there are fewer. With none of that
 * label and role, in this order: the same label on the nearest role (itself, then the next
 * clockwise from the front, the one before, the opposite); the same role on the nearest label
 * (street, side, rear by distance along that line, the later on a tie); the nearest role on the
 * nearest label; at last the longest side. So a through lot's `rear` reference takes its `back`
 * street side and a lot with no `left` takes its `front` or `back`.
 */
export function resolveSide(lot: LabelledLot, ref: SideRef, mirror: boolean): Side {
  const ordered = fromFront(lot);
  const role = mirror ? MIRRORED[ref.role] : ref.role;
  const pick = (label: SideLabel, wanted: SideRole): Side | null => {
    const same = ordered.filter((s) => s.label === label && s.role === wanted);
    return same.length ? same[Math.min(ref.nth, same.length - 1)] : null;
  };
  const roles = rolesNear(role);
  const labels = labelsNear(ref.label);
  for (const wanted of roles) {
    const found = pick(ref.label, wanted);
    if (found) return found;
  }
  for (const label of labels) {
    const found = pick(label, role);
    if (found) return found;
  }
  for (const label of labels)
    for (const wanted of roles) {
      const found = pick(label, wanted);
      if (found) return found;
    }
  return lot.sides.reduce((best, s) => (s.lengthM > best.lengthM ? s : best));
}

/** `fromStory` counts from 1, the ground story (0 is read as 1): the part spans `stories` from it. */
const prism = (rings: Ring[], fromStory: number, stories: number, partIndex: number): Prism => {
  const bottomM = Math.max(0, fromStory - 1) * STORY_M;
  return { rings, bottomM, topM: bottomM + stories * STORY_M, partIndex };
};

/** The along range of a band on a side of `lengthM`: shares stretch, a small end gap stays. */
function alongOf(part: BandPart, lengthM: number, mirror: boolean): { fromM: number; toM: number } {
  const [fromShare, toShare, fromEndM, toEndM] = mirror
    ? [1 - part.toShare, 1 - part.fromShare, part.toEndM, part.fromEndM]
    : [part.fromShare, part.toShare, part.fromEndM, part.toEndM];
  return {
    fromM: fromEndM > 0 && fromEndM <= KEPT_END_GAP_M ? fromEndM : fromShare * lengthM,
    toM: toEndM > 0 && toEndM <= KEPT_END_GAP_M ? lengthM - toEndM : toShare * lengthM
  };
}

/** The ground of a band on a side: one region per copy, none under the least ground. */
function bandGround(
  lot: LabelledLot,
  side: Side,
  part: BandPart,
  mirror: boolean,
  under: Ring[] | null
): Ring[][] {
  const { fromM, toM } = alongOf(part, side.lengthM, mirror);
  if (!(toM > fromM)) return [];
  let spans = [{ fromM, toM }];
  if (part.repeat && part.repeat.count > 1) {
    const { count, gapM } = part.repeat;
    const lengthM = toM - fromM;
    const totalM = count * lengthM + (count - 1) * gapM;
    if (fromM + totalM <= side.lengthM + 1e-9) {
      spans = Array.from({ length: count }, (_, k) => ({
        fromM: fromM + k * (lengthM + gapM),
        toM: fromM + k * (lengthM + gapM) + lengthM
      }));
    } else {
      const squeeze = side.lengthM / totalM;
      spans = repeatAlong(side, count, lengthM * squeeze, gapM * squeeze);
    }
  }
  const grounds: Ring[][] = [];
  for (const span of spans) {
    let rings = band(lot, side, { ...span, inM: part.inM, depthM: part.depthM });
    if (under) rings = intersect(rings, under);
    if (area(rings) >= MIN_GROUND_M2) grounds.push(rings);
  }
  return grounds;
}

/**
 * A tower or stepped top keeps its size, but the sizes were measured on another lot's outline: one
 * that misses its ground by a measuring error is tried at these shares of its size, the first
 * that fits kept.
 */
export const PLATE_FIT_SCALES: readonly number[] = [1, 0.98, 0.95];

/** The ground of a tower or stepped top: its size at the nearest fit to its centre. */
function plateGround(
  lot: LabelledLot,
  side: Side,
  part: PlatePart,
  mirror: boolean,
  under: Ring[] | null
): Ring[] {
  const alongM = mirror ? side.lengthM - part.centre.alongM : part.centre.alongM;
  const centre = sidePoint(side, { alongM, inM: part.centre.inM });
  const region = under ?? lot.lot.rings;
  for (const scale of PLATE_FIT_SCALES) {
    const rect = innerRect(
      region,
      side,
      { widthM: part.widthM * scale, depthM: part.depthM * scale },
      centre
    );
    if (rect) return [rect];
  }
  return [];
}

/** The base: the lot less the least distance from each label's sides. */
function baseGround(lot: LabelledLot, part: BasePart): Ring[] {
  const depths = new Map<number, number>();
  for (const side of lot.sides) depths.set(side.index, part.backFrom[side.label] ?? 0);
  return setBack(lot, depths);
}

/**
 * Each part to the side of the same label and role (`resolveSide`: the one with the same `nth`,
 * the last when there are fewer, a stated order when the label and role are absent; left and
 * right swapped and the along reversed under a mirror); lengths stretch, depths and set-backs
 * stay in metres; towers keep their size; a part with no ground is dropped with what stands on
 * it. A street side no part names is offered to `borrow`.
 */
export function buildLayout(layout: Layout, lot: LabelledLot, opts: BuildOptions): Built {
  const { mirror } = opts;
  const prisms: Prism[] = [];
  const dropped: number[] = [];
  const ground = new Map<number, Ring[] | null>();
  const named = new Set<Side>();
  const groundOf = (index: number | null, active: Set<number>): Ring[] | null | undefined => {
    if (index === null) return undefined;
    if (ground.has(index)) return ground.get(index);
    if (active.has(index) || index < 0 || index >= layout.parts.length) return undefined;
    return makeGround(index, active);
  };
  const place = (part: LayoutPart, partIndex: number, side: Side | null, under: Ring[] | null) => {
    let grounds: Ring[][];
    let fromStory: number;
    let stories: number;
    if (part.kind === 'base') {
      const rings = baseGround(lot, part);
      grounds = area(rings) >= MIN_GROUND_M2 ? [rings] : [];
      fromStory = 0;
      stories = part.stories;
    } else if (!('fromShare' in part)) {
      const at = side ?? resolveSide(lot, part.side, mirror);
      named.add(at);
      const rect = plateGround(lot, at, part, side ? false : mirror, under);
      grounds = rect.length ? [rect] : [];
      fromStory = part.fromStory;
      stories = part.stories;
    } else {
      const at = side ?? resolveSide(lot, part.side, mirror);
      named.add(at);
      grounds = bandGround(lot, at, part, side ? false : mirror, under);
      fromStory = part.fromStory;
      stories = part.stories;
    }
    for (const rings of grounds) prisms.push(prism(rings, fromStory, stories, partIndex));
    return grounds;
  };
  const makeGround = (index: number, active: Set<number>): Ring[] | null => {
    active.add(index);
    const part = layout.parts[index];
    const on = part.kind === 'base' ? null : part.on;
    const under = groundOf(on, active);
    active.delete(index);
    let result: Ring[] | null = null;
    if (under !== null) {
      const grounds = place(part, index, null, under ?? null);
      result = grounds.length ? union(...grounds) : null;
    }
    if (result === null) dropped.push(index);
    ground.set(index, result);
    return result;
  };
  for (let index = 0; index < layout.parts.length; index++) {
    if (!ground.has(index)) makeGround(index, new Set());
  }
  if (opts.borrow) {
    let next = layout.parts.length;
    for (const side of lot.sides) {
      if (side.label !== 'street' || named.has(side)) continue;
      const borrowed = opts.borrow(side);
      if (!borrowed || borrowed.kind === 'base') continue;
      const own = { ...borrowed, on: null };
      place(own, next, side, null);
      next++;
    }
  }
  const standing = prisms.filter((p) => area(p.rings) >= CRUMB_M2);
  standing.sort((a, b) => a.partIndex - b.partIndex);
  dropped.sort((a, b) => a - b);
  const floorM2 = volumeColumns(standing).reduce(
    (sum, p) => sum + (area(p.rings) * p.topM) / STORY_M,
    0
  );
  return { prisms: standing, dropped, floorM2 };
}

/**
 * Prisms made disjoint in plan, in the order given: where two meet, the taller (by top, the
 * earlier on a tie) keeps the shared ground. One left with none is left out.
 */
export function volumeColumns(prisms: readonly Prism[]): Prism[] {
  const order = prisms
    .map((p, index) => ({ p, index }))
    .sort((a, b) => b.p.topM - a.p.topM || a.index - b.index);
  const out: (Prism | null)[] = prisms.map(() => null);
  let held: Ring[] = [];
  for (const { p, index } of order) {
    const own = held.length ? difference(p.rings, held) : p.rings;
    if (area(own) >= CRUMB_M2) out[index] = { ...p, rings: own };
    held = held.length ? union(held, p.rings) : p.rings;
  }
  return out.filter((p): p is Prism => p !== null);
}

/**
 * One solid per polygon of each prism (its outer ring: a hole is not kept, and the solids may
 * overlap, which `solidsToMassing` settles tallest first), with whole stories.
 */
export function prismsToSolids(prisms: readonly Prism[]): Solid[] {
  const solids: Solid[] = [];
  for (const p of prisms) {
    const stories = Math.max(1, Math.round((p.topM - p.bottomM) / STORY_M));
    for (const [outer] of polygons(p.rings)) {
      if (area([outer]) >= CRUMB_M2)
        solids.push({ ring: outer, bottomM: p.bottomM, topM: p.topM, stories });
    }
  }
  return solids;
}
