/**
 * The page file's shapes part: the record joined to a dataset (docs/dev/history-page.md, "The
 * shapes: the page's own" and "Building the file"). Every lot the file names gets its ring, anchor
 * and tile roof; every building (a oneBuilding group once, on its first permit) a shape:
 * - by the survey: alone among the file's buildings on its lots, drawn completed on or before the
 *   survey day, and a tile building on its lots: the tile's rings, unioned per height;
 * - by the generator: otherwise, with homes and stories known, `generateForUnits` on its lots with
 *   the seed `fnv1a32(thing id)`, as the simulation masses a pipeline project;
 * - by the lot: with homes or stories unknown, no lot record or no massing, its lots' rings as a
 *   footprint (top 0, stories 0), never a box with height.
 */
import {
  areaD,
  EndType,
  FillRule,
  inflatePathsD,
  intersectD,
  JoinType,
  unionD,
  type PathD,
  type PathsD
} from 'clipper2-ts';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { fnv1a32, generateForUnits, type TypologyId } from '../../src/lib/generator';
import { FTF_M, GROUND_FTF_M } from '../../src/lib/generator/constants';
import { localFrame } from '../../src/lib/generator/geo';
import { groupHomes, homesBeforeDelivery } from '../../src/lib/history/count';
import { dayOfText, type DayText } from '../../src/lib/history/days';
import {
  ringOf,
  type EncodedRing,
  type HistoryFile,
  type HistoryRecord,
  type HistoryShapes,
  type NewBuilding
} from '../../src/lib/history/file';
import {
  LARGE_LOT_M2,
  lotAreaM2,
  lotContexts,
  planHistory,
  type HistoryPlan
} from '../../src/lib/history/lots';
import { COMPLETE_HOLD_DAYS } from '../../src/lib/map/timelapse/constants';
import { OPEN_DAY } from '../../src/lib/timelapse/time';
import {
  completionOf,
  mainPermitOf,
  mergeOneBuilding,
  oneBuildingGroup
} from '../../src/lib/history/phases';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';
import type { CampusLot } from './campus-lots';
import type { Outlives } from './outlives';
import type { TileParts, twinsOf } from './tiles';

/**
 * The day the tiles' buildings were surveyed: the first day of USGS 3DEP `CA_SanFrancisco_1_B23`'s
 * collection, "spring 2023", by NOAA's record of it (docs/dev/history-page.md, "Building the
 * file"); no end day is given. The earliest day is the safe one: a building finished after the
 * flight would otherwise take the shape of what stood there before.
 */
export const TILE_SURVEY_DAY: DayText = '2023-04-20';

type Shape = HistoryShapes['buildings'][string];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A [lng, lat] ring as whole decimetres east and north of `anchor`, delta-coded and open. */
export function encodeRing(ring: [number, number][], anchor: [number, number]): EncodedRing {
  const points: [number, number][] = [];
  for (const [lng, lat] of ring) {
    const x = Math.round((lng - anchor[0]) * M_PER_DEG_LNG * 10);
    const y = Math.round((lat - anchor[1]) * M_PER_DEG_LAT * 10);
    const last = points.at(-1);
    if (!last || last[0] !== x || last[1] !== y) points.push([x, y]);
  }
  while (
    points.length > 1 &&
    points[0][0] === points.at(-1)![0] &&
    points[0][1] === points.at(-1)![1]
  )
    points.pop();
  const out: number[] = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of points) {
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return out;
}

/** A lot's outer ring, [lng, lat], as the world draws a lot's footprint. */
export function lotRing(rec: ParcelRecord): [number, number][] {
  const frame = localFrame(rec.labelPoint);
  return rec.polygon[0].map(([x, y]) => frame.to(x, y));
}

/** The stories a height stands for, by the generator's floor heights. */
export function storiesOfHeight(topM: number): number {
  return Math.max(1, Math.round((topM - GROUND_FTF_M) / FTF_M) + 1);
}

/** The heights' typology, by `selectTypology`'s story bands (the lot's size not known here). */
function typologyOf(stories: number): TypologyId {
  if (stories >= 13) return 'tower';
  if (stories >= 8) return 'midrise';
  if (stories >= 5) return 'podium';
  if (stories === 4) return 'walkup';
  return 'plex';
}

/** Every lot the file names, sorted: its things' lots and the lots with facts. */
export function lotsOfRecord(r: HistoryRecord): string[] {
  const lots = new Set<string>();
  for (const p of r.projects) for (const t of p.things) for (const lot of t.lots) lots.add(lot);
  for (const l of r.lots) lots.add(l.lot);
  return [...lots].sort(cmp);
}

/** The lots the file names that the dataset has no record of: they get no ring (and see notes). */
export function lotsWithoutRing(r: HistoryRecord, lots: Map<string, ParcelRecord>): string[] {
  return lotsOfRecord(r).filter((lot) => !lots.has(lot));
}

export interface ShapedBuilding {
  /** The group as one building, under its first permit's id (as `planHistory` draws it). */
  building: NewBuilding;
  group: NewBuilding[];
}

/** Every building of the file, a oneBuilding group once, in the file's order. */
export function buildingsOfRecord(r: HistoryRecord): ShapedBuilding[] {
  const out: ShapedBuilding[] = [];
  for (const p of r.projects) {
    const done = new Set<string>();
    for (const t of p.things) {
      if (t.kind !== 'building' || done.has(t.id)) continue;
      const group = oneBuildingGroup(t, p.things);
      for (const member of group) done.add(member.id);
      out.push({ building: mergeOneBuilding(group, group[0].id), group });
    }
  }
  return out;
}

