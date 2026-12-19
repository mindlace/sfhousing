import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M } from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  inflate,
  intersect,
  pointInPolygon,
  polygons,
  region,
  union
} from '../geom/rings';
import { LIKE_BUILDINGS } from '../judge/fitted';
import type { Library } from '../judge/library';
import type { PartKind } from '../parts/types';
import type { BandIndex, RealBuilding } from '../population/types';
import { sidePoints } from '../sides/coords';
import type { LabelledLot, Side } from '../sides/types';
import { partRangesFor, storyLimits, type KindRange } from '../strategies/parts-growth';
import { extentsOf } from '../strategies/shared';
import {
  buildLayout,
  copyAlong,
  resolveSide,
  spansOf,
  volumeColumns,
  type BuildOptions,
  type Built
} from './build';
import { band as bandOn } from './operators';
import { distanceToPath, sideKey } from './sides-ref';
import type {
  BandPart,
  Layout,
  LayoutPart,
  OutlinePolygon,
  PartStep,
  RepeatCopy,
  SideRef,
  SideShare
} from './types';

/**
 * Fitting a layout to the homes wanted on a lot: its parts lowered to the peak, then grown or cut
 * in a fixed order, ground before height, until its floor (whole stories over the built ground,
 * as the builder's result and the judge count it) is within FIT_CLOSE of the floor wanted. The
 * layout is built as it is read: sides chosen by `resolveSide` with the source side's length, a
 * part deeper than the lot clipped by the builder.
 */

export type FitStep = 'stories' | 'lengths' | 'repeats' | 'rear-yard' | 'add-part';
/** Growing runs this order; cutting back runs it reversed (builder's call, written in the doc). */
export const FIT_ORDER: readonly FitStep[] = [
  'lengths',
  'rear-yard',
  'repeats',
  'stories',
  'add-part'
];
/** Within this share of the floor wanted, fitting stops. */
export const FIT_CLOSE = 0.05;
/** Bisection rounds for a length or depth taken only as far as the floor needs. */
export const FIT_ROUNDS = 12;

/** What fitting may do: the library's numbers, passed in so tests can hand-build them. */
export interface FitLimits {
  ranges: Record<PartKind, KindRange>;
  /** No part rises past it (refit's peakOf for the source and the floor wanted). */
  peakStories: number;
  /**
   * Growing never takes the rear yard below this (`rearYardLowFor`): the rear-yard step deepens
   * the front parts only until the yard is this deep, and the lengths step stretches no part into
   * the strip this deep along the rear side. Null on a lot with no rear side or when the library
   * has nothing to go by.
   */
  rearYardLowM: number | null;
  /**
   * How far in from the rear line an added rear bar stands (`rearBarInMFor`); null with none (the
   * middle of the kind's depth range is taken).
   */
  rearBarInM: number | null;
  /** 'a|b', kinds sorted, for every two kinds one library building of the band shows together. */
  seenTogether: ReadonlySet<string>;
}

export interface Fitted {
  layout: Layout;
  built: Built;
  /** Each step that changed something, in the order taken. */
  steps: FitStep[];
  floorM2: number;
  wantedM2: number;
  /** True when every step was tried and the floor is still outside FIT_CLOSE. */
  spent: boolean;
  /** Parts lowered to the peak before the first step. */
  clampedParts: number;
  /** Polygons of the built columns dropped as slivers (an opening by SLIVER_OPENING_M erases). */
  slivers: number;
  /** Builds the fit made, the first included. */
  builds: number;
  /** True when the fit stopped at its build budget (FIT_BUILDS); it is then spent. */
  outOfBuilds: boolean;
}

/** Builds one fit may make, the first included; then it returns the closest result so far. */
export const FIT_BUILDS = 16;

export interface FitOptions extends BuildOptions {
  /** The build budget, FIT_BUILDS unless given (tests). */
  builds?: number;
}

/** Kinds that are stretched along their side. */
const STRETCHED: readonly PartKind[] = ['street-bar', 'rear-bar', 'side-wing'];
/** A built column's polygon that an opening by this erases (under 1.5 m wide) is a sliver (m). */
export const SLIVER_OPENING_M = 0.75;
/** Kinds added, in this order; cutting takes off only what this fit added. */
const ADDED: readonly PartKind[] = ['rear-bar', 'side-wing', 'tower'];
/** Parts within this of the furthest reach back are the ones the rear-yard step deepens (m). */
const REACH_TIE_M = 0.5;
/** Halving toward a change too far stops when its two ends are this near (of the whole). */
const FAR_AMOUNT = 1 / 32;
/** Ground in the rear yard strip under this is none (m2). */
const STRIP_SLACK_M2 = 0.01;
/** A floor change under this is no change (m2). */
const NO_CHANGE_M2 = 1e-6;

const pairKey = (a: string, b: string): string => [a, b].sort().join('|');
const seenByLibrary = new WeakMap<Library, Map<BandIndex, ReadonlySet<string>>>();

/** Kinds the library shows side by side in one building, in this band. Used by Task 37 too. */
export function kindsSeenTogether(library: Library, band: BandIndex): ReadonlySet<string> {
  let byBand = seenByLibrary.get(library);
  if (!byBand) seenByLibrary.set(library, (byBand = new Map()));
  let seen = byBand.get(band);
  if (!seen) {
    const kinds = new Map<string, Set<PartKind>>();
    for (const p of library.parts) {
      if (p.band !== band) continue;
      let own = kinds.get(p.buildingId);
      if (!own) kinds.set(p.buildingId, (own = new Set()));
      own.add(p.kind);
    }
    const pairs = new Set<string>();
    for (const own of kinds.values()) {
      const list = [...own];
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) pairs.add(pairKey(list[i], list[j]));
    }
    seen = new Set([...pairs].sort());
    byBand.set(band, seen);
  }
  return seen;
}

