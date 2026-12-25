/**
 * The mini fixture's bridge deck: a road that crosses San Carlos Street (x -51) and Mission Street
 * (x 16) on level ground and meets the hill to the east. No lot lies under it.
 */
import proj4 from 'proj4';
import type { DeckLine } from '../../../lib/decks/artifact';
import { OX, OY } from './mini-ground';

/** The overpass's centreline, in local metres. */
export const OVERPASS = { y: 130, fromX: -60, toX: 80, topM: 29.2, sideM: 8 };
/** Its road ends here to the west. */
export const ROAD_ENDS_X = -80;
/** The east approach reaches this far. */
const APPROACH_TO_X = 140;
const STATION_M = 20;
const APPROACH_M = 2;

/** Local metres to lng/lat, rounded as decks.bin holds them. */
export function lngLatAt(x: number, y: number): [number, number] {
  const [lng, lat] = proj4('EPSG:7131', 'EPSG:4326', [OX + x, OY + y]);
  return [Math.round(lng * 1e7) / 1e7, Math.round(lat * 1e7) / 1e7];
}

function along(from: number, to: number, step: number): number[] {
  const count = Math.round(Math.abs(to - from) / step);
  return Array.from({ length: count + 1 }, (_, k) => from + Math.sign(to - from) * step * k);
}

export function miniDeckLines(): DeckLine[] {
  const { y, fromX, toX, topM, sideM } = OVERPASS;
  const approach = (from: number, to: number) =>
    along(from, to, APPROACH_M)
      .slice(1)
      .map((x): [number, number, number] => [...lngLatAt(x, y), topM]);
  return [
    {
      id: 'w1',
      structure: null,
      paint: 'major',
      slab: true,
      rule: 'measured',
      stations: along(fromX, toX, STATION_M).map((x) => [...lngLatAt(x, y), topM, sideM, sideM]),
      approaches: [approach(fromX, ROAD_ENDS_X), approach(toX, APPROACH_TO_X)],
      square: [false, false],
      approachAtEdge: [false, false]
    }
  ];
}
