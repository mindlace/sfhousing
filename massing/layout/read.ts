import type { Pt } from '../geom/frame';
import {
  faceProfiles,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections,
  type FaceDirection
} from '../geom/faces';
import { floorAreaM2 } from '../geom/massing';
import { ringArea } from '../geom/rings';
import type { RealBuilding } from '../population/types';
import { nearestSide, sideCoords, type SidePoint } from '../sides/coords';
import { labelSides } from '../sides/label';
import type { LabelledLot, Side, SideLabel, SideRole } from '../sides/types';
import { arrangementOf, type SourcePart } from '../strategies/part-shapes';
import type {
  BandKind,
  BandPart,
  BasePart,
  FaceFlair,
  Layout,
  LayoutPart,
  OpenGround,
  PlatePart,
  SideRef
} from './types';

/**
 * A real building read as a layout: its parts placed in the coordinates of its own lot's labelled
 * sides, so the `layout` strategy can rebuild it on another lot. The cut is `arrangementOf`'s; this
 * reads each part against a side, and its face flair against the side each frame direction is.
 */

const lots = new WeakMap<RealBuilding, LabelledLot>();
const layouts = new WeakMap<RealBuilding, Layout>();

const SIDE_LABELS: readonly SideLabel[] = ['street', 'side', 'rear'];
/** Face direction to the role of the side it reads. */
const ROLE_OF_DIRECTION: Record<FaceDirection, SideRole> = {
  front: 'front',
  rear: 'back',
  left: 'left',
  right: 'right'
};

/** The building's own lot's sides, as layoutOf read them. */
export function sidesOfSource(b: RealBuilding): LabelledLot {
  let known = lots.get(b);
  if (!known) {
    known = labelSides(b.lot);
    lots.set(b, known);
  }
  return known;
}

const refOf = (side: Side): SideRef => ({ label: side.label, role: side.role });
const longest = (sides: readonly Side[]): Side =>
  sides.reduce((best, s) => (s.lengthM > best.lengthM ? s : best));

/** The area centroid of a part's shape; the middle of its box for open ground. */
function centroidOf(part: SourcePart): Pt {
  let weight = 0;
  let x = 0;
  let y = 0;
  for (const ring of part.shape) {
    const a = ringArea(ring);
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const cross = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * cross;
      cy += (p[1] + q[1]) * cross;
    }
    if (Math.abs(a) < 1e-9) continue;
    weight += a;
    x += cx / 6;
    y += cy / 6;
  }
  if (Math.abs(weight) < 1e-9) {
    return [(part.box.x0 + part.box.x1) / 2, (part.box.y0 + part.box.y1) / 2];
  }
  return [x / weight, y / weight];
}

/**
 * The side a part runs along: its facing's role when set; a rear bar the back; a side wing, deep
 * block, plate or 'other' part the side nearest its ground's centroid (nearestSide). When several
 * sides share the role, the longest. A role the lot has no side of (a through lot has no back
 * side) falls to the nearest side.
 */
export function sideOfPart(lot: LabelledLot, part: SourcePart): Side {
  const role = part.facing ?? (part.kind === 'rear-bar' ? 'back' : null);
  if (role) {
    const same = lot.sides.filter((s) => s.role === role);
    if (same.length) return longest(same);
  }
  return nearestSide(lot.sides, centroidOf(part));
}

interface Reading {
  side: Side;
  /** The coordinates of the points the side's domain holds. */
  at: SidePoint[];
}

/**
 * The points in `side`'s coordinates. Coordinates outside a side's domain are not to be trusted,
 * so the side the rule chose is kept when it holds every point; otherwise the side (this one or
 * the next nearest the centroid) holding the most points is taken, and only those points count.
 */
function readOn(lot: LabelledLot, chosen: Side, points: readonly Pt[], from: Pt): Reading {
  const order = [chosen];
  const rest = lot.sides.filter((s) => s !== chosen);
  while (rest.length) {
    const next = nearestSide(rest, from);
    order.push(next);
    rest.splice(rest.indexOf(next), 1);
  }
  let best: Reading | null = null;
  for (const side of order) {
    const at = points
      .map((p) => sideCoords(side, p))
      .filter((c) => c.inDomain)
      .map(({ alongM, inM }) => ({ alongM, inM }));
    if (at.length === points.length) return { side, at };
    if (!best || at.length > best.at.length) best = { side, at };
  }
  if (best && best.at.length) return best;
  return {
    side: chosen,
    at: points.map((p) => {
      const { alongM, inM } = sideCoords(chosen, p);
      return { alongM, inM };
    })
  };
}

