import { parseCsvText } from '../../reference/lib/csv';
import { lockedEntry, lockedFile } from '../lib/sources';
import { blockOf } from '../lib/form';
import type { LotChange, LotRow } from './facts';
import { cmp } from '../lib/order';

/**
 * The City's parcel file as land lots and the changes among them, with today's height limits and
 * the ground area of today's outlines.
 */

/** A row of datasf-parcel-attrs, as its CSV writes it. */
export interface ParcelRow {
  mapblklot: string;
  blklot: string;
  active: string;
  zoning_code: string;
  date_rec_add: string;
  date_rec_drop: string;
  centroid_latitude: string;
  centroid_longitude: string;
}

/** A polygon of datasf-height-bulk: polygons[p][r] is one ring of [lng, lat] pairs. */
export interface HeightDistrict {
  gen_hght: string;
  polygons: number[][][][];
}

/** The height codes for open space and special height districts, which are no height. */
const NO_HEIGHT = new Set([0, 4444, 9999]);
/**
 * A change that drops more lots than this is a district drawn again, not lots combined for one
 * project: it is no combination, and no walk back through the changes goes past it.
 */
export const MOST_LOTS_COMBINED = 20;
const APART_METRES = 2;
const METRES_A_DEGREE = 111_320;
const SQFT_A_SQUARE_METRE = 1 / 0.3048 ** 2;

const dayOf = (stamp: string): string | null => (stamp === '' ? null : stamp.slice(0, 10));
const rounded = (value: number): number => Math.round(value * 1e6) / 1e6;

export function parcelRows(csv: string): ParcelRow[] {
  const [head, ...rows] = parseCsvText(csv.replace(/^\uFEFF/, ''));
  return rows
    .filter((fields) => fields.length === head.length)
    .map(
      (fields) =>
        Object.fromEntries(head.map((name, i) => [name, fields[i]])) as unknown as ParcelRow
    );
}

/** Each parcel number's land lot. */
export function landLotOf(rows: ParcelRow[]): Map<string, string> {
  return new Map(rows.filter((r) => r.mapblklot).map((r) => [r.blklot, r.mapblklot]));
}

function centreOf(row: ParcelRow | undefined): [number, number] | null {
  if (!row?.centroid_longitude || !row.centroid_latitude) return null;
  return [rounded(Number(row.centroid_longitude)), rounded(Number(row.centroid_latitude))];
}

/** Even-odd over the rings of each polygon: a point in a hole is outside. */
function holds(polygons: number[][][][], x: number, y: number): boolean {
  return polygons.some((rings) => {
    let inside = false;
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    return inside;
  });
}

function heightFinder(districts: HeightDistrict[]) {
  const boxed = districts.map((district) => {
    const points = district.polygons.flat(2);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const lowest = (a: number, b: number) => Math.min(a, b);
    const highest = (a: number, b: number) => Math.max(a, b);
    return {
      district,
      west: xs.reduce(lowest, Infinity),
      east: xs.reduce(highest, -Infinity),
      south: ys.reduce(lowest, Infinity),
      north: ys.reduce(highest, -Infinity)
    };
  });
  return ([x, y]: [number, number]): number | null => {
    const found = boxed.find(
      (b) =>
        x >= b.west &&
        x <= b.east &&
        y >= b.south &&
        y <= b.north &&
        holds(b.district.polygons, x, y)
    );
    const height = Number(found?.district.gen_hght ?? 0);
    return Number.isFinite(height) && !NO_HEIGHT.has(height) ? height : null;
  };
}

/**
 * One row a land lot. It stands while any of its parcels does: added on its parcels' first day
 * (null when one has none). It stands today while a parcel is active with no drop date; else it
 * was dropped on their last drop date, null when none has one. Centre and zoning are its own
 * parcel's.
 */
export function landLots(rows: ParcelRow[], districts: HeightDistrict[]): LotRow[] {
  const byLot = Map.groupBy(
    rows.filter((r) => r.mapblklot),
    (r) => r.mapblklot
  );
  const heightAt = heightFinder(districts);
  return [...byLot]
    .sort(([a], [b]) => cmp(a, b))
    .map(([lot, parcels]) => {
      const sorted = [...parcels].sort((a, b) => cmp(a.blklot, b.blklot));
      const own = sorted.find((r) => r.blklot === lot) ?? sorted[0];
      const adds = sorted.map((r) => dayOf(r.date_rec_add));
      const drops = sorted.map((r) => dayOf(r.date_rec_drop)).filter((d) => d !== null);
      const standing = sorted.some((r) => r.date_rec_drop === '' && r.active === 'true');
      const centre = centreOf(own) ?? centreOf(sorted.find((r) => r.centroid_latitude));
      return {
        lot,
        block: blockOf(lot),
        added: adds.includes(null) ? null : (adds as string[]).sort(cmp)[0],
        dropped: standing ? null : (drops.sort(cmp).at(-1) ?? null),
        standing,
        centre,
        zoningToday: own.zoning_code || null,
        heightLimitTodayFt: centre && heightAt(centre)
      };
    });
}

