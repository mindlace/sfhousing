import { cleanSolids, columnsToSolids, splitHoles } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { rasterize } from '../geom/grid';
import { simplifyToDetail, STORY_M, type Column, type Solid } from '../geom/massing';
import { area, boundsOf, difference, intersect, polygons, region, union } from '../geom/rings';
import { LIKE_BUILDINGS } from '../judge/fitted';
import type { Library } from '../judge/library';
import { rngFor } from '../lib/rng';
import { cutParts, isBuilt, PART_RULES } from '../parts/cut';
import { fitPartRanges } from '../parts/ranges';
import { recipeOf } from '../parts/recipe';
import type { PartKind, PartRanges, PartRecord } from '../parts/types';
import { bandOf, type BandIndex, type Lot, type RealBuilding } from '../population/types';
import { cornerSideOf, extentsOf, floorWanted, nearestLibrary, type Extents } from './shared';
import type { Strategy, StrategyInput } from './types';

/**
 * Growth from parts: a recipe of parts from a library building near the lot and homes, laid as
 * rectangles in the lot's frame from the street inward until the floor the homes take has a
 * place. Sizes come whole from one real part each, kept within the size band's ranges.
 */

/** As the refit: the seed picks one of the 5 nearest. */
const PICK_FROM = 5;
/** A street side shorter than this (a jog in a front) gets no bar, as `cornerSideOf`. */
const MIN_SIDE_M = 2;
/** Clipper's crumbs, not building. */
const CRUMB_M2 = 0.01;
/** No loop of the laying runs longer than this. */
const MAX_ROUNDS = 400;

export type KindRange = PartRanges['byKind'][PartKind];

/** A part as laid: a rectangle in the lot's frame, before the lot clips it. */
export interface LaidPart {
  kind: PartKind;
  /** Along its street side (along x when not turned). */
  widthM: number;
  /** Away from its street side (along y when not turned). */
  depthM: number;
  /** Its own stories, over `onStories`: a tower's over its base, a stepped top's over its part. */
  stories: number;
  onStories: number;
  /** The low corner of its rectangle. */
  at: Pt;
  /** Width along y, depth along x: a part on a side street. */
  turned: boolean;
  /** The end of its depth on a street side, if any. */
  street: 'low' | 'high' | null;
  /**
   * Past the street end, how far the rectangle reaches to meet a street side at an angle to the
   * frame: clipped by the lot, so the bar meets the street along its whole length.
   */
  reachM: number;
  /** For a base or a tower: where its rectangle stops along y, the rear yard's front. */
  stopsAtM: number | null;
  /** The library building whose part gave the size. */
  from: string;
}

export interface PartsPlan {
  source: string;
  recipe: string;
  band: BandIndex;
  floorWantedM2: number;
  /** Ground times stories of the laid parts, the taller taking shared ground. */
  floorHeldM2: number;
  rearYardM: number;
  laid: LaidPart[];
  /** Kinds a part of which passed its range, the last resort. */
  passed: PartKind[];
}

const clampTo = (value: number, [low, high]: [number, number]): number =>
  Math.min(high, Math.max(low, value));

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

const recordsByLibrary = new WeakMap<Library, Map<string, PartRecord[]>>();

/** The library's records of a built kind in a band, or of every band when the band has none. */
function recordsOf(library: Library, band: BandIndex, kind: PartKind): PartRecord[] {
  let byKey = recordsByLibrary.get(library);
  if (!byKey) recordsByLibrary.set(library, (byKey = new Map()));
  const key = `${band}:${kind}`;
  let records = byKey.get(key);
  if (!records) {
    const ofKind = library.parts.filter((p) => p.kind === kind && p.stories > 0);
    const inBand = ofKind.filter((p) => p.band === band);
    records = inBand.length ? inBand : ofKind;
    byKey.set(key, records);
  }
  return records;
}

const yardsByLibrary = new WeakMap<Library, { id: string; logDepth: number; yardM: number }[]>();

/**
 * The rear yard for a lot this deep: the median rear-yard depth of the 40 library buildings on
 * lots nearest in depth (by log), a building with none counting 0. Ties go by id.
 */
export function rearYardDepth(library: Library, lotDepthM: number): number {
  let yards = yardsByLibrary.get(library);
  if (!yards) {
    const deepest = new Map<string, number>();
    for (const p of library.parts)
      if (p.kind === 'rear-yard')
        deepest.set(p.buildingId, Math.max(deepest.get(p.buildingId) ?? 0, p.depthM));
    yards = library.buildings.map((b) => ({
      id: b.id,
      logDepth: Math.log(extentsOf(b.lot).depth),
      yardM: deepest.get(b.id) ?? 0
    }));
    yardsByLibrary.set(library, yards);
  }
  if (!yards.length) return 0;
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
  const middle = (near.length - 1) / 2;
  return (near[Math.floor(middle)] + near[Math.ceil(middle)]) / 2;
}

/** A part of a recipe: its size from the cut, and its middle as shares of its lot's box. */
interface RecipePart {
  record: PartRecord;
  place: Pt;
}

const recipes = new WeakMap<RealBuilding, { parts: RecipePart[]; words: string }>();

/**
 * A library building's built parts with their places, cut as its measures were (`DETAIL`, the
 * 1 m raster, `cutParts`). Cached by building; the building is never written to.
 */
