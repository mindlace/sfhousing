// The ground that outlines share: which pairs do, and what is left of an outline when others take
// theirs from it. The database only finds and measures; every shape is made here, to 1 mm.
import {
  area,
  difference,
  grow,
  inset,
  intersect,
  toGeoJson,
  union,
  type MultiPoly,
  type Ring
} from '../../geom.js';
import { createTableFromRows, type Duck } from '../duck.js';
import { tileIndexOf } from '../lidar/tile.js';

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A temporary table (i, geom) of the shapes, `i` their place in the list. */
export async function loadShapes(
  db: Duck,
  table: string,
  shapes: readonly MultiPoly[]
): Promise<void> {
  await createTableFromRows(
    db,
    `${table}_text`,
    [
      ['i', 'INTEGER'],
      ['g', 'VARCHAR']
    ],
    shapes.map((shape, i) => [i, toGeoJson(shape)])
  );
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ${table} AS
      SELECT i, ST_MakeValid(ST_GeomFromGeoJSON(g)) AS geom FROM ${table}_text;
    DROP TABLE ${table}_text`);
}

/** Places in the lists of the two tables. */
export interface SharedPair {
  a: number;
  b: number;
  m2: number;
}

/**
 * Every pair with ground in common; of one table with itself, each pair once with a < b. Pairs that
 * only touch are left out here and not in the query: a condition on the area there makes DuckDB
 * measure every pair of the city (40 s, not 0.1, for 20,000 outlines).
 */
export async function sharedPairs(db: Duck, a: string, b: string): Promise<SharedPair[]> {
  const pairs = await db.all<SharedPair>(`
    SELECT p.i AS a, q.i AS b, ST_Area(ST_Intersection(p.geom, q.geom)) AS m2
    FROM ${a} p JOIN ${b} q ON ST_Intersects(p.geom, q.geom)
    ${a === b ? 'WHERE p.i < q.i' : ''}
    ORDER BY a, b`);
  return pairs.filter(({ m2 }) => m2 > 0);
}

/**
 * Every pair within `withinM`. By boundaries: ST_DWithin of two polygons is true for any whose
 * extents line up in x or y, however far apart (see `clusterBuildings`).
 */
export function nearPairs(
  db: Duck,
  a: string,
  b: string,
  withinM: number
): Promise<{ a: number; b: number }[]> {
  return db.all<{ a: number; b: number }>(`
    WITH near AS (
      SELECT i, geom, ST_MakeEnvelope(ST_XMin(geom) - ${withinM}, ST_YMin(geom) - ${withinM},
        ST_XMax(geom) + ${withinM}, ST_YMax(geom) + ${withinM}) AS box
      FROM ${b})
    SELECT p.i AS a, q.i AS b FROM ${a} p JOIN near q ON ST_Intersects(p.geom, q.box)
    WHERE ST_Intersects(p.geom, q.geom)
       OR ST_DWithin(ST_Boundary(p.geom), ST_Boundary(q.geom), ${withinM})
    ORDER BY a, b`);
}

/** Corners nearer than this are one: cuts are rounded to 1 mm and leave such steps. */
const SAME_M = 0.002;
/** An outline that touches itself loses this much at its walls, and comes apart there. */
const PART_M = 0.005;

function withoutSteps(outline: MultiPoly): MultiPoly {
  const isStep = (a: Ring[number], b: Ring[number]): boolean =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) <= SAME_M;
  return outline.map((part) =>
    part
      .map((ring) => {
        const kept: Ring = [];
        for (const at of ring) if (kept.length === 0 || !isStep(at, kept.at(-1)!)) kept.push(at);
        while (kept.length > 1 && isStep(kept[0], kept.at(-1)!)) kept.pop();
        return kept;
      })
      .filter((ring) => ring.length >= 3)
  );
}

/** Whether a corner lies on a wall that is not its own. */
function touchesItself(outline: MultiPoly): boolean {
  const rings = outline.flat();
  return rings.some((ring) =>
    ring.some(([x, y], i) =>
      rings.some((other) =>
        other.some(([x1, y1], k) => {
          const next = (k + 1) % other.length;
          if (other === ring && (k === i || next === i)) return false;
          const [dx, dy] = [other[next][0] - x1, other[next][1] - y1];
          const along = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
          const t = Math.min(1, Math.max(0, along));
          return Math.hypot(x1 + t * dx - x, y1 + t * dy - y) <= SAME_M;
        })
      )
    )
  );
}

/**
 * The outline as valid polygons. Where two of its corners meet in a point, a ring crosses itself
 * there or a hole can be taken for that of the wrong part; so such an outline comes apart there.
 */
export function sound(outline: MultiPoly): MultiPoly {
  const tidy = withoutSteps(outline);
  return touchesItself(tidy) ? withoutSteps(inset(tidy, PART_M)) : tidy;
}

/**
 * The outline without the ground of `others`, opened by half of `wideM`: no strip narrower than
 * that is left, and corners stay square. The opening can square off a small bevel, so what it adds
 * is taken off again. [] when nothing is left.
 */
export function cutAway(
  outline: MultiPoly,
  others: readonly MultiPoly[],
  wideM: number
): MultiPoly {
  const rest = difference(outline, union([...others]));
  const opened = grow(inset(rest, wideM / 2), wideM / 2);
  return sound(intersect(opened, rest)).filter((part) => area([part]) >= wideM * wideM);
}

/** The list by the survey tile an outline starts in, so that each tile is read once. */
export function inTileOrder<T>(list: readonly T[], geomOf: (item: T) => MultiPoly): T[] {
  return list
    .map((item, i) => {
      const [x, y] = geomOf(item)[0][0][0];
      return { item, i, tile: tileIndexOf(x, y) };
    })
    .sort((p, q) => p.tile[0] - q.tile[0] || p.tile[1] - q.tile[1] || p.i - q.i)
    .map(({ item }) => item);
}
