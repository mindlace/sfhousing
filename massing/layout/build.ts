import type { Ring } from '../geom/frame';
import { ROOF_ALLOWANCE_M } from '../geom/grid';
import { STORY_M, type Solid } from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  fillRing,
  inflate,
  intersect,
  isSimpleRing,
  polygons,
  region,
  union
} from '../geom/rings';
import { sidePoints } from '../sides/coords';
import type { LabelledLot, Side, SideLabel, SideRole } from '../sides/types';
import { band, innerRect, remainder, setBackFrom } from './operators';
import { sideKey, sideOfRef } from './sides-ref';
import type {
  BandPart,
  BasePart,
  Layout,
  LayoutPart,
  OutlinePolygon,
  PartStep,
  PlatePart,
  RepeatCopy,
  SideRef,
  SideShare
} from './types';

/**
 * A layout (`layoutOf`: a real building read against its own lot's sides) built on another lot:
 * each part goes to the side of the lot that its reference names, and keeps its sizes in metres
 * where the lot differs. Lengths along a side stretch with the side; depths, set-backs and the
 * sizes of towers stay.
 */

/** A part borrowed for a side, with the id of the library building it was taken from. */
export type BorrowedPart = LayoutPart & { borrowedFrom?: string };
export interface BuildOptions {
  mirror: boolean;
  /** A part for a side the layout has no counterpart for, from a near library building. */
  borrow?: (side: Side) => BorrowedPart | null;
}
export interface Prism {
  rings: Ring[];
  bottomM: number;
  topM: number;
  /** Index in `Layout.parts`; a borrowed part's is past the end of them. */
  partIndex: number;
  /**
   * Set only on a prism made from a borrowed part: the library building `borrow` named. It goes
   * wherever a prism goes (`volumeColumns`, the court cut, the fit's tidying); a build with no
   * borrowing has none.
   */
  borrowedFrom?: string;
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
  /**
   * Band copies built as their clipped box because their outline kept under half the share of its
   * ground that the box kept (`OUTLINE_KEPT_SHARE`).
   */
  outlineFallbacks: number;
}

/** A part's ground under this is no ground. */
const MIN_GROUND_M2 = 1;
/** Pieces under this are clipper's crumbs. */
const CRUMB_M2 = 0.01;
/** How far a crumb of a stepped part reaches to find the step it belongs to (m). */
const CRUMB_REACH_M = 0.1;
/** A band copy whose outline keeps under this share of what its box keeps is built as the box. */
export const OUTLINE_KEPT_SHARE = 0.5;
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

/** A candidate side shorter than this is skipped when a longer one is there (m). */
export const SHORT_SIDE_M = 3;
/** A candidate side shorter than this share of the source side is skipped likewise. */
export const SHORT_SIDE_SHARE = 0.3;

/**
 * Too short for a part read on a side of `sourceLengthM`: under 0.3 of it, or under 3 m (under
 * the source side's own length when that is shorter, so the side a part was read on is never too
 * short for it on its own lot). With no source length, under 3 m.
 */
const tooShort = (side: Side, sourceLengthM: number | undefined): boolean =>
  side.lengthM <
  Math.max(
    SHORT_SIDE_SHARE * (sourceLengthM ?? 0),
    Math.min(SHORT_SIDE_M, sourceLengthM ?? Infinity)
  );

/**
 * The side a reference names on a lot (`role` swapped left for right under a mirror), from the
 * candidates in this order: the side with the same label, role and `nth` (the last one when there
 * are fewer), then the other sides of that label and role. With none of that label and role, a
 * `back` reference takes the lot's `rear`/`back` side when it has one (a rear bar read on a
 * through lot's back street or a back side wall). Then: the same label on the nearest role
 * (itself, then the next in ring order, the one before, the opposite; the first two the other
 * way round under a mirror); the same role on the nearest label (street, side, rear by distance
 * along that line, the later on a tie); the nearest role on the nearest label; at last the
 * longest side. In every step after the first the longest side of a label and role comes first.
 * The first candidate that is not too short (`tooShort`: under 3 m, or under 0.3 of the source
 * side's length `sourceLengthM`) is taken; when every one is, the longest. So a through lot's
 * `rear` reference takes its `back` street side, a lot with no `left` takes its `front` or `back`,
 * and a bar read on a 25 m front does not go onto a 1 m chamfer.
 */
