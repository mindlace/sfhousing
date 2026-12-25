/**
 * The roads inside the ground grid cut into pieces, each with one set of flags, and the junctions
 * they meet at: Overture's segments and, for what those lack, the basemap's lines.
 */
import type { DeckPaint } from '../../../src/lib/data/decks-codec';
import { DECKS } from '../../decks-config';
import { GROUND } from '../../ground-config';
import type { RoadSegment, SegmentRange } from '../../sources/overture-roads';
import { gridBounds } from '../ground/terrain';
import type { LngLat } from './artifact';
import { placesOf, type BasemapBridge } from './basemap-bridges';
import {
  alongOf,
  byPlace,
  distanceToLineM,
  EdgeIndex,
  edgeCrossingsM,
  isInside,
  pointAt,
  stretchesWhere,
  stretchOf,
  VERTEX_M,
  type End,
  type Step
} from './polyline';
import type { BridgeKind } from './runs';

const PAINT_OF_CLASS: Record<string, DeckPaint> = {
  motorway: 'highway',
  trunk: 'major',
  primary: 'major',
  secondary: 'major',
  tertiary: 'major',
  residential: 'minor',
  unclassified: 'minor',
  service: 'service'
};
const PATH_CLASSES = ['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'bridleway', 'track'];

/** Where pieces meet or end. */
export interface Junction {
  id: string;
  /** False where one road's flags change, or the grid ends. */
  isConnector: boolean;
  atEdge: boolean;
  /** The pieces here, each at the end that is here. */
  steps: Step<Piece>[];
}

/** A part of a road between two junctions, with one set of flags. */
export interface Piece {
  line: LngLat[];
  lengthM: number;
  junctions: [Junction, Junction];
  paint: DeckPaint;
  kind: BridgeKind;
  use: 'bridge' | 'tunnel' | 'ground';
  level: number;
  /** Its OpenStreetMap ways, in order. */
  ways: string[];
}

export const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a line goes through a place, to DECKS.matchM. */
export const passes = (line: readonly LngLat[], place: LngLat): boolean =>
  distanceToLineM(place, line) <= DECKS.matchM;

/** Whether an unflagged line is one of DECKS.joinedGaps: known to be a bridge. */
export function isJoinedGap(line: readonly LngLat[]): boolean {
  return DECKS.joinedGaps.some(([lng, lat]) => passes(line, [lng, lat]));
}

function paintOf(segment: RoadSegment): DeckPaint {
  if (segment.subtype === 'rail') return 'rail';
  if (segment.subclass === 'link') return 'link';
  return PAINT_OF_CLASS[segment.class ?? ''] ?? 'path';
}

function kindOf(segment: RoadSegment): BridgeKind {
  if (segment.subtype === 'rail') return 'rail';
  return PATH_CLASSES.includes(segment.class ?? '') ? 'path' : 'road';
}

/** Makes a piece of a line and tells its junctions. */
function addPiece(pieces: Piece[], piece: Omit<Piece, 'lengthM'>): void {
  const whole = { ...piece, lengthM: alongOf(piece.line).at(-1)! };
  pieces.push(whole);
  whole.junctions.forEach((junction, end) => junction.steps.push([whole, end as End]));
}

/**
 * The pieces of the segments inside the grid, cut at connectors, at the ends of flags and levels
 * and at the grid's edge. What is under construction is left out.
 */
function piecesOfSegments(segments: readonly RoadSegment[]): Piece[] {
  const grid = gridBounds(GROUND.grid);
  const connectors = new Map<string, Junction>();
  const pieces: Piece[] = [];
  for (const segment of segments.toSorted((a, b) => inOrder(a.id, b.id))) {
    if (segment.subtype === 'water') continue;
    const { line } = segment;
    const alongM = alongOf(line);
    const total = alongM.at(-1)!;
    const flags = [...(segment.road_flags ?? []), ...(segment.rail_flags ?? [])];
    const levels = segment.level_rules ?? [];

    const cuts = new Map<number, Junction>();
    const cutAt = (m: number, over: Partial<Junction> = {}) => {
      const known = [...cuts.keys()].find((at) => Math.abs(at - m) <= VERTEX_M);
      if (known !== undefined) return;
      const id = `${segment.id}@${(m / total).toFixed(9)}`;
      cuts.set(m, { id, isConnector: false, atEdge: false, steps: [], ...over });
    };
    for (const { connector_id: id, at } of segment.connectors) {
      const connector = connectors.get(id) ?? { id, isConnector: true, atEdge: false, steps: [] };
      connectors.set(id, connector);
      cuts.set(at * total, connector);
    }
    cutAt(0);
    cutAt(total);
    for (const m of edgeCrossingsM(line, alongM, grid)) cutAt(m, { atEdge: true });
    for (const { between } of [...flags, ...levels])
      for (const share of between ?? []) cutAt(share * total);

    const places = [...cuts.keys()].sort((a, b) => a - b);
    for (let i = 1; i < places.length; i++) {
      const [from, to] = [places[i - 1], places[i]];
      const middle = (from + to) / 2;
      if (!isInside(pointAt(line, alongM, middle), grid)) continue;
      const holds = ({ between }: { between: SegmentRange }) =>
        !between || (between[0] * total <= middle && between[1] * total >= middle);
      const has = (flag: string) => flags.some((f) => f.values.includes(flag) && holds(f));
      if (has('is_under_construction')) continue;
      const overlaps = ({ between }: { between: SegmentRange }) => {
        const [start, end] = between ?? [0, 1];
        return Math.min(end * total, to) - Math.max(start * total, from) > VERTEX_M;
      };
      addPiece(pieces, {
        line: stretchOf(line, alongM, from, to),
        junctions: [cuts.get(from)!, cuts.get(to)!],
        paint: paintOf(segment),
        kind: kindOf(segment),
        use: has('is_bridge') ? 'bridge' : has('is_tunnel') ? 'tunnel' : 'ground',
        level: levels.find(holds)?.value ?? 0,
        ways: segment.sources
          .filter((s) => s.property !== '/routes' && /^w\d/.test(s.record_id ?? '') && overlaps(s))
          .toSorted((a, b) => (a.between?.[0] ?? 0) - (b.between?.[0] ?? 0))
          .map((s) => s.record_id!.split('@')[0])
      });
    }
  }
  return pieces;
}

/** Degrees of latitude in at least `m` metres; of longitude it is less, so a search uses twice. */
const degreesOf = (m: number) => m / 110_000;

/**
 * The pieces of what only the basemap has: the stretches of its bridges farther than DECKS.matchM
 * from every one of Overture's of their kind, and its busways' roads. Lines are cut where
 * they share a vertex, as the tiles draw a fork's two arms as one, but a joined gap stays whole.
 */
function piecesOfBasemap(basemap: readonly BasemapBridge[], known: readonly Piece[]): Piece[] {
  const bridges = new EdgeIndex<Piece>();
  for (const piece of known) if (piece.use === 'bridge') bridges.add(piece.line, piece);
  const isMissing = (kind: BridgeKind) => (at: LngLat) =>
    ![...bridges.near(at, at, 2 * degreesOf(DECKS.matchM))].some(
      ({ from, to, of }) => of.kind === kind && distanceToLineM(at, [from, to]) <= DECKS.matchM
    );
  const lines = basemap
    .toSorted((a, b) => byPlace(a.line, b.line))
    .flatMap((bridge) => {
      if (!bridge.flagged) return [bridge];
      const alongM = alongOf(bridge.line);
      return stretchesWhere(bridge.line, alongM, isMissing(bridge.kind)).map(([from, to]) => ({
        ...bridge,
        line: stretchOf(bridge.line, alongM, from, to)
      }));
    });

  const vertices = lines.flatMap(({ line }) => line);
  const places = placesOf(vertices);
  /** The lines at each place. */
  const linesAt = new Map<number, Set<number>>();
  let next = 0;
  /** Each line's places, a vertex each. */
  const placesAlong = lines.map(({ line }, i) => {
    const along = places.slice(next, (next += line.length));
    for (const place of along) linesAt.set(place, (linesAt.get(place) ?? new Set()).add(i));
    return along;
  });
  const junctions = new Map<number, Junction>();
  const junctionOf = (place: number): Junction => {
    const [lng, lat] = vertices[places.indexOf(place)];
    const id = `b${lng.toFixed(7)},${lat.toFixed(7)}`;
    const junction = junctions.get(place) ?? { id, isConnector: true, atEdge: false, steps: [] };
    junctions.set(place, junction);
    return junction;
  };
  const pieces: Piece[] = [];
  lines.forEach(({ line, paint, kind, flagged }, i) => {
    const along = placesAlong[i];
    const isWhole = !flagged && isJoinedGap(line);
    const isMet = (place: number) => !isWhole && linesAt.get(place)!.size > 1;
    let from = 0;
    for (const [k, place] of along.entries()) {
      if (k === 0) continue;
      const isEnd = place === along[from] || place === along.at(-1);
      if (k < line.length - 1 && (isEnd || !isMet(place))) continue;
      addPiece(pieces, {
        line: line.slice(from, k + 1),
        junctions: [junctionOf(along[from]), junctionOf(place)],
        paint,
        kind,
        use: flagged ? 'bridge' : 'ground',
        level: flagged ? 1 : 0,
        ways: []
      });
      from = k;
    }
  });
  return pieces;
}

/** The pieces in a fixed order, whatever order the rows come in. */
export function roadPieces(
  segments: readonly RoadSegment[],
  basemap: readonly BasemapBridge[]
): Piece[] {
  const known = piecesOfSegments(segments);
  return [...known, ...piecesOfBasemap(basemap, known)];
}