/** A building's homes for its massing: those counted, else those permitted. */
export function homesOf(group: NewBuilding[]): number | null {
  const counted = groupHomes(group).reduce((sum, c) => sum + c.homes, 0);
  if (counted > 0) return counted;
  return homesBeforeDelivery(mainPermitOf(group));
}

/** A part under this area is a sliver; the survey needs this much where no massing compares. */
export const MIN_PART_M2 = 20;
/** A sliver this far over the body is a needle (3 stories of `FTF_M`). */
export const NEEDLE_RISE_M = 3 * FTF_M;
/**
 * A massing more than this many times as tall as it is thick, whose largest piece is under
 * MASSING_NEEDLE_M2, is a needle: its lot's flat footprint and mark stand for it (ruling R86).
 */
export const MASSING_NEEDLE_RATIO = 10;
export const MASSING_NEEDLE_M2 = 100;
/**
 * A survey shape covers at least this share of the generator's footprint for its building. Half,
 * not a quarter: measured on the real file (17 December 2026), every survey from a quarter to a
 * half was strips along the lot's edges (neighbours' walls), and from just over a half the
 * buildings' bodies begin (docs/dev/history-page.md, "Building the file").
 */
export const SURVEY_SHARE = 0.5;
/** Where homes or stories are unknown, a survey's thickness (R71) is at least this, m. */
export const BODY_THICK_UNKNOWN_M = 3;
/** Otherwise, and on a lot with no building of the file, at least this thick, m. */
export const BODY_THICK_M = 2;
/** Under this, a part has no area. */
const NO_AREA_M2 = 0.01;
/**
 * Where homes are unknown or 0, the survey must cover this share of its building's lots, unless
 * the lots are under CAMPUS_LOTS_M2 together: on a campus the body found is one building of many
 * (ruling R66: 600 32nd Av, 50 Reardon, 1201 Illinois; 1351 3rd St covers 88% of its lot).
 */
export const LOTS_SHARE = 0.5;
export const CAMPUS_LOTS_M2 = 1000;

/** Metres east and north of `origin` by the plan's factors. */
const metresOf = (ring: [number, number][], origin: [number, number]): PathD =>
  ring.map(([lng, lat]) => ({
    x: (lng - origin[0]) * M_PER_DEG_LNG,
    y: (lat - origin[1]) * M_PER_DEG_LAT
  }));

/** The ground area rings cover together, m² (overlaps once). */
export function coveredM2(rings: PathD[]): number {
  if (rings.length === 0) return 0;
  return unionD(rings, [], FillRule.NonZero, 3).reduce((sum, path) => sum + areaD(path), 0);
}

/**
 * A piece's size: its area and its thickness, twice its area over its perimeter (about a strip's
 * width, and half a square's side).
 */
function sizeOf(path: PathD): { areaM2: number; thickM: number } {
  const areaM2 = Math.abs(areaD(path));
  let perimeter = 0;
  for (let i = 0; i < path.length; i++) {
    const [a, b] = [path[i], path[(i + 1) % path.length]];
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return { areaM2, thickM: perimeter > 0 ? (2 * areaM2) / perimeter : 0 };
}

/** Parts this close are one piece: tile parts that touch meet only to the tiles' rounding, m. */
const JOIN_GAP_M = 0.05;

/**
 * The ground of parts that touch or overlap, joined into pieces (a hole in a piece filled), in
 * metres around the first part's first point: a pitched roof the tiles cut into bands of height
 * is one piece again (ruling R64).
 */
function joinedPieces(parts: { ring: [number, number][] }[]): PathD[] {
  if (parts.length === 0) return [];
  const origin = parts[0].ring[0];
  const paths = parts
    .map((p) => metresOf(p.ring, origin))
    .map((path) => (areaD(path) < 0 ? [...path].reverse() : path));
  const grown = inflatePathsD(paths, JOIN_GAP_M, JoinType.Miter, EndType.Polygon, 2, 3);
  return inflatePathsD(grown, -JOIN_GAP_M, JoinType.Miter, EndType.Polygon, 2, 3).filter(
    (path) => areaD(path) > 0
  );
}

/**
 * The parts' measure: the largest joined piece's area (`joinedPieces`), and the greatest thickness
 * over every part and every joined piece of MIN_PART_M2 or more (ruling R71: a body beside a strip
 * it touches, or apart from larger thin bands, is still a body); null with no part.
 */
function largestOf(parts: { ring: [number, number][] }[]) {
  if (parts.length === 0) return null;
  const pieces = joinedPieces(parts).map(sizeOf);
  if (pieces.length === 0) return null;
  const origin = parts[0].ring[0];
  const own = parts.map((p) => sizeOf(metresOf(p.ring, origin)));
  const areaM2 = Math.max(...pieces.map((x) => x.areaM2));
  const thick = [...own, ...pieces].filter((x) => x.areaM2 >= MIN_PART_M2).map((x) => x.thickM);
  const largest = pieces.find((x) => x.areaM2 === areaM2)!;
  return { areaM2, thickM: thick.length > 0 ? Math.max(...thick) : largest.thickM };
}

/**
 * A body, not a sliver: a largest piece of MIN_PART_M2 or more and a part or piece of that size
 * `thickM` thick or more.
 */
const isBody = (largest: { areaM2: number; thickM: number } | null, thickM: number) =>
  largest !== null && largest.areaM2 >= MIN_PART_M2 && largest.thickM >= thickM;

const ringM2 = (ring: [number, number][]): number => {
  const path = metresOf(ring, ring[0]);
  return Math.abs(areaD(path));
};

/**
 * A lot's tile parts without those of no area, and without needles: parts under MIN_PART_M2
 * standing NEEDLE_RISE_M or more above the tallest part of MIN_PART_M2 or more.
 */
export function keptTileParts(parts: { ring: [number, number][]; topM: number }[]) {
  const sized = parts.map((p) => ({ ...p, areaM2: ringM2(p.ring) }));
  const withArea = sized.filter((p) => p.areaM2 >= NO_AREA_M2);
  const body = withArea.filter((p) => p.areaM2 >= MIN_PART_M2).map((p) => p.topM);
  const bodyTop = body.length > 0 ? Math.max(...body) : null;
  return withArea
    .filter(
      (p) => !(bodyTop !== null && p.areaM2 < MIN_PART_M2 && p.topM >= bodyTop + NEEDLE_RISE_M)
    )
    .map(({ ring, topM }) => ({ ring, topM }));
}

/** The buildings alone among the file's buildings on all their lots. */
function loneBuildings(buildings: ShapedBuilding[]): Set<string> {
  const onLot = new Map<string, Set<string>>();
  for (const { building } of buildings)
    for (const lot of building.lots) {
      const ids = onLot.get(lot) ?? new Set();
      ids.add(building.id);
      onLot.set(lot, ids);
    }
  return new Set(
    buildings
      .filter(({ building }) => building.lots.every((lot) => onLot.get(lot)!.size === 1))
      .map(({ building }) => building.id)
  );
}

/** A lot record's rings as clipper paths, in its own frame (metres around its label point). */
const pathsOf = (rec: ParcelRecord): PathsD =>
  rec.polygon.map((ring) => ring.map(([x, y]) => ({ x, y })));

const pathsM2 = (paths: PathsD): number => paths.reduce((sum, p) => sum + areaD(p), 0);

/** The direction of a ring's long side: the long side of its least-area bounding rectangle. */
function longAxis(ring: [number, number][]): { x: number; y: number } {
  let best = { area: Infinity, x: 1, y: 0 };
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    const length = Math.hypot(bx - ax, by - ay);
    if (length === 0) continue;
    const u = { x: (bx - ax) / length, y: (by - ay) / length };
    const along = ring.map(([x, y]) => x * u.x + y * u.y);
    const across = ring.map(([x, y]) => -x * u.y + y * u.x);
    const long = Math.max(...along) - Math.min(...along);
    const wide = Math.max(...across) - Math.min(...across);
    const area = long * wide;
    if (area < best.area - 1e-9) best = long >= wide ? { area, ...u } : { area, x: -u.y, y: u.x };
  }
  return { x: best.x, y: best.y };
}

