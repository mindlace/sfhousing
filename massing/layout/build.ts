import type { Ring } from '../geom/frame';
import { ROOF_ALLOWANCE_M } from '../geom/grid';
import { STORY_M, type Solid } from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  intersect,
  isSimpleRing,
  polygons,
  region,
  union
} from '../geom/rings';
import { sidePoints } from '../sides/coords';
import type { LabelledLot, Side, SideLabel, SideRole } from '../sides/types';
import { band, innerRect, remainder, setBack } from './operators';
import { sideOfRef } from './sides-ref';
import type {
  BandPart,
  BasePart,
  Layout,
  LayoutPart,
  OutlinePolygon,
  PlatePart,
  SideRef,
  SideShare
} from './types';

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
/** The open ground the layout names, against what the build left of it (m2). */
export interface OpenCheck {
  /** The strip of the rear yard's depth in from the back side; null when the layout names none. */
  rearYard: { wantedM2: number; freeM2: number } | null;
  /** True when the layout names a rear yard and the lot has no rear side: nothing is checked. */
  rearYardSkipped: boolean;
  /** Each enclosed court: its box on the lot, what of it is still open, and whether it was cut. */
  courts: { wantedM2: number; freeM2: number; cut: boolean }[];
  /** Enclosed courts left uncut because the cut would remove over half the built floor. */
  skippedCuts: number;
}
export interface Built {
  prisms: Prism[];
  /** Indices (as `Prism.partIndex`) of parts that found no ground, with those standing on them. */
  dropped: number[];
  floorM2: number;
  open: OpenCheck;
  /** Outlines (copies of a band, bases, plates) whose ground was under 1 m2: not built. */
  emptyOutlines: number;
}

/** A part's ground under this is no ground. */
const MIN_GROUND_M2 = 1;
/** Pieces under this are clipper's crumbs. */
const CRUMB_M2 = 0.01;
/** A gap of at most this between a band's end and its side's end stays in metres. */
export const KEPT_END_GAP_M = 3;
/** A cut of courts that would take more than this share of the built floor is not made. */
export const COURT_CUT_LIMIT = 0.5;

/** The roles in ring order from the front (outer rings run counter-clockwise). */
const ROLE_CYCLE: readonly SideRole[] = ['front', 'right', 'back', 'left'];
const LABEL_LINE: readonly SideLabel[] = ['street', 'side', 'rear'];
const MIRRORED: Record<SideRole, SideRole> = {
  front: 'front',
  back: 'back',
  left: 'right',
  right: 'left'
};

/**
 * The roles by nearness to `role` in ring order: itself, then the next one (the one before it
 * under a mirror, so a tie breaks as its mirror image), the other neighbour, the opposite.
 */
function rolesNear(role: SideRole, mirror: boolean): SideRole[] {
  const at = ROLE_CYCLE.indexOf(role);
  return (mirror ? [0, 3, 1, 2] : [0, 1, 3, 2]).map((step) => ROLE_CYCLE[(at + step) % 4]);
}
/** The labels by nearness to `label` along street, side, rear (itself first; a tie, the later). */
function labelsNear(label: SideLabel): SideLabel[] {
  const at = LABEL_LINE.indexOf(label);
  return [...LABEL_LINE].sort(
    (a, b) =>
      Math.abs(LABEL_LINE.indexOf(a) - at) - Math.abs(LABEL_LINE.indexOf(b) - at) ||
      LABEL_LINE.indexOf(b) - LABEL_LINE.indexOf(a)
  );
}

/**
 * The side a reference names on a lot (`role` swapped left for right under a mirror): the side
 * with the same label, role and `nth`, or the last one when there are fewer. With none of that
 * label and role, in this order: the same label on the nearest role (itself, then the next in
 * ring order, the one before, the opposite; the first two the other way round under a mirror);
 * the same role on the nearest label (street, side, rear by distance along that line, the later
 * on a tie); the nearest role on the nearest label; at last the longest side. So a through lot's
 * `rear` reference takes its `back` street side and a lot with no `left` takes its `front` or
 * `back`.
 */