function recipePartsOf(b: RealBuilding): { parts: RecipePart[]; words: string } {
  let known = recipes.get(b);
  if (!known) {
    const grid = rasterize(simplifyToDetail(b.massing), b.lot.outer, b.lot.streetSides);
    const cut = cutParts(grid, b.lot);
    const box = extentsOf(b.lot);
    const parts = cut.parts.filter(isBuilt).map((p): RecipePart => {
      let sumX = 0;
      let sumY = 0;
      for (const k of p.cells) {
        const i = k % grid.nx;
        sumX += (i + 0.5) * grid.cellM;
        sumY += ((k - i) / grid.nx + 0.5) * grid.cellM;
      }
      const count = Math.max(1, p.cells.length);
      return {
        record: {
          buildingId: b.id,
          band: b.band,
          kind: p.kind,
          widthM: p.widthM,
          depthM: p.depthM,
          stories: p.toStory - p.fromStory + 1,
          change: p.change
        },
        place: [(sumX / count - box.minX) / box.width, (sumY / count - box.minY) / box.depth]
      };
    });
    known = { parts, words: recipeOf(cut) };
    recipes.set(b, known);
  }
  return known;
}

/** A run of consecutive street edges facing one way in the lot's frame. */
interface StreetSide {
  alongX: boolean;
  /** +1 when the lot lies towards higher coordinates across the side. */
  inward: 1 | -1;
  low: number;
  high: number;
  /** The side's mean place across it, by edge length. */
  line: number;
  /** Its farthest place across it, outside the lot. */
  outer: number;
  lengthM: number;
}

function streetSidesOf(lot: Lot): StreetSide[] {
  const count = lot.outer.length;
  const edges: { a: Pt; b: Pt; dir: Pt; lengthM: number; index: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (!lot.streetSides[i]) continue;
    const a = lot.outer[i];
    const b = lot.outer[(i + 1) % count];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (lengthM === 0) continue;
    edges.push({
      a,
      b,
      dir: [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM],
      lengthM,
      index: i
    });
  }
  // consecutive street edges facing one way in the frame (their inward normal nearest +y, -y,
  // +x or -x) are one side, so a curved front meets its side street with no gap
  const facing = (dir: Pt): string =>
    Math.abs(dir[0]) >= Math.abs(dir[1])
      ? dir[0] >= 0
        ? 'front'
        : 'back'
      : dir[1] < 0
        ? 'left'
        : 'right';
  const groups: (typeof edges)[] = [];
  for (const edge of edges) {
    const last = groups[groups.length - 1];
    const follows = last && last[last.length - 1].index === edge.index - 1;
    if (follows && facing(last[0].dir) === facing(edge.dir)) last.push(edge);
    else groups.push([edge]);
  }
  // a run across the ring's start is one side
  if (groups.length > 1) {
    const first = groups[0];
    const last = groups[groups.length - 1];
    const joined =
      first[0].index === 0 &&
      last[last.length - 1].index === count - 1 &&
      facing(first[0].dir) === facing(last[0].dir);
    if (joined) groups.splice(0, groups.length, [...last, ...first], ...groups.slice(1, -1));
  }
  const sides = groups.map((group): StreetSide => {
    const start = group[0].a;
    const end = group[group.length - 1].b;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const alongX = Math.abs(dx) >= Math.abs(dy);
    const axis = alongX ? 0 : 1;
    const across = 1 - axis;
    // outers are counter-clockwise: the lot lies to the left of each side
    const inward: 1 | -1 = (alongX ? dx : -dy) >= 0 ? 1 : -1;
    const points = group.flatMap((e) => [e.a, e.b]);
    const lengthM = group.reduce((s, e) => s + e.lengthM, 0);
    const line =
      group.reduce((s, e) => s + ((e.a[across] + e.b[across]) / 2) * e.lengthM, 0) / lengthM;
    const acrossValues = points.map((p) => p[across]);
    return {
      alongX,
      inward,
      low: Math.min(...points.map((p) => p[axis])),
      high: Math.max(...points.map((p) => p[axis])),
      line,
      outer: inward > 0 ? Math.min(...acrossValues) : Math.max(...acrossValues),
      lengthM
    };
  });
  const long = sides.filter((s) => s.lengthM >= MIN_SIDE_M);
  const kept = long.length ? long : [...sides].sort((a, b) => b.lengthM - a.lengthM).slice(0, 1);
  return kept.sort((a, b) => b.lengthM - a.lengthM);
}

/** The rectangle a laid part covers, its reach past the street end included. */
function rectOf(p: LaidPart): { at: Pt; alongX: number; alongY: number } {
  const extentX = p.turned ? p.depthM : p.widthM;
  const extentY = p.turned ? p.widthM : p.depthM;
  let [x, y] = p.at;
  let alongX = extentX;
  let alongY = extentY;
  if (p.reachM > 0 && p.street) {
    if (p.turned) {
      alongX += p.reachM;
      if (p.street === 'low') x -= p.reachM;
    } else {
      alongY += p.reachM;
      if (p.street === 'low') y -= p.reachM;
    }
  }
  if (p.stopsAtM !== null) alongY = Math.min(alongY, p.stopsAtM - y);
  return { at: [x, y], alongX, alongY };
}

const box = (x: number, y: number, width: number, depth: number): Ring => [
  [x, y],
  [x + width, y],
  [x + width, y + depth],
  [x, y + depth]
];

