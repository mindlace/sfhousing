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

/** Two map lots are the same ground when they share more than this share of the larger. */
export const SAME_GROUND_SHARE = 0.5;
/** Lots this close to a building's lot are its neighbours. */
export const NEIGHBOUR_M = 0.5;

/** A pair of map lots the same-ground rule would join that are not one building. */
export interface NotSameGround {
  a: string;
  b: string;
  reason: string;
}

/**
 * Hand-kept: pairs that pass the same-ground rule but are not one building. Checked on every build
 * (`staleNotSameGround`), so an entry the rule no longer joins shows.
 */
export const NOT_SAME_GROUND: NotSameGround[] = [
  {
    a: '0300021',
    b: '0300025',
    reason: '0300025 is a container lot that also holds 0300022, its own 95-home building'
  }
];

const ruleSql = (a: string, b: string): string =>
  `ST_Area(ST_Intersection(${a}.geom, ${b}.geom)) > ${SAME_GROUND_SHARE} * greatest(${a}.area_m2, ${b}.area_m2)`;

const sqlText = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * The one same-ground test, for merging twins and for keeping them out of neighbours: rows `a`
 * and `b` of `parcel_bounds` share more than half of the larger lot's area, so more than half of
 * both. A lot drawn over several others (a container) is not the same ground as any of them, nor
 * are neighbours overlapping by a sliver. The pairs in `listed` (`NOT_SAME_GROUND`) never are.
 */
export const sameGroundSql = (
  a: string,
  b: string,
  listed: NotSameGround[] = NOT_SAME_GROUND
): string => {
  const out = listed.map(
    (p) =>
      `NOT ((${a}.id = ${sqlText(p.a)} AND ${b}.id = ${sqlText(p.b)}) OR (${a}.id = ${sqlText(p.b)} AND ${b}.id = ${sqlText(p.a)}))`
  );
  return [`(${ruleSql(a, b)})`, ...out].join(' AND ');
};

/**
 * The entries of `listed` the same-ground rule no longer joins (a lot gone or redrawn): stale, to
 * be taken off the list. Needs `parcels`.
 */
export async function staleNotSameGround(
  db: Duck,
  listed: NotSameGround[] = NOT_SAME_GROUND
): Promise<NotSameGround[]> {
  await writeParcelBounds(db);
  const stale: NotSameGround[] = [];
  for (const p of listed) {
    const [{ n }] = await db.all<{ n: number }>(`SELECT count(*)::INTEGER AS n
      FROM parcel_bounds a JOIN parcel_bounds b ON a.id = ${sqlText(p.a)} AND b.id = ${sqlText(p.b)}
      WHERE ${ruleSql('a', 'b')}`);
    if (n === 0) stale.push(p);
  }
  return stale;
}

/** `parcel_bounds`: every map lot with its area and bounds, for joins on bounds first. */
async function writeParcelBounds(db: Duck): Promise<void> {
  await db.run(`CREATE OR REPLACE TEMP TABLE parcel_bounds AS
    SELECT id, geom, ST_Area(geom) AS area_m2, ST_XMin(geom) AS x0, ST_XMax(geom) AS x1,
      ST_YMin(geom) AS y0, ST_YMax(geom) AS y1 FROM parcels`);
}

/**
 * Map lots that are one building under two or more ids (a condo split over mapblklots, a lot
 * drawn inside another): every pair of `parcels` rows on the same ground (`sameGroundSql`), joined
 * into groups through any chain of pairs. Writes `lot_groups (id, group_id, outline_id)` for the
 * members of each group: `group_id` the lowest lot id, `outline_id` the largest lot (the lowest id
 * at a tie), whose outline, label point and block the building takes. Returns those rows by id.
 */
