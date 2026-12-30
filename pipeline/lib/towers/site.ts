// Where a hand-made tower stands and what is drawn there without it: the one reading of both that
// `scripts/assay score` hashes and `solids` holds the hashes to. Neither the locked building-solids
// artifact nor a shape file is read, so a tower the last run drew by hand changes nothing here.
import type { Duck } from '../duck.js';
import { entryHash, readLock, type Lock } from '../lock.js';
import { roofFitsFileOf } from '../roofs/artifact.js';
import { assemblePiecesCounting, type ArtifactPiece } from '../solids/assemble.js';
import { createCutter, createFrontsUnion } from '../solids/cut.js';
import type { FitRow } from '../solids/fitted.js';
import { fitsOf, lotsOf, renderRows } from '../solids/read.js';
import { LIDAR_ID, LIDAR_LOCK, readLidarLock } from '../../sources/lidar.js';
import { pointsHash, todayHash } from './scores.js';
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

/**
 * The building's ground, footprint, neighbours and lots; throws when the boxes gave it no ground.
 * The ground of the buildings in `replaced`, which the model stands in for, is part of the
 * footprint, and none of them is a neighbour.
 */
export async function siteOf(
  db: Duck,
  bid: string,
  replaced: readonly string[] = []
): Promise<TowerSite> {
  const own = `bid IN (${[bid, ...replaced].map(q).join()})`;
  const known = new Set(
    (await db.all<{ bid: string }>(`SELECT bid FROM buildings WHERE ${own}`)).map((r) => r.bid)
  );
  const missing = replaced.filter((r) => !known.has(r));
  if (missing.length)
    throw new Error(
      `${bid} replaces ${missing.join(', ')}, and the data has no building of that id`
    );
  const ground = replaced.length
    ? `(SELECT ST_Union_Agg(geom ORDER BY bid) FROM buildings WHERE ${own})`
    : `(SELECT geom FROM buildings WHERE ${own})`;
  const [building] = await db.all<{
    g: string;
    x: number;
    y: number;
    ground_m: number | null;
    shift_dx: number | null;
    shift_dy: number | null;
    is_guess: boolean | null;
  }>(`
    SELECT ST_AsGeoJSON(${ground}) AS g,
           ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y,
           ground_m, shift_dx, shift_dy,
           (SELECT o.source = 'overture' AND o.shift_source = 'guess'
            FROM src_outlines o WHERE o.bid = buildings.bid) AS is_guess
    FROM buildings LEFT JOIN bx_roofs USING (bid) WHERE bid = ${q(bid)}`);
  if (building.ground_m === null || building.shift_dx === null || building.shift_dy === null)
    throw new Error(`${bid}: the building boxes have no ground height or LiDAR shift for it`);
  const near = await db.all<{ bid: string; g: string; top_m: number }>(`
    SELECT b.bid, ST_AsGeoJSON(b.geom) AS g, t.top_m
    FROM buildings b
    JOIN (SELECT bid, max(height_m)::DOUBLE AS top_m FROM render_pieces GROUP BY bid) t USING (bid)
    WHERE NOT b.${own} AND ST_DWithin(b.geom, ${ground}, ${NEIGHBOUR_M})
    ORDER BY b.bid`);
  const lots = await db.all<{ id: string; g: string }>(`
    SELECT id, ST_AsGeoJSON(geom) AS g FROM parcels
    WHERE id IN (SELECT parcel_id FROM render_pieces WHERE bid = ${q(bid)})
    ORDER BY id`);
  return {
    bid,
    groundM: building.ground_m,
    shift: [building.shift_dx, building.shift_dy],
    shiftDoubted: building.is_guess === true,
    origin: [toMillimetre(building.x), toMillimetre(building.y)],
    footprint: ringsOf(building.g),
    neighbours: near.map((n) => ({ bid: n.bid, rings: ringsOf(n.g), topM: n.top_m })),
    lots: lots.map((lot) => ({ id: lot.id, rings: ringsOf(lot.g) }))
  };
}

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
  const fitsParquet = o.roofFitsFile ?? roofFitsFileOf(readLock(o.lockPath), o.rawDir, o.byName);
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

/** The hashes a tower's scores are held to, from today's data; the LiDAR's points are not read. */
export function scoreHashes(
  o: RawFiles,
  site: TowerSite,
  today: readonly ArtifactPiece[]
): { today: string; points: string } {
  const survey = surveyLock(o)?.sources.find((s) => s.id === LIDAR_ID);
  if (!survey) throw new Error(`${surveyLockPath(o)} has no ${LIDAR_ID}`);
  return {
    today: todayHash(today),
    points: pointsHash({ lidar: entryHash(survey), ...site })
  };
}