/**
 * One part laid: the rectangle `widthM` along the frame's x by `depthM` along its y from `at`
 * (its low corner), clipped to the lot, as solids from the ground `stories` high. Open ground (a
 * court, a rear yard) lays nothing.
 */
export function layPart(
  lot: Lot,
  kind: PartKind,
  widthM: number,
  depthM: number,
  stories: number,
  at: Pt
): Solid[] {
  if (kind === 'court' || kind === 'rear-yard' || widthM <= 0 || depthM <= 0 || stories <= 0)
    return [];
  const shape = intersect(region([box(at[0], at[1], widthM, depthM)]), region(lot.rings));
  const out: Solid[] = [];
  for (const rings of polygons(shape)) {
    if (area(rings) < CRUMB_M2) continue;
    for (const ring of splitHoles(rings))
      out.push({ ring, bottomM: 0, topM: Number((stories * STORY_M).toFixed(3)), stories });
  }
  return out;
}

const grounds = new WeakMap<LaidPart, { key: string; ground: Ring[] }>();

/** A part's ground in the lot, kept while its rectangle is unchanged. */
const groundOfPart = (lot: Lot, p: LaidPart): Ring[] => {
  const r = rectOf(p);
  const key = `${lot.id}|${r.at[0]}|${r.at[1]}|${r.alongX}|${r.alongY}|${p.kind}`;
  const known = grounds.get(p);
  if (known && known.key === key) return known.ground;
  const solids = layPart(lot, p.kind, r.alongX, r.alongY, 1, r.at);
  const ground = solids.length ? union(...solids.map((s) => region([s.ring]))) : [];
  grounds.set(p, { key, ground });
  return ground;
};

const heightOf = (p: LaidPart): number => p.onStories + p.stories;

/**
 * The height field of laid parts: each part's ground in the lot, the tallest taking shared ground
 * first (the earlier laid on a tie). Floor is ground times stories.
 */
function fieldOf(
  lot: Lot,
  laid: LaidPart[]
): { columns: Column[]; grounds: Ring[][]; held: number } {
  const order = laid
    .map((p, i) => i)
    .sort((a, b) => heightOf(laid[b]) - heightOf(laid[a]) || a - b);
  const grounds: Ring[][] = laid.map(() => []);
  const columns: Column[] = [];
  let claimed: Ring[] = [];
  let held = 0;
  for (const i of order) {
    const own = groundOfPart(lot, laid[i]);
    if (!own.length) continue;
    const shape = claimed.length ? difference(own, claimed) : own;
    const a = area(shape);
    if (a < CRUMB_M2) continue;
    grounds[i] = shape;
    held += a * heightOf(laid[i]);
    claimed = union(claimed, shape);
    for (const rings of polygons(shape))
      if (area(rings) >= CRUMB_M2)
        columns.push({ rings, topM: Number((heightOf(laid[i]) * STORY_M).toFixed(3)) });
  }
  return { columns, grounds, held };
}

/** What the laying of one lot shares. */
interface Laying {
  input: StrategyInput;
  lot: Lot;
  box: Extents;
  band: BandIndex;
  ranges: Record<PartKind, KindRange>;
  wanted: number;
  recipe: RecipePart[];
  sides: StreetSide[];
  laid: LaidPart[];
  /** Each street side's bars, from the end they start at. */
  barsBySide: LaidPart[][];
  passed: Set<PartKind>;
  /** y of the front bar's back, and of the rear yard's front. */
  frontBack: number;
  rearLine: number;
}

const keysOf = ({ lot, homes, seed }: StrategyInput): (string | number)[] => [lot.id, homes, seed];

/**
 * A real part's size for a kind: the recipe's own (the `nth` of its kind, largest first), else
 * one of the band's records of the kind, by the seed. Null when the library has none.
 */
function sizeFor(lay: Laying, kind: PartKind, nth = 0): PartRecord | null {
  const own = lay.recipe
    .filter((p) => p.record.kind === kind)
    .sort((a, b) => b.record.widthM * b.record.depthM - a.record.widthM * a.record.depthM);
  if (own.length) return own[Math.min(nth, own.length - 1)].record;
  if (!shows(lay.ranges[kind])) return null;
  const records = recordsOf(lay.input.library, lay.band, kind);
  if (!records.length) return null;
  const rng = rngFor('parts-size', kind, nth, ...keysOf(lay.input));
  return records[Math.floor(rng() * records.length)];
}

const storiesIn = (lay: Laying, kind: PartKind, stories: number): number =>
  clampTo(stories, storyLimits(lay.ranges[kind].stories));

const held = (lay: Laying): number => fieldOf(lay.lot, lay.laid).held;

/**
 * How many like bars make a street side: the count whose length each, held within the band's
 * range, misses the side's length least in all (the fewest on a tie).
 */
function pieceCount(lengthM: number, range: [number, number]): number {
  let best = 1;
  let bestMiss = Infinity;
  const most = Math.max(1, Math.ceil(lengthM / Math.max(range[0], 1)));
  for (let count = 1; count <= most; count++) {
    const share = lengthM / count;
    const miss = count * Math.abs(clampTo(share, range) - share);
    if (miss < bestMiss - 1e-9) {
      best = count;
      bestMiss = miss;
    }
  }
  return best;
}