interface Extent {
  fromM: number;
  toM: number;
  leastIn: number;
  greatestIn: number;
}
const extentOf = (at: readonly SidePoint[]): Extent => ({
  fromM: Math.min(...at.map((c) => c.alongM)),
  toM: Math.max(...at.map((c) => c.alongM)),
  leastIn: Math.min(...at.map((c) => c.inM)),
  greatestIn: Math.max(...at.map((c) => c.inM))
});

const pointsOf = (part: SourcePart): Pt[] => {
  if (part.shape.length) return part.shape.flat();
  const { x0, y0, x1, y1 } = part.box;
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** The least distance from a point to a polyline. */
function distanceToPath(p: Pt, path: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i];
    const dx = path[i + 1][0] - ax;
    const dy = path[i + 1][1] - ay;
    const len2 = dx * dx + dy * dy;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
  }
  return best;
}

const BAND_KINDS: readonly string[] = ['street-bar', 'rear-bar', 'side-wing', 'deep-block'];

function readBand(
  lot: LabelledLot,
  part: SourcePart,
  kind: BandKind
): { band: BandPart; fromM: number; toM: number } {
  const { side, at } = readOn(lot, sideOfPart(lot, part), pointsOf(part), centroidOf(part));
  const e = extentOf(at);
  const inM = Math.max(0, e.leastIn);
  const band: BandPart = {
    kind,
    side: refOf(side),
    fromShare: e.fromM / side.lengthM,
    toShare: e.toM / side.lengthM,
    fromEndM: e.fromM,
    toEndM: side.lengthM - e.toM,
    inM,
    depthM: e.greatestIn - inM,
    fromStory: part.fromStory,
    stories: part.stories,
    on: null,
    repeat: null
  };
  return { band, fromM: e.fromM, toM: e.toM };
}

function readBase(lot: LabelledLot, part: SourcePart): BasePart {
  const backFrom: Partial<Record<SideLabel, number>> = {};
  for (const label of SIDE_LABELS) {
    const sides = lot.sides.filter((s) => s.label === label);
    if (!sides.length) continue;
    backFrom[label] = Math.min(
      ...pointsOf(part).flatMap((p) => sides.map((s) => distanceToPath(p, s.path)))
    );
  }
  return { kind: 'base', backFrom, stories: part.stories };
}

function readPlate(lot: LabelledLot, part: SourcePart, kind: PlatePart['kind']): PlatePart {
  const { side, at } = readOn(lot, sideOfPart(lot, part), pointsOf(part), centroidOf(part));
  const e = extentOf(at);
  return {
    kind,
    widthM: e.toM - e.fromM,
    depthM: e.greatestIn - e.leastIn,
    side: refOf(side),
    centre: { alongM: (e.fromM + e.toM) / 2, inM: (e.leastIn + e.greatestIn) / 2 },
    on: null,
    fromStory: part.fromStory,
    stories: part.stories
  };
}

/** The depth of the rear yard: from the back side to the nearest built ground in from it. */
function rearYardOf(lot: LabelledLot, cut: readonly SourcePart[]): number | null {
  const yard = cut.find((p) => p.kind === 'rear-yard');
  if (!yard) return null;
  const built = cut.filter((p) => p.shape.length).flatMap((p) => p.shape.flat());
  if (!built.length) return null;
  const backs = lot.sides.filter((s) => s.role === 'back');
  const chosen = backs.length ? longest(backs) : sideOfPart(lot, yard);
  const { side } = readOn(lot, chosen, pointsOf(yard), centroidOf(yard));
  const near = Math.min(
    ...built
      .map((p) => sideCoords(side, p))
      .filter((c) => c.inDomain)
      .map((c) => c.inM)
  );
  return Number.isFinite(near) ? Math.max(0, near) : null;
}

