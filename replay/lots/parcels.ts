import { parseCsvText } from '../../reference/lib/csv';
import { lockedEntry, lockedFile } from '../lib/sources';
import type { LotChange, LotRow } from './facts';

/** The City's parcel file as land lots and the changes among them, with today's height limits. */

/** The block of a lot id; '' for the few ids that name none. */
const blockOf = (lot: string): string => /^\d{4}[A-Z]?/.exec(lot)?.[0] ?? '';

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
 * project: it is no combination, and nothing of one site is read through it.
 */
export const MOST_LOTS_COMBINED = 20;
const APART_METRES = 2;
const METRES_A_DEGREE = 111_320;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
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

/** Even-odd over the rings of each polygon. */
function holds(district: HeightDistrict, x: number, y: number): boolean {
  return district.polygons.some((rings) => {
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
      (b) => x >= b.west && x <= b.east && y >= b.south && y <= b.north && holds(b.district, x, y)
    );
    const height = Number(found?.district.gen_hght ?? 0);
    return Number.isFinite(height) && !NO_HEIGHT.has(height) ? height : null;
  };
}

/**
 * One row a land lot. It stands while any of its parcels does: added on its parcels' first day
 * (null when one has none), dropped on their last (null while one is active with no drop date).
 * Centre and zoning are its own parcel's.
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

/**
 * The days a block's lots were dropped and others added. Combined: dropped lots stood apart, no
 * more than MOST_LOTS_COMBINED of them, and fewer lots were added than dropped, which a split into
 * condominiums or air space does not do.
 */
export function lotChanges(lots: LotRow[]): LotChange[] {
  const byDay = new Map<string, { day: string; dropped: LotRow[]; added: LotRow[] }>();
  const at = (block: string, day: string) => {
    const key = `${day} ${block}`;
    let change = byDay.get(key);
    if (!change) byDay.set(key, (change = { day, dropped: [], added: [] }));
    return change;
  };
  for (const lot of lots) {
    if (!lot.block) continue;
    if (lot.dropped) at(lot.block, lot.dropped).dropped.push(lot);
    if (lot.added) at(lot.block, lot.added).added.push(lot);
  }
  return [...byDay]
    .sort(([a], [b]) => cmp(a, b))
    .filter(([, c]) => c.dropped.length > 0 && c.added.length > 0)
    .map(([, { day, dropped, added }]) => {
      const centres = dropped.flatMap((l) => (l.centre ? [l.centre] : []));
      return {
        day,
        dropped: dropped.map((l) => l.lot).sort(cmp),
        added: added.map((l) => l.lot).sort(cmp),
        combined:
          dropped.length <= MOST_LOTS_COMBINED &&
          added.length < dropped.length &&
          centres.some((a) => centres.some((b) => apart(a, b)))
      };
    });
}

/** Every file of a locked source, as text. */
function pages(repoRoot: string, id: string): string[] {
  return lockedEntry(repoRoot, id).files.map((f) =>
    lockedFile(repoRoot, id, f.name).toString('utf8')
  );
}

function heightDistricts(geojson: string): HeightDistrict[] {
  const { features } = JSON.parse(geojson) as {
    features: {
      properties: { gen_hght?: string };
      geometry: { type: string; coordinates: unknown } | null;
    }[];
  };
  return features.flatMap(({ properties, geometry }) => {
    if (!geometry) return [];
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return [
      { gen_hght: properties.gen_hght ?? '', polygons: polygons as HeightDistrict['polygons'] }
    ];
  });
}

export function readParcelRows(repoRoot: string): ParcelRow[] {
  return pages(repoRoot, 'datasf-parcel-attrs').flatMap(parcelRows);
}

/** The pipeline's locked parcel and height files, from the raw cache. */
export function readParcels(repoRoot: string): {
  lots: LotRow[];
  changes: LotChange[];
  landLotOf: Map<string, string>;
} {
  const rows = readParcelRows(repoRoot);
  const districts = pages(repoRoot, 'datasf-height-bulk').flatMap(heightDistricts);
  const lots = landLots(rows, districts);
  return { lots, changes: lotChanges(lots), landLotOf: landLotOf(rows) };
}