/**
 * Which end of a street side its bars start from: on a side across the front, the corner's end
 * (the left on a lot cornered both ways), else the seed's; on a side street, the front's.
 */
function anchorLow(lay: Laying, side: StreetSide): boolean {
  if (!side.alongX) return true;
  const corner = cornerSideOf(lay.lot);
  if (corner === 'left' || corner === 'both') return side.inward > 0;
  if (corner === 'right') return side.inward < 0;
  return rngFor('parts-anchor', ...keysOf(lay.input))() < 0.5;
}

/**
 * The street bars: along every street side, at the recipe's bar depth and stories (a front bar no
 * deeper than the rear yard leaves, where its range allows), the side split into like bars where
 * it is longer than the band's longest (`pieceCount`), laid from the end `anchorLow` names.
 */
function layStreetBars(lay: Laying): void {
  const range = lay.ranges['street-bar'];
  if (!shows(range)) return;
  // a street on the back first, so the front bar knows where the rear yard is
  const order = [...lay.sides].sort(
    (a, b) => Number(b.alongX && b.inward < 0) - Number(a.alongX && a.inward < 0)
  );
  const backSide = order.find((s) => s.alongX && s.inward < 0);
  const lotFront = lay.box.minY;
  const lotBack = lay.box.minY + lay.box.depth;
  const yard = rearYardDepth(lay.input.library, lay.box.depth);
  lay.rearLine = lotBack - yard;
  lay.frontBack = lotFront;
  for (const side of order) {
    const nth = lay.sides.indexOf(side);
    const record = sizeFor(lay, 'street-bar', nth);
    if (!record) return;
    // a front bar keeps the rear yard where its range allows
    let depth = clampTo(record.depthM, range.depthM);
    if (side.alongX && side.inward > 0)
      depth = clampTo(Math.min(depth, lay.rearLine - side.line), range.depthM);
    const stories = storiesIn(lay, 'street-bar', record.stories);
    const length = side.high - side.low;
    const count = pieceCount(length, range.widthM);
    const width = clampTo(length / count, range.widthM);
    const fromLow = anchorLow(lay, side);
    const back = side.inward > 0 ? side.line : side.line - depth;
    const pieces: LaidPart[] = [];
    for (let k = 0; k < count; k++) {
      const start = fromLow ? side.low + k * width : side.high - (k + 1) * width;
      pieces.push({
        kind: 'street-bar',
        widthM: width,
        depthM: depth,
        stories,
        onStories: 0,
        at: side.alongX ? [start, back] : [back, start],
        turned: !side.alongX,
        street: side.inward > 0 ? 'low' : 'high',
        reachM: Math.abs(side.line - side.outer),
        stopsAtM: null,
        from: record.buildingId
      });
    }
    lay.laid.push(...pieces);
    lay.barsBySide[nth] = pieces;
    if (side === backSide) lay.rearLine = side.line - depth - yard;
    if (side.alongX && side.inward > 0) lay.frontBack = Math.max(lay.frontBack, side.line + depth);
  }
}

/** The recipe's deep block on the main street side, at its place along it. */
function layDeepBlock(lay: Laying): void {
  const own = lay.recipe.find((p) => p.record.kind === 'deep-block');
  const range = lay.ranges['deep-block'];
  const side = lay.sides[0];
  if (!own || !shows(range) || !side) return;
  const room = side.alongX && side.inward > 0 ? lay.rearLine - side.line : Infinity;
  if (room < range.depthM[0]) return;
  const width = clampTo(own.record.widthM, range.widthM);
  const depth = clampTo(Math.min(own.record.depthM, room), range.depthM);
  const share = side.alongX ? own.place[0] : own.place[1];
  const length = side.high - side.low;
  const centre = side.low + share * length;
  const start = Math.min(
    Math.max(centre - width / 2, side.low),
    Math.max(side.low, side.high - width)
  );
  const back = side.inward > 0 ? side.line : side.line - depth;
  lay.laid.push({
    kind: 'deep-block',
    widthM: width,
    depthM: depth,
    stories: storiesIn(lay, 'deep-block', own.record.stories),
    onStories: 0,
    at: side.alongX ? [start, back] : [back, start],
    turned: !side.alongX,
    street: side.inward > 0 ? 'low' : 'high',
    reachM: Math.abs(side.line - side.outer),
    stopsAtM: null,
    from: own.record.buildingId
  });
}

/** The lot's extent along x over a band of y. */
function slabOf(lay: Laying, fromY: number, toY: number): { minX: number; maxX: number } | null {
  const strip = region([box(lay.box.minX - 1, fromY, lay.box.width + 2, toY - fromY)]);
  const inside = intersect(strip, region(lay.lot.rings));
  if (area(inside) < CRUMB_M2) return null;
  const b = boundsOf(inside);
  return { minX: b.minX, maxX: b.maxX };
}

const rearBarOf = (lay: Laying): LaidPart | undefined =>
  lay.laid.find((p) => p.kind === 'rear-bar');