function flairOf(b: RealBuilding, lot: LabelledLot): FaceFlair[] {
  const out: FaceFlair[] = [];
  for (const profile of faceProfiles(footprintOf(b.massing), streetDirections(b.lot))) {
    const features = profile.features
      .filter((f) => isFlair(f) || isEdgeJog(f))
      .sort((p, q) => p.atM - q.atM);
    if (!features.length) continue;
    const sides = lot.sides.filter((s) => s.role === ROLE_OF_DIRECTION[profile.direction]);
    if (!sides.length) continue;
    const gaps: number[] = [];
    for (const kind of ['projection', 'recess'] as const) {
      const middles = features.filter((f) => isFlair(f) && f.kind === kind).map((f) => f.atM);
      for (let i = 1; i < middles.length; i++) gaps.push(middles[i] - middles[i - 1]);
    }
    out.push({
      side: refOf(longest(sides)),
      features: features.map((f) => ({
        kind: f.kind,
        widthM: f.widthM,
        depthM: f.depthM,
        atShare: profile.spanM > 0 ? f.atM / profile.spanM : 0
      })),
      pitchM: gaps.length ? median(gaps) : null
    });
  }
  return out;
}

/** Cached per building object (WeakMap). */
export function layoutOf(b: RealBuilding): Layout {
  const known = layouts.get(b);
  if (known) return known;
  const lot = sidesOfSource(b);
  const cut = arrangementOf(b).parts;
  const courts: OpenGround['courts'] = [];
  // a repeated band kind on one side is the first with a count, the rest not listed
  const read = new Map<number, BandPart | BasePart | PlatePart>();
  const alongOf = new Map<number, { fromM: number; toM: number }>();
  const dropped = new Set<number>();
  for (const part of cut) {
    if (part.kind === 'court') {
      const { side, at } = readOn(lot, sideOfPart(lot, part), pointsOf(part), centroidOf(part));
      const e = extentOf(at);
      courts.push({
        side: refOf(side),
        centre: { alongM: (e.fromM + e.toM) / 2, inM: (e.leastIn + e.greatestIn) / 2 },
        widthM: e.toM - e.fromM,
        depthM: e.greatestIn - e.leastIn
      });
    } else if (part.kind === 'rear-yard') {
      continue;
    } else if (part.kind === 'base') {
      read.set(part.index, readBase(lot, part));
    } else if (part.kind === 'tower' || part.kind === 'stepped-top') {
      read.set(part.index, readPlate(lot, part, part.kind));
    } else {
      const kind: BandKind = BAND_KINDS.includes(part.kind)
        ? (part.kind as BandKind)
        : 'deep-block';
      const { band, fromM, toM } = readBand(lot, part, kind);
      read.set(part.index, band);
      alongOf.set(part.index, { fromM, toM });
    }
  }
  const groups = new Map<string, SourcePart[]>();
  for (const part of cut) {
    const band = read.get(part.index);
    if (!band || !('repeat' in band) || part.change !== 'repeated') continue;
    const key = `${band.kind}|${band.side.label}|${band.side.role}`;
    groups.set(key, [...(groups.get(key) ?? []), part]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // the gap between one copy's end and the next's start, along the side
    const spans = group.map((p) => alongOf.get(p.index)!).sort((p, q) => p.fromM - q.fromM);
    const gaps = spans.slice(1).map((s, i) => Math.max(0, s.fromM - spans[i].toM));
    (read.get(group[0].index) as BandPart).repeat = { count: group.length, gapM: median(gaps) };
    for (const p of group.slice(1)) dropped.add(p.index);
  }
  const parts: LayoutPart[] = [];
  const indexOf = new Map<number, number>();
  for (const part of cut) {
    const item = read.get(part.index);
    if (!item || dropped.has(part.index)) continue;
    indexOf.set(part.index, parts.length);
    parts.push(item);
  }
  for (const part of cut) {
    const item = read.get(part.index);
    if (!item || !indexOf.has(part.index) || !('on' in item)) continue;
    item.on = part.on === null ? null : (indexOf.get(part.on) ?? null);
  }
  const layout: Layout = {
    sourceId: b.id,
    parts,
    open: { rearYardM: rearYardOf(lot, cut), courts },
    flair: flairOf(b, lot),
    roofParts: roofParts(b.massing)
      .filter(isSmallRoofPart)
      .map((r) => ({ areaM2: r.areaM2, riseStories: r.riseStories })),
    floorM2: floorAreaM2(b.massing),
    peakStories: Math.max(0, ...cut.map((p) => p.toStory))
  };
  layouts.set(b, layout);
  return layout;
}
