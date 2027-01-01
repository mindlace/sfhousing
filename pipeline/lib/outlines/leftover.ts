// Roofs that no chosen outline holds, and what the answers about them do: join one to a building,
// make it a building of its own, or leave it.
import { createHash } from 'node:crypto';
import { area, grow, inset, union, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import { lngLatOf } from '../fronts/place.js';
import type { Duck } from '../duck.js';
import type { RasterWindow } from '../lidar/mosaic.js';
import { cellMask, label4 } from '../lidar/raster.js';
import { insidePolygons } from '../roofs/polygons.js';
import { answerKey, type OutlineAnswer } from './answers.js';
import type { PlacedOutline } from './overlaps.js';
import {
  byText,
  cutAway,
  inTileOrder,
  loadShapes,
  nearPairs,
  sharedPairs,
  sound
} from './shared-ground.js';

export interface RoofLeft {
  /** The outline it is a piece of. */
  from: { overture: string } | { city: string };
  /** That Overture id, or the group's `mostShared`: becomes `splitFrom`. */
  under: string;
  /** EPSG:7131, one polygon. */
  geom: MultiPoly;
  /** 'lon,lat,m2', the point inside it, as an answer names it. */
  piece: string;
  areaM2: number;
  /** The largest built patch. */
  roofM2: number;
  /** Ids of the chosen outlines at its edge, sorted. */
  touches: string[];
}

type Source = Pick<RoofLeft, 'from' | 'under' | 'geom'>;

const isCity = (from: RoofLeft['from']): boolean => 'city' in from;
const idOf = (from: RoofLeft['from']): string => ('city' in from ? from.city : from.overture);

/** The parts that are large enough, each an outline of its own. */
const partsOf = (left: MultiPoly): MultiPoly[] =>
  left.map((part) => [part]).filter((part) => area(part) >= OUTLINES.roofMinM2);

/** Of two pieces, the one that keeps the ground both claim comes first. */
function byClaim(a: Source & { areaM2: number }, b: Source & { areaM2: number }): number {
  const [[p, q], [r, s]] = [a.geom[0][0][0], b.geom[0][0][0]];
  return (
    Number(isCity(b.from)) - Number(isCity(a.from)) ||
    b.areaM2 - a.areaM2 ||
    byText(idOf(a.from), idOf(b.from)) ||
    p - r ||
    q - s
  );
}

/** What the final outlines do not hold of each source: parts that are wide and large enough. */
async function unheld(
  db: Duck,
  outlines: readonly MultiPoly[],
  sources: readonly Source[]
): Promise<(Source & { areaM2: number })[]> {
  await loadShapes(
    db,
    'lo_source',
    sources.map((s) => s.geom)
  );
  const holders = new Map<number, { outline: number; m2: number }[]>();
  for (const { a, b, m2 } of await sharedPairs(db, 'lo_source', 'lo_outline'))
    holders.set(a, [...(holders.get(a) ?? []), { outline: b, m2 }]);
  const shared = new Map<number, { with: number; m2: number }[]>();
  for (const { a, b, m2 } of await sharedPairs(db, 'lo_outline', 'lo_outline'))
    shared.set(a, [...(shared.get(a) ?? []), { with: b, m2 }]);

  const found = sources.flatMap((source, i) => {
    const held = holders.get(i) ?? [];
    // ground that two of them hold is in the sum twice; with it, what is left is never too little
    const heldBy = new Set(held.map((h) => h.outline));
    const twiceM2 = held
      .flatMap((h) => shared.get(h.outline) ?? [])
      .reduce((sum, s) => sum + (heldBy.has(s.with) ? s.m2 : 0), 0);
    const heldM2 = held.reduce((sum, h) => sum + h.m2, 0) - twiceM2;
    if (area(source.geom) - heldM2 < OUTLINES.roofMinM2 - 0.01) return [];
    const others = held.map((h) => outlines[h.outline]);
    return partsOf(cutAway(source.geom, others, OUTLINES.roofWideM)).map((geom) => ({
      ...source,
      geom,
      areaM2: area(geom)
    }));
  });
  return found.sort(byClaim);
}

/** The pieces, no two on the same ground: the later one loses it. */
async function claimed(
  db: Duck,
  pieces: readonly (Source & { areaM2: number })[]
): Promise<(Source & { areaM2: number })[]> {
  await loadShapes(
    db,
    'lo_piece',
    pieces.map((p) => p.geom)
  );
  const earlier = new Map<number, number[]>();
  for (const { a, b } of await sharedPairs(db, 'lo_piece', 'lo_piece'))
    earlier.set(b, [...(earlier.get(b) ?? []), a]);
  const kept: MultiPoly[][] = [];
  pieces.forEach((piece, i) => {
    const others = (earlier.get(i) ?? []).flatMap((k) => kept[k]);
    kept.push(
      others.length === 0 ? [piece.geom] : partsOf(cutAway(piece.geom, others, OUTLINES.roofWideM))
    );
  });
  return pieces.flatMap((piece, i) =>
    kept[i].map((geom) => ({ ...piece, geom, areaM2: area(geom) }))
  );
}

/**
 * The largest patch of built cells inside the outline, after an opening with a disc of roofWideM:
 * nothing narrower is in it. Vegetation and cells that cannot be read are not built.
 */
function builtPatchM2(w: RasterWindow, outline: MultiPoly): number {
  const { nx, ny, res, hag, veg } = w;
  const built = cellMask(w, outline);
  for (let k = 0; k < built.length; k++) if (!(hag[k] > OUTLINES.builtM) || veg[k]) built[k] = 0;

  const across = Math.round(OUTLINES.roofWideM / res);
  const middle = (across - 1) / 2;
  const disc: number[] = [];
  for (let j = 0; j < across; j++)
    for (let i = 0; i < across; i++)
      if ((i - middle) ** 2 + (j - middle) ** 2 <= (across / 2) ** 2) disc.push(j * nx + i);
  const opened = new Uint8Array(built.length);
  for (let j = 0; j + across <= ny; j++)
    for (let i = 0; i + across <= nx; i++) {
      const at = j * nx + i;
      if (disc.every((d) => built[at + d])) for (const d of disc) opened[at + d] = 1;
    }

  const { labels, n } = label4(opened, nx, ny);
  const cells = new Array<number>(n + 1).fill(0);
  for (const label of labels) if (label > 0) cells[label]++;
  return Math.max(...cells) * res * res;
}

/**
 * The roofs that no outline in `placed` holds, the City's first. `sources`: every placed outline
 * whose ground may be lost. No two are on the same ground, nor any on that of an outline. The
 * survey is asked once about each piece that is wide and large enough.
 */
export async function roofsLeft(
  db: Duck,
  placed: readonly PlacedOutline[],
  sources: readonly Source[],
  window: (outline: MultiPoly) => Promise<RasterWindow | null>
): Promise<RoofLeft[]> {
  const drawn = placed
    .flatMap(({ bid, geom }) => (geom ? [{ bid, geom }] : []))
    .sort((a, b) => byText(a.bid, b.bid));
  const outlines = drawn.map((d) => d.geom);
  await loadShapes(db, 'lo_outline', outlines);
  const pieces = await claimed(db, await unheld(db, outlines, sources));

  const roofM2 = new Map<Source, number>();
  for (const piece of inTileOrder(pieces, (p) => p.geom)) {
    const w = await window(piece.geom);
    roofM2.set(piece, w ? builtPatchM2(w, piece.geom) : 0);
  }
  const roofs = pieces.filter((p) => roofM2.get(p)! >= OUTLINES.roofMinM2);

  await loadShapes(
    db,
    'lo_piece',
    roofs.map((p) => p.geom)
  );
  const points = await db.all<{ x: number; y: number }>(`
    SELECT ST_X(p) AS x, ST_Y(p) AS y
    FROM (SELECT i, ST_PointOnSurface(geom) AS p FROM lo_piece) ORDER BY i`);
  const touches = roofs.map((): string[] => []);
  for (const { a, b } of await nearPairs(db, 'lo_piece', 'lo_outline', OUTLINES.touchM))
    touches[a].push(drawn[b].bid);
  await db.run('DROP TABLE lo_outline; DROP TABLE lo_source; DROP TABLE lo_piece');

  return roofs.map(({ from, under, geom, areaM2 }, i) => {
    const [lng, lat] = lngLatOf([points[i].x, points[i].y]);
    return {
      from,
      under,
      geom,
      piece: `${lng.toFixed(7)},${lat.toFixed(7)},${areaM2.toFixed(1)}`,
      areaM2,
      roofM2: roofM2.get(roofs[i])!,
      touches: touches[i]
    };
  });
}

/** Whether a point given in degrees is inside. */
const holds = (outline: MultiPoly, lng: number, lat: number): boolean =>
  insidePolygons(
    lng,
    lat,
    outline.map((part) => part.map((ring) => ring.map(lngLatOf)))
  );

/** Half the width of a slit that closes when outlines are joined: corners are kept to 1 mm. */
const SLIT_M = 0.01;
/** Outlines that touch as one. */
export const joined = (outlines: readonly MultiPoly[]): MultiPoly =>
  sound(inset(grow(union([...outlines]), SLIT_M), SLIT_M));

const DRAW = 'draw:';
const keyOf = (a: OutlineAnswer): string => answerKey(a.overture, a.city, a.piece);

/** The id of a roof left over: that of the outline it is a piece of, and the piece as named. */
export function pieceBid(outline: string, piece: string): string {
  const hash = createHash('sha256').update(`${outline}|${piece}`).digest('hex');
  return `piece-${hash.slice(0, 8)}`;
}

/**
 * The outlines with what the answers say of the roofs left over, those of their own at the end by
 * id. `left` must be what `roofsLeft` found for the same `placed`: its pieces share no ground with
 * an outline or with each other, so adding one makes no overlap. Of several answers about one
 * piece the newest counts, then the first by its key; the others are stale. An answer is about one
 * piece at most. `unanswered` are the pieces without an answer that counts; `apart` those joined to
 * a building that they do not touch. The keys are sorted.
 */
export function applyRoofs(
  placed: readonly PlacedOutline[],
  left: readonly RoofLeft[],
  answers: readonly OutlineAnswer[],
  seen: (from: RoofLeft['from']) => string
): {
  placed: PlacedOutline[];
  unanswered: RoofLeft[];
  apart: { piece: RoofLeft; to: string }[];
  staleAnswers: string[];
  toDraw: string[];
} {
  const piecesOf = new Map<string, RoofLeft[]>();
  for (const piece of left) {
    const key = isCity(piece.from)
      ? answerKey([], [idOf(piece.from)])
      : answerKey([idOf(piece.from)], []);
    piecesOf.set(key, [...(piecesOf.get(key) ?? []), piece]);
  }
  const pieceOf = (a: OutlineAnswer): RoofLeft | undefined => {
    const pieces = piecesOf.get(answerKey(a.overture, a.city));
    if (!pieces || a.seen !== seen(pieces[0].from)) return undefined;
    const [lng, lat, m2] = a.piece.split(',').map(Number);
    return pieces.find(
      (p) => Math.abs(p.areaM2 - m2) <= OUTLINES.roofSameShare * m2 && holds(p.geom, lng, lat)
    );
  };

  const aboutPieces = answers
    .filter((a) => a.piece !== '')
    .sort((a, b) => byText(b.date, a.date) || byText(keyOf(a), keyOf(b)));
  const answerOf = new Map<RoofLeft, OutlineAnswer>();
  for (const a of aboutPieces) {
    const piece = pieceOf(a);
    if (piece && !answerOf.has(piece)) answerOf.set(piece, a);
  }

  const own: PlacedOutline[] = [];
  for (const [piece, a] of answerOf)
    if (a.choice === 'own')
      own.push({
        bid: pieceBid([...a.overture, ...a.city].join(), a.piece),
        source: 'piece',
        why: 'answer:own',
        cityIds: [],
        splitFrom: piece.under,
        geom: piece.geom,
        cutM2: 0
      });
  own.sort((a, b) => byText(a.bid, b.bid));
  const all = [...placed, ...own];

  const drawn = new Set(all.filter((p) => p.geom).map((p) => p.bid));
  const parts = new Map<string, MultiPoly[]>();
  for (const [piece, a] of answerOf) {
    if (a.choice !== 'part') continue;
    if (drawn.has(a.to)) parts.set(a.to, [...(parts.get(a.to) ?? []), piece.geom]);
    else answerOf.delete(piece);
  }

  const used = new Set(answerOf.values());
  return {
    placed: all.map((p) => {
      const more = parts.get(p.bid);
      return p.geom && more ? { ...p, geom: joined([p.geom, ...more]) } : p;
    }),
    unanswered: left.filter((piece) => !answerOf.has(piece)),
    apart: left.flatMap((piece) => {
      const to = answerOf.get(piece)?.to;
      return to && !piece.touches.includes(to) ? [{ piece, to }] : [];
    }),
    staleAnswers: aboutPieces
      .filter((a) => !used.has(a))
      .map(keyOf)
      .sort(byText),
    toDraw: [...used]
      .filter((a) => a.choice === 'leave' && a.reason.startsWith(DRAW))
      .map(keyOf)
      .sort(byText)
  };
}
