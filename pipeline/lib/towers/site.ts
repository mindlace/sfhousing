// Where a hand-made tower stands, which a review's hashes are made from, and what is drawn there
// without it. Neither the locked building-solids artifact nor a shape file is read, so a tower the
// last run drew by hand changes nothing here.
import type { Duck } from '../duck.js';
import { readLock, type Lock } from '../lock.js';
import { roofFitsFileOf } from '../roofs/artifact.js';
import { assemblePiecesCounting, type ArtifactPiece } from '../solids/assemble.js';
import { createCutter, createFrontsUnion } from '../solids/cut.js';
import type { FitRow } from '../solids/fitted.js';
import { fitsOf, lotsOf, renderRows } from '../solids/read.js';
import { LIDAR_LOCK, readLidarLock } from '../../sources/lidar.js';
import type { Point2, ShapeFile } from './shape.js';

/** Buildings this near the footprint are neighbours: as far out as the points are read. */
const NEIGHBOUR_M = 12;
/** The lock and the raw files it names. */
export interface RawFiles {
  lockPath: string;
  rawDir: string;
  /** Raw files are kept by name: the mini fixture. */
  byName: boolean;
  /** The lock that names the survey (default the live one; the mini's with `byName`). */
  lidarLockPath?: string;
  /** The locked roof fits in a file that is quicker to read one building of. */
  roofFitsFile?: string;
}

const surveyLockPath = (o: Pick<RawFiles, 'byName' | 'lidarLockPath'>): string =>
  o.lidarLockPath ?? LIDAR_LOCK[o.byName ? 'fixture' : 'live'];

/** The survey's lock, or null when there is none. */
export const surveyLock = (o: Pick<RawFiles, 'byName' | 'lidarLockPath'>): Lock | null =>
  readLidarLock(surveyLockPath(o));

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

export type Ring = Point2[];

export interface TowerSite {
  bid: string;
  groundM: number;
  /** The survey's points less this stand on the footprint as it is drawn. */
  shift: Point2;
  /**
   * Whether the footprint may stand off the points: it is Overture's, and no fit nor City outline
   * said where the building is.
   */
  shiftDoubted: boolean;
  /** The footprint's middle, to 1 mm: where a new file's frame starts. */
  origin: Point2;
  /** Every ring of the footprint, replaced buildings' too, in EPSG:7131, read even-odd. */
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[]; topM: number }[];
  /** The lots the building's render pieces name, in EPSG:7131, sorted by id. */
  lots: { id: string; rings: Ring[] }[];
}

/** The rings of a GeoJSON polygon or multipolygon, each without its closing repeat. */
function ringsOf(geojson: string): Ring[] {
  const { type, coordinates } = JSON.parse(geojson) as { type: string; coordinates: unknown };
  const polygons =
    type === 'Polygon' ? [coordinates as Ring[]] : (coordinates as Ring[][] | undefined);
  if (!polygons || (type !== 'Polygon' && type !== 'MultiPolygon'))
    throw new Error(`a footprint is a ${type}`);
  return polygons.flat().map((ring) => ring.slice(0, -1).map(([x, y]): Point2 => [x, y]));
}

const toMillimetre = (m: number): number => Math.round(m * 1000) / 1000;

/** Metres to spare where only the boxes round two shapes are compared. */
const TO_SPARE_M = 1;

/**
 * Each building's ground, footprint, neighbours and lots, in the order asked, or why there are none:
 * the data has no building of that id, or the boxes gave it no ground. `wanted` holds the buildings
 * that each one's model stands in for: their ground is part of the footprint, and none of them is a
 * neighbour.
 */