/** The margin kept round each plot of a shared lot, m. */
const PLOT_MARGIN_M = 0.1;

/** A region cut in two across its long side, the first part `share` of its area. */
function halve(region: PathsD, share: number): [PathsD, PathsD] {
  const total = pathsM2(region);
  const points = region.flat();
  const u = longAxis(points.map(({ x, y }): [number, number] => [x, y]));
  const along = points.map(({ x, y }) => x * u.x + y * u.y);
  const across = points.map(({ x, y }) => -x * u.y + y * u.x);
  const [low, high] = [Math.min(...along) - 1, Math.max(...along) + 1];
  const [side0, side1] = [Math.min(...across) - 1, Math.max(...across) + 1];
  const strip = (from: number, to: number): PathsD => [
    [from, to, to, from].map((t, i) => {
      const s = i < 2 ? side0 : side1;
      return { x: t * u.x - s * u.y, y: t * u.y + s * u.x };
    })
  ];
  const part = (from: number, to: number) =>
    intersectD(region, strip(from, to), FillRule.NonZero, 3);
  let [a, z] = [low, high];
  for (let i = 0; i < 50; i++) {
    const mid = (a + z) / 2;
    if (pathsM2(part(low, mid)) < share * total) a = mid;
    else z = mid;
  }
  const cut = (a + z) / 2;
  return [part(low, cut), part(cut, high)];
}

/** Where to split `weights`, in order, into two groups as near equal as the order allows. */
function splitAt(weights: number[]): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let [best, bestGap, before] = [1, Infinity, 0];
  for (let k = 1; k < weights.length; k++) {
    before += weights[k - 1];
    const gap = Math.abs(total - 2 * before);
    if (gap < bestGap) [best, bestGap] = [k, gap];
  }
  return best;
}

/**
 * A lot cut among buildings with `weights` (their homes, in order by id): cut in two across the
 * long side of its least-area rectangle, the buildings split into two groups as near equal as
 * their order allows and each side's area in proportion to its group, then each part again the
 * same way until each holds one building. Each piece a lot record of the same id and frame.
 * Ours, not the record's.
 */
export function cutLot(rec: ParcelRecord, weights: number[]): ParcelRecord[] {
  const pieces: PathsD[] = [];
  const cut = (region: PathsD, part: number[]) => {
    if (part.length === 1) return void pieces.push(region);
    const k = splitAt(part);
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const [first, second] = halve(region, sum(part.slice(0, k)) / sum(part));
    cut(first, part.slice(0, k));
    cut(second, part.slice(k));
  };
  cut(unionD(pathsOf(rec), [], FillRule.EvenOdd, 3), weights);
  return pieces.map((whole) => {
    // A margin round each plot: plots meet at corners only one of them holds, and the file's
    // decimetres move a corner up to 0.07 m, which along a long cut overlaps its neighbour.
    const inset = inflatePathsD(whole, -PLOT_MARGIN_M, JoinType.Miter, EndType.Polygon, 2, 3);
    const piece = pathsM2(inset) > 0 ? inset : whole;
    return {
      ...rec,
      polygon: piece.map((path) => path.map(({ x, y }): [number, number] => [x, y])),
      areaM2: pathsM2(piece)
    };
  });
}

/** The days a building is drawn on its lots: its slots' windows, null when it has none. */
type Span = { from: number; to: number; completed: number | null };