/** The open depth behind a building in its lot's bounding box (m); 0 when it fills the lot. */
const yardBehind = (b: RealBuilding): number => {
  const lot = extentsOf(b.lot);
  const rings = b.massing.columns.flatMap((c) => c.rings);
  return rings.length ? Math.max(0, lot.minY + lot.depth - boundsOf(rings).maxY) : 0;
};

interface YardRow {
  id: string;
  logDepth: number;
  yardM: number;
}
/** Each band's library buildings with their lot depth (log) and yard, sorted by depth then id. */
const yardsByLibrary = new WeakMap<Library, Map<BandIndex, YardRow[]>>();
const yardsOf = (library: Library, band: BandIndex): YardRow[] => {
  let byBand = yardsByLibrary.get(library);
  if (!byBand) {
    byBand = new Map();
    for (const b of library.buildings) {
      let rows = byBand.get(b.band);
      if (!rows) byBand.set(b.band, (rows = []));
      rows.push({ id: b.id, logDepth: Math.log(extentsOf(b.lot).depth), yardM: yardBehind(b) });
    }
    for (const rows of byBand.values())
      rows.sort((a, b) => a.logDepth - b.logDepth || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    yardsByLibrary.set(library, byBand);
  }
  return byBand.get(band) ?? [];
};
/** Share of the like buildings' yards (zeros counted) the yard low is taken at. */
const YARD_LOW_SHARE = 0.25;

/**
 * The shallowest a fit grows the rear yard to on a lot this deep: the 25th percentile of the
 * yard behind the band's LIKE_BUILDINGS library buildings on lots nearest in depth (by log, ties
 * by id), a building that leaves no yard counted as 0. Null when the band has none.
 */
export function rearYardLowFor(
  library: Library,
  band: BandIndex,
  lotDepthM: number
): number | null {
  const rows = yardsOf(library, band);
  if (!rows.length || !(lotDepthM > 0)) return null;
  const key = Math.log(lotDepthM);
  // the nearest by depth are a window of the sorted rows around the lot's own depth
  let [from, to] = [0, rows.length];
  while (from < to) {
    const mid = (from + to) >> 1;
    if (rows[mid].logDepth < key) from = mid + 1;
    else to = mid;
  }
  let [left, right] = [from - 1, from];
  const near: number[] = [];
  while (near.length < LIKE_BUILDINGS && (left >= 0 || right < rows.length)) {
    const takeLeft =
      right >= rows.length ||
      (left >= 0 && key - rows[left].logDepth <= rows[right].logDepth - key);
    near.push(takeLeft ? rows[left--].yardM : rows[right++].yardM);
  }
  near.sort((a, b) => a - b);
  return near[Math.floor(near.length * YARD_LOW_SHARE)];
}

const rearBarsByLibrary = new WeakMap<Library, Map<BandIndex, number | null>>();

/**
 * How far in from the rear line an added rear bar stands: the median yard behind the band's
 * library buildings with a rear bar (their rear bar is what stands nearest the rear line), from
 * the part records and the massing, with no layout read. Null with none.
 */
export function rearBarInMFor(library: Library, band: BandIndex): number | null {
  let byBand = rearBarsByLibrary.get(library);
  if (!byBand) rearBarsByLibrary.set(library, (byBand = new Map()));
  if (byBand.has(band)) return byBand.get(band)!;
  const withRearBars = new Set(
    library.parts.filter((p) => p.band === band && p.kind === 'rear-bar').map((p) => p.buildingId)
  );
  const ins = library.buildings
    .filter((b) => withRearBars.has(b.id))
    .map(yardBehind)
    .sort((a, b) => a - b);
  const mid = ins.length >> 1;
  const median = ins.length ? (ins.length % 2 ? ins[mid] : (ins[mid - 1] + ins[mid]) / 2) : null;
  byBand.set(band, median);
  return median;
}

/**
 * The library's limits for a fit. Each figure is read from the library only when a step asks for
 * it, and cached per library and band, so a lot whose fit never asks for one pays nothing.
 */
export function fitLimitsFor(
  library: Library,
  band: BandIndex,
  lot: LabelledLot,
  peakStories: number
): FitLimits {
  const once = <T>(read: () => T): (() => T) => {
    let known: { value: T } | null = null;
    return () => (known ??= { value: read() }).value;
  };
  const ranges = once(() => partRangesFor(library, band));
  const yardLow = once(() =>
    lot.sides.some((s) => s.label === 'rear')
      ? rearYardLowFor(library, band, extentsOf(lot.lot).depth)
      : null
  );
  const rearBar = once(() => rearBarInMFor(library, band));
  const seen = once(() => kindsSeenTogether(library, band));
  return {
    get ranges() {
      return ranges();
    },
    peakStories,
    get rearYardLowM() {
      return yardLow();
    },
    get rearBarInM() {
      return rearBar();
    },
    get seenTogether() {
      return seen();
    }
  };
}

/** Floor in whole stories over the built ground (columns: the taller part keeps shared ground). */
const floorOfColumns = (columns: readonly { rings: Ring[]; topM: number }[]): number =>
  columns.reduce((sum, c) => sum + area(c.rings) * storiesOf(c.topM), 0);

const isBand = (part: LayoutPart): part is BandPart => 'fromShare' in part;
const middle = ([low, high]: [number, number]): number => (low + high) / 2;

/** An outline (or a step's) with each point moved by `point`. */
const mapOutline = (
  outline: OutlinePolygon[],
  point: (p: { alongShare: number; inM: number }) => { alongShare: number; inM: number }
): OutlinePolygon[] => outline.map((polygon) => polygon.map((ring) => ring.map(point)));
const mapSteps = (
  steps: PartStep[] | undefined,
  point: (p: { alongShare: number; inM: number }) => { alongShare: number; inM: number }
): PartStep[] | undefined =>
  steps?.map((step) => ({ stories: step.stories, outline: mapOutline(step.outline, point) }));

/** A copy with its along shares moved by `along`, end gaps and the rest as they are. */
function shiftCopy(copy: RepeatCopy, along: (share: number) => number): RepeatCopy {
  const point = (p: { alongShare: number; inM: number }) => ({
    alongShare: along(p.alongShare),
    inM: p.inM
  });
  const [a, b] = [along(copy.fromShare), along(copy.toShare)];
  const out: RepeatCopy = {
    fromShare: Math.min(a, b),
    toShare: Math.max(a, b),
    fromEndM: copy.fromEndM,
    toEndM: copy.toEndM,
    inM: copy.inM,
    depthM: copy.depthM
  };
  if (copy.outline) out.outline = mapOutline(copy.outline, point);
  const steps = mapSteps(copy.steps, point);
  if (steps) out.steps = steps;
  return out;
}

/** A copy deeper or shallower: its in-coordinates scaled about its street edge (`inM`). */
function deepenCopy(copy: RepeatCopy, scale: number): RepeatCopy {
  const inOf = (inM: number): number => copy.inM + (inM - copy.inM) * scale;
  const point = (p: { alongShare: number; inM: number }) => ({
    alongShare: p.alongShare,
    inM: inOf(p.inM)
  });
  const out: RepeatCopy = { ...copy, depthM: copy.depthM * scale };
  if (copy.outline) out.outline = mapOutline(copy.outline, point);
  const steps = mapSteps(copy.steps, point);
  if (steps) out.steps = steps;
  return out;
}

/** A band from its copies: the first copy is the band's own numbers. */
function bandOfCopies(part: BandPart, copies: RepeatCopy[], sideM: number): BandPart {
  const [first] = copies;
  const out: BandPart = {
    ...part,
    fromShare: first.fromShare,
    toShare: first.toShare,
    fromEndM: first.fromEndM,
    toEndM: first.toEndM,
    inM: first.inM,
    depthM: first.depthM,
    repeat: part.repeat
      ? { count: copies.length, gapM: part.repeat.gapM, sideM, copies }
      : copies.length > 1
        ? { count: copies.length, gapM: 0, sideM, copies }
        : null
  };
  delete out.outline;
  delete out.steps;
  if (first.outline) out.outline = first.outline;
  if (first.steps) out.steps = first.steps;
  return out;
}

/** The copies of a band, as the builder lays them; a band with no repeat is its one copy. */
const copiesOf = (part: BandPart): RepeatCopy[] => part.repeat?.copies ?? [part];

/**
 * A band written in shares of the side it is built on: each copy where the builder lays it on a
 * side of `lengthM` (end gaps kept in metres and the whole copies a shorter side keeps, as
 * `spansOf` gives them), its end gaps 0 and `sideM` that length. It builds the same; its shares
 * can then be scaled and shifted as they are built. Null when no copy is laid.
 */
function onSide(part: BandPart, lengthM: number, mirror: boolean): BandPart | null {
  const copies: RepeatCopy[] = [];
  for (const { span, copy } of spansOf(part, lengthM, mirror)) {
    const along = copyAlong(copy, span, mirror);
    if (!along) continue;
    const share = (x: number): number => {
      const m = along(mirror ? 1 - x : x) / lengthM;
      return mirror ? 1 - m : m;
    };
    copies.push({ ...shiftCopy(copy, share), fromEndM: 0, toEndM: 0 });
  }
  if (!copies.length) return null;
  copies.sort((a, b) => a.fromShare - b.fromShare);
  return bandOfCopies(part, copies, lengthM);
}

/** Along shares are taken at this many metres for the boolean operations on outlines. */
const SHARE_M = 100;
const toPlane = (ring: SideShare[]): Ring => ring.map((p): Pt => [p.alongShare * SHARE_M, p.inM]);
const fromPlane = (ring: Ring): SideShare[] =>
  ring.map(([x, y]) => ({ alongShare: x / SHARE_M, inM: y }));
/** An outline as one region in side coordinates (along at SHARE_M), holes taken out. */
const regionOf = (outline: OutlinePolygon[]): Ring[] =>
  union(
    ...outline
      .filter(([outer]) => outer && outer.length >= 3)
      .map(([outer, ...holes]) => {
        const solid = region([toPlane(outer)]);
        const cuts = holes.filter((h) => h.length >= 3).map((h) => region([toPlane(h)]));
        return cuts.length ? difference(solid, union(...cuts)) : solid;
      })
  );

/** A shape's own ground as an outline: its outline, or a band's box in its shares. */
const groundOf = (shape: {
  outline?: OutlinePolygon[];
  fromShare?: number;
  toShare?: number;
  inM?: number;
  depthM?: number;
}): OutlinePolygon[] | null => {
  if (shape.outline?.length) return shape.outline;
  if (shape.fromShare === undefined || shape.toShare === undefined) return null;
  const [from, to, inM, depthM] = [shape.fromShare, shape.toShare, shape.inM!, shape.depthM!];
  return [
    [
      [
        { alongShare: from, inM },
        { alongShare: to, inM },
        { alongShare: to, inM: inM + depthM },
        { alongShare: from, inM: inM + depthM }
      ]
    ]
  ];
};

/**
 * A shape (a part or a copy) a story more (`by` 1) or less (-1), its steps with it. A step cut to
 * no stories goes with its ground: the shape's outline (its box when it has none) loses that
 * ground, so a cut never builds it at the shape's height. When that would leave no ground the
 * shape keeps the step at 1 story.
 */
function restoryShape<
  T extends {
    stories?: number;
    outline?: OutlinePolygon[];
    steps?: PartStep[];
    fromShare?: number;
    toShare?: number;
    inM?: number;
    depthM?: number;
  }
>(shape: T, by: number): T {
  const out: T = { ...shape };
  if (shape.stories !== undefined) out.stories = shape.stories + by;
  if (!shape.steps) return out;
  const moved = shape.steps.map((s) => ({ stories: s.stories + by, outline: s.outline }));
  const gone = moved.filter((s) => s.stories <= 0);
  let kept = moved.filter((s) => s.stories > 0);
  if (gone.length) {
    const ground = groundOf(shape);
    const left = ground
      ? difference(regionOf(ground), union(...gone.map((s) => regionOf(s.outline))))
      : [];
    if (ground && area(left) > 1e-6) {
      out.outline = polygons(left).map((polygon) => polygon.map(fromPlane));
    } else {
      kept = moved.map((s) => ({ stories: Math.max(1, s.stories), outline: s.outline }));
    }
  }
  if (kept.length) out.steps = kept;
  else delete out.steps;
  return out;
}

/** One story more (`by` 1) or less (-1) on a part and each copy of it (`restoryShape`). */
function restory<T extends LayoutPart>(part: T, by: number): T {
  const out = restoryShape(part, by);
  if (isBand(out) && out.repeat?.copies) {
    out.repeat = {
      ...out.repeat,
      copies: out.repeat.copies.map((c) => restoryShape(c, by))
    };
  }
  return out;
}

/**
 * A layout fitted to the floor wanted on a lot: its parts lowered to the peak, then, while its
 * floor is under the floor wanted less FIT_CLOSE, grown in FIT_ORDER (ground before height), each
 * step only as far as the floor needs (a copy at a time, whole stories, lengths and depths by
 * FIT_ROUNDS of bisection); a step that passes the floor wanted plus FIT_CLOSE (a story round, an
 * added part) is followed by the steps before it cut back. Over it from the start, cut in the
 * reverse order. A step that leaves the floor where it was is not taken. A changed build loses
 * its slivers (`evaluate`).
 */
export function fitHomes(
  layout: Layout,
  lot: LabelledLot,
  wantedM2: number,
  limits: FitLimits,
  opts: FitOptions
): Fitted {
  const { mirror, builds: budget = FIT_BUILDS, ...rest } = opts;
  const buildOpts: BuildOptions = { mirror, ...rest };
  const low = wantedM2 * (1 - FIT_CLOSE);
  const high = wantedM2 * (1 + FIT_CLOSE);
  let builds = 0;
  /** Thrown by `evaluate` when the build budget is spent: the fit returns its closest so far. */
  const outOfBuilds = Symbol('out of builds');
  /**
   * A layout built and its floor counted. A changed build (`clean`) loses its slivers first: a
   * built column's polygon that an opening by SLIVER_OPENING_M erases is dropped from the prisms
   * at least as tall as its column (a lower part under it keeps its ground and shows through), so
   * each step is measured on what is kept.
   */
  const evaluate = (
    candidate: Layout,
    clean = true
  ): { layout: Layout; built: Built; floorM2: number; slivers: number } => {
    if (builds >= budget) throw outOfBuilds;
    builds++;
    const built = buildLayout(candidate, lot, buildOpts);
    const columns = volumeColumns(built.prisms);
    const floorM2 = floorOfColumns(columns);
    if (!clean) return { layout: candidate, built, floorM2, slivers: 0 };
    const thin: { polygon: Ring[]; topM: number }[] = [];
    for (const column of columns) {
      for (const polygon of polygons(column.rings)) {
        if (area(inflate(polygon, -SLIVER_OPENING_M)) < 1e-6)
          thin.push({ polygon, topM: column.topM });
      }
    }
    if (!thin.length) return { layout: candidate, built, floorM2, slivers: 0 };
    const prisms = built.prisms
      .map((p) => {
        const over = thin.filter((t) => p.topM >= t.topM - 1e-6).map((t) => t.polygon);
        return over.length ? { ...p, rings: difference(p.rings, union(...over)) } : p;
      })
      .filter((p) => area(p.rings) >= 0.01);
    const left = volumeColumns(prisms);
    const kept: Built = {
      ...built,
      prisms,
      floorM2: left.reduce((sum, c) => sum + (area(c.rings) * c.topM) / STORY_M, 0)
    };
    return { layout: candidate, built: kept, floorM2: floorOfColumns(left), slivers: thin.length };
  };
  // a part above the peak is lowered to it, its steps with it (none on a building's own lot,
  // whose peak is its tallest story)
  let clampedParts = 0;
  const clamped = layout.parts.map((part) => {
    const below = part.kind === 'base' ? 0 : Math.max(0, part.fromStory - 1);
    if (below + part.stories <= limits.peakStories) return part;
    clampedParts++;
    // a part standing at or above the peak keeps one story, its top at the peak
    const start = part.kind === 'base' ? 0 : part.fromStory;
    const fromStory = below >= limits.peakStories ? Math.max(1, limits.peakStories) : start;
    const own = Math.max(
      1,
      limits.peakStories - (part.kind === 'base' ? 0 : Math.max(0, fromStory - 1))
    );
    const lower = (steps: PartStep[] | undefined): PartStep[] | undefined =>
      steps?.map((x) => ({ stories: Math.min(x.stories, own), outline: x.outline }));
    const out = { ...part, stories: own } as LayoutPart;
    if (out.kind !== 'base') out.fromStory = fromStory;
    if (part.steps) out.steps = lower(part.steps);
    if (isBand(out) && out.repeat?.copies) {
      out.repeat = {
        ...out.repeat,
        copies: out.repeat.copies.map((c) => (c.steps ? { ...c, steps: lower(c.steps) } : c))
      };
    }
    return out;
  });
  let state = evaluate(clampedParts ? { ...layout, parts: clamped } : layout, clampedParts > 0);
  /** The state nearest the floor wanted so far: what an out-of-builds fit returns. */
  let closest = state;
  const remember = (): void => {
    if (Math.abs(state.floorM2 - wantedM2) < Math.abs(closest.floorM2 - wantedM2)) closest = state;
  };
  const steps: FitStep[] = [];
  const isClose = (floor: number): boolean => floor >= low && floor <= high;

  const sideOf = (ref: SideRef): Side =>
    resolveSide(lot, ref, mirror, state.layout.source?.sideLengthsM[sideKey(ref)]);
  const withParts = (parts: LayoutPart[]): Layout => ({ ...state.layout, parts });
  /** Takes a candidate; true when its floor moved. */
  const take = (next: ReturnType<typeof evaluate>): boolean => {
    if (Math.abs(next.floorM2 - state.floorM2) <= NO_CHANGE_M2) return false;
    state = next;
    remember();
    return true;
  };

  /**
   * A change by an amount from 0 (none) to 1 (all of it), taken only as far as the floor needs:
   * all of it when that does not pass the floor wanted, else by bisection the amount nearest it.
   */
  const settle = (
    at: (amount: number) => Layout,
    growing: boolean,
    tooFar: (next: ReturnType<typeof evaluate>) => boolean = () => false
  ): boolean => {
    const floorPasses = (floor: number): boolean => (growing ? floor > wantedM2 : floor < wantedM2);
    const full = evaluate(at(1));
    if (!floorPasses(full.floorM2) && !tooFar(full)) {
      if (growing ? full.floorM2 <= state.floorM2 : full.floorM2 >= state.floorM2) return false;
      return take(full);
    }
    // an amount too far is never taken; of the rest, the nearest the floor wanted
    let best = tooFar(full) ? state : full;
    let [from, to] = [0, 1];
    let [floorFrom, floorTo, toFar] = [state.floorM2, full.floorM2, tooFar(full)];
    // halving stops once a further round could gain little: the floors at the two ends within
    // FIT_CLOSE of the floor wanted of each other, or, when the far end is too far, the two ends
    // within FAR_AMOUNT of each other
    const done = (): boolean =>
      toFar ? to - from <= FAR_AMOUNT : Math.abs(floorTo - floorFrom) <= wantedM2 * FIT_CLOSE;
    for (let round = 0; round < FIT_ROUNDS && !done(); round++) {
      const amount = (from + to) / 2;
      const next = evaluate(at(amount));
      const far = tooFar(next);
      if (!far && Math.abs(next.floorM2 - wantedM2) < Math.abs(best.floorM2 - wantedM2))
        best = next;
      if (!far && isClose(next.floorM2)) break;
      if (far || floorPasses(next.floorM2)) [to, floorTo, toFar] = [amount, next.floorM2, far];
      else [from, floorFrom] = [amount, next.floorM2];
    }
    if (Math.abs(best.floorM2 - wantedM2) >= Math.abs(state.floorM2 - wantedM2)) return false;
    return take(best);
  };

  const rangeOf = (kind: PartKind): KindRange => limits.ranges[kind];
  const storyCap = (part: LayoutPart): [number, number] => {
    const [least, most] = storyLimits(rangeOf(part.kind).stories);
    // the peak counts from the ground: a part standing higher has fewer stories of its own to go
    const below = part.kind === 'base' ? 0 : Math.max(0, part.fromStory - 1);
    return [least, Math.min(most, limits.peakStories - below)];
  };

  /** The strip along the rear side `rearYardLowM` deep; none with no rear side or no low. */
  const yardStrip = (): Ring[] => {
    const depthM = limits.rearYardLowM;
    if (depthM === null || !(depthM > 0)) return [];
    const side = sideOf({ label: 'rear', role: 'back', nth: 0 });
    if (side.label !== 'rear') return [];
    return bandOn(lot, side, { fromM: 0, toM: side.lengthM, inM: 0, depthM });
  };
  /** The built ground of the parts whose index passes `which`. */
  const groundWhere = (built: Built, which: (index: number) => boolean): Ring[] => {
    const rings = built.prisms.filter((p) => which(p.partIndex)).map((p) => p.rings);
    return rings.length ? union(...rings) : [];
  };

  /**
   * Of `count` changes in one direction, the floor moving monotonically with how many are made
   * (`layoutAt(k)`, k from 1 to count), the fewest that reach the floor wanted less FIT_CLOSE
   * (cutting, more FIT_CLOSE), one fewer when that passes the other bound (with `overshoot`,
   * not), searched by halving; all `count` when none reaches. Null when that is none or does not
   * move the floor the way wanted.
   */
  const fewest = (
    count: number,
    layoutAt: (k: number) => Layout,
    growing: boolean,
    overshoot = false
  ): ReturnType<typeof evaluate> | null => {
    const known = new Map<number, ReturnType<typeof evaluate>>([[0, state]]);
    const at = (k: number) => {
      let found = known.get(k);
      if (!found) known.set(k, (found = evaluate(layoutAt(k))));
      return found;
    };
    const reaches = (k: number): boolean =>
      growing ? at(k).floorM2 >= low : at(k).floorM2 <= high;
    let [from, to] = [1, count];
    if (reaches(to)) {
      while (from < to) {
        const k = (from + to) >> 1;
        if (reaches(k)) to = k;
        else from = k + 1;
      }
    }
    let k = to;
    if (!overshoot && (growing ? at(k).floorM2 > high : at(k).floorM2 < low)) k--;
    if (k < 1) return null;
    const next = at(k);
    if (growing ? next.floorM2 <= state.floorM2 : next.floorM2 >= state.floorM2) return null;
    return next;
  };

  /**
   * Whole stories, a round at a time (every part not at its cap one more, or one less): the
   * fewest rounds that reach the floor wanted less FIT_CLOSE (cutting, more FIT_CLOSE), one fewer
   * when that passes the other bound (with `overshoot`, not: the ground is cut back after). The
   * floor never falls with a round more, so the rounds are searched by halving.
   */
  const stories = (growing: boolean, overshoot = false): boolean => {
    const rounds: Layout[] = [state.layout];
    for (;;) {
      let moved = false;
      const parts = rounds[rounds.length - 1].parts.map((part) => {
        const [least, most] = storyCap(part);
        if (growing ? part.stories + 1 > most : part.stories - 1 < least) return part;
        moved = true;
        return restory(part, growing ? 1 : -1);
      });
      if (!moved) break;
      rounds.push({ ...state.layout, parts });
    }
    if (rounds.length < 2) return false;
    const next = fewest(rounds.length - 1, (k) => rounds[k], growing, overshoot);
    return next !== null && take(next);
  };

  /** Each stretched band on the side it is built on, with how far it may scale. */
  const lengths = (growing: boolean): boolean => {
    const plans: { index: number; band: BandPart; scale: number; centre: number }[] = [];
    state.layout.parts.forEach((part, index) => {
      if (!isBand(part) || !STRETCHED.includes(part.kind)) return;
      const lengthM = sideOf(part.side).lengthM;
      const band = onSide(part, lengthM, mirror);
      if (!band) return;
      const copies = copiesOf(band);
      const from = Math.min(...copies.map((c) => c.fromShare));
      const to = Math.max(...copies.map((c) => c.toShare));
      const lengthsM = copies.map((c) => (c.toShare - c.fromShare) * lengthM);
      const [least, most] = rangeOf(part.kind).widthM;
      const scale = growing
        ? Math.min(1 / Math.max(to - from, 1e-9), most / Math.max(...lengthsM))
        : Math.max(least / Math.max(Math.min(...lengthsM), 1e-9), 0);
      if (growing ? !(scale > 1 + 1e-9) : !(scale < 1 - 1e-9)) return;
      plans.push({ index, band, scale, centre: (from + to) / 2 });
    });
    if (!plans.length) return false;
    // growing, no stretched part reaches further into the rear yard strip than it did
    const strip = growing ? yardStrip() : [];
    const intoStrip = (built: Built): number => {
      const ground = groundWhere(built, (k) => plans.some((p) => p.index === k));
      return ground.length ? area(intersect(ground, strip)) : 0;
    };
    const stripBefore = strip.length ? intoStrip(state.built) : 0;
    const tooFar = (next: ReturnType<typeof evaluate>): boolean =>
      strip.length > 0 && intoStrip(next.built) > stripBefore + STRIP_SLACK_M2;
    return settle(
      (amount) => {
        const parts = [...state.layout.parts];
        for (const { index, band, scale, centre } of plans) {
          const by = 1 + amount * (scale - 1);
          const copies = copiesOf(band);
          const from = centre + (Math.min(...copies.map((c) => c.fromShare)) - centre) * by;
          const to = centre + (Math.max(...copies.map((c) => c.toShare)) - centre) * by;
          const shift = from < 0 ? -from : to > 1 ? 1 - to : 0;
          const along = (x: number): number => centre + (x - centre) * by + shift;
          parts[index] = bandOfCopies(
            band,
            copies.map((c) => shiftCopy(c, along)),
            band.repeat?.sideM ?? 0
          );
        }
        return withParts(parts);
      },
      growing,
      tooFar
    );
  };

  /**
   * Copies of each repeated band in turn, added one gap along while they fit on the side or taken
   * off the far end, only as many as the floor needs (`fewest`: searched by halving).
   */
  const repeats = (growing: boolean): boolean => {
    let changed = false;
    for (let index = 0; index < state.layout.parts.length; index++) {
      if (growing ? state.floorM2 >= low : state.floorM2 <= high) break;
      const part = state.layout.parts[index];
      if (!isBand(part) || !part.repeat) continue;
      const lengthM = sideOf(part.side).lengthM;
      const band = onSide(part, lengthM, mirror);
      if (!band) continue;
      const copies = copiesOf(band);
      const lists: RepeatCopy[][] = [copies];
      if (growing) {
        for (;;) {
          const list = lists[lists.length - 1];
          const last = list[list.length - 1];
          const by = last.toShare - last.fromShare + part.repeat.gapM / lengthM;
          if (last.toShare + by > 1 + 1e-9) break;
          lists.push([...list, shiftCopy(last, (x) => x + by)]);
        }
      } else {
        for (let kept = copies.length - 1; kept >= 1; kept--) lists.push(copies.slice(0, kept));
      }
      if (lists.length < 2) continue;
      const next = fewest(
        lists.length - 1,
        (k) => {
          const parts = [...state.layout.parts];
          parts[index] = bandOfCopies(band, lists[k], lengthM);
          return withParts(parts);
        },
        growing
      );
      if (next && take(next)) changed = true;
    }
    return changed;
  };

  /** The bands on a front side reaching furthest back, deepened about their street edge. */
  const rearYard = (growing: boolean): boolean => {
    const reach: { index: number; band: BandPart; side: Side; reachM: number }[] = [];
    state.layout.parts.forEach((part, index) => {
      if (!isBand(part)) return;
      const side = sideOf(part.side);
      if (side.role !== 'front') return;
      const reachM = Math.max(...copiesOf(part).map((c) => c.inM + c.depthM));
      reach.push({ index, band: part, side, reachM });
    });
    if (!reach.length) return false;
    const furthest = Math.max(...reach.map((r) => r.reachM));
    const plans: { index: number; band: BandPart; scale: number }[] = [];
    for (const { index, band, side, reachM } of reach) {
      if (reachM < furthest - REACH_TIE_M) continue;
      const [least, most] = rangeOf(band.kind).depthM;
      const deepest = Math.max(...copiesOf(band).map((c) => c.depthM));
      const shallowest = Math.min(...copiesOf(band).map((c) => c.depthM));
      let scale: number;
      if (growing) {
        scale = most / Math.max(deepest, 1e-9);
        if (limits.rearYardLowM !== null) {
          const lotDepthM = Math.max(...lot.lot.outer.map((p) => distanceToPath(p, side.path)));
          const roomM = lotDepthM - limits.rearYardLowM;
          for (const c of copiesOf(band))
            scale = Math.min(scale, (roomM - c.inM) / Math.max(c.depthM, 1e-9));
        }
        if (!(scale > 1 + 1e-9)) continue;
      } else {
        scale = least / Math.max(shallowest, 1e-9);
        if (!(scale < 1 - 1e-9)) continue;
      }
      plans.push({ index, band, scale });
    }
    if (!plans.length) return false;
    return settle((amount) => {
      const parts = [...state.layout.parts];
      for (const { index, band, scale } of plans) {
        const by = 1 + amount * (scale - 1);
        const copies = copiesOf(band).map((c) => deepenCopy(c, by));
        parts[index] = band.repeat?.copies
          ? bandOfCopies(band, copies, band.repeat.sideM ?? 0)
          : { ...band, ...copies[0] };
      }
      return withParts(parts);
    }, growing);
  };

  /** The indices of the parts this fit added, in the order added; cutting takes off only these. */
  const added: number[] = [];
  const topOf = (part: LayoutPart): number =>
    (part.kind === 'base' ? 0 : Math.max(0, part.fromStory - 1)) + part.stories;
  const newStories = (kind: PartKind, below: number): number | null => {
    const [least, most] = storyLimits(rangeOf(kind).stories);
    const cap = Math.min(most, limits.peakStories - below);
    if (cap < least) return null;
    return Math.max(least, Math.min(Math.round(middle([least, most])), cap));
  };

  /**
   * A rear bar against the rear line, `rearBarInM` in (the middle of its depth range with none),
   * its middle depth and width at the middle of the side; only on a side labelled rear, only
   * where its ground is clear of the parts' and the ground open between it and the front parts
   * is at least the kind's least depth. Null when it does not stand.
   */
  const rearBar = (): ReturnType<typeof evaluate> | null => {
    const ref: SideRef = { label: 'rear', role: 'back', nth: 0 };
    const side = sideOf(ref);
    if (side.label !== 'rear') return null;
    const range = rangeOf('rear-bar');
    const stories = newStories('rear-bar', 0);
    if (stories === null) return null;
    const half = Math.min(0.5, middle(range.widthM) / Math.max(side.lengthM, 1e-9) / 2);
    const part: BandPart = {
      kind: 'rear-bar',
      side: ref,
      fromShare: 0.5 - half,
      toShare: 0.5 + half,
      fromEndM: 0,
      toEndM: 0,
      inM: limits.rearBarInM ?? middle(range.depthM),
      depthM: middle(range.depthM),
      fromStory: 0,
      stories,
      on: null,
      repeat: null,
      piece: 0,
      unplaced: 0
    };
    const index = state.layout.parts.length;
    const next = evaluate(withParts([...state.layout.parts, part]));
    const own = groundWhere(next.built, (k) => k === index);
    if (area(own) < 1) return null;
    const others = groundWhere(next.built, (k) => k !== index);
    if (others.length && area(intersect(own, others)) > 1) return null;
    const fronts = groundWhere(next.built, (k) => {
      const p = state.layout.parts[k];
      return k < index && p !== undefined && sideOf(p.side).role === 'front';
    });
    const clear = Math.max(0, range.depthM[0] - 0.01);
    if (fronts.length && clear > 0 && area(intersect(inflate(own, clear), fronts)) > 0.01)
      return null;
    return next;
  };

  /** A side wing on the left side wall at the middle of its range. */
  const sideWing = (): ReturnType<typeof evaluate> | null => {
    const ref: SideRef = { label: 'side', role: 'left', nth: 0 };
    const range = rangeOf('side-wing');
    const stories = newStories('side-wing', 0);
    if (stories === null) return null;
    const half = Math.min(0.5, middle(range.widthM) / Math.max(sideOf(ref).lengthM, 1e-9) / 2);
    const part: BandPart = {
      kind: 'side-wing',
      side: ref,
      fromShare: 0.5 - half,
      toShare: 0.5 + half,
      fromEndM: 0,
      toEndM: 0,
      inM: 0,
      depthM: middle(range.depthM),
      fromStory: 0,
      stories,
      on: null,
      repeat: null,
      piece: 0,
      unplaced: 0
    };
    return evaluate(withParts([...state.layout.parts, part]));
  };

  /**
   * A tower at the middle of the front side, half the lot's depth in, standing on the part whose
   * ground holds that point, its whole plate on that ground (so inside the lot); null when no
   * part holds the point or the plate does not fit.
   */
  const tower = (): ReturnType<typeof evaluate> | null => {
    const ref: SideRef = { label: 'street', role: 'front', nth: 0 };
    const side = sideOf(ref);
    const lotDepthM = Math.max(...lot.lot.outer.map((p) => distanceToPath(p, side.path)));
    const point = sidePoints(side, [{ alongM: side.lengthM / 2, inM: lotDepthM / 2 }])[0];
    let on: number | null = null;
    for (const p of state.built.prisms) {
      if (p.partIndex >= state.layout.parts.length) continue;
      if (polygons(p.rings).some((polygon) => pointInPolygon(point, polygon))) {
        if (on === null || topOf(state.layout.parts[p.partIndex]) > topOf(state.layout.parts[on]))
          on = p.partIndex;
      }
    }
    if (on === null) return null;
    const range = rangeOf('tower');
    const below = topOf(state.layout.parts[on]);
    const stories = newStories('tower', below);
    if (stories === null) return null;
    const [widthM, depthM] = [middle(range.widthM), middle(range.depthM)];
    const part: LayoutPart = {
      kind: 'tower',
      widthM,
      depthM,
      side: ref,
      centre: { alongShare: 0.5, inM: lotDepthM / 2 },
      on,
      fromStory: below + 1,
      stories,
      unplaced: 0
    };
    const index = state.layout.parts.length;
    const next = evaluate(withParts([...state.layout.parts, part]));
    if (area(groundWhere(next.built, (k) => k === index)) < 0.99 * widthM * depthM) return null;
    return next;
  };

  const addPart = (growing: boolean): boolean => {
    if (growing) {
      const there = new Set<string>(state.layout.parts.map((p) => p.kind));
      const placers: Record<string, () => ReturnType<typeof evaluate> | null> = {
        'rear-bar': rearBar,
        'side-wing': sideWing,
        tower
      };
      for (const kind of ADDED) {
        if (there.has(kind) || !(rangeOf(kind).widthM[1] > 0)) continue;
        if (![...there].every((other) => limits.seenTogether.has(pairKey(other, kind)))) continue;
        const next = placers[kind]();
        if (!next || next.floorM2 <= state.floorM2 + NO_CHANGE_M2) continue;
        const index = state.layout.parts.length;
        if (!take(next)) continue;
        added.push(index);
        return true;
      }
      return false;
    }
    // cutting: the last part this fit added goes; never a part of the source
    const index = added[added.length - 1];
    if (index === undefined) return false;
    const parts = state.layout.parts;
    if (parts.some((p, k) => k !== index && 'on' in p && p.on === index)) return false;
    const kept = parts
      .filter((_, k) => k !== index)
      .map((p) => ('on' in p && p.on !== null && p.on > index ? { ...p, on: p.on - 1 } : p));
    const next = evaluate(withParts(kept));
    if (next.floorM2 < low || next.floorM2 >= state.floorM2) return false;
    added.pop();
    return take(next);
  };

  const run: Record<FitStep, (growing: boolean) => boolean> = {
    stories,
    lengths,
    repeats,
    'rear-yard': rearYard,
    'add-part': addPart
  };
  /** The steps before `upTo` in FIT_ORDER, cut back in reverse while the floor is over. */
  const cutBack = (upTo: number): void => {
    for (const step of FIT_ORDER.slice(0, upTo).reverse()) {
      if (state.floorM2 <= high) break;
      if (run[step](false)) steps.push(step);
    }
  };
  /** Grows in FIT_ORDER while under, or cuts in reverse while over. */
  const grow = (): void => {
    if (wantedM2 > 0 && state.floorM2 < low) {
      for (let at = 0; at < FIT_ORDER.length; at++) {
        const step = FIT_ORDER[at];
        if (state.floorM2 >= low) break;
        if (step === 'stories') {
          // a round more may pass the floor wanted: then the ground taken before is cut back, and
          // when that does not close, the round is not taken
          const [before, taken] = [state, steps.length];
          if (stories(true, true)) {
            steps.push(step);
            if (state.floorM2 > high) {
              cutBack(at);
              if (!isClose(state.floorM2)) {
                state = before;
                remember();
                steps.length = taken;
                if (stories(true)) steps.push(step);
              }
            }
          }
          continue;
        }
        if (run[step](true)) steps.push(step);
        // only adding a part passes the floor wanted: the steps before it are cut back
        if (state.floorM2 > high) cutBack(at);
      }
    } else if (wantedM2 > 0 && state.floorM2 > high) {
      for (const step of [...FIT_ORDER].reverse()) {
        if (state.floorM2 <= high) break;
        if (run[step](false)) steps.push(step);
      }
    }
  };
  let stopped = false;
  try {
    grow();
  } catch (error) {
    if (error !== outOfBuilds) throw error;
    stopped = true;
    state = closest;
  }
  return {
    layout: state.layout,
    built: state.built,
    steps,
    floorM2: state.floorM2,
    wantedM2,
    spent: stopped || !isClose(state.floorM2),
    clampedParts,
    slivers: state.slivers,
    builds,
    outOfBuilds: stopped
  };
}