export function resolveSide(lot: LabelledLot, ref: SideRef, mirror: boolean): Side {
  const role = mirror ? MIRRORED[ref.role] : ref.role;
  const pick = (label: SideLabel, wanted: SideRole): Side | null => {
    return sideOfRef(lot.sides, { label, role: wanted, nth: ref.nth }) ?? null;
  };
  const roles = rolesNear(role, mirror);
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

/**
 * `fromStory` counts from 1, the ground story (0 is read as 1): the part spans `stories` from it
 * and its top stands the roof allowance above its last floor, which `storiesOf` takes off again.
 */
const prism = (rings: Ring[], fromStory: number, stories: number, partIndex: number): Prism => {
  const bottomM = Math.max(0, fromStory - 1) * STORY_M;
  return { rings, bottomM, topM: bottomM + stories * STORY_M + ROOF_ALLOWANCE_M, partIndex };
};

/** Counts the build keeps as it goes. */
interface Tally {
  emptyOutlines: number;
}

interface Span {
  fromM: number;
  toM: number;
}

/** The along range of a band on a side of `lengthM`: shares stretch, a small end gap stays. */
function alongOf(part: BandPart, lengthM: number, mirror: boolean): Span {
  const [fromShare, toShare, fromEndM, toEndM] = mirror
    ? [1 - part.toShare, 1 - part.fromShare, part.toEndM, part.fromEndM]
    : [part.fromShare, part.toShare, part.fromEndM, part.toEndM];
  return {
    fromM: fromEndM > 0 && fromEndM <= KEPT_END_GAP_M ? fromEndM : fromShare * lengthM,
    toM: toEndM > 0 && toEndM <= KEPT_END_GAP_M ? lengthM - toEndM : toShare * lengthM
  };
}

/**
 * The spans of a band's copies. The first copy is the band's own span, the rest follow it along
 * the side (under a mirror, before it). A run too long for the side is scaled down to fit, never
 * up; one that overruns an end is shifted back onto the side.
 */
function spansOf(part: BandPart, lengthM: number, mirror: boolean): Span[] {
  const own = alongOf(part, lengthM, mirror);
  if (!(own.toM > own.fromM)) return [];
  if (!part.repeat || part.repeat.count < 2) return [own];
  const { count, gapM } = part.repeat;
  const fullM = count * (own.toM - own.fromM) + (count - 1) * gapM;
  const scale = Math.min(1, lengthM / fullM);
  const copyM = (own.toM - own.fromM) * scale;
  const stepM = copyM + gapM * scale;
  const runM = fullM * scale;
  const wanted = mirror ? own.toM - runM : own.fromM;
  const start = Math.max(0, Math.min(wanted, lengthM - runM));
  return Array.from({ length: count }, (_, k) => ({
    fromM: start + k * stepM,
    toM: start + k * stepM + copyM
  }));
}

/**
 * An outline's polygons on a side, along mapped by `alongM` from each point's share (mirror
 * applied) and in kept in metres: each polygon its outer less its holes, all of them as one
 * region. Null with no polygon, or when a mapped ring is not simple.
 */
function outlineRings(
  side: Side,
  outline: OutlinePolygon[],
  mirror: boolean,
  alongM: (share: number) => number
): Ring[] | null {
  const blocks: Ring[][] = [];
  const mapped = (ring: SideShare[]): Ring =>
    sidePoints(
      side,
      ring.map((p) => ({ alongM: alongM(mirror ? 1 - p.alongShare : p.alongShare), inM: p.inM }))
    );
  for (const [outer, ...holes] of outline) {
    if (!outer || outer.length < 3) continue;
    const ring = mapped(outer);
    const cuts = holes.filter((h) => h.length >= 3).map(mapped);
    if (!isSimpleRing(ring) || cuts.some((h) => !isSimpleRing(h))) return null;
    const solid = region([ring]);
    blocks.push(cuts.length ? difference(solid, union(...cuts.map((h) => region([h])))) : solid);
  }
  return blocks.length ? union(...blocks) : null;
}

/** The ground of a band's outline on a side for one copy, or null when it cannot be placed. */
function outlineGround(side: Side, part: BandPart, span: Span, mirror: boolean): Ring[] | null {
  if (!part.outline?.length) return null;
  const [fromShare, toShare] = mirror
    ? [1 - part.toShare, 1 - part.fromShare]
    : [part.fromShare, part.toShare];
  if (!(toShare - fromShare > 1e-9)) return null;
  return outlineRings(
    side,
    part.outline,
    mirror,
    (share) => span.fromM + ((share - fromShare) / (toShare - fromShare)) * (span.toM - span.fromM)
  );
}

/**
 * The ground of a band on a side: one region per copy, none under the least ground. A band's
 * outline (every polygon, holes kept) stands in for its box unless a mapped ring is not simple;
 * an outline whose ground is under the least is a copy not built (counted), never the box.
 */
function bandGround(
  lot: LabelledLot,
  side: Side,
  part: BandPart,
  mirror: boolean,
  under: Ring[] | null,
  tally: Tally
): Ring[][] {
  const grounds: Ring[][] = [];
  for (const span of spansOf(part, side.lengthM, mirror)) {
    const outline = outlineGround(side, part, span, mirror);
    let rings = outline ?? band(lot, side, { ...span, inM: part.inM, depthM: part.depthM });
    if (outline) rings = intersect(rings, lot.lot.rings);
    if (under) rings = intersect(rings, under);
    if (area(rings) >= MIN_GROUND_M2) grounds.push(rings);
    else if (outline) tally.emptyOutlines++;
  }
  return grounds;
}

/**
 * A plate's outline on a side: its along extent is its width (a tower keeps its size) about its
 * centre, in as metres. Null without an outline, or when a mapped ring is not simple.
 */
function plateOutline(side: Side, part: PlatePart, share: number, mirror: boolean): Ring[] | null {
  if (!part.outline?.length) return null;
  const alongs = part.outline.flat(2).map((p) => (mirror ? 1 - p.alongShare : p.alongShare));
  const [least, most] = [Math.min(...alongs), Math.max(...alongs)];
  if (!(most - least > 1e-9)) return null;
  return outlineRings(
    side,
    part.outline,
    mirror,
    (along) => share * side.lengthM + ((along - (least + most) / 2) / (most - least)) * part.widthM
  );
}

/**
 * The ground of a tower or stepped top: its outline when it has one, else its size at the
 * nearest fit to its centre, else its rectangle at its centre clipped to the ground it stands on
 * (none when under the least ground).
 */
function plateGround(
  lot: LabelledLot,
  side: Side,
  part: PlatePart,
  mirror: boolean,
  under: Ring[] | null,
  tally: Tally
): Ring[] {
  const share = mirror ? 1 - part.centre.alongShare : part.centre.alongShare;
  const centre = sidePoints(side, [{ alongM: share * side.lengthM, inM: part.centre.inM }])[0];
  const ground = under ?? lot.lot.rings;
  const outline = plateOutline(side, part, share, mirror);
  if (outline) {
    const clipped = intersect(outline, ground);
    if (area(clipped) >= MIN_GROUND_M2) return clipped;
    tally.emptyOutlines++;
    return [];
  }
  const fitted = innerRect(ground, side, { widthM: part.widthM, depthM: part.depthM }, centre);
  if (fitted) return [fitted];
  // the side's own frame: v inward, t along
  const v: Ring[number] = [-side.normal[0], -side.normal[1]];
  const t: Ring[number] = [v[1], -v[0]];
  const [a, b] = [part.widthM / 2, part.depthM / 2];
  const corner = (along: number, inward: number): Ring[number] => [
    centre[0] + along * t[0] + inward * v[0],
    centre[1] + along * t[1] + inward * v[1]
  ];
  const clipped = intersect([[corner(-a, -b), corner(a, -b), corner(a, b), corner(-a, b)]], ground);
  return area(clipped) >= MIN_GROUND_M2 ? clipped : [];
}

/**
 * The base: its outline on the side it was read on (along as a share of the side) when it has
 * one that maps to a simple ring, else the lot less the least distance from each label's sides.
 */
function baseGround(lot: LabelledLot, part: BasePart, mirror: boolean, tally: Tally): Ring[] {
  if (part.outline?.length) {
    const side = resolveSide(lot, part.side, mirror);
    const rings = outlineRings(side, part.outline, mirror, (share) => share * side.lengthM);
    if (rings) {
      const ground = intersect(rings, lot.lot.rings);
      if (area(ground) < MIN_GROUND_M2) tally.emptyOutlines++;
      return ground;
    }
  }
  const depths = new Map<number, number>();
  for (const side of lot.sides) depths.set(side.index, part.backFrom[side.label] ?? 0);
  return setBack(lot, depths);
}

const floorOf = (columns: readonly Prism[]): number =>
  columns.reduce((sum, p) => sum + (area(p.rings) * p.topM) / STORY_M, 0);

/** A court's box on the lot: its centre and size in the coordinates of the side it names. */
function courtBox(
  lot: LabelledLot,
  court: Layout['open']['courts'][number],
  mirror: boolean
): Ring[] {
  const side = resolveSide(lot, court.side, mirror);
  const share = mirror ? 1 - court.centre.alongShare : court.centre.alongShare;
  return band(lot, side, {
    fromM: share * side.lengthM - court.widthM / 2,
    toM: share * side.lengthM + court.widthM / 2,
    inM: court.centre.inM - court.depthM / 2,
    depthM: court.depthM
  });
}

/**
 * Each part to the side of the same label and role (`resolveSide`: the one with the same `nth`,
 * the last when there are fewer, a stated order when the label and role are absent; left and
 * right swapped and the along reversed under a mirror); lengths stretch, depths and set-backs
 * stay in metres; towers keep their size; a part with no ground is dropped with what stands on
 * it. A street side no part names is offered to `borrow`. Enclosed courts are cut out of the
 * building unless that would take over half its floor; the rear yard and those courts are then
 * checked against the ground left (`open`).
 */
export function buildLayout(layout: Layout, lot: LabelledLot, opts: BuildOptions): Built {
  const { mirror } = opts;
  const tally: Tally = { emptyOutlines: 0 };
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
      const rings = baseGround(lot, part, mirror, tally);
      grounds = area(rings) >= MIN_GROUND_M2 ? [rings] : [];
      fromStory = 0;
      stories = part.stories;
    } else if (!('fromShare' in part)) {
      const at = side ?? resolveSide(lot, part.side, mirror);
      named.add(at);
      const rect = plateGround(lot, at, part, side ? false : mirror, under, tally);
      grounds = rect.length ? [rect] : [];
      fromStory = part.fromStory;
      stories = part.stories;
    } else {
      const at = side ?? resolveSide(lot, part.side, mirror);
      named.add(at);
      grounds = bandGround(lot, at, part, side ? false : mirror, under, tally);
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
  // enclosed courts, cut while they leave at least half the floor
  const columns = volumeColumns(prisms);
  const totalM2 = floorOf(columns);
  const courts: OpenCheck['courts'] = [];
  const boxes: Ring[][] = [];
  const cutBoxes: Ring[][] = [];
  let removed = 0;
  let skippedCuts = 0;
  for (const court of layout.open.courts) {
    if (!court.enclosed) continue;
    const box = courtBox(lot, court, mirror);
    boxes.push(box);
    const here = floorOf(columns.map((c) => ({ ...c, rings: intersect(c.rings, box) })));
    const cut = removed + here <= COURT_CUT_LIMIT * totalM2;
    if (cut) {
      removed += here;
      cutBoxes.push(box);
    } else skippedCuts++;
    courts.push({ wantedM2: area(box), freeM2: 0, cut });
  }
  const cutRegion = cutBoxes.length ? union(...cutBoxes) : [];
  const standing = (
    cutRegion.length ? prisms.map((p) => ({ ...p, rings: difference(p.rings, cutRegion) })) : prisms
  ).filter((p) => area(p.rings) >= CRUMB_M2);
  standing.sort((a, b) => a.partIndex - b.partIndex);
  dropped.sort((a, b) => a - b);
  // the open ground the layout names, against what the build left
  const left = remainder(lot, standing.length ? [union(...standing.map((p) => p.rings))] : []);
  boxes.forEach((box, k) => {
    courts[k].freeM2 = area(intersect(box, left));
  });
  let rearYard: OpenCheck['rearYard'] = null;
  const yardM = layout.open.rearYardM ?? 0;
  const namesYard = yardM > 0;
  const hasRear = lot.sides.some((side) => side.label === 'rear');
  if (namesYard && hasRear) {
    const back = resolveSide(lot, { label: 'rear', role: 'back', nth: 0 }, false);
    const strip = band(lot, back, {
      fromM: 0,
      toM: back.lengthM,
      inM: 0,
      depthM: yardM
    });
    rearYard = { wantedM2: area(strip), freeM2: area(intersect(strip, left)) };
  }
  return {
    prisms: standing,
    dropped,
    floorM2: floorOf(volumeColumns(standing)),
    open: { rearYard, rearYardSkipped: namesYard && !hasRear, courts, skippedCuts },
    emptyOutlines: tally.emptyOutlines
  };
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

/** A polygon (outer ring, then holes) as rings with no hole: cut through the first hole. */
function solidRings(polygon: Ring[], depth = 0): Ring[] {
  const [outer, ...holes] = polygon;
  if (!holes.length || depth > 8) return [outer];
  const hole = boundsOf([holes[0]]);
  const whole = boundsOf([outer]);
  const middle = (hole.minX + hole.maxX) / 2;
  const sides: Ring[] = [
    [
      [whole.minX - 1, whole.minY - 1],
      [middle, whole.minY - 1],
      [middle, whole.maxY + 1],
      [whole.minX - 1, whole.maxY + 1]
    ],
    [
      [middle, whole.minY - 1],
      [whole.maxX + 1, whole.minY - 1],
      [whole.maxX + 1, whole.maxY + 1],
      [middle, whole.maxY + 1]
    ]
  ];
  return sides.flatMap((half) =>
    polygons(intersect(polygon, [half])).flatMap((piece) => solidRings(piece, depth + 1))
  );
}

/**
 * Solids with whole stories, one per polygon of each prism; a polygon with a hole is cut through
 * the hole into pieces that leave it open. They may overlap (`solidsToMassing` gives each point
 * to the tallest).
 */
export function prismsToSolids(prisms: readonly Prism[]): Solid[] {
  const solids: Solid[] = [];
  for (const p of prisms) {
    const stories = Math.max(1, Math.round((p.topM - p.bottomM - ROOF_ALLOWANCE_M) / STORY_M));
    for (const polygon of polygons(p.rings)) {
      for (const ring of solidRings(polygon)) {
        if (area([ring]) >= CRUMB_M2)
          solids.push({ ring, bottomM: p.bottomM, topM: p.topM, stories });
      }
    }
  }
  return solids;
}