function spansOf(plan: HistoryPlan): Map<string, Span> {
  const out = new Map<string, Span>();
  for (const b of plan.buildings) {
    if (b.shared || b.slots.length === 0) continue;
    out.set(b.id, {
      from: Math.min(...b.slots.map((s) => s.window[0])),
      to: Math.max(...b.slots.map((s) => s.window[1])),
      completed: b.completed
    });
  }
  return out;
}

/**
 * Two buildings stand or rise on a lot at the same time: their spans meet, and not only in the
 * COMPLETE_HOLD_DAYS after the earlier-ending one's completion (a hand-over: they follow).
 */
export function together(a: Span, b: Span): boolean {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  if (!(to > from)) return false;
  const first = a.to <= b.to ? a : b;
  return !(
    first.completed !== null &&
    from >= first.completed &&
    to <= first.completed + COMPLETE_HOLD_DAYS
  );
}

/** Per lot, the groups of buildings on it that stand together, each sorted by id. */
function sharingOf(buildings: ShapedBuilding[], spans: Map<string, Span>): Map<string, string[][]> {
  const onLot = new Map<string, string[]>();
  for (const { building } of buildings) {
    if (!spans.has(building.id)) continue;
    for (const lot of building.lots) onLot.set(lot, [...(onLot.get(lot) ?? []), building.id]);
  }
  const out = new Map<string, string[][]>();
  for (const [lot, ids] of onLot) {
    const sorted = [...new Set(ids)].sort(cmp);
    const groupOf = new Map(sorted.map((id) => [id, id]));
    const root = (id: string): string => (groupOf.get(id) === id ? id : root(groupOf.get(id)!));
    for (let i = 0; i < sorted.length; i++)
      for (let j = i + 1; j < sorted.length; j++)
        if (together(spans.get(sorted[i])!, spans.get(sorted[j])!))
          groupOf.set(root(sorted[j]), root(sorted[i]));
    const groups = new Map<string, string[]>();
    for (const id of sorted) groups.set(root(id), [...(groups.get(root(id)) ?? []), id]);
    const shared = [...groups.values()].filter((g) => g.length > 1);
    if (shared.length > 0) out.set(lot, shared);
  }
  return new Map([...out].sort(([a], [b]) => cmp(a, b)));
}

export interface ShapeNotes {
  /** Lots the file names with no ring: no record in the dataset, or a ring that collapses. */
  lotsWithoutRing: string[];
  generatorErrors: { id: string; message: string }[];
  /** Every lone building completed by the survey day with tile parts: the survey's cover. */
  surveyShares: {
    id: string;
    surveyM2: number;
    generatorM2: number | null;
    /** The area of its lots together. */
    lotsM2: number;
    /** The largest piece of its kept parts joined: its area and thickness. */
    largestM2: number;
    thickM: number;
    taken: boolean;
  }[];
  /** Lots whose tile parts were left: none usable, or a building's survey refused. */
  sliverLots: string[];
  sharedLots: { lot: string; buildings: string[] }[];
  /** The hand list's lots counted shared (ruling R81). */
  campusLots: CampusLot[];
  /** The hand list's entries (R85), each with the demolitions it names in the file. */
  outlives: (Outlives & { ids: string[] })[];
  /** Massings refused as needles (R86): their height, thickness and largest piece. */
  needles: { id: string; topM: number; thickM: number; areaM2: number }[];
  /** Lots whose tile building the tiles also give under other lot ids, hidden with them (W3). */
  twins: { lot: string; twins: string[] }[];
  /** Lots outside the file holding a copy of a lot's boxes and boxes of their own: not hidden. */
  twinsApart: { lot: string; outside: string }[];
}

type Generate = typeof generateForUnits;

/** The generator's massing as a shape around `anchor`, or a note and null. */
function massed(
  id: string,
  records: ParcelRecord[],
  homes: number,
  stories: number,
  anchor: [number, number],
  generate: Generate,
  notes: ShapeNotes
): Shape | null {
  let built: ReturnType<Generate>;
  try {
    built = generate(records, homes, stories, fnv1a32(id), stories);
  } catch (err) {
    notes.generatorErrors.push({ id, message: (err as Error).message });
    return null;
  }
  if (built === null) return null;
  const parts = built.parts
    .map((p) => ({ ring: encodeRing(p.footprint, anchor), topM: p.topM }))
    .filter((p) => p.ring.length >= 6);
  return parts.length > 0
    ? { by: 'generator', typology: built.typology, stories: built.stories, parts }
    : null;
}

/** The massing, unless it is a needle (R86): then null, and a note. */
function unlessNeedle(
  id: string,
  shape: Shape | null,
  anchor: [number, number],
  notes: ShapeNotes
): Shape | null {
  if (shape === null) return null;
  const size = largestOf(shape.parts.map((p) => ({ ring: ringOf(p.ring, anchor) })));
  const topM = Math.max(...shape.parts.map((p) => p.topM));
  if (size === null || topM <= MASSING_NEEDLE_RATIO * size.thickM) return shape;
  if (size.areaM2 >= MASSING_NEEDLE_M2) return shape;
  notes.needles.push({ id, topM, thickM: size.thickM, areaM2: size.areaM2 });
  return null;
}

/** A site's rings as a footprint: a whole lot's outer ring, a piece's every ring. */
function footprintOf(site: ParcelRecord[], whole: Set<ParcelRecord>, anchor: [number, number]) {
  const parts = site
    .flatMap((rec) => {
      const frame = localFrame(rec.labelPoint);
      const rings = whole.has(rec) ? [rec.polygon[0]] : rec.polygon;
      return rings.map((ring) => ring.map(([x, y]) => frame.to(x, y)));
    })
    .map((ring) => ({ ring: encodeRing(ring, anchor), topM: 0 }))
    .filter((p) => p.ring.length >= 6);
  return parts.length > 0
    ? ({ by: 'lot', typology: 'walkup', stories: 0, parts } satisfies Shape)
    : null;
}