export async function sitesOf(
  db: Duck,
  wanted: ReadonlyMap<string, readonly string[]>
): Promise<Map<string, TowerSite | { problem: string }>> {
  const pairs = [...wanted].flatMap(([bid, replaced]) =>
    [bid, ...replaced].map((part) => ({ bid, part }))
  );
  // one literal: the parser keeps 16 KB for each
  const own = `own AS MATERIALIZED (
    SELECT p.bid, p.part FROM (
      SELECT unnest(from_json(${q(JSON.stringify(pairs))}, '[{"bid":"VARCHAR","part":"VARCHAR"}]')) AS p
    ))`;
  // a footprint alone is read as it is: a union would lay its corners out anew
  const ground = `ground AS MATERIALIZED (
    SELECT own.bid, CASE WHEN count(*) = 1 THEN any_value(b.geom)
                         ELSE ST_Union_Agg(b.geom ORDER BY b.bid) END AS g
    FROM own JOIN buildings b ON b.bid = own.part GROUP BY own.bid)`;
  const known = new Set(
    (
      await db.all<{ bid: string }>(
        `WITH ${own} SELECT bid FROM buildings WHERE bid IN (SELECT part FROM own)`
      )
    ).map((r) => r.bid)
  );
  const buildings = await db.all<{
    bid: string;
    g: string;
    x: number;
    y: number;
    ground_m: number | null;
    shift_dx: number | null;
    shift_dy: number | null;
    is_guess: boolean | null;
  }>(`
    WITH ${own}, ${ground}
    SELECT bid, ST_AsGeoJSON(ground.g) AS g,
           ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y,
           ground_m, shift_dx, shift_dy,
           (SELECT o.source = 'overture' AND o.shift_source = 'guess'
            FROM src_outlines o WHERE o.bid = buildings.bid) AS is_guess
    FROM ground JOIN buildings USING (bid) LEFT JOIN bx_roofs USING (bid)`);
  const near = await db.all<{ of: string; bid: string; g: string; top_m: number }>(`
    WITH ${own}, ${ground},
    around AS MATERIALIZED (
      SELECT bid, g, ST_XMin(g) - ${NEIGHBOUR_M + TO_SPARE_M} AS x0,
             ST_XMax(g) + ${NEIGHBOUR_M + TO_SPARE_M} AS x1,
             ST_YMin(g) - ${NEIGHBOUR_M + TO_SPARE_M} AS y0,
             ST_YMax(g) + ${NEIGHBOUR_M + TO_SPARE_M} AS y1
      FROM ground),
    boxed AS MATERIALIZED (
      SELECT bid, geom, ST_XMin(geom) AS x0, ST_XMax(geom) AS x1,
             ST_YMin(geom) AS y0, ST_YMax(geom) AS y1
      FROM buildings),
    beside AS MATERIALIZED (
      SELECT a.bid AS of, b.bid, a.g, b.geom
      FROM around a JOIN boxed b
        ON b.x0 <= a.x1 AND b.x1 >= a.x0 AND b.y0 <= a.y1 AND b.y1 >= a.y0)
    SELECT n.of, n.bid, ST_AsGeoJSON(n.geom) AS g, t.top_m
    FROM beside n
    JOIN (SELECT bid, max(height_m)::DOUBLE AS top_m FROM render_pieces GROUP BY bid) t USING (bid)
    WHERE ST_DWithin(n.geom, n.g, ${NEIGHBOUR_M})
      AND NOT EXISTS (FROM own WHERE own.bid = n.of AND own.part = n.bid)
    ORDER BY n.of, n.bid`);
  const lots = await db.all<{ bid: string; id: string; g: string }>(`
    WITH ${own}
    SELECT r.bid, p.id, ST_AsGeoJSON(p.geom) AS g
    FROM (SELECT DISTINCT bid, parcel_id FROM render_pieces WHERE bid IN (SELECT bid FROM own)) r
    JOIN parcels p ON p.id = r.parcel_id
    ORDER BY r.bid, p.id`);
  const buildingOf = new Map(buildings.map((b) => [b.bid, b]));
  const nearTo = Map.groupBy(near, (n) => n.of);
  const lotsUnder = Map.groupBy(lots, (lot) => lot.bid);
  const siteFor = (bid: string, replaced: readonly string[]): TowerSite => {
    const missing = replaced.filter((r) => !known.has(r));
    if (missing.length)
      throw new Error(
        `${bid} replaces ${missing.join(', ')}, and the data has no building of that id`
      );
    const building = buildingOf.get(bid);
    if (!building) throw new Error(`${bid}: the data has no building of that id`);
    if (building.ground_m === null || building.shift_dx === null || building.shift_dy === null)
      throw new Error(`${bid}: the building boxes have no ground height or LiDAR shift for it`);
    return {
      bid,
      groundM: building.ground_m,
      shift: [building.shift_dx, building.shift_dy],
      shiftDoubted: building.is_guess === true,
      origin: [toMillimetre(building.x), toMillimetre(building.y)],
      footprint: ringsOf(building.g),
      neighbours: (nearTo.get(bid) ?? []).map((n) => ({
        bid: n.bid,
        rings: ringsOf(n.g),
        topM: n.top_m
      })),
      lots: (lotsUnder.get(bid) ?? []).map((lot) => ({ id: lot.id, rings: ringsOf(lot.g) }))
    };
  };
  return new Map(
    [...wanted].map(([bid, replaced]): [string, TowerSite | { problem: string }] => {
      try {
        return [bid, siteFor(bid, replaced)];
      } catch (error) {
        return [bid, { problem: (error as Error).message }];
      }
    })
  );
}

/** `sitesOf` for one building; throws what is wrong with it. */
export async function siteOf(
  db: Duck,
  bid: string,
  replaced: readonly string[] = []
): Promise<TowerSite> {
  const site = (await sitesOf(db, new Map([[bid, replaced]]))).get(bid)!;
  if ('problem' in site) throw new Error(site.problem);
  return site;
}

/** The roof fits that today's shapes are made with, null for none. */
export const fitsFileOf = (o: RawFiles): string | null =>
  o.roofFitsFile ?? roofFitsFileOf(readLock(o.lockPath), o.rawDir, o.byName);

/** The pieces `solids` makes of the buildings today, no shape file read, in the order given. */
export async function todayPieces(
  db: Duck,
  o: RawFiles,
  bids: readonly string[]
): Promise<ArtifactPiece[]> {
  const pieces: ArtifactPiece[] = [];
  for (const bid of bids) pieces.push(...(await piecesOfOne(db, o, bid)));
  return pieces;
}

async function piecesOfOne(db: Duck, o: RawFiles, bid: string): Promise<ArtifactPiece[]> {
  const rows = await renderRows(db, bid, bid);
  const lots = await lotsOf(db, bid, bid);
  const fitsParquet = fitsFileOf(o);
  const fits = fitsParquet
    ? (await fitsOf(db, fitsParquet, bid, bid)).fits
    : new Map<string, FitRow>();
  const [cutter, unionFronts] = fits.size
    ? [await createCutter(), await createFrontsUnion()]
    : [undefined, undefined];
  return assemblePiecesCounting(rows, lots, undefined, undefined, fits, cutter, unionFronts).pieces;
}

/** The buildings the file's model stands in for. */
export const replacedBy = (file: ShapeFile | undefined): string[] =>
  (file?.replaces ?? []).map((r) => r.bid);
