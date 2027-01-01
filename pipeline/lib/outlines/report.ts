// What a run of `outlines` did and what somebody may want to look at, for
// pipeline/.cache/outlines/report.json and for the lines it prints. Nothing here changes a choice.
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import { lngLatOf } from '../fronts/place.js';
import type { NamedLidar } from '../lidar-named.js';
import { answerKey } from './answers.js';
import type { Derived } from './derive.js';
import { builtShare, groundOfGroup } from './ground.js';
import type { OutlineGroup } from './groups.js';
import { windowAt } from './kept.js';
import type { Vec } from './offset.js';
import { pieceBid, type RoofLeft } from './leftover.js';
import type { OutlineMove } from './moves.js';
import { MOVE_SOURCES } from './placing.js';
import { inTileOrder } from './shared-ground.js';
import { extentOf } from './sources.js';
import { sourceId } from './table.js';

type LngLat = [lng: number, lat: number];

/** Longitude and latitude to 7 decimals, about 1 cm. */
const lngLat = (at: Vec): LngLat => {
  const [lng, lat] = lngLatOf(at);
  return [Number(lng.toFixed(7)), Number(lat.toFixed(7))];
};
const m2 = (area: number): number => Math.round(area * 10) / 10;

/** The value a share of the sorted numbers lies under. */
const percentile = (sorted: Float64Array, share: number): number =>
  sorted[Math.round(share * (sorted.length - 1))] ?? 0;

export interface OutlinesReport {
  /** By name. The command prints those of 35_outlines.sql after them, `outlines.cut` too. */
  counts: Record<string, number>;
  /** Metres: the 1st, 50th and 99th percentile of the City's offsets, east and north. */
  offsets: { east: number[]; north: number[] };
  /** How many of the readers' moves were made, were stale, and were made to no use. */
  moves: { applied: number; stale: number; unused: number };
  [list: string]: unknown;
}

/** City buildings nobody answered about that stand in the city, half built or more. */
async function cityOnlyToLook(db: Duck, lidar: NamedLidar | null, d: Derived) {
  const ids = d.choice.notAdded.filter(({ why }) => why === 'no answer').map(({ city }) => city);
  await db.run(`
    CREATE OR REPLACE TEMP TABLE rp_open AS
    SELECT sf16_bldgid AS id, NULL::VARCHAR AS split_from, geom FROM ol_city
    WHERE sf16_bldgid IN (${ids.map((id) => `'${id}'`).join(', ') || 'NULL'})`);
  const inCity = await db.all<{ id: string }>(
    "SELECT id FROM stands_in_city('rp_open') ORDER BY id"
  );
  await db.run('DROP TABLE rp_open');
  return inTileOrder(inCity, ({ id }) => d.placed.city.get(id)!)
    .flatMap(({ id }) => {
      const outline = d.placed.city.get(id)!;
      const share = builtShare(windowAt(lidar, extentOf([outline])), outline);
      if (share === null || share < OUTLINES.openShare) return [];
      const { at, areaM2 } = d.city.get(id)!;
      return [
        { city: id, at: lngLat(at), areaM2: m2(areaM2), builtShare: Number(share.toFixed(2)) }
      ];
    })
    .sort((a, b) => (a.city < b.city ? -1 : 1));
}