/**
 * The shapes part of the page file for record `r` on the dataset `version`, with notes for the
 * report. The lots' part comes first (the tile roofs decide the days `planHistory` gives), then
 * the buildings: the survey's, else the generator's on their site (a lot shared with buildings
 * standing at the same time is cut among them), else a footprint.
 */
export function shapesOf(
  r: HistoryRecord,
  lots: Map<string, ParcelRecord>,
  tiles: TileParts,
  version: string,
  opts: {
    surveyDay?: DayText;
    generate?: Generate;
    campus?: CampusLot[];
    outlives?: Outlives[];
    /** The tiles' twins of the file's lots (`tileTwins`). */
    twins?: ReturnType<typeof twinsOf>;
  } = {}
): { shapes: HistoryShapes; notes: ShapeNotes } {
  const surveyDay = opts.surveyDay ?? TILE_SURVEY_DAY;
  const generate = opts.generate ?? generateForUnits;
  const notes: ShapeNotes = {
    lotsWithoutRing: [],
    generatorErrors: [],
    surveyShares: [],
    sliverLots: [],
    sharedLots: [],
    campusLots: [],
    outlives: [],
    needles: [],
    twins: [],
    twinsApart: opts.twins?.apart ?? []
  };
  const shapes: HistoryShapes = {
    datasetVersion: version,
    tileSurveyDay: surveyDay,
    lots: {},
    buildings: {}
  };
  // A lot's roof: its kept parts' top, where their largest joined piece is a body (3 m thick
  // where every building of the file on it has homes or stories unknown, else 2 m: ruling R67),
  // whatever shape its building takes. Only a lot of slivers has none.
  const known = (n: number | null): n is number => n !== null && n > 0;
  const allBuildings = buildingsOfRecord(r);
  const withBuilding = new Set<string>();
  const knownOn = new Set<string>();
  for (const { building: b, group } of allBuildings)
    for (const lot of b.lots) {
      withBuilding.add(lot);
      if (known(homesOf(group)) && known(b.stories)) knownOn.add(lot);
    }
  const unknownOn = new Set([...withBuilding].filter((lot) => !knownOn.has(lot)));
  const kept = new Map<string, { ring: [number, number][]; topM: number }[]>();
  for (const lot of lotsOfRecord(r)) {
    const rec = lots.get(lot);
    const ring = rec ? encodeRing(lotRing(rec), rec.labelPoint) : [];
    if (!rec || ring.length < 6) {
      notes.lotsWithoutRing.push(lot);
      continue;
    }
    const parts = keptTileParts(tiles.get(lot) ?? []);
    const floor = unknownOn.has(lot) ? BODY_THICK_UNKNOWN_M : BODY_THICK_M;
    const roofed = isBody(largestOf(parts), floor);
    if (roofed) kept.set(lot, parts);
    else if ((tiles.get(lot) ?? []).length > 0) notes.sliverLots.push(lot);
    shapes.lots[lot] = {
      ring,
      anchor: rec.labelPoint,
      tileTopM: roofed ? Math.max(...parts.map((p) => p.topM)) : null
    };
    const twins = opts.twins?.twins.get(lot);
    if (twins) {
      shapes.lots[lot].twins = twins;
      notes.twins.push({ lot, twins });
    }
  }

  // The survey: a lone building completed by the survey day whose lots' kept parts are its body.
  const buildings = allBuildings.filter(({ building }) => shapes.lots[building.lots[0]]);
  const lone = loneBuildings(allBuildings);
  const day = dayOfText(surveyDay);
  const recordsOf = (b: NewBuilding) =>
    b.lots.filter((lot) => lots.has(lot)).map((lot) => lots.get(lot)!);
  const byId = new Map<string, Shape>();
  const surveyed = new Set<string>();
  for (const { building: b, group } of buildings) {
    const completed = completionOf(b);
    const parts = b.lots.flatMap((lot) => kept.get(lot) ?? []);
    if (!lone.has(b.id) || completed === null || completed > day || parts.length === 0) continue;
    const anchor = lots.get(b.lots[0])!.labelPoint;
    const surveyM2 = coveredM2(parts.map((p) => metresOf(p.ring, anchor)));
    const largest = largestOf(parts)!;
    const homes = homesOf(group);
    const generated =
      known(homes) && known(b.stories)
        ? massed(b.id, recordsOf(b), homes, b.stories, anchor, generate, notes)
        : null;
    const generatorM2 = generated
      ? coveredM2(generated.parts.map((p) => metresOf(ringOf(p.ring, anchor), anchor)))
      : null;
    // With a massing to compare: half its footprint, and a piece 2 m thick. Without: a body;
    // with homes unknown or 0, also half its lots, or lots under CAMPUS_LOTS_M2 (ruling R66).
    const lotsM2 = recordsOf(b).reduce((sum, rec) => sum + rec.areaM2, 0);
    const campus = !known(homes) && lotsM2 >= CAMPUS_LOTS_M2 && surveyM2 < LOTS_SHARE * lotsM2;
    const taken =
      generatorM2 !== null
        ? surveyM2 >= SURVEY_SHARE * generatorM2 && isBody(largest, BODY_THICK_M)
        : isBody(largest, BODY_THICK_UNKNOWN_M) && !campus;
    notes.surveyShares.push({
      id: b.id,
      surveyM2,
      generatorM2,
      lotsM2,
      largestM2: largest.areaM2,
      thickM: largest.thickM,
      taken
    });
    surveyed.add(b.id);
    if (taken) {
      const encoded = parts
        .map((p) => ({ ring: encodeRing(p.ring, anchor), topM: p.topM }))
        .filter((p) => p.ring.length >= 6);
      const stories = b.stories ?? storiesOfHeight(Math.max(...encoded.map((p) => p.topM)));
      byId.set(b.id, { by: 'survey', typology: typologyOf(stories), stories, parts: encoded });
      continue;
    }
    // Refused as its shape, the survey keeps its lot's roof: the map hides the tile building
    // until the hand-over.
    const whole = new Set(recordsOf(b));
    const shape =
      unlessNeedle(b.id, generated, anchor, notes) ?? footprintOf(recordsOf(b), whole, anchor);
    if (shape) byId.set(b.id, shape);
  }

  // Ruling R85: the hand list's buildings outlive the demolitions it names, before the sharing
  // (which buildings stand together) is read.
  const outlives = outlivesOf(r, opts.outlives ?? []);
  if (outlives.length > 0) {
    shapes.outlives = Object.fromEntries(outlives.map((o) => [o.building, o.ids]));
    notes.outlives = outlives;
  }

  // Sharing, by the days planHistory gives on the lots' part, every building taken as solid: no
  // shape is known yet, and which buildings stand together is the record's, not the drawing's
  // (a flat building hides no tile building, ruling R65, but still stands on its lot).
  const plan = planHistory({ record: r, shapes: { ...shapes, buildings: {} } }, { allSolid: true });
  const sharing = sharingOf(buildings, spansOf(plan));
  const pieceOf = new Map<string, ParcelRecord>();
  for (const [lot, groups] of sharing)
    for (const ids of groups) {
      notes.sharedLots.push({ lot, buildings: ids });
      const homes = ids.map((id) => {
        const found = buildings.find((s) => s.building.id === id)!;
        return homesOf(found.group);
      });
      const weights = homes.every(known) ? homes : ids.map(() => 1);
      cutLot(lots.get(lot)!, weights).forEach((piece, k) => pieceOf.set(`${ids[k]}|${lot}`, piece));
    }

  for (const { building: b, group } of buildings) {
    if (surveyed.has(b.id)) continue;
    const anchor = lots.get(b.lots[0])!.labelPoint;
    const whole = new Set<ParcelRecord>();
    const site = b.lots
      .filter((lot) => lots.has(lot))
      .map((lot) => {
        const piece = pieceOf.get(`${b.id}|${lot}`);
        if (piece) return piece;
        whole.add(lots.get(lot)!);
        return lots.get(lot)!;
      });
    const homes = homesOf(group);
    const generated =
      known(homes) && known(b.stories)
        ? massed(b.id, site, homes, b.stories, anchor, generate, notes)
        : null;
    const shape = unlessNeedle(b.id, generated, anchor, notes) ?? footprintOf(site, whole, anchor);
    if (shape) byId.set(b.id, shape);
  }
  for (const [id, shape] of [...byId].sort(([a], [b]) => cmp(a, b))) shapes.buildings[id] = shape;
  notes.sliverLots = [...new Set(notes.sliverLots)].sort(cmp);
  // Ruling R81: the hand list's lots count as shared; an entry whose lot is not in the file is
  // refused, so the list cannot go stale unseen.
  for (const c of opts.campus ?? []) {
    const entry = shapes.lots[c.lot];
    if (!entry)
      throw new Error(`history shapes: campus lot ${c.lot} (${c.address}) is not in the file`);
    const areaM2 = lotAreaM2(entry.ring);
    if (areaM2 <= LARGE_LOT_M2)
      throw new Error(
        `history shapes: campus lot ${c.lot} (${c.address}) is ${Math.round(areaM2)} m², ` +
          `not over ${LARGE_LOT_M2}`
      );
    entry.shared = true;
    notes.campusLots.push(c);
  }
  // Ruling R85: an entry must change something; without it, its demolitions end the building.
  if (shapes.outlives) {
    const without = { ...shapes };
    delete without.outlives;
    const contexts = lotContexts({ record: r, shapes: without });
    for (const o of outlives) {
      const s = [...contexts.values()]
        .flatMap((c) => c.story.buildings)
        .find((x) => x.members.includes(o.building));
      if (!s)
        throw new Error(`history shapes: ${o.building} (${o.address}) has no story on its lots`);
      const ends = s.lots
        .flatMap((lot) => contexts.get(lot)!.story.removals)
        .some((x) => x.day === s.end && o.ids.includes(x.thing!));
      if (!ends)
        throw new Error(
          `history shapes: ${o.building} (${o.address}): ${o.demolitions} ends nothing`
        );
    }
    // Ruling R87: an entry that stays drawn keeps its own, solid shape, and would hand over
    // without the mark.
    for (const o of outlives.filter((x) => x.staysDrawn)) {
      const s = [...lotContexts({ record: r, shapes }).values()]
        .flatMap((c) => c.story.buildings)
        .find((x) => x.members.includes(o.building))!;
      const shape = shapes.buildings[s.id];
      if (!shape || shape.by === 'lot')
        throw new Error(
          `history shapes: ${o.building} (${o.address}) has no shape of its own to keep drawn`
        );
      if (s.drawnUntil >= (s.end ?? OPEN_DAY))
        throw new Error(
          `history shapes: ${o.building} (${o.address}) would not hand over: keeping it drawn ` +
            'changes nothing'
        );
      shape.staysDrawn = true;
    }
  }
  return { shapes, notes };
}

