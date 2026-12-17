import { createTableFromRows, type Duck } from '../../pipeline/lib/duck';
import type { Removal, RemovalReason } from './types';

/** Lots at or over this are left out (the spec's 20,000 m²). */
export const MAX_LOT_M2 = 20000;
export const MIN_HOMES = 2;
export const FIRST_YEAR = 1901;
export const LAST_YEAR = 2022;
/** The completion record adds lots first completed from this year. */
export const FIRST_COMPLETION_YEAR = 1990;
/** A year built outside 1850 to its roll year is no year (as `sd.roll.year-built-range`). */
export const EARLIEST_YEAR_BUILT = 1850;
export const MIN_BUILT_SHARE = 0.2;
export const FLOOR_PER_HOME_M2 = { min: 15, max: 320 } as const;

export interface LotRulesCounts {
  /** Lots the roll admits. */
  fromRoll: number;
  /** Lots the completion record adds where the roll shows fewer than two homes. */
  completionsAdded: number;
  /** Roll rows of the latest year per parcel whose parcel is no active blklot. */
  rollRowsWithoutLot: number;
  /** Latest roll rows whose year built is outside 1850 to the roll year, read as no year. */
  rollYearsOutOfRange: number;
  /** Completion rows whose blocklot is no active blklot. */
  completionRowsWithoutLot: number;
}

/** Two map lots are the same ground when each covers this share of the other. */
export const SAME_GROUND_SHARE = 0.95;

/**
 * Map lots that are one outline under two or more ids (a condo split over mapblklots): every pair
 * of `parcels` rows whose shared area is at least 95% of the larger of the two, joined into groups
 * through any chain of pairs. Lots that touch or overlap a little are never joined. Writes
 * `lot_groups (id, group_id)` for the members of each group, `group_id` the lowest lot id, and
 * returns those rows by id.
 */
export async function sameGroundGroups(db: Duck): Promise<[id: string, groupId: string][]> {
  // bounds first, so DuckDB joins on inequalities before it intersects anything
  await db.run(`CREATE OR REPLACE TEMP TABLE ground_bounds AS
    SELECT id, geom, ST_Area(geom) AS area_m2, ST_XMin(geom) AS x0, ST_XMax(geom) AS x1,
      ST_YMin(geom) AS y0, ST_YMax(geom) AS y1 FROM parcels`);
  const pairs = await db.all<{ a: string; b: string }>(`SELECT a.id AS a, b.id AS b
    FROM ground_bounds a JOIN ground_bounds b ON a.id < b.id AND b.x0 < a.x1 AND b.x1 > a.x0
      AND b.y0 < a.y1 AND b.y1 > a.y0
    WHERE ST_Intersects(a.geom, b.geom) AND ST_Area(ST_Intersection(a.geom, b.geom))
      >= ${SAME_GROUND_SHARE} * greatest(a.area_m2, b.area_m2)
    ORDER BY a.id, b.id`);
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let r = id;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  for (const { a, b } of pairs) {
    const [ra, rb] = [root(a), root(b)];
    if (ra === rb) continue;
    const [low, high] = ra < rb ? [ra, rb] : [rb, ra];
    parent.set(high, low);
    parent.set(low, low);
  }
  const rows: [string, string][] = [...parent.keys()]
    .sort()
    .map((id): [string, string] => [id, root(id)]);
  await createTableFromRows(
    db,
    'lot_groups',
    [
      ['id', 'VARCHAR'],
      ['group_id', 'VARCHAR']
    ],
    rows
  );
  return rows;
}

/**
 * The roll and completion rules, in SQL. Reads `src_roll` (the normalised assessor roll),
 * `blklots (blklot, mapblklot)`, `lot_groups (id, group_id)` (same-ground lots), `lot_areas (id,
 * area_m2)` and `completions (blocklot, units, year)`; writes `roll_lots` (every building's
 * homes, years and use from the roll) and `population_lots (id, homes, year, last_year,
 * homes_from, use_class, twin_ids)`.
 *
 * Twin lots are one building, under the group's lowest lot id, before any rule: homes, years, use
 * and completion rows of every lot of the group count for it; `twin_ids` lists the others.
 *
 * Roll: the latest `closed_roll_year` per parcel, joined to lots by blklot (condo sublots
 * included); per lot homes = sum of `number_of_units`, year = min of `year_property_built`, last
 * year = max; residential when any parcel's use is SRES or MRES or its class is RH (residential
 * hotel). Admitted: area under 20,000 m², 2 or more homes, year 1901 or later, last year 2022 or
 * earlier, residential. Completions: per lot homes = sum of net homes, year = min of the year of
 * first completion, last year = max; added where the roll shows fewer than two homes, the year is
 * 1990 or later, the last year 2022 or earlier, homes 2 or more and the area under 20,000 m².
 */