export function resolveSide(
  lot: LabelledLot,
  ref: SideRef,
  mirror: boolean,
  sourceLengthM?: number
): Side {
  const role = mirror ? MIRRORED[ref.role] : ref.role;
  let best: Side | null = null;
  const seen = new Set<Side>();
  // true when the side is taken
  const offer = (side: Side): boolean => {
    if (seen.has(side)) return false;
    seen.add(side);
    if (!tooShort(side, sourceLengthM)) return true;
    if (!best || side.lengthM > best.lengthM) best = side;
    return false;
  };
  const longestFirst = (label: SideLabel, wanted: SideRole): Side[] =>
    lot.sides
      .filter((s) => s.label === label && s.role === wanted)
      .sort((a, b) => b.lengthM - a.lengthM);
  const exact = sideOfRef(lot.sides, { label: ref.label, role, nth: ref.nth });
  if (exact && offer(exact)) return exact;
  for (const side of longestFirst(ref.label, role)) if (offer(side)) return side;
  // a part read on a back side of another label (a lot with no rear side) goes to a rear back
  if (role === 'back' && !exact) {
    for (const side of longestFirst('rear', 'back')) if (offer(side)) return side;
  }
  const roles = rolesNear(role, mirror);
  const labels = labelsNear(ref.label);
  for (const wanted of roles)
    for (const side of longestFirst(ref.label, wanted)) if (offer(side)) return side;
  for (const label of labels)
    for (const side of longestFirst(label, role)) if (offer(side)) return side;
  for (const label of labels)
    for (const wanted of roles)
      for (const side of longestFirst(label, wanted)) if (offer(side)) return side;
  return best ?? lot.sides.reduce((most, s) => (s.lengthM > most.lengthM ? s : most));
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
  outlineFallbacks: number;
}

/** A part's ground for one copy, and its lower steps' grounds (inside it, none overlapping). */
interface Footing {
  rings: Ring[];
  steps: { rings: Ring[]; stories: number }[];
}

/**
 * The grounds of `steps` mapped like their part's outline, each clipped to the part's ground and
 * to none of the steps before it.
 */
function stepFootings(
  side: Side,
  steps: readonly PartStep[] | undefined,
  mirror: boolean,
  alongM: (share: number) => number,
  ground: Ring[]
): Footing['steps'] {
  const out: Footing['steps'] = [];
  let taken: Ring[] = [];
  for (const step of steps ?? []) {
    const mapped = outlineRings(side, step.outline, mirror, alongM);
    if (!mapped) continue;
    let rings = intersect(mapped, ground);
    if (taken.length) rings = difference(rings, taken);
    // a step's crumbs stay at the part's height
    rings = union(...polygons(rings).filter((p) => area(p) >= MIN_GROUND_M2));
    if (area(rings) < MIN_GROUND_M2) continue;
    out.push({ rings, stories: step.stories });
    taken = taken.length ? union(taken, rings) : rings;
  }
  return out;
}

interface Span {
  fromM: number;
  toM: number;
}

/** The along range of a band on a side of `lengthM`: shares stretch, a small end gap stays. */
function alongOf(part: RepeatCopy, lengthM: number, mirror: boolean): Span {
  const [fromShare, toShare, fromEndM, toEndM] = mirror
    ? [1 - part.toShare, 1 - part.fromShare, part.toEndM, part.fromEndM]
    : [part.fromShare, part.toShare, part.fromEndM, part.toEndM];
  return {
    fromM: fromEndM > 0 && fromEndM <= KEPT_END_GAP_M ? fromEndM : fromShare * lengthM,
    toM: toEndM > 0 && toEndM <= KEPT_END_GAP_M ? lengthM - toEndM : toShare * lengthM
  };
}