/**
 * The hand list's entries (R85) with the demolitions each names: those on the building's lots
 * whose id, project or project's address is the entry's. Refused when the building is not in the
 * record, or no such demolition is.
 */
function outlivesOf(r: HistoryRecord, list: Outlives[]): (Outlives & { ids: string[] })[] {
  const things = r.projects.flatMap((p) => p.things.map((t) => ({ t, name: p.name })));
  return list.map((o) => {
    const b = things.find(({ t }) => t.kind === 'building' && t.id === o.building)?.t;
    if (!b)
      throw new Error(
        `history shapes: outliving building ${o.building} (${o.address}) is not in the file`
      );
    const ids = things
      .filter(
        ({ t, name }) =>
          t.kind === 'demolition' &&
          t.lots.some((lot) => b.lots.includes(lot)) &&
          (t.id === o.demolitions || t.project === o.demolitions || name === o.demolitions)
      )
      .map(({ t }) => t.id)
      .sort(cmp);
    if (ids.length === 0)
      throw new Error(
        `history shapes: no demolition ${o.demolitions} on the lots of ${o.building} (${o.address})`
      );
    if (ids.length !== o.count)
      throw new Error(
        `history shapes: ${o.demolitions} names ${ids.length} demolitions on the lots of ` +
          `${o.building} (${o.address}), not ${o.count}`
      );
    return { ...o, ids };
  });
}

