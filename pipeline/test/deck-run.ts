// Hand-made runs of bridge: metres east and north of one point.
import type { LngLat } from '../lib/decks/artifact';
import type { RunHeights } from '../lib/decks/lines';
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
    ...{ placed: null, endsInside: [false, false] },
    ...over
  } as BridgeRun;
}

export type Station = RunHeights['stations'][number];

/** Its heights, a station every 2 m or so. */
export function heightsOf(
  run: BridgeRun,
  at: (alongM: number) => Partial<Station> = () => ({}),
  over: Partial<RunHeights> = {}
): RunHeights {
  const lengthM = alongOf(run.line).at(-1)!;
  const n = Math.max(1, Math.round(lengthM / 2));
  const stations = Array.from({ length: n + 1 }, (_, i): Station => {
    const alongM = (i / n) * lengthM;
    const usual = { topM: 10, leftM: 5, rightM: 6, rule: 'measured' as const, on: null };
    return { alongM, ...usual, ...at(alongM) };
  });
  return { id: run.id, isBridge: true, stations, onGround: false, approachTopM: [[], []], ...over };
}
