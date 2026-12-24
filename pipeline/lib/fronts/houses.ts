// The houses that get a front, and what is known of each: the guess model's input
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html, "Guessing the rest").
import { FRONTS } from '../../fronts-config.js';
import { createTableFromRows, type Duck } from '../duck.js';
import { SQL_BLOCK_OF } from '../road-lots.js';
import type { Reading } from './readings.js';
import type { FrontType } from './record.js';
import type { StreetSide } from './sides.js';

export interface House {
  bid: string;
  /** The lot its reading is of, else the residential one that holds most of its main side. */
  lot: string;
  block: string;
  /** From the lot's last assessor roll; a condominium's lots are taken together. */
  year: number | null;
  useCode: string | null;
  units: number | null;
  /** The main side's length, and the distance from it to the lot's street line. */
  widthM: number;
  setbackM: number;
  /** The footprint's. */
  areaM2: number;
  /** Median and top roof height above the pavement, and the street roof edge's. */
  roofM: number;
  topM: number;
  streetRoofM: number;
  /** The share of the roof, seen from above, that slopes. */
  pitchedShare: number;
  /** The footprint's centroid, EPSG:7131 metres. */
  x: number;
  y: number;
  reading: Reading | null;
}

/** The rows of `pieces` that put a building on a lot (FRONTS.houses). */
const BUILDING_LOTS = `
  SELECT bid, parcel_id AS lot FROM (
    SELECT x.bid, x.parcel_id, sum(x.area_m2) AS on_lot,
           any_value(ST_Area(p.geom)) AS lot_m2
    FROM pieces x JOIN parcels p ON p.id = x.parcel_id
    GROUP BY x.bid, x.parcel_id
  )
  QUALIFY on_lot >= ${FRONTS.houses.lotShare} * lot_m2
       OR row_number() OVER (PARTITION BY bid ORDER BY on_lot DESC, parcel_id) = 1`;

/**
 * The map lots each building stands on, in order of id: what `streetSides` and `housesOf` take as
 * its own. Reads the tables through 50_clip.sql. A building outside every lot is not in the map.
 */
export async function lotsOfBuildings(db: Duck): Promise<Map<string, string[]>> {
  const rows = await db.all<{ bid: string; lot: string }>(`${BUILDING_LOTS} ORDER BY bid, lot`);
  const out = new Map<string, string[]>();
  for (const { bid, lot } of rows) {
    const lots = out.get(bid);
    if (lots) lots.push(lot);
    else out.set(bid, [lot]);
  }
  return out;
}

interface LotFacts {
  year: number | null;
  useCode: string | null;
  units: number | null;
  residential: boolean;
}

/** What the City's files say of each map lot: its last roll, and whether people live there. */
async function factsByLot(db: Duck): Promise<Map<string, LotFacts>> {
  const rows = await db.all<{ lot: string } & LotFacts>(`
    WITH names AS (
      SELECT blklot, min(mapblklot) AS lot FROM src_parcel_attrs
      WHERE active AND blklot IS NOT NULL AND mapblklot IS NOT NULL GROUP BY blklot
    ),
    roll AS (
      SELECT n.lot, r.use_code, r.number_of_units,
             CASE WHEN r.year_property_built BETWEEN 1850 AND r.closed_roll_year
                  THEN r.year_property_built END AS year
      FROM src_roll r JOIN names n ON n.blklot = r.parcel_number
      WHERE r.closed_roll_year IS NOT NULL
      QUALIFY r.closed_roll_year = max(r.closed_roll_year) OVER (PARTITION BY n.lot)
    ),
    uses AS (
      SELECT lot, use_code FROM roll WHERE use_code IS NOT NULL GROUP BY lot, use_code
      QUALIFY row_number() OVER (PARTITION BY lot ORDER BY count(*) DESC, use_code) = 1
    ),
    facts AS (
      SELECT lot, min(year) AS year, sum(number_of_units)::INTEGER AS units
      FROM roll GROUP BY lot
    ),
    mixed AS (SELECT DISTINCT mapblklot AS lot FROM src_landuse WHERE landuse = 'MIXRES')
    SELECT p.id AS lot, f.year, u.use_code AS "useCode", f.units,
           coalesce(u.use_code IN ('SRES', 'MRES') OR starts_with(u.use_code, 'COM'), false)
             OR m.lot IS NOT NULL AS residential
    FROM parcels p LEFT JOIN facts f ON f.lot = p.id LEFT JOIN uses u ON u.lot = p.id
         LEFT JOIN mixed m ON m.lot = p.id`);
  return new Map(rows.map(({ lot, ...facts }) => [lot, facts]));
}