/** The shapes part of the page file for record `r` on the dataset `version`. */
export function buildShapes(
  r: HistoryRecord,
  lots: Map<string, ParcelRecord>,
  tiles: TileParts,
  version: string,
  surveyDay: DayText = TILE_SURVEY_DAY
): HistoryShapes {
  return shapesOf(r, lots, tiles, version, { surveyDay }).shapes;
}

/**
 * Pairs of buildings that stand on a lot at the same time (by `planHistory`), with the ground
 * area their shapes share, m², largest first.
 */
export function overlapsOf(
  f: HistoryFile,
  plan: HistoryPlan = planHistory(f)
): { lot: string; a: string; b: string; areaM2: number }[] {
  const spans = spansOf(plan);
  const onLot = new Map<string, string[]>();
  for (const b of plan.buildings)
    if (spans.has(b.id) && f.shapes.buildings[b.id])
      for (const lot of b.lots) onLot.set(lot, [...(onLot.get(lot) ?? []), b.id]);
  const lotOf = new Map(plan.buildings.map((b) => [b.id, b.lots[0]]));
  const out: { lot: string; a: string; b: string; areaM2: number }[] = [];
  for (const [lot, ids] of onLot) {
    const origin = f.shapes.lots[lot]?.anchor;
    if (!origin) continue;
    const ground = (id: string) => {
      const anchor = f.shapes.lots[lotOf.get(id)!].anchor;
      const rings = f.shapes.buildings[id].parts.map((p) =>
        metresOf(ringOf(p.ring, anchor), origin)
      );
      return unionD(rings, [], FillRule.NonZero, 3);
    };
    const sorted = [...new Set(ids)].sort(cmp);
    for (let i = 0; i < sorted.length; i++)
      for (let j = i + 1; j < sorted.length; j++) {
        if (!together(spans.get(sorted[i])!, spans.get(sorted[j])!)) continue;
        const areaM2 = pathsM2(
          intersectD(ground(sorted[i]), ground(sorted[j]), FillRule.NonZero, 3)
        );
        out.push({ lot, a: sorted[i], b: sorted[j], areaM2 });
      }
  }
  return out.sort((x, y) => y.areaM2 - x.areaM2 || cmp(x.lot, y.lot));
}

/** A survey height this many stories from the permit's is listed as far apart. */
export const FAR_APART_STORIES = 3;

export interface HeightBeside {
  id: string;
  /** The permit's stories. */
  stories: number;
  /** The tile's top over the building's lots, metres. */
  tileTopM: number;
  /** The stories that height stands for (`storiesOfHeight`). */
  tileStories: number;
}

/** Each building with stories whose lots hold a tile building, by the survey or after it. */
export function heightsBeside(
  r: HistoryRecord,
  shapes: HistoryShapes
): { survey: HeightBeside[]; afterSurvey: HeightBeside[] } {
  const surveyDay = dayOfText(shapes.tileSurveyDay);
  const survey: HeightBeside[] = [];
  const afterSurvey: HeightBeside[] = [];
  for (const { building: b } of buildingsOfRecord(r)) {
    const tops = b.lots
      .map((lot) => shapes.lots[lot]?.tileTopM ?? null)
      .filter((t): t is number => t !== null);
    if (b.stories === null || b.stories <= 0 || tops.length === 0) continue;
    const tileTopM = Math.max(...tops);
    const row = { id: b.id, stories: b.stories, tileTopM, tileStories: storiesOfHeight(tileTopM) };
    const completed = completionOf(b);
    if (shapes.buildings[b.id]?.by === 'survey') survey.push(row);
    else if (completed !== null && completed > surveyDay) afterSurvey.push(row);
  }
  return { survey, afterSurvey };
}