function apart(a: [number, number], b: [number, number]): boolean {
  const east = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * METRES_A_DEGREE;
  const north = (b[1] - a[1]) * METRES_A_DEGREE;
  return Math.hypot(east, north) > APART_METRES;
}

/** The outlines of these lots; a lot with none is left out. */
export type OutlinesOf = (lots: Set<string>) => Map<string, number[][][][]>;

interface Gathered {
  day: string;
  block: string;
  dropped: LotRow[];
  added: LotRow[];
}

/** A block's number: its digits, without the letter a split gives it. */
const numberOf = (block: string): string => block.slice(0, 4);

const newLots = ({ dropped, added }: Gathered): LotRow[] =>
  added.filter((l) => !dropped.includes(l));

/**
 * A split block takes its new lots in one block and drops the old ones in another. So a change
 * whose dropped lots were all added that same day also takes the lots dropped that day in blocks
 * of its number that added none, each whose centre lies inside the outline of one of its new lots.
 */
function linkSplitBlocks(changes: Gathered[], outlinesOf: OutlinesOf): void {
  const split = changes
    .filter((c) => c.dropped.length > 0 && c.dropped.every((l) => c.added.includes(l)))
    .map((change) => ({
      change,
      made: newLots(change),
      old: changes
        .filter(
          (c) =>
            c.day === change.day &&
            c.added.length === 0 &&
            numberOf(c.block) === numberOf(change.block)
        )
        .flatMap((c) => c.dropped)
    }))
    .filter(({ made, old }) => made.length > 0 && old.length > 0);
  const outlines = outlinesOf(new Set(split.flatMap(({ made }) => made.map((l) => l.lot))));
  for (const { change, made, old } of split) {
    change.dropped.push(
      ...old.filter(
        ({ centre }) =>
          centre !== null && made.some((l) => holds(outlines.get(l.lot) ?? [], ...centre))
      )
    );
  }
}

/**
 * The days a block's lots were dropped and others added, a split block's old lots with its new
 * ones (linkSplitBlocks). Combined: dropped lots stood apart, no more than MOST_LOTS_COMBINED of
 * them, and fewer lots were added than dropped, which a split into condominiums or air space does
 * not do. A lot both dropped and added that day counts on neither side of the last two.
 */
export function lotChanges(lots: LotRow[], outlinesOf: OutlinesOf = () => new Map()): LotChange[] {
  const byDay = new Map<string, Gathered>();
  const at = (block: string, day: string) => {
    const key = `${day} ${block}`;
    let change = byDay.get(key);
    if (!change) byDay.set(key, (change = { day, block, dropped: [], added: [] }));
    return change;
  };
  for (const lot of lots) {
    if (!lot.block) continue;
    if (lot.dropped) at(lot.block, lot.dropped).dropped.push(lot);
    if (lot.added) at(lot.block, lot.added).added.push(lot);
  }
  linkSplitBlocks([...byDay.values()], outlinesOf);
  return [...byDay]
    .sort(([a], [b]) => cmp(a, b))
    .filter(([, c]) => c.dropped.length > 0 && c.added.length > 0)
    .map(([, change]) => {
      const { day, dropped, added } = change;
      const gone = dropped.filter((l) => !added.includes(l));
      const made = newLots(change);
      const centres = gone.flatMap((l) => (l.centre ? [l.centre] : []));
      return {
        day,
        dropped: dropped.map((l) => l.lot).sort(cmp),
        added: added.map((l) => l.lot).sort(cmp),
        combined:
          dropped.length <= MOST_LOTS_COMBINED &&
          made.length < gone.length &&
          centres.some((a) => centres.some((b) => apart(a, b)))
      };
    });
}

/** A ring's area in square metres, on a flat projection at its own latitude (WGS84). */
function ringArea(ring: number[][]): number {
  const [x0, y0] = ring[0];
  const latitude = (y0 * Math.PI) / 180;
  const north = 111_132.954 - 559.822 * Math.cos(2 * latitude) + 1.175 * Math.cos(4 * latitude);
  const east = 111_412.84 * Math.cos(latitude) - 93.5 * Math.cos(3 * latitude);
  let twice = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    twice += (xj - x0) * (yi - y0) - (xi - x0) * (yj - y0);
  }
  return Math.abs(twice / 2) * east * north;
}

