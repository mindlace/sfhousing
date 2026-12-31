// Hand-made runs of bridge: metres east and north of one point.
import type { LngLat } from '../lib/decks/artifact';
import { alongOf } from '../lib/decks/polyline';
import type { BridgeRun } from '../lib/decks/runs';

export type Metres = readonly [east: number, north: number];
export const place = ([east, north]: Metres): LngLat => [
  Math.round((-122.42 + east / 88_117.9) * 1e7) / 1e7,
  Math.round((37.76 + north / 110_991.9) * 1e7) / 1e7
];

/** A run through `points`, its ends' connectors named by their places. */
export function runOf(id: string, points: Metres[], over: Partial<BridgeRun> = {}): BridgeRun {
  const line = points.map(place);
  const lengthM = alongOf(line).at(-1)!;
  const name = (at: Metres) => `c${at.join()}`;
  return {
    ...{ id, structure: null, paint: 'highway', kind: 'road', flagged: true, line },
    levels: [[0, 1]],
    connectors: [
      { id: name(points[0]), alongM: 0 },
      { id: name(points.at(-1)!), alongM: lengthM }
    ],
    ...{ crosses: [], approaches: [[], []] },
    ...{ atEdge: [false, false], approachAtEdge: [false, false] },
    ...over
  } as BridgeRun;
}