interface Shape {
  bid: string;
  areaM2: number;
  x: number;
  y: number;
  /** The ground the heights count from, absolute metres; null when none was measured. */
  groundM: number | null;
  roofM: number;
  topM: number;
  edgeM: number;
  pitchedShare: number;
}

/**
 * The roof of each building of `front_lines`, from its boxes as `render_boxes` stacks them: every
 * box counts for the part of it that no taller one covers.
 */
async function shapesOf(db: Duck): Promise<Map<string, Shape>> {
  const { edgeReachM, edgeStepM } = FRONTS.houses;
  await db.run(`
    CREATE OR REPLACE TEMP TABLE front_boxes AS
    SELECT x.bid, x.k, x.height_m, x.geom,
           x.src = 'base' AND coalesce(r.roof = 'pitched', false) AS pitched,
           r.eave_m, r.ridge_m, count(*) OVER (PARTITION BY x.bid) AS n
    FROM render_boxes x JOIN front_lines USING (bid) LEFT JOIN bx_roofs r USING (bid)`);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE front_roofs AS
    WITH covered AS (
      SELECT a.bid, a.k, ST_Area(ST_Intersection(any_value(a.geom), ST_Union_Agg(b.geom))) AS m2
      FROM front_boxes a JOIN front_boxes b
        ON b.bid = a.bid AND (b.height_m > a.height_m OR (b.height_m = a.height_m AND b.k > a.k))
      WHERE a.n > 1 GROUP BY a.bid, a.k
    )
    SELECT x.bid, x.k, x.height_m, x.pitched, x.ridge_m,
           greatest(0, ST_Area(x.geom) - coalesce(c.m2, 0)) AS m2
    FROM front_boxes x LEFT JOIN covered c USING (bid, k)`);
  // At each metre of the front line, the first box behind it.
  await db.run(`
    CREATE OR REPLACE TEMP TABLE front_edges AS
    WITH points AS (
      SELECT f.bid, u.u, d.d,
             ST_Point(ax + (bx - ax) * u.t - (by_ - ay) / length_m * d.d,
                      ay + (by_ - ay) * u.t + (bx - ax) / length_m * d.d) AS pt
      FROM (SELECT *, sqrt((bx - ax) ** 2 + (by_ - ay) ** 2) AS length_m FROM front_lines) f,
        LATERAL (SELECT i AS u, (i + 0.5) / greatest(1, floor(f.length_m)) AS t
                 FROM unnest(range(greatest(1, floor(f.length_m))::BIGINT)) r(i)) u,
        (SELECT ${edgeStepM} * (i + 0.5) AS d
         FROM unnest(range(${Math.ceil(edgeReachM / edgeStepM)})) r(i)) d
    ),
    hits AS (
      SELECT p.bid, p.u, p.d,
             max(CASE WHEN x.pitched THEN coalesce(x.eave_m, x.height_m) ELSE x.height_m END) AS m
      FROM points p JOIN front_boxes x ON x.bid = p.bid AND ST_Intersects(x.geom, p.pt)
      GROUP BY p.bid, p.u, p.d
    )
    SELECT bid, median(m) AS edge_m FROM (
      SELECT bid, u, m FROM hits QUALIFY row_number() OVER (PARTITION BY bid, u ORDER BY d) = 1
    ) GROUP BY bid`);
  const rows = await db.all<Shape>(`
    WITH ranked AS (
      SELECT *, sum(m2) OVER (PARTITION BY bid ORDER BY height_m, k) AS up_to,
             sum(m2) OVER (PARTITION BY bid) AS total
      FROM front_roofs
    ),
    roofs AS (
      SELECT bid, min(height_m) FILTER (WHERE up_to >= total / 2) AS roof_m,
             max(CASE WHEN pitched THEN greatest(height_m, coalesce(ridge_m, 0))
                      ELSE height_m END) AS top_m,
             coalesce(sum(m2) FILTER (WHERE pitched) / nullif(any_value(total), 0), 0) AS pitched
      FROM ranked GROUP BY bid
    )
    SELECT b.bid, ST_Area(b.geom) AS "areaM2",
           ST_X(ST_Centroid(b.geom)) AS x, ST_Y(ST_Centroid(b.geom)) AS y,
           g.ground_m AS "groundM", r.roof_m AS "roofM", r.top_m AS "topM",
           coalesce(e.edge_m, r.roof_m) AS "edgeM", r.pitched AS "pitchedShare"
    FROM buildings b JOIN roofs r USING (bid) LEFT JOIN front_edges e USING (bid)
         LEFT JOIN bx_roofs g USING (bid)
    ORDER BY b.bid`);
  return new Map(rows.map((r) => [r.bid, r]));
}

/** The building's lots by how much of its main side each holds, the most first. */
async function lotsAlongFront(db: Duck): Promise<Map<string, string[]>> {
  const rows = await db.all<{ bid: string; lot: string }>(`
    WITH lots AS (
      SELECT l.bid, l.lot, count(*) OVER (PARTITION BY l.bid) AS n
      FROM (${BUILDING_LOTS}) l JOIN front_lines USING (bid)
    ),
    points AS (
      SELECT f.bid, r.i, ST_Point(ax + (bx - ax) * r.i / 100, ay + (by_ - ay) * r.i / 100) AS pt
      FROM front_lines f, unnest(range(101)) r(i)
      WHERE f.bid IN (SELECT bid FROM lots WHERE n > 1)
    ),
    held AS (
      SELECT p.bid, p.i, l.lot
      FROM points p JOIN lots l USING (bid) JOIN parcels g ON g.id = l.lot
      QUALIFY row_number() OVER (
        PARTITION BY p.bid, p.i ORDER BY ST_Distance(g.geom, p.pt), l.lot) = 1
    )
    SELECT l.bid, l.lot FROM lots l
    LEFT JOIN (SELECT bid, lot, count(*) AS n FROM held GROUP BY bid, lot) h USING (bid, lot)
    ORDER BY l.bid, coalesce(h.n, 0) DESC, l.lot`);
  const out = new Map<string, string[]>();
  for (const { bid, lot } of rows) out.set(bid, [...(out.get(bid) ?? []), lot]);
  return out;
}

/** Each reading's building: of those on its lot, the one with the longest side on its street. */
async function readingsByBuilding(
  db: Duck,
  sides: readonly StreetSide[],
  lotsOf: ReadonlyMap<string, readonly string[]>,
  readings: ReadonlyMap<string, Reading>
): Promise<Map<string, Set<string>>> {
  const names = new Map(
    (
      await db.all<{ cnn: string; name: string }>(
        `SELECT cnn, min(streetname) AS name FROM src_streets
         WHERE cnn IS NOT NULL AND streetname IS NOT NULL GROUP BY cnn`
      )
    ).map((r) => [r.cnn, r.name])
  );
  // As in `streetSides`: the next segment of a street is that street.
  const isOn = (side: StreetSide, cnn: string): boolean =>
    side.cnn === cnn || (side.street !== '' && side.street === names.get(cnn));
  const longest = new Map<string, StreetSide>();
  for (const side of sides)
    for (const lot of lotsOf.get(side.bid) ?? []) {
      const reading = readings.get(lot);
      if (!reading || !isOn(side, reading.cnn)) continue;
      const best = longest.get(lot);
      if (
        !best ||
        side.lengthM > best.lengthM ||
        (side.lengthM === best.lengthM && side.bid < best.bid)
      )
        longest.set(lot, side);
    }
  const out = new Map<string, Set<string>>();
  for (const [lot, { bid }] of longest) out.set(bid, (out.get(bid) ?? new Set()).add(lot));
  return out;
}

const middle = (values: readonly number[]): number => {
  const sorted = [...values].sort((p, q) => p - q);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/**
 * Residential buildings with a main side, and any building with a reading; ordered by bid. Reads
 * the City's sources and the boxes (a db from `loadSolidsDb`). A building the caller gives no side,
 * such as a hand-made tower, is no house.
 *
 * A reading goes to the building on its lot with the longest side on the street that was read, and
 * to none when no side is on it. A building that gets several, being on several lots, keeps the one
 * of the lot with most of its main side. It is residential when one of its lots is.
 */
export async function housesOf(
  db: Duck,
  sides: readonly StreetSide[],
  readings: Map<string, Reading>
): Promise<House[]> {
  const mains = new Map(sides.filter((s) => s.role === 'main').map((s) => [s.bid, s]));
  await createTableFromRows(
    db,
    'front_lines',
    [
      ['bid', 'VARCHAR'],
      ['ax', 'DOUBLE'],
      ['ay', 'DOUBLE'],
      ['bx', 'DOUBLE'],
      ['by_', 'DOUBLE']
    ],
    [...mains.values()].map((s) => [s.bid, ...s.a, ...s.b])
  );
  const lotsOf = await lotsAlongFront(db);
  const readOf = await readingsByBuilding(db, sides, lotsOf, readings);
  const facts = await factsByLot(db);
  const shapes = await shapesOf(db);
  const blocks = new Map(
    (
      await db.all<{ lot: string; block: string }>(
        `SELECT id AS lot, ${SQL_BLOCK_OF('id')} AS block FROM parcels`
      )
    ).map((r) => [r.lot, r.block])
  );
  await db.run('DROP TABLE front_lines');

  const houses: House[] = [];
  for (const { bid, areaM2, x, y, groundM, roofM, topM, edgeM, pitchedShare } of shapes.values()) {
    const lots = lotsOf.get(bid);
    if (!lots) continue;
    const readLot = lots.find((lot) => readOf.get(bid)?.has(lot));
    const lot = readLot ?? lots.find((l) => facts.get(l)!.residential);
    if (!lot) continue;
    const { year, useCode, units } = facts.get(lot)!;
    const side = mains.get(bid)!;
    const overPavement = groundM === null ? 0 : groundM - middle(side.pavementM);
    houses.push({
      bid,
      lot,
      block: blocks.get(lot)!,
      year,
      useCode,
      units,
      widthM: side.lengthM,
      setbackM: side.toLotLineM,
      areaM2,
      roofM: roofM + overPavement,
      topM: topM + overPavement,
      streetRoofM: edgeM + overPavement,
      pitchedShare,
      x,
      y,
      reading: readLot ? readings.get(readLot)! : null
    });
  }
  return houses;
}

// Whole words: a tile strip "beside gable" is not a side gable.
const CRAFTSMAN_NOTE = /craftsman|\bside[ -]gable/i;

/**
 * The type a read house teaches: the one that was read, or CR, which the readers had no code for. A
 * house is Craftsman when its note says so or names a side gable, or when it is a low, old house of
 * a type close to it (FRONTS.craftsman) with a sloped street roof.
 */
export function trainingType(h: House): FrontType | 'OT' {
  if (!h.reading) throw new Error(`fronts: ${h.bid} has no reading`);
  const { type, note, roof, floors } = h.reading;
  const { types, maxFloors, lastYear } = FRONTS.craftsman;
  const byRoof =
    roof === 'slope' &&
    floors !== null &&
    floors <= maxFloors &&
    (types as readonly string[]).includes(type) &&
    (h.year === null || h.year <= lastYear);
  return byRoof || CRAFTSMAN_NOTE.test(note) ? 'CR' : type;
}