/** A rear bar along the back, in front of the rear yard, across the lot. */
function layRearBar(lay: Laying, nth: number): boolean {
  if (rearBarOf(lay)) return false;
  if (lay.sides.some((s) => s.alongX && s.inward < 0)) return false;
  const range = lay.ranges['rear-bar'];
  const record = sizeFor(lay, 'rear-bar', nth);
  if (!record || !shows(range)) return false;
  const depth = clampTo(record.depthM, range.depthM);
  const front = lay.rearLine - depth;
  if (front < lay.frontBack) return false;
  const slab = slabOf(lay, front, lay.rearLine);
  if (!slab) return false;
  const width = clampTo(slab.maxX - slab.minX, range.widthM);
  lay.laid.push({
    kind: 'rear-bar',
    widthM: width,
    depthM: depth,
    stories: storiesIn(lay, 'rear-bar', record.stories),
    onStories: 0,
    at: [(slab.minX + slab.maxX) / 2 - width / 2, front],
    turned: false,
    street: null,
    reachM: 0,
    stopsAtM: null,
    from: record.buildingId
  });
  return true;
}

/** A side wing on one side, from the front bar's back to the rear bar or the rear yard. */
function layWing(lay: Laying, side: 'left' | 'right', record: PartRecord | null): boolean {
  if (!record) return false;
  const corner = cornerSideOf(lay.lot);
  if (corner === side || corner === 'both') return false;
  const taken = lay.laid.some(
    (p) =>
      p.kind === 'side-wing' && p.at[0] < lay.box.minX + lay.box.width / 2 === (side === 'left')
  );
  if (taken) return false;
  const range = lay.ranges['side-wing'];
  if (!shows(range)) return false;
  const rear = rearBarOf(lay);
  const end = rear ? rear.at[1] : lay.rearLine;
  const room = end - lay.frontBack;
  if (room < range.depthM[0]) return false;
  const run = clampTo(room, range.depthM);
  const slab = slabOf(lay, lay.frontBack, lay.frontBack + run);
  if (!slab) return false;
  const width = clampTo(record.widthM, range.widthM);
  lay.laid.push({
    kind: 'side-wing',
    widthM: width,
    depthM: run,
    stories: storiesIn(lay, 'side-wing', record.stories),
    onStories: 0,
    at: [side === 'left' ? slab.minX : slab.maxX - width, lay.frontBack],
    turned: false,
    street: null,
    reachM: 0,
    stopsAtM: null,
    from: record.buildingId
  });
  return true;
}

/** The parts that take a story more, short of the floor wanted. */
const RAISED: readonly PartKind[] = ['street-bar', 'deep-block', 'side-wing', 'rear-bar', 'tower'];

/** A region's middle by area, or null when it has none. */
function centroidOf(rings: Ring[]): Pt | null {
  let twice = 0;
  let x = 0;
  let y = 0;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      const cross = ax * by - bx * ay;
      twice += cross;
      x += (ax + bx) * cross;
      y += (ay + by) * cross;
    }
  return Math.abs(twice) < CRUMB_M2 ? null : [x / (3 * twice), y / (3 * twice)];
}

/** The room a base and a tower stand in: the lot's box from the front to the rear yard. */
const buildRoom = (lay: Laying): [number, number] => [
  lay.box.minY,
  Math.max(lay.rearLine, lay.frontBack)
];

/** A base over the lot's box in front of the rear yard, its stories from a real one. */
function layBase(lay: Laying): LaidPart | null {
  const known = lay.laid.find((p) => p.kind === 'base');
  if (known) return known;
  const range = lay.ranges.base;
  const record = sizeFor(lay, 'base');
  if (!record || !shows(range)) return null;
  const [front, back] = buildRoom(lay);
  const width = clampTo(lay.box.width, range.widthM);
  const base: LaidPart = {
    kind: 'base',
    widthM: width,
    depthM: clampTo(back - front, range.depthM),
    stories: storiesIn(lay, 'base', record.stories),
    onStories: 0,
    at: [lay.box.minX + (lay.box.width - width) / 2, front],
    turned: false,
    street: 'low',
    reachM: 0,
    stopsAtM: back,
    from: record.buildingId
  };
  lay.laid.push(base);
  return base;
}

/**
 * A tower of a real one's plate (kept: towers are not stretched), at the recipe's tower's place
 * or in the middle of the room in front of the rear yard, over the base if there is one. Its
 * stories are the real one's, or with `solve` the fewest that hold the floor wanted; outside its
 * band's p5 to p95 it is counted. False when the library has no tower or it misses the lot.
 */