/** Added buildings and roofs outside the city, which 35_outlines.sql leaves out for that. */
async function outsideTheCity(db: Duck): Promise<string[]> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE rp_added AS
    SELECT bid AS id, split_from, ST_GeomFromWKB(geom) AS geom FROM src_outlines
    WHERE source IN ('city-only', 'piece')`);
  const rows = await db.all<{ id: string }>(`
    SELECT id FROM rp_added WHERE id NOT IN (SELECT id FROM stands_in_city('rp_added'))
    ORDER BY id`);
  await db.run('DROP TABLE rp_added');
  return rows.map(({ id }) => id);
}

/** Overture outlines with no City one beside them, on much open ground, that nobody looked at. */
function overtureOnlyToLook(lidar: NamedLidar | null, d: Derived) {
  const kept = d.outlines.filter((o) => o.source === 'overture' && o.why === 'overture-kept');
  return inTileOrder(kept, (o) => o.geom!)
    .flatMap(({ bid, geom }) => {
      const w = windowAt(lidar, extentOf([geom!]));
      const none = { city: [], overture: [] };
      const ground = groundOfGroup(w, { city: [], overture: [geom!] }, none);
      const { overtureM2, overtureWrongM2 } = ground;
      if (overtureWrongM2 < Math.max(OUTLINES.clearM2, OUTLINES.clearShare * overtureM2)) return [];
      return [
        {
          overture: bid,
          at: lngLat(d.overture.get(bid)!.at),
          areaM2: m2(overtureM2),
          openM2: m2(overtureWrongM2)
        }
      ];
    })
    .sort((a, b) => (a.overture < b.overture ? -1 : 1));
}

/**
 * Everything the run found, with a place for whatever somebody may look for on a map. Reads
 * src_outlines as `writeOutlines` left it.
 */
export async function outlinesReport(
  db: Duck,
  lidar: NamedLidar | null,
  d: Derived
): Promise<OutlinesReport> {
  const { choice, overlaps, roofs, placed, input, moves } = d;
  /** The place of an answer key: its first outline that is still there. */
  const keyAt = (key: string): { key: string; at: LngLat | null } => {
    const [overture, city] = key.split('|').map((ids) => ids.split(','));
    const found =
      overture.map((id) => d.overture.get(id)).find(Boolean) ??
      city.map((id) => d.city.get(id)).find(Boolean);
    return { key, at: found ? lngLat(found.at) : null };
  };
  /** The place of a building's id, also of one the City adds. */
  const bidAt = (bid: string): LngLat | null => {
    const found = d.overture.get(bid) ?? d.city.get(bid.replace(/^city-/, '201006.'));
    return found ? lngLat(found.at) : null;
  };
  const moveAt = ({ source, outline }: Pick<OutlineMove, 'source' | 'outline'>) => {
    const found = d[source].get(outline);
    return { source, outline, at: found ? lngLat(found.at) : null };
  };
  const roofRow = ({ from, under, geom, piece, areaM2, roofM2, touches }: RoofLeft) => ({
    bid: pieceBid(sourceId(from), piece),
    from,
    under,
    piece,
    areaM2: m2(areaM2),
    roofM2: m2(roofM2),
    touches,
    corners: geom.map((part) => part.map((ring) => ring.map(lngLat)))
  });

  const isStale = new Set(choice.staleAnswers);
  const answered = new Set(
    input.answers
      .filter((a) => a.piece === '')
      .map((a) => answerKey(a.overture, a.city))
      .filter((key) => !isStale.has(key))
  );
  const keyOf = (g: OutlineGroup): string =>
    answerKey(
      g.overture,
      g.city.filter((id) => input.cityAreaM2.get(id)! >= OUTLINES.smallCityM2)
    );
  const severalUnderCity = placed.groups.filter(
    (g) => g.overture.length > 1 && !keyOf(g).endsWith('||') && !answered.has(keyOf(g))
  );
  const cityOnly = await cityOnlyToLook(db, lidar, d);
  const overtureOnly = overtureOnlyToLook(lidar, d);

  const { outlines } = d;
  const split = outlines.filter((o) => o.why === 'split');
  const dropped = (why: string): number => overlaps.dropped.filter((o) => o.why === why).length;
  const answers = input.answers.length;
  const counts: Record<string, number> = {
    sure: placed.sure,
    groups: placed.groups.length,
    ...Object.fromEntries(Object.entries(choice.rules).map(([rule, n]) => [`rule.${rule}`, n])),
    ...Object.fromEntries(
      MOVE_SOURCES.map((source) => [
        `moved.${source}`,
        [...placed.moves.values()].filter((move) => move.source === source).length
      ])
    ),
    'answers.used': answers - choice.staleAnswers.length - roofs.staleAnswers.length,
    'answers.stale': choice.staleAnswers.length + roofs.staleAnswers.length,
    'answers.low': choice.low.length,
    unanswered: choice.unanswered.length,
    to_draw: choice.toDraw.length + roofs.toDraw.length,
    added: outlines.filter((o) => o.why === 'answer:add').length,
    not_added: choice.notAdded.length,
    split_buildings: new Set(split.map((o) => o.splitFrom)).size,
    split_adds: split.length,
    splits_to_look: choice.splitsToLook.length,
    gone: outlines.filter((o) => o.why === 'answer:gone').length,
    taken_in: outlines.filter((o) => o.why === 'taken-in').length,
    'dropped.rest': dropped('cut:rest'),
    'dropped.open': dropped('cut:open'),
    'dropped.row': dropped('cut:row'),
    cut_to_look: overlaps.toLook.length,
    'roofs.city': roofs.left.filter(({ from }) => 'city' in from).length,
    'roofs.overture': roofs.left.filter(({ from }) => 'overture' in from).length,
    'roofs.unanswered': roofs.unanswered.length,
    'roofs.apart': roofs.apart.length,
    city_only_to_look: cityOnly.length,
    overture_only_to_look: overtureOnly.length,
    several_under_city: severalUnderCity.length
  };
  const spread = (axis: 0 | 1): number[] => {
    const sorted = Float64Array.from([...placed.offsets.values()], (at) => at[axis]).sort();
    return [0.01, 0.5, 0.99].map((share) => percentile(sorted, share));
  };
  return {
    counts,
    offsets: { east: spread(0), north: spread(1) },
    moves: {
      applied: moves.moved.length,
      stale: moves.stale.length,
      unused: moves.unused.length
    },
    moved: moves.moved.map((m) => ({ ...m, ...moveAt(m) })),
    staleMoves: moves.stale.map(moveAt),
    unusedMoves: moves.unused.map(moveAt),
    staleAnswers: [...choice.staleAnswers, ...roofs.staleAnswers].map(keyAt),
    unanswered: choice.unanswered.map(keyAt),
    toDraw: [...choice.toDraw, ...roofs.toDraw].map(keyAt),
    low: choice.low.map(keyAt),
    notAdded: choice.notAdded
      .filter(({ why }) => !why.startsWith('under'))
      .map((n) => ({ ...n, at: lngLat(d.city.get(n.city)!.at) })),
    splitsToLook: choice.splitsToLook.map(keyAt),
    dropped: overlaps.dropped.map((o) => ({ ...o, at: bidAt(o.bid) })),
    cutToLook: overlaps.toLook.map(({ bid, cutShare }) => ({
      bid,
      cutShare: Number(cutShare.toFixed(3)),
      at: bidAt(bid)
    })),
    roofsLeft: roofs.left.map(roofRow),
    roofsUnanswered: roofs.unanswered.map(({ from, piece }) => pieceBid(sourceId(from), piece)),
    roofsApart: roofs.apart.map(({ piece, to }) => ({ to, ...roofRow(piece) })),
    outsideTheCity: (await outsideTheCity(db)).map((bid) => ({ bid, at: bidAt(bid) })),
    cityOnlyToLook: cityOnly,
    overtureOnlyToLook: overtureOnly,
    severalUnderCity: severalUnderCity.map((g) => keyAt(keyOf(g)))
  };
}