/**
 * The copies of a band and their spans. With the copies as read (`repeat.copies`), each at its own
 * shares stretched with the side (small end gaps kept in metres); on a side shorter than the
 * source's each copy keeps its own length about the middle of its shares on this side, is
 * shifted back onto the side, and as many whole copies as fit without overlapping are kept (the earliest ending first).
 * A repeat with no copies read (a layout made by hand) is its first copy laid forward count
 * times, `gapM` apart (under a mirror, before it), scaled down to fit and shifted onto the side.
 */
export function spansOf(
  part: BandPart,
  lengthM: number,
  mirror: boolean
): { span: Span; copy: RepeatCopy }[] {
  const copies = part.repeat?.copies;
  if (copies?.length && part.repeat) {
    const sideM = part.repeat.sideM ?? lengthM;
    if (!(lengthM < sideM - 1e-6)) {
      return copies
        .map((copy) => ({ span: alongOf(copy, lengthM, mirror), copy }))
        .filter((x) => x.span.toM > x.span.fromM);
    }
    const whole = copies
      .map((copy) => {
        const ownM = (copy.toShare - copy.fromShare) * sideM;
        const share = (copy.fromShare + copy.toShare) / 2;
        const middle = (mirror ? 1 - share : share) * lengthM;
        const fromM = Math.max(0, Math.min(middle - ownM / 2, lengthM - ownM));
        return { span: { fromM, toM: fromM + ownM }, copy };
      })
      .filter((x) => x.span.toM - x.span.fromM <= lengthM + 1e-9);
    // from the side's first point the earliest ending first; under a mirror from its last point,
    // so the copies kept are the mirror image
    const kept: typeof whole = [];
    if (mirror) {
      for (const x of whole.sort((a, b) => b.span.fromM - a.span.fromM)) {
        if (!kept.length || x.span.toM <= kept[kept.length - 1].span.fromM + 1e-9) kept.push(x);
      }
    } else {
      for (const x of whole.sort((a, b) => a.span.toM - b.span.toM)) {
        if (!kept.length || x.span.fromM >= kept[kept.length - 1].span.toM - 1e-9) kept.push(x);
      }
    }
    return kept.sort((a, b) => a.span.fromM - b.span.fromM);
  }
  const own = alongOf(part, lengthM, mirror);
  if (!(own.toM > own.fromM)) return [];
  if (!part.repeat || part.repeat.count < 2) return [{ span: own, copy: part }];
  const { count, gapM } = part.repeat;
  const fullM = count * (own.toM - own.fromM) + (count - 1) * gapM;
  const scale = Math.min(1, lengthM / fullM);
  const copyM = (own.toM - own.fromM) * scale;
  const stepM = copyM + gapM * scale;
  const runM = fullM * scale;
  const wanted = mirror ? own.toM - runM : own.fromM;
  const start = Math.max(0, Math.min(wanted, lengthM - runM));
  return Array.from({ length: count }, (_, k) => ({
    span: { fromM: start + k * stepM, toM: start + k * stepM + copyM },
    copy: part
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

/** A band copy's along mapping: its shares onto its span; null when its shares are empty. */
export function copyAlong(
  copy: RepeatCopy,
  span: Span,
  mirror: boolean
): ((share: number) => number) | null {
  const [fromShare, toShare] = mirror
    ? [1 - copy.toShare, 1 - copy.fromShare]
    : [copy.fromShare, copy.toShare];
  if (!(toShare - fromShare > 1e-9)) return null;
  return (share) =>
    span.fromM + ((share - fromShare) / (toShare - fromShare)) * (span.toM - span.fromM);
}

/**
 * The ground of a band on a side: one footing per copy, none under the least ground. A copy's
 * outline (every polygon, holes kept) stands in for its box unless a mapped ring is not simple,
 * or unless it keeps under OUTLINE_KEPT_SHARE of the share of its ground that the box keeps once
 * both are clipped to the lot and the ground under (counted: the box is built). An outline whose
 * ground is under the least is a copy not built (counted). Steps are mapped as the outline is.
 */
function bandGround(
  lot: LabelledLot,
  side: Side,
  part: BandPart,
  mirror: boolean,
  under: Ring[] | null,
  tally: Tally
): Footing[] {
  const footings: Footing[] = [];
  for (const { span, copy } of spansOf(part, side.lengthM, mirror)) {
    const along = copyAlong(copy, span, mirror);
    const mapped =
      along && copy.outline?.length ? outlineRings(side, copy.outline, mirror, along) : null;
    const box = (): Ring[] => {
      const rings = band(lot, side, { ...span, inM: copy.inM, depthM: copy.depthM });
      return under ? intersect(rings, under) : rings;
    };
    let rings: Ring[];
    let fromOutline = false;
    if (mapped) {
      let kept = intersect(mapped, lot.lot.rings);
      if (under) kept = intersect(kept, under);
      const boxRings = box();
      const outlineShare = area(kept) / Math.max(area(mapped), 1e-9);
      const boxShare = area(boxRings) / Math.max((span.toM - span.fromM) * copy.depthM, 1e-9);
      if (outlineShare < OUTLINE_KEPT_SHARE * boxShare) {
        tally.outlineFallbacks++;
        rings = boxRings;
      } else {
        rings = kept;
        fromOutline = true;
      }
    } else rings = box();
    if (area(rings) < MIN_GROUND_M2) {
      if (fromOutline) tally.emptyOutlines++;
      continue;
    }
    const steps = along ? stepFootings(side, copy.steps, mirror, along, rings) : [];
    footings.push({ rings, steps });
  }
  return footings;
}

/**
 * A plate's outline on a side: its along extent is its width (a tower keeps its size) about its
 * centre, in as metres. Null without an outline, or when a mapped ring is not simple.
 */
function plateAlong(
  side: Side,
  part: PlatePart,
  share: number,
  mirror: boolean
): ((along: number) => number) | null {
  if (!part.outline?.length) return null;
  const alongs = part.outline.flat(2).map((p) => (mirror ? 1 - p.alongShare : p.alongShare));
  const [least, most] = [Math.min(...alongs), Math.max(...alongs)];
  if (!(most - least > 1e-9)) return null;
  return (along) =>
    share * side.lengthM + ((along - (least + most) / 2) / (most - least)) * part.widthM;
}

/**
 * The ground of a tower or stepped top: its outline when it has one, else its size at the
 * nearest fit to its centre, else its rectangle at its centre clipped to the ground it stands on
 * (none when under the least ground). Its steps are mapped as its outline is.
 */
function plateGround(
  lot: LabelledLot,
  side: Side,
  part: PlatePart,
  mirror: boolean,
  under: Ring[] | null,
  tally: Tally
): Footing | null {
  const share = mirror ? 1 - part.centre.alongShare : part.centre.alongShare;
  const centre = sidePoints(side, [{ alongM: share * side.lengthM, inM: part.centre.inM }])[0];
  const ground = under ?? lot.lot.rings;
  const along = plateAlong(side, part, share, mirror);
  const outline = along && part.outline ? outlineRings(side, part.outline, mirror, along) : null;
  if (along && outline) {
    const clipped = intersect(outline, ground);
    if (area(clipped) >= MIN_GROUND_M2) {
      return { rings: clipped, steps: stepFootings(side, part.steps, mirror, along, clipped) };
    }
    tally.emptyOutlines++;
    return null;
  }
  const fitted = innerRect(ground, side, { widthM: part.widthM, depthM: part.depthM }, centre);
  if (fitted) return { rings: [fitted], steps: [] };
  // the side's own frame: v inward, t along
  const v: Ring[number] = [-side.normal[0], -side.normal[1]];
  const t: Ring[number] = [v[1], -v[0]];
  const [a, b] = [part.widthM / 2, part.depthM / 2];
  const corner = (along: number, inward: number): Ring[number] => [
    centre[0] + along * t[0] + inward * v[0],
    centre[1] + along * t[1] + inward * v[1]
  ];
  const clipped = intersect([[corner(-a, -b), corner(a, -b), corner(a, b), corner(-a, b)]], ground);
  return area(clipped) >= MIN_GROUND_M2 ? { rings: clipped, steps: [] } : null;
}

/**
 * A base's along stretches with its side up to this many times its source side's length, and its
 * ground on any lot is kept within this many times its own (`BasePart.groundM2`).
 */
export const BASE_GROWTH_MOST = 1.5;
/** At most this many rounds narrow a base whose ground is over BASE_GROWTH_MOST times its own. */
const BASE_NARROW_ROUNDS = 8;

/**
 * Where a base outline goes along a side at `metresPerShare`: its least and greatest share (mirror
 * applied), its middle share, and the metres along the side that middle goes to (`anchorM`).
 * `inPlace` (the base on the side it was read on, unmirrored) maps each share times the side's
 * length, as it was read. Otherwise the outline's extent is brought onto the side: shifted no more
 * than it must to lie wholly on it when it fits, else centred on it (the lot clips it).
 */
interface BasePlacement {
  least: number;
  most: number;
  middle: number;
  metresPerShare: number;
  anchorM: number;
}

function basePlacement(
  side: Side,
  outline: OutlinePolygon[],
  mirror: boolean,
  metresPerShare: number,
  inPlace: boolean
): BasePlacement {
  const lengthM = side.lengthM;
  const shares = outline.flat(2).map((p) => (mirror ? 1 - p.alongShare : p.alongShare));
  const [least, most] = [Math.min(...shares), Math.max(...shares)];
  const middle = (least + most) / 2;
  const half = ((most - least) * metresPerShare) / 2;
  const anchorM = inPlace
    ? middle * lengthM
    : half * 2 <= lengthM
      ? Math.min(Math.max(middle * lengthM, half), lengthM - half)
      : lengthM / 2;
  return { least, most, middle, metresPerShare, anchorM };
}

/** A base outline's along mapping in metres from its placement: share times length in place. */
function baseAlong(side: Side, placed: BasePlacement, inPlace: boolean): (share: number) => number {
  const lengthM = side.lengthM;
  if (inPlace && placed.metresPerShare === lengthM) return (share) => share * lengthM;
  return (share) => placed.anchorM + (share - placed.middle) * placed.metresPerShare;
}

/**
 * An outline whose mapped rings are not all simple, repaired: each outer ring as the outer
 * boundary of what it winds round (`fillRing`, non-zero), less its holes so repaired. Null with no
 * ground.
 */
function repairedOutlineRings(
  side: Side,
  outline: OutlinePolygon[],
  mirror: boolean,
  alongM: (share: number) => number
): Ring[] | null {
  const mapped = (ring: SideShare[]): Ring =>
    sidePoints(
      side,
      ring.map((p) => ({ alongM: alongM(mirror ? 1 - p.alongShare : p.alongShare), inM: p.inM }))
    );
  // the outer boundary of what the ring winds round: holes its crossings make are filled
  const filled = (ring: Ring): Ring[] => {
    const outers = polygons(fillRing(ring)).map((p) => p[0]);
    return outers.length ? union(outers) : [];
  };
  const blocks: Ring[][] = [];
  for (const [outer, ...holes] of outline) {
    if (!outer || outer.length < 3) continue;
    const solid = filled(mapped(outer));
    if (!solid.length) continue;
    const cuts = holes.filter((h) => h.length >= 3).flatMap((h) => filled(mapped(h)));
    blocks.push(cuts.length ? difference(solid, union(cuts)) : solid);
  }
  const rings = blocks.length ? union(...blocks) : [];
  return area(rings) >= MIN_GROUND_M2 ? rings : null;
}

/**
 * An outline's box on a side at the outline's own extent in metres (its shares at the placement's
 * metres per share, at most the side's length), about the placement's anchor, brought onto the
 * side as the outline is, from its least to its greatest in, clipped to the lot.
 */
function outlineBox(
  lot: LabelledLot,
  side: Side,
  outline: OutlinePolygon[],
  placed: BasePlacement
): Ring[] {
  const widthM = (placed.most - placed.least) * Math.min(placed.metresPerShare, side.lengthM);
  const middleM = Math.min(Math.max(placed.anchorM, widthM / 2), side.lengthM - widthM / 2);
  const ins = outline.flat(2).map((p) => p.inM);
  const inM = Math.min(...ins);
  return band(lot, side, {
    fromM: widthM <= side.lengthM ? middleM - widthM / 2 : 0,
    toM: widthM <= side.lengthM ? middleM + widthM / 2 : side.lengthM,
    inM,
    depthM: Math.max(...ins) - inM
  });
}

/**
 * The base. One with an outline is built from it on the side it was read on, along as a share of
 * that side, stretched at most BASE_GROWTH_MOST times its source side's length, and on any side
 * but the one it was read on unmirrored brought onto the side (`basePlacement`), clipped to the
 * lot; when a mapped ring is not simple, from the outline repaired
 * (`repairedOutlineRings`), and when that leaves nothing, from its box (`outlineBox`): never the
 * lot less set-backs. A base whose ground comes out over BASE_GROWTH_MOST times its own
 * (`groundM2`) is narrowed along, its stretch scaled by the share over, for at most
 * BASE_NARROW_ROUNDS rounds. One with no outline (the reader found it the lot less its set-backs)
 * is the lot less the least distance from each label's sides.
 */
function baseGround(
  lot: LabelledLot,
  part: BasePart,
  mirror: boolean,
  tally: Tally,
  sourceLengthM: number | undefined
): Footing {
  const outline = part.outline;
  if (!outline?.length) return { rings: setBackFrom(lot, part.backFrom), steps: [] };
  const side = resolveSide(lot, part.side, mirror, sourceLengthM);
  // the side it was read on, unmirrored: its own lot, where it maps as it was read
  const inPlace =
    !mirror && sourceLengthM !== undefined && Math.abs(side.lengthM - sourceLengthM) <= 1e-6;
  const footingAt = (metresPerShare: number): Footing => {
    const placed = basePlacement(side, outline, mirror, metresPerShare, inPlace);
    const along = baseAlong(side, placed, inPlace);
    const simple = outlineRings(side, outline, mirror, along);
    let ground: Ring[];
    if (simple) ground = intersect(simple, lot.lot.rings);
    else {
      const repaired = repairedOutlineRings(side, outline, mirror, along);
      ground = repaired ? intersect(repaired, lot.lot.rings) : [];
      if (area(ground) < MIN_GROUND_M2) ground = outlineBox(lot, side, outline, placed);
    }
    return { rings: ground, steps: stepFootings(side, part.steps, mirror, along, ground) };
  };
  let metresPerShare =
    sourceLengthM === undefined
      ? side.lengthM
      : Math.min(side.lengthM, BASE_GROWTH_MOST * sourceLengthM);
  let footing = footingAt(metresPerShare);
  const mostM2 = part.groundM2 === undefined ? Infinity : BASE_GROWTH_MOST * part.groundM2;
  for (let round = 0; round < BASE_NARROW_ROUNDS && area(footing.rings) > mostM2; round++) {
    metresPerShare *= mostM2 / area(footing.rings);
    footing = footingAt(metresPerShare);
  }
  if (area(footing.rings) < MIN_GROUND_M2) tally.emptyOutlines++;
  return footing;
}

const floorOf = (columns: readonly Prism[]): number =>
  columns.reduce((sum, p) => sum + (area(p.rings) * p.topM) / STORY_M, 0);

/** A court's box on the lot: its centre and size in the coordinates of the side it names. */
function courtBox(
  lot: LabelledLot,
  court: Layout['open']['courts'][number],
  mirror: boolean,
  sourceLengthM: number | undefined
): Ring[] {
  const side = resolveSide(lot, court.side, mirror, sourceLengthM);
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
  const tally: Tally = { emptyOutlines: 0, outlineFallbacks: 0 };
  const prisms: Prism[] = [];
  const dropped: number[] = [];
  const ground = new Map<number, Ring[] | null>();
  const named = new Set<Side>();
  const lengthOf = (ref: SideRef): number | undefined => layout.source?.sideLengthsM[sideKey(ref)];
  const groundOf = (index: number | null, active: Set<number>): Ring[] | null | undefined => {
    if (index === null) return undefined;
    if (ground.has(index)) return ground.get(index);
    if (active.has(index) || index < 0 || index >= layout.parts.length) return undefined;
    return makeGround(index, active);
  };
  const place = (part: LayoutPart, partIndex: number, side: Side | null, under: Ring[] | null) => {
    let footings: Footing[];
    let fromStory: number;
    let stories: number;
    if (part.kind === 'base') {
      const footing = baseGround(lot, part, mirror, tally, lengthOf(part.side));
      footings = area(footing.rings) >= MIN_GROUND_M2 ? [footing] : [];
      fromStory = 0;
      stories = part.stories;
    } else if (!('fromShare' in part)) {
      const at = side ?? resolveSide(lot, part.side, mirror, lengthOf(part.side));
      named.add(at);
      const footing = plateGround(lot, at, part, side ? false : mirror, under, tally);
      footings = footing ? [footing] : [];
      fromStory = part.fromStory;
      stories = part.stories;
    } else {
      const at = side ?? resolveSide(lot, part.side, mirror, lengthOf(part.side));
      named.add(at);
      footings = bandGround(lot, at, part, side ? false : mirror, under, tally);
      fromStory = part.fromStory;
      stories = part.stories;
    }
    // each step at its own height, the rest of the part at the part's; a crumb of the rest (where
    // a step's outline missed its ground by its simplification) goes to the step it touches most
    for (const { rings, steps } of footings) {
      let rest = steps.length ? difference(rings, union(...steps.map((x) => x.rings))) : rings;
      if (steps.length) {
        const crumbs: Ring[][] = [];
        const kept: Ring[][] = [];
        for (const p of polygons(rest)) (area(p) < MIN_GROUND_M2 ? crumbs : kept).push(p);
        for (const crumb of crumbs) {
          const near = inflate(crumb, CRUMB_REACH_M);
          let best: (typeof steps)[number] | null = null;
          let bestM2 = 0;
          for (const step of steps) {
            const shared = area(intersect(near, step.rings));
            if (shared > bestM2) [best, bestM2] = [step, shared];
          }
          if (best) best.rings = union(best.rings, crumb);
          else kept.push(crumb);
        }
        rest = kept.length ? union(...kept) : [];
      }
      if (area(rest) >= CRUMB_M2) prisms.push(prism(rest, fromStory, stories, partIndex));
      for (const step of steps) prisms.push(prism(step.rings, fromStory, step.stories, partIndex));
    }
    return footings.map((x) => x.rings);
  };
  const makeGround = (index: number, active: Set<number>): Ring[] | null => {
    active.add(index);
    const part = layout.parts[index];
    const on = part.kind === 'base' ? null : part.on;
    let under = groundOf(on, active);
    // a part stands on every piece of the part it names (its first piece, then pieces 1, 2 ...)
    if (on !== null && under !== undefined) {
      const grounds = under ? [under] : [];
      for (let next = on + 1; next < layout.parts.length; next++) {
        const later = layout.parts[next];
        if (!('piece' in later) || later.piece === 0) break;
        const more = groundOf(next, active);
        if (more) grounds.push(more);
      }
      under = grounds.length ? union(...grounds) : null;
    }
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
      const before = prisms.length;
      place(own, next, side, null);
      if (borrowed.borrowedFrom !== undefined)
        for (let k = before; k < prisms.length; k++)
          prisms[k] = { ...prisms[k], borrowedFrom: borrowed.borrowedFrom };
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
    const box = courtBox(lot, court, mirror, lengthOf(court.side));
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
    emptyOutlines: tally.emptyOutlines,
    outlineFallbacks: tally.outlineFallbacks
  };
}

/**
 * Prisms made disjoint in plan, in the order given: where two meet, the taller (by top, the
 * earlier on a tie) keeps the shared ground. One left with none is left out. Every column stands
 * from the ground (`bottomM` 0): a tower that took the ground of the base under it is the whole
 * height there, not a part floating at its first story.
 */
export function volumeColumns(prisms: readonly Prism[]): Prism[] {
  const order = prisms
    .map((p, index) => ({ p, index }))
    .sort((a, b) => b.p.topM - a.p.topM || a.index - b.index);
  const out: (Prism | null)[] = prisms.map(() => null);
  let held: Ring[] = [];
  for (const { p, index } of order) {
    const own = held.length ? difference(p.rings, held) : p.rings;
    if (area(own) >= CRUMB_M2) out[index] = { ...p, rings: own, bottomM: 0 };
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