function layTower(lay: Laying, solve: boolean): boolean {
  const range = lay.ranges.tower;
  const record = sizeFor(lay, 'tower');
  if (!record || !shows(range)) return false;
  const base = lay.laid.find((p) => p.kind === 'base');
  const [front, back] = buildRoom(lay);
  const width = clampTo(record.widthM, range.widthM);
  const depth = clampTo(record.depthM, range.depthM);
  const own = lay.recipe.find((p) => p.record.kind === 'tower');
  const placeAt = (middle: Pt): Pt => [
    within(middle[0], width, lay.box.minX, lay.box.minX + lay.box.width),
    within(middle[1], depth, front, back)
  ];
  const within = (middle: number, size: number, low: number, high: number): number =>
    high - low >= size
      ? Math.min(Math.max(middle - size / 2, low), high - size)
      : (low + high) / 2 - size / 2;
  // the recipe's tower's place (or the box's middle), unless the middle of the room in the lot
  // gives the tower more ground: a box's middle can fall outside an L or a curve
  const room = intersect(
    region(lay.lot.rings),
    region([box(lay.box.minX, front, lay.box.width, back - front)])
  );
  const groundAt = (at: Pt): number =>
    area(intersect(region([box(at[0], at[1], width, depth)]), room));
  const first = placeAt(
    own
      ? [lay.box.minX + own.place[0] * lay.box.width, lay.box.minY + own.place[1] * lay.box.depth]
      : [lay.box.minX + lay.box.width / 2, (front + back) / 2]
  );
  const middle = centroidOf(room);
  const second = middle ? placeAt(middle) : first;
  const at = groundAt(second) > groundAt(first) + CRUMB_M2 ? second : first;
  const [low, high] = storyLimits(range.stories);
  const tower: LaidPart = {
    kind: 'tower',
    widthM: width,
    depthM: depth,
    stories: storiesIn(lay, 'tower', record.stories),
    onStories: base ? base.stories : 0,
    at,
    turned: false,
    street: null,
    reachM: 0,
    stopsAtM: back,
    from: record.buildingId
  };
  lay.laid.push(tower);
  const index = lay.laid.length - 1;
  const heldAt = (stories: number): { held: number; ground: number } => {
    tower.stories = stories;
    const field = fieldOf(lay.lot, lay.laid);
    return { held: field.held, ground: area(field.grounds[index]) };
  };
  // at its band's p95 it is the tallest: what it stands on in the lot is its own ground
  const atHigh = heldAt(Math.max(high, tower.stories));
  if (atHigh.ground < CRUMB_M2) {
    lay.laid.pop();
    return false;
  }
  if (!solve) tower.stories = storiesIn(lay, 'tower', record.stories);
  // short at its p95, it stays there: the last resort raises it with the rest
  else if (atHigh.held < lay.wanted) tower.stories = high;
  else {
    // the fewest stories that hold the floor wanted (more stories never hold less)
    let fewest = tower.stories;
    let most = 1;
    while (most < fewest) {
      const middle = Math.floor((most + fewest) / 2);
      if (heldAt(middle).held >= lay.wanted) fewest = middle;
      else most = middle + 1;
    }
    tower.stories = fewest;
  }
  if (tower.stories > high || tower.stories < low) lay.passed.add('tower');
  return true;
}

/** Parts whose ground taller or earlier parts take whole (a bar shortened inside another) go. */
function dropHidden(lay: Laying): void {
  const { grounds } = fieldOf(lay.lot, lay.laid);
  // a base stays: what stands on it counts its stories
  const hidden = new Set(
    lay.laid.filter((p, i) => p.kind !== 'base' && area(grounds[i]) < CRUMB_M2)
  );
  if (!hidden.size) return;
  lay.laid = lay.laid.filter((p) => !hidden.has(p));
  lay.barsBySide = lay.barsBySide.map((bars) => bars.filter((p) => !hidden.has(p)));
}

/**
 * The parts that come down together: a street side's bars, one roof along the side; every other
 * part alone. Stepped tops are left out.
 */
function unitsOf(lay: Laying): LaidPart[][] {
  const inBars = new Set(lay.barsBySide.flat());
  const units = lay.barsBySide.filter((bars) => bars.length).map((bars) => [...bars]);
  for (const p of lay.laid) if (!inBars.has(p) && p.kind !== 'stepped-top') units.push([p]);
  return units.map((unit) => unit.filter((p) => lay.laid.includes(p))).filter((u) => u.length);
}

/**
 * The last floors trimmed to the floor wanted. While the floor over the wanted is at least the
 * ground of the smallest unit at the top (`unitsOf`), the units at the top come down a story,
 * smallest first, as long as the floor over covers their ground. Then the largest part of the
 * largest unit at the top gives its last story to a stepped top, the smallest real one (`stepOver`)
 * that keeps the floor wanted; with none, the floor stays over.
 */
function trim(lay: Laying): void {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const field = fieldOf(lay.lot, lay.laid);
    const over = field.held - lay.wanted;
    if (over <= 0) return;
    const groundOf = (p: LaidPart): number => area(field.grounds[lay.laid.indexOf(p)]);
    const units = unitsOf(lay);
    const top = Math.max(...units.flat().map(heightOf));
    const tops = units
      .filter((unit) => unit.some((p) => heightOf(p) === top))
      .map((unit, i) => ({ unit, i, ground: unit.reduce((s, p) => s + groundOf(p), 0) }))
      .filter((t) => t.ground >= CRUMB_M2)
      .sort((a, b) => a.ground - b.ground || a.i - b.i);
    if (!tops.length) return;
    // every top unit, smallest first, whose ground the floor over still covers comes down
    let left = over;
    let lowered = false;
    for (const t of tops) {
      if (left < t.ground || t.unit.some((p) => heightOf(p) === top && p.stories <= 1)) continue;
      for (const p of t.unit) {
        if (heightOf(p) !== top) continue;
        p.stories--;
        const [low] = storyLimits(lay.ranges[p.kind].stories);
        if (p.stories < low) lay.passed.add(p.kind);
      }
      left -= t.ground;
      lowered = true;
    }
    if (lowered) continue;
    if (over >= tops[0].ground) return;
    const largest = tops[tops.length - 1];
    const parts = largest.unit.filter((p) => heightOf(p) === top);
    if (parts.some((p) => p.stories <= 1)) return;
    const steps = stepOver(
      lay,
      parts,
      parts.map((p) => field.grounds[lay.laid.indexOf(p)]),
      largest.ground - over
    );
    if (!steps) return;
    for (const p of parts) p.stories--;
    lay.laid.push(...steps);
    return;
  }
}