export async function applyLotRules(db: Duck): Promise<LotRulesCounts> {
  // every blklot to its building: a twin lot's blklots go to the group's lowest lot id
  await db.run(`CREATE OR REPLACE TEMP TABLE blklot_lots AS
    SELECT b.blklot, coalesce(g.group_id, b.mapblklot) AS id
    FROM blklots b LEFT JOIN lot_groups g ON g.id = b.mapblklot`);
  await db.run(`CREATE OR REPLACE TEMP TABLE twins AS
    SELECT group_id AS id, string_agg(id, ',' ORDER BY id) AS twin_ids
    FROM lot_groups WHERE id <> group_id GROUP BY group_id`);
  await db.run(`CREATE OR REPLACE TEMP TABLE roll_latest AS
    SELECT * FROM src_roll
    WHERE parcel_number IS NOT NULL AND closed_roll_year IS NOT NULL
    QUALIFY closed_roll_year = max(closed_roll_year) OVER (PARTITION BY parcel_number)`);
  await db.run(`CREATE OR REPLACE TABLE roll_lots AS
    SELECT b.id,
      sum(coalesce(r.number_of_units, 0))::INTEGER AS homes,
      min(CASE WHEN r.year_property_built BETWEEN ${EARLIEST_YEAR_BUILT} AND r.closed_roll_year
          THEN r.year_property_built END) AS year,
      max(CASE WHEN r.year_property_built BETWEEN ${EARLIEST_YEAR_BUILT} AND r.closed_roll_year
          THEN r.year_property_built END) AS last_year,
      bool_or(coalesce(r.use_code IN ('SRES', 'MRES'), false)) AS residential,
      bool_or(coalesce(r.property_class_code = 'RH', false)) AS hotel
    FROM roll_latest r JOIN blklot_lots b ON b.blklot = r.parcel_number
    GROUP BY b.id`);
  await db.run(`CREATE OR REPLACE TEMP TABLE completion_lots AS
    SELECT b.id, sum(c.units)::INTEGER AS homes, min(c.year) AS year,
      max(c.year) AS last_year
    FROM completions c JOIN blklot_lots b ON b.blklot = c.blocklot
    GROUP BY b.id`);
  await db.run(`CREATE OR REPLACE TABLE population_lots AS
    SELECT p.*, coalesce(t.twin_ids, '') AS twin_ids FROM (
    SELECT r.id, r.homes, r.year, r.last_year, 'roll' AS homes_from,
      CASE WHEN r.residential THEN 'residential' ELSE 'residential-hotel' END AS use_class
    FROM roll_lots r JOIN lot_areas a ON a.id = r.id
    WHERE a.area_m2 < ${MAX_LOT_M2} AND r.homes >= ${MIN_HOMES} AND r.year >= ${FIRST_YEAR}
      AND r.last_year <= ${LAST_YEAR} AND (r.residential OR r.hotel)
    UNION ALL
    SELECT c.id, c.homes, c.year, c.last_year, 'completions' AS homes_from,
      'residential' AS use_class
    FROM completion_lots c JOIN lot_areas a ON a.id = c.id
      LEFT JOIN roll_lots r ON r.id = c.id
    WHERE coalesce(r.homes, 0) < ${MIN_HOMES} AND a.area_m2 < ${MAX_LOT_M2}
      AND c.homes >= ${MIN_HOMES} AND c.year >= ${FIRST_COMPLETION_YEAR}
      AND c.last_year <= ${LAST_YEAR}
    ) p LEFT JOIN twins t ON t.id = p.id
    ORDER BY p.id`);
  const [counts] = await db.all<LotRulesCounts>(`SELECT
    (SELECT count(*) FROM population_lots WHERE homes_from = 'roll') AS "fromRoll",
    (SELECT count(*) FROM population_lots WHERE homes_from = 'completions') AS "completionsAdded",
    (SELECT count(*) FROM roll_latest WHERE parcel_number NOT IN (SELECT blklot FROM blklots))
      AS "rollRowsWithoutLot",
    (SELECT count(*) FROM roll_latest WHERE year_property_built IS NOT NULL
      AND year_property_built NOT BETWEEN ${EARLIEST_YEAR_BUILT} AND closed_roll_year)
      AS "rollYearsOutOfRange",
    (SELECT count(*) FROM completions WHERE blocklot NOT IN (SELECT blklot FROM blklots))
      AS "completionRowsWithoutLot"`);
  return counts;
}

/** What a removal is judged on. */
export interface ShapedLot {
  lotId: string;
  /** Some building on the lot has LiDAR boxes. */
  hasShape: boolean;
  /** Built cells over lot cells, 0 to 1. */
  builtShare: number;
  floorAreaM2: number;
  homes: number;
}

/** The first data fault of a lot, in the spec's order, or null when it stays. */
export function removalOf(lot: ShapedLot): RemovalReason | null {
  if (!lot.hasShape) return 'no-lidar-shape';
  if (lot.builtShare < MIN_BUILT_SHARE) return 'under-20pct-built';
  const perHome = lot.floorAreaM2 / lot.homes;
  if (!(perHome >= FLOOR_PER_HOME_M2.min && perHome <= FLOOR_PER_HOME_M2.max))
    return 'floor-per-home-outside';
  return null;
}

/** Every lot that leaves, with its reason, in the lots' order. */
export function removalsOf(lots: ShapedLot[]): Removal[] {
  const out: Removal[] = [];
  for (const lot of lots) {
    const reason = removalOf(lot);
    if (reason) out.push({ reason, lotId: lot.lotId });
  }
  return out;
}