export async function sameGroundGroups(
  db: Duck,
  listed: NotSameGround[] = NOT_SAME_GROUND
): Promise<[id: string, groupId: string, outlineId: string][]> {
  await writeParcelBounds(db);
  const pairs = await db.all<{ a: string; b: string; area_a: number; area_b: number }>(`
    SELECT a.id AS a, b.id AS b, a.area_m2 AS area_a, b.area_m2 AS area_b
    FROM parcel_bounds a JOIN parcel_bounds b ON a.id < b.id AND b.x0 < a.x1 AND b.x1 > a.x0
      AND b.y0 < a.y1 AND b.y1 > a.y0
    WHERE ST_Intersects(a.geom, b.geom) AND ${sameGroundSql('a', 'b', listed)}
    ORDER BY a.id, b.id`);
  const parent = new Map<string, string>();
  const areas = new Map<string, number>();
  const root = (id: string): string => {
    let r = id;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  for (const { a, b, area_a, area_b } of pairs) {
    areas.set(a, area_a);
    areas.set(b, area_b);
    const [ra, rb] = [root(a), root(b)];
    if (ra === rb) continue;
    const [low, high] = ra < rb ? [ra, rb] : [rb, ra];
    parent.set(high, low);
    parent.set(low, low);
  }
  const ids = [...parent.keys()].sort();
  const outline = new Map<string, string>();
  for (const id of ids) {
    const group = root(id);
    const best = outline.get(group);
    if (best === undefined || areas.get(id)! > areas.get(best)!) outline.set(group, id);
  }
  const rows = ids.map((id): [string, string, string] => [id, root(id), outline.get(root(id))!]);
  await createTableFromRows(
    db,
    'lot_groups',
    [
      ['id', 'VARCHAR'],
      ['group_id', 'VARCHAR'],
      ['outline_id', 'VARCHAR']
    ],
    rows
  );
  return rows;
}

/**
 * The neighbour lots of each building id: every map lot within 0.5 m of its outline, except the
 * lots of its own group and any lot on the same ground (`sameGroundSql`), which are counted in
 * `sameGround`; a neighbour that is a twin is given once, as its group's outline lot. Needs
 * `parcels` and `lot_groups`.
 */
export async function neighbourPairs(
  db: Duck,
  ids: string[],
  listed: NotSameGround[] = NOT_SAME_GROUND
): Promise<{ pairs: { id: string; neighbour: string }[]; sameGround: number }> {
  await writeParcelBounds(db);
  await createTableFromRows(
    db,
    'neighbour_of',
    [['id', 'VARCHAR']],
    ids.map((id) => [id])
  );
  const gap = NEIGHBOUR_M;
  const near = await db.all<{ id: string; neighbour: string; left_out: boolean }>(`
    WITH s AS (
      SELECT n.id, coalesce(g.outline_id, n.id) AS outline_id
      FROM neighbour_of n LEFT JOIN lot_groups g ON g.id = n.id
    )
    SELECT s.id, coalesce(gp.outline_id, p.id) AS neighbour,
      (p.id IN (SELECT m.id FROM lot_groups m WHERE m.group_id = s.id) OR ${sameGroundSql('a', 'p', listed)})
        AS left_out
    FROM s JOIN parcel_bounds a ON a.id = s.outline_id
      JOIN parcel_bounds p ON p.x0 <= a.x1 + ${gap} AND p.x1 >= a.x0 - ${gap}
        AND p.y0 <= a.y1 + ${gap} AND p.y1 >= a.y0 - ${gap} AND p.id <> s.id AND p.id <> a.id
        AND ST_DWithin(a.geom, p.geom, ${gap})
      LEFT JOIN lot_groups gp ON gp.id = p.id
    ORDER BY s.id, p.id`);
  const kept = near.filter((p) => !p.left_out);
  // twins beside a lot are one building: shown once, by the group's outline lot
  const seen = new Set<string>();
  const pairs: { id: string; neighbour: string }[] = [];
  for (const { id, neighbour } of kept) {
    if (seen.has(`${id}|${neighbour}`)) continue;
    seen.add(`${id}|${neighbour}`);
    pairs.push({ id, neighbour });
  }
  pairs.sort((a, b) => (a.id + '|' + a.neighbour < b.id + '|' + b.neighbour ? -1 : 1));
  return { pairs, sameGround: near.length - kept.length };
}

/**
 * The roll and completion rules, in SQL. Reads `src_roll` (the normalised assessor roll),
 * `blklots (blklot, mapblklot)`, `lot_groups (id, group_id, outline_id)` (same-ground lots), `lot_areas (id,
 * area_m2)` and `completions (blocklot, units, year)`; writes `roll_lots` (every building's
 * homes, years and use from the roll) and `population_lots (id, homes, year, last_year,
 * homes_from, use_class, twin_ids, outline_id)`; the area rule reads the outline lot.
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
  // every blklot to its building: a twin lot's blklots go to the group's lowest lot id, with the
  // group's largest lot as its outline
  await db.run(`CREATE OR REPLACE TEMP TABLE blklot_lots AS
    SELECT b.blklot, coalesce(g.group_id, b.mapblklot) AS id,
      coalesce(g.outline_id, b.mapblklot) AS outline_id
    FROM blklots b LEFT JOIN lot_groups g ON g.id = b.mapblklot`);
  await db.run(`CREATE OR REPLACE TEMP TABLE twins AS
    SELECT group_id AS id, string_agg(id, ',' ORDER BY id) AS twin_ids
    FROM lot_groups WHERE id <> group_id GROUP BY group_id`);
  await db.run(`CREATE OR REPLACE TEMP TABLE roll_latest AS
    SELECT * FROM src_roll
    WHERE parcel_number IS NOT NULL AND closed_roll_year IS NOT NULL
    QUALIFY closed_roll_year = max(closed_roll_year) OVER (PARTITION BY parcel_number)`);
  await db.run(`CREATE OR REPLACE TABLE roll_lots AS
    SELECT b.id, b.outline_id,
      sum(coalesce(r.number_of_units, 0))::INTEGER AS homes,
      min(CASE WHEN r.year_property_built BETWEEN ${EARLIEST_YEAR_BUILT} AND r.closed_roll_year
          THEN r.year_property_built END) AS year,
      max(CASE WHEN r.year_property_built BETWEEN ${EARLIEST_YEAR_BUILT} AND r.closed_roll_year
          THEN r.year_property_built END) AS last_year,
      bool_or(coalesce(r.use_code IN ('SRES', 'MRES'), false)) AS residential,
      bool_or(coalesce(r.property_class_code = 'RH', false)) AS hotel
    FROM roll_latest r JOIN blklot_lots b ON b.blklot = r.parcel_number
    GROUP BY b.id, b.outline_id`);
  await db.run(`CREATE OR REPLACE TEMP TABLE completion_lots AS
    SELECT b.id, b.outline_id, sum(c.units)::INTEGER AS homes, min(c.year) AS year,
      max(c.year) AS last_year
    FROM completions c JOIN blklot_lots b ON b.blklot = c.blocklot
    GROUP BY b.id, b.outline_id`);
  await db.run(`CREATE OR REPLACE TABLE population_lots AS
    SELECT p.*, coalesce(t.twin_ids, '') AS twin_ids FROM (
    SELECT r.id, r.outline_id, r.homes, r.year, r.last_year, 'roll' AS homes_from,
      CASE WHEN r.residential THEN 'residential' ELSE 'residential-hotel' END AS use_class
    FROM roll_lots r JOIN lot_areas a ON a.id = r.outline_id
    WHERE a.area_m2 < ${MAX_LOT_M2} AND r.homes >= ${MIN_HOMES} AND r.year >= ${FIRST_YEAR}
      AND r.last_year <= ${LAST_YEAR} AND (r.residential OR r.hotel)
    UNION ALL
    SELECT c.id, c.outline_id, c.homes, c.year, c.last_year, 'completions' AS homes_from,
      'residential' AS use_class
    FROM completion_lots c JOIN lot_areas a ON a.id = c.outline_id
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