/**
 * The smallest stepped tops on `parts` (a unit's parts at the top) whose ground in all is
 * `target` or more, or null: on each part, the part's width and one real stepped top's depth,
 * set back from the street face. Stepped tops are stretched, so they take the whole width and
 * leave no sliver beside them.
 */
function stepOver(
  lay: Laying,
  parts: LaidPart[],
  grounds: Ring[][],
  target: number
): LaidPart[] | null {
  const range = lay.ranges['stepped-top'];
  if (!shows(range)) return null;
  const records = recordsOf(lay.input.library, lay.band, 'stepped-top');
  const seen = new Set<number>();
  let best: { steps: LaidPart[]; ground: number } | null = null;
  for (const r of records) {
    const depth = clampTo(r.depthM, range.depthM);
    if (seen.has(depth)) continue;
    seen.add(depth);
    const steps: LaidPart[] = [];
    let ground = 0;
    for (const [k, part] of parts.entries()) {
      const width = clampTo(part.widthM, range.widthM);
      const room = part.depthM - (part.street ? PART_RULES.stepBackM : 0);
      if (width > part.widthM || depth > room) break;
      // at the far end of the part's depth from its street face; the high end with none
      const intoDepth = part.street === 'high' ? 0 : part.depthM - depth;
      const alongWidth = (part.widthM - width) / 2;
      const step: LaidPart = {
        kind: 'stepped-top',
        widthM: width,
        depthM: depth,
        stories: storiesIn(lay, 'stepped-top', 1),
        onStories: heightOf(part) - 1,
        at: part.turned
          ? [part.at[0] + intoDepth, part.at[1] + alongWidth]
          : [part.at[0] + alongWidth, part.at[1] + intoDepth],
        turned: part.turned,
        street: null,
        reachM: 0,
        stopsAtM: null,
        from: r.buildingId
      };
      steps.push(step);
      ground += area(intersect(groundOfPart(lay.lot, step), grounds[k]));
    }
    if (steps.length < parts.length || ground < target) continue;
    if (!best || ground < best.ground) best = { steps, ground };
  }
  return best ? best.steps : null;
}

/**
 * Plans the parts for one lot, or null when the library has nothing to pick from. In order: a
 * street bar along every street side (the recipe's depth and stories), the recipe's deep block,
 * wings and rear bar. Short of the floor wanted: more wings and a rear bar, keeping the rear
 * yard; then a story more on every bar, wing, block and tower up to its band's p95; then a base
 * and a tower; only then a part past its range. Over it: the rear bar, then the wings, then a
 * deep block dropped while the rest holds the floor, then the bars shortened towards their band's
 * p5 (`shortenBar`); then parts left with no ground of their own dropped and the last floors
 * trimmed (`trim`).
 */
export function planParts(input: StrategyInput): PartsPlan | null {
  const { lot, library } = input;
  const ranked = nearestLibrary(library, lot, input.homes, PICK_FROM);
  if (!ranked.length) return null;
  const source = ranked[Math.floor(rngFor('parts-pick', ...keysOf(input))() * ranked.length)];
  const wanted = floorWanted(input);
  const band = bandOf(wanted);
  const { parts: recipe, words } = recipePartsOf(source);
  const lay: Laying = {
    input,
    lot,
    box: extentsOf(lot),
    band,
    ranges: partRangesFor(library, band),
    wanted,
    recipe,
    sides: streetSidesOf(lot),
    laid: [],
    barsBySide: [],
    passed: new Set(),
    frontBack: 0,
    rearLine: 0
  };
  layStreetBars(lay);
  layDeepBlock(lay);
  const recipeWings = recipe
    .filter((p) => p.record.kind === 'side-wing')
    .map((p) => ({
      record: p.record,
      side: p.place[0] < 0.5 ? ('left' as const) : ('right' as const)
    }));
  if (recipe.some((p) => p.record.kind === 'rear-bar')) layRearBar(lay, 0);
  for (const wing of recipeWings) layWing(lay, wing.side, wing.record);
  if (recipe.some((p) => p.record.kind === 'base')) layBase(lay);
  if (recipe.some((p) => p.record.kind === 'tower')) layTower(lay, false);

  if (held(lay) < wanted) {
    // more wings and a rear bar, keeping the rear yard
    const wingRecord = sizeFor(lay, 'side-wing');
    for (const step of [
      () => layWing(lay, 'left', wingRecord),
      () => layWing(lay, 'right', wingRecord),
      () => layRearBar(lay, 0)
    ]) {
      if (held(lay) >= wanted) break;
      step();
    }
    // a story more on each, up to its band's p95
    for (let round = 0; round < MAX_ROUNDS && held(lay) < wanted; round++) {
      let raised = false;
      for (const p of lay.laid) {
        if (!RAISED.includes(p.kind)) continue;
        if (p.stories < storyLimits(lay.ranges[p.kind].stories)[1]) {
          p.stories++;
          raised = true;
        }
      }
      if (!raised) break;
    }
    if (held(lay) < wanted && !lay.laid.some((p) => p.kind === 'tower')) {
      layBase(lay);
      layTower(lay, true);
    }
    // the last resort: every bar, wing, block and tower a story more at a time, past its range
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const field = fieldOf(lot, lay.laid);
      if (field.held >= wanted) break;
      const raise = lay.laid
        .map((p, i) => ({ p, ground: area(field.grounds[i]) }))
        .filter((r) => RAISED.includes(r.p.kind));
      const gain = raise.reduce((sum, r) => sum + r.ground, 0);
      if (gain < CRUMB_M2) break;
      // each story more on all of them adds their ground, while none passes another
      const stories = Math.max(1, Math.ceil((wanted - field.held) / gain - 1e-9));
      for (const { p } of raise) {
        p.stories += stories;
        if (p.stories > storyLimits(lay.ranges[p.kind].stories)[1]) lay.passed.add(p.kind);
      }
    }
  } else {
    // lay less: the rear bar, then the wings, then a deep block (the next back in the order),
    // each while the rest holds the floor wanted
    for (const kind of ['rear-bar', 'side-wing', 'deep-block'] as const)
      for (let i = lay.laid.length - 1; i >= 0; i--) {
        if (lay.laid[i].kind !== kind) continue;
        const without = lay.laid.filter((_, k) => k !== i);
        if (fieldOf(lot, without).held >= wanted) lay.laid.splice(i, 1);
      }
    for (let side = 0; side < lay.sides.length; side++) shortenBar(lay, side);
  }
  dropHidden(lay);
  trim(lay);
  return {
    source: source.id,
    recipe: words,
    band,
    floorWantedM2: wanted,
    floorHeldM2: held(lay),
    rearYardM: rearYardDepth(library, lay.box.depth),
    laid: lay.laid,
    passed: [...lay.passed].sort()
  };
}