function table(head: string[], rows: (string | number)[][]): string[] {
  const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  return [
    line(head),
    line(head.map((_, i) => (i === 0 ? '---' : '---:'))),
    ...rows.map((row) =>
      line(row.map((c) => (typeof c === 'number' ? c.toLocaleString('en-US') : c)))
    )
  ];
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** The shapes' own report: the survey beside the permits and the massing, shared lots, faults. */
export function shapesReport(
  r: HistoryRecord,
  shapes: HistoryShapes,
  notes: ShapeNotes,
  overlaps: { lot: string; a: string; b: string; areaM2: number }[]
): string {
  const { survey, afterSurvey } = heightsBeside(r, shapes);
  const gap = (h: HeightBeside) => h.tileStories - h.stories;
  const far = survey
    .filter((h) => Math.abs(gap(h)) >= FAR_APART_STORIES)
    .sort((a, b) => Math.abs(gap(b)) - Math.abs(gap(a)) || cmp(a.id, b.id));
  const rows = (list: HeightBeside[]) =>
    list.map((h) => [h.id, h.stories, h.tileTopM, h.tileStories, gap(h)]);
  const refused = notes.surveyShares.filter((s) => !s.taken);
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const bySize = new Map<number, number>();
  for (const s of notes.sharedLots)
    bySize.set(s.buildings.length, (bySize.get(s.buildings.length) ?? 0) + 1);
  return [
    '## Shapes beside the survey',
    '',
    `Survey day ${shapes.tileSurveyDay}; dataset ${shapes.datasetVersion}. Stories from a height: ${GROUND_FTF_M} m, then ${FTF_M} m a floor. A survey shape needs its kept tile parts (none of no area, no sliver under ${MIN_PART_M2} m² standing ${round1(NEEDLE_RISE_M)} m over the body) to cover ${SURVEY_SHARE} of the generator's footprint with a thickness of ${BODY_THICK_M} m, or, where homes or stories are unknown, a largest joined piece of ${MIN_PART_M2} m² with a thickness of ${BODY_THICK_UNKNOWN_M} m and parts over ${LOTS_SHARE} of its lots' area where the lots hold ${CAMPUS_LOTS_M2} m² or more (thickness: twice the area over the perimeter, the greatest over every part and joined piece of ${MIN_PART_M2} m² or more; parts that touch are joined). A lot has a tile roof where its largest joined piece is ${MIN_PART_M2} m² and its thickness ${BODY_THICK_UNKNOWN_M} m (where every building of the file on it has homes or stories unknown) or ${BODY_THICK_M} m, whatever shape its building takes. The lots of a hand list, where a new building is a small part of what stands there, count as shared (ruling R81).`,
    '',
    ...table(
      ['Buildings', 'Count', 'Median stories, survey less permit'],
      [
        ['Survey shapes with the permit’s stories', survey.length, median(survey.map(gap))],
        [`Of them ${FAR_APART_STORIES} or more stories apart`, far.length, median(far.map(gap))],
        [
          'Completed after the survey, a tile building on their lots',
          afterSurvey.length,
          median(afterSurvey.map(gap))
        ],
        ['Survey refused: too little of the building or its lots, or too thin', refused.length, ''],
        ['Lots whose tile parts are left (no tile roof)', notes.sliverLots.length, '']
      ]
    ),
    '',
    `### Survey shapes ${FAR_APART_STORIES} or more stories from the permit`,
    '',
    ...table(['Building', 'Permit stories', 'Tile top m', 'Tile stories', 'Apart'], rows(far)),
    '',
    '### Survey refused',
    '',
    ...table(
      ['Building', 'Survey m²', 'Lots m²', 'Generator m²', 'Share', 'Largest part m²', 'Thick m'],
      refused.map((s) => [
        s.id,
        round1(s.surveyM2),
        round1(s.lotsM2),
        s.generatorM2 === null ? '' : round1(s.generatorM2),
        s.generatorM2 ? round1((100 * s.surveyM2) / s.generatorM2) / 100 : '',
        round1(s.largestM2),
        round1(s.thickM)
      ])
    ),
    '',
    `### Campuses counted shared (ruling R81): ${notes.campusLots.length}`,
    '',
    ...table(
      ['Lot', 'Address', 'Reason'],
      notes.campusLots.map((c) => [c.lot, c.address, c.reason])
    ),
    '',
    `### Buildings a neighbour's demolition does not end (ruling R85): ${notes.outlives.length}`,
    '',
    ...table(
      ['Building', 'Address', 'Demolitions', 'Reason'],
      notes.outlives.map((o) => [
        o.building,
        o.address,
        `${o.demolitions} (${o.ids.length})`,
        o.reason
      ])
    ),
    '',
    `### Lots whose tile building also stands under another lot id: ${notes.twins.length} hidden with their twins, ${notes.twinsApart.length} left apart`,
    '',
    'A twin holds only copies of its lot’s boxes and is hidden with it; a lot apart also holds boxes of its own, and stays.',
    '',
    ...table(
      ['Lot', 'Lot outside the file', 'Hidden with it'],
      [
        ...notes.twins.flatMap((t) => t.twins.map((twin) => [t.lot, twin, 'yes'])),
        ...notes.twinsApart.map((a) => [a.lot, a.outside, 'no'])
      ]
    ),
    '',
    `### Massings refused as needles (ruling R86): ${notes.needles.length}`,
    '',
    ...table(
      ['Building', 'Top, m', 'Thick, m', 'Largest piece, m²'],
      notes.needles.map((x) => [x.id, round1(x.topM), round1(x.thickM), round1(x.areaM2)])
    ),
    '',
    `### Shared lots: ${notes.sharedLots.length}`,
    '',
    'Lots cut among buildings that stand or rise on them at the same time; the places within a lot are ours, not the record’s.',
    '',
    ...table(
      ['Buildings on the lot', 'Lots'],
      [...bySize].sort(([a], [b]) => a - b).map(([n, lots]) => [String(n), lots])
    ),
    '',
    '### Largest overlaps left between buildings standing together',
    '',
    ...table(
      ['Lot', 'Building', 'Building', 'm²'],
      overlaps.slice(0, 10).map((o) => [o.lot, o.a, o.b, round1(o.areaM2)])
    ),
    '',
    `### Generator errors: ${notes.generatorErrors.length}`,
    '',
    notes.generatorErrors.length > 0
      ? notes.generatorErrors.map((e) => `- ${e.id}: ${e.message}`).join('\n')
      : 'None.',
    '',
    `### Lots the file names with no ring: ${notes.lotsWithoutRing.length}`,
    '',
    notes.lotsWithoutRing.length > 0 ? notes.lotsWithoutRing.join(', ') : 'None.',
    ''
  ].join('\n');
}
