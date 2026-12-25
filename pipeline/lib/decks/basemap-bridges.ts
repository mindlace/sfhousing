/** The bridges the basemap draws, to find those Overture lacks: it has no busways at all. */
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import type { DeckPaint } from '../../../src/lib/data/decks-codec';
import { GROUND } from '../../ground-config';
import { tileBounds } from '../../sources/land';
import { gridTiles } from '../ground/terrain';
import { NodeFileSource } from '../pmtiles-file';
import type { LngLat } from './artifact';
import {
  alongOf,
  byPlace,
  chainsOf,
  edgeCrossingsM,
  isInside,
  lineOfChain,
  metresApart,
  pointAt,
  roundPlace,
  stretchOf,
  type Box,
  type End
} from './polyline';
import type { BridgeKind } from './runs';

const BRIDGE_Z = 15;
/** Ends this near are one place: tiles hold places to a quarter of a metre. */
const SAME_PLACE_M = 1;

export interface BasemapBridge {
  paint: DeckPaint;
  kind: BridgeKind;
  line: LngLat[];
  /** False: a busway's road between its bridges, for their gaps and approaches. */
  flagged: boolean;
}

type Properties = Record<string, string | number | boolean>;

function paintOf(p: Properties): DeckPaint {
  if (p.kind === 'rail') return 'rail';
  if (p.is_link) return 'link';
  if (p.kind === 'highway') return 'highway';
  if (p.kind === 'major_road') return 'major';
  if (p.kind === 'minor_road') return p.kind_detail === 'service' ? 'service' : 'minor';
  return 'path';
}

const isBusway = (p: Properties) => p.kind_detail === 'busway';

const kindOf = (p: Properties, paint: DeckPaint): BridgeKind => {
  if (paint === 'rail') return 'rail';
  return paint === 'path' && !isBusway(p) ? 'path' : 'road';
};

/** The parts of a line inside a box. */
function clipped(line: LngLat[], box: Box): LngLat[][] {
  const alongM = alongOf(line);
  const cuts = [0, ...edgeCrossingsM(line, alongM, box), alongM.at(-1)!];
  const parts: LngLat[][] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [from, to] = [cuts[i - 1], cuts[i]];
    if (to - from < 0.1 || !isInside(pointAt(line, alongM, (from + to) / 2), box)) continue;
    parts.push(stretchOf(line, alongM, from, to));
  }
  return parts;
}

/** One tile's bridges and busways, cut at its edges. */
export function tileBridges(
  tile: Pick<VectorTile, 'layers'>,
  x: number,
  y: number
): BasemapBridge[] {
  const box = tileBounds(BRIDGE_Z, x, y);
  const out: BasemapBridge[] = [];
  const { roads } = tile.layers;
  for (let i = 0; i < (roads?.length ?? 0); i++) {
    const f = roads.feature(i);
    const p = f.properties;
    const flagged = p.is_bridge === true;
    if (f.type !== 2 || p.is_tunnel || !(flagged || isBusway(p))) continue;
    const g = f.toGeoJSON(x, y, BRIDGE_Z).geometry as { type: string; coordinates: unknown };
    const lines = (g.type === 'LineString' ? [g.coordinates] : g.coordinates) as LngLat[][];
    const paint = paintOf(p);
    for (const line of lines.flatMap((l) => clipped(l.map(roundPlace), box)))
      out.push({ paint, kind: kindOf(p, paint), line, flagged });
  }
  return out;
}

/** The place each end is at, as an index: ends that near one another share one. */
export function placesOf(ends: readonly LngLat[]): number[] {
  const places: LngLat[] = [];
  return ends.map((end) => {
    const known = places.findIndex((p) => metresApart(p, end) <= SAME_PLACE_M);
    return known >= 0 ? known : places.push(end) - 1;
  });
}

/** Lines of one paint joined where two of them, and no third, meet: tiles cut them. */
export function joinTiles(pieces: readonly BasemapBridge[]): BasemapBridge[] {
  const alike = new Map<string, BasemapBridge[]>();
  for (const piece of pieces.toSorted((a, b) => byPlace(a.line, b.line))) {
    const key = `${piece.paint} ${piece.kind} ${piece.flagged}`;
    alike.set(key, [...(alike.get(key) ?? []), piece]);
  }
  return [...alike.values()].flatMap((group) => {
    const places = placesOf(group.flatMap(({ line }) => [line[0], line.at(-1)!]));
    const index = new Map(group.map((piece, i) => [piece, i]));
    const joined = (piece: BasemapBridge, end: End) => {
      const own = 2 * index.get(piece)! + end;
      const others = places.flatMap((p, i) => (p === places[own] && i !== own ? [i] : []));
      if (others.length !== 1) return null;
      return [group[Math.floor(others[0] / 2)], (others[0] % 2) as End] as [BasemapBridge, End];
    };
    return chainsOf(group, joined).map((chain) => ({
      ...group[0],
      line: lineOfChain(chain, (piece) => piece.line)
    }));
  });
}

/** The bridges of the ground grid's tiles, at the zoom that has them all, and its busways' roads. */
export async function basemapBridges(file: string): Promise<BasemapBridge[]> {
  const basemap = new PMTiles(new NodeFileSource(file));
  const pieces: BasemapBridge[] = [];
  for (const [x, y] of gridTiles(GROUND.grid)) {
    const t = await basemap.getZxy(BRIDGE_Z, x, y);
    if (t) pieces.push(...tileBridges(new VectorTile(new Pbf(new Uint8Array(t.data))), x, y));
  }
  return joinTiles(pieces);
}