/**
 * Whether a street side's bars end, away from the end they start at, short of another street
 * side: a side across the front or back with a corner on at most one side, a side street on a
 * lot with no street at the back.
 */
function freeEnd(lay: Laying, side: StreetSide): boolean {
  if (side.alongX) return cornerSideOf(lay.lot) !== 'both';
  return !lay.sides.some((s) => s.alongX && s.inward < 0);
}

/**
 * A street side's bar shortened by the floor over the wanted, from the end its bars do not
 * start at (the main side first, then the others): whole bars of a repeated run dropped while the rest holds the floor wanted, then the
 * last one cut towards its band's p5, kept only while the floor wanted still has a place.
 */
function shortenBar(lay: Laying, sideIndex: number): void {
  const pieces = lay.barsBySide[sideIndex];
  if (!pieces?.length || !freeEnd(lay, lay.sides[sideIndex])) return;
  const range = lay.ranges['street-bar'].widthM;
  // what the side's bars keep clear of the other sides' bars, whatever their heights, in metres
  const others = lay.barsBySide.filter((_, k) => k !== sideIndex).flat();
  const othersGround = others.length ? union(...others.map((p) => groundOfPart(lay.lot, p))) : [];
  const clearOf = (bars: LaidPart[]): number => {
    const mine = union(...bars.map((p) => groundOfPart(lay.lot, p)));
    return area(othersGround.length ? difference(mine, othersGround) : mine) / bars[0].depthM;
  };
  for (let k = pieces.length - 1; k > 0; k--) {
    const without = lay.laid.filter((p) => p !== pieces[k]);
    if (fieldOf(lay.lot, without).held < lay.wanted) break;
    if (clearOf(pieces.slice(0, k)) < range[0]) break;
    lay.laid = without;
    pieces.pop();
  }
  const bar = pieces[pieces.length - 1];
  const over = held(lay) - lay.wanted;
  const perMetre = bar.depthM * heightOf(bar);
  if (over <= 0 || perMetre <= 0) return;
  const width = clampTo(bar.widthM - over / perMetre, range);
  if (width >= bar.widthM) return;
  const before = { widthM: bar.widthM, at: bar.at };
  const startsLow = anchorLow(lay, lay.sides[sideIndex]);
  const setWidth = (next: number): void => {
    const cut = before.widthM - next;
    bar.widthM = next;
    bar.at = startsLow
      ? before.at
      : bar.turned
        ? [before.at[0], before.at[1] + cut]
        : [before.at[0] + cut, before.at[1]];
  };
  setWidth(width);
  // the side keeps at least the band's p5 clear of the bars it meets
  for (let round = 0; round < 4; round++) {
    const own = clearOf(pieces);
    if (own >= range[0] - 1e-6 || bar.widthM >= before.widthM) break;
    setWidth(Math.min(before.widthM, bar.widthM + Math.max(range[0] - own, 1)));
  }
  if (held(lay) < lay.wanted) Object.assign(bar, before);
}

/**
 * Growth from parts (`planParts`): the parts laid as frame-aligned rectangles clipped to the lot,
 * one solid per column of the height field, then `cleanSolids`. Its sources are the recipe's
 * building and every building a part's size came from. Null when nothing is built.
 */
export const partsGrowth: Strategy = {
  id: 'parts',
  name: 'Growth from parts',
  run(input) {
    const plan = planParts(input);
    if (!plan) return null;
    const { columns } = fieldOf(input.lot, plan.laid);
    if (!columns.length) return null;
    const solids = cleanSolids(columnsToSolids({ columns }), input.lot.rings);
    if (!solids.length) return null;
    const sources = [plan.source, ...plan.laid.map((p) => p.from)];
    return { solids, sources: [...new Set(sources)].sort() };
  }
};