/** The same ground however a ring starts or turns: its corners to about 0.1 m, sorted. */
function outlineKey(polygons: number[][][][]): string {
  const corners = polygons.flat(2).map(([x, y]) => `${rounded(x)} ${rounded(y)}`);
  return [...new Set(corners)].sort().join();
}

/** Each outline in pages of datasf-parcels, with its land lot. */
function* outlinesIn(pages: Iterable<string>): Generator<[string, number[][][][]]> {
  for (const page of pages) {
    const { features } = JSON.parse(page) as {
      features: {
        properties: { mapblklot?: string };
        geometry: { type: string; coordinates: unknown } | null;
      }[];
    };
    for (const { properties, geometry } of features) {
      if (properties.mapblklot && geometry) yield [properties.mapblklot, polygonsOf(geometry)];
    }
  }
}

/** The polygons of each of these lots' outlines. */
export function lotOutlines(
  pages: Iterable<string>,
  wanted: Set<string>
): Map<string, number[][][][]> {
  const found = new Map<string, number[][][][]>();
  for (const [lot, polygons] of outlinesIn(pages)) {
    if (wanted.has(lot)) found.set(lot, [...(found.get(lot) ?? []), ...polygons]);
  }
  return found;
}

/**
 * Each land lot's area on the ground in square feet, from the pages of datasf-parcels, holes taken
 * off. Parcels of a lot that share an outline count it once; its different outlines add up.
 * `shared` holds the standing lots with an outline that another standing lot has too: one piece of
 * ground drawn for each, which is the area of none of them.
 */
export function outlineAreas(
  pages: Iterable<string>,
  standing: (lot: string) => boolean
): { areas: Map<string, number>; shared: Set<string> } {
  const lots = new Map<string, Map<string, number>>();
  for (const [lot, polygons] of outlinesIn(pages)) {
    let metres = 0;
    for (const [outer, ...holes] of polygons) {
      metres += ringArea(outer) - holes.reduce((sum, hole) => sum + ringArea(hole), 0);
    }
    let outlines = lots.get(lot);
    if (!outlines) lots.set(lot, (outlines = new Map()));
    outlines.set(outlineKey(polygons), metres * SQFT_A_SQUARE_METRE);
  }
  const first = new Map<string, string>();
  const shared = new Set<string>();
  for (const [lot, outlines] of lots) {
    if (!standing(lot)) continue;
    for (const key of outlines.keys()) {
      const other = first.get(key);
      if (other === undefined) first.set(key, lot);
      else shared.add(other).add(lot);
    }
  }
  const areas = new Map(
    [...lots].map(([lot, outlines]) => [
      lot,
      Math.round([...outlines.values()].reduce((sum, a) => sum + a, 0))
    ])
  );
  return { areas, shared };
}

function polygonsOf(geometry: { type: string; coordinates: unknown }): number[][][][] {
  const { type, coordinates } = geometry;
  return (type === 'Polygon' ? [coordinates] : coordinates) as number[][][][];
}

/** Every file of a locked source, as text, one at a time. */
function* pages(repoRoot: string, id: string): Generator<string> {
  for (const file of lockedEntry(repoRoot, id).files)
    yield lockedFile(repoRoot, id, file.name).toString('utf8');
}

/** `outlineAreas` of the pipeline's locked outlines of today's lots. */
export function readOutlineAreas(repoRoot: string, standing: (lot: string) => boolean) {
  return outlineAreas(pages(repoRoot, 'datasf-parcels'), standing);
}

function heightDistricts(geojson: string): HeightDistrict[] {
  const { features } = JSON.parse(geojson) as {
    features: {
      properties: { gen_hght?: string };
      geometry: { type: string; coordinates: unknown } | null;
    }[];
  };
  return features.flatMap(({ properties, geometry }) =>
    geometry ? [{ gen_hght: properties.gen_hght ?? '', polygons: polygonsOf(geometry) }] : []
  );
}

export function readParcelRows(repoRoot: string): ParcelRow[] {
  return [...pages(repoRoot, 'datasf-parcel-attrs')].flatMap(parcelRows);
}

/** The pipeline's locked parcel, height and outline files, from the raw cache. */
export function readParcels(repoRoot: string): {
  lots: LotRow[];
  changes: LotChange[];
  landLotOf: Map<string, string>;
} {
  const rows = readParcelRows(repoRoot);
  const districts = [...pages(repoRoot, 'datasf-height-bulk')].flatMap(heightDistricts);
  const lots = landLots(rows, districts);
  const changes = lotChanges(lots, (wanted) =>
    lotOutlines(pages(repoRoot, 'datasf-parcels'), wanted)
  );
  return { lots, changes, landLotOf: landLotOf(rows) };
}
