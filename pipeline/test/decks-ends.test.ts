// What closes the ends of runs, on hand-made runs: metres east and north of one point.
import { describe, expect, it } from 'vitest';
import { closersOf, isClosed } from '../lib/decks/ends';
import type { BridgeRun } from '../lib/decks/runs';
import { place, runOf, type Metres } from './deck-run';

const line = (...points: Metres[]) => points.map(place);
/** Whether each run's two ends are closed while all runs but those of `gone` stand, by run id. */
function closedOf(runs: BridgeRun[], ...gone: string[]): Record<string, [boolean, boolean]> {
  const stands = (k: number) => !gone.includes(runs[k].id);
  const closers = closersOf(runs);
  return Object.fromEntries(
    runs.map(({ id }, k) => [
      id,
      [isClosed(closers[k][0], stands), isClosed(closers[k][1], stands)]
    ])
  );
}

const beyond = line([50, 0], [100, 0]);
const straight = (over: Partial<BridgeRun> = {}) =>
  runOf(
    'w2',
    [
      [0, 0],
      [50, 0]
    ],
    { approaches: [[], beyond], ...over }
  );
/** Turns more into the road beyond, though its id is the lesser. */
const slanted = (over: Partial<BridgeRun> = {}) =>
  runOf(
    'w1',
    [
      [0, 6],
      [50, 0]
    ],
    { approaches: [[], beyond], ...over }
  );

describe('closersOf', () => {
  it('a road that goes straight on closes both', () => {
    const runs = [
      runOf('w1', [
        [0, 0],
        [50, 0]
      ]),
      runOf('w2', [
        [50, 0],
        [90, 20]
      ])
    ];
    expect(closersOf(runs)).toEqual([
      [[], [[1]]],
      [[[0]], []]
    ]);
  });

  it('of two ramps that turn back on each other one keeps its way down', () => {
    expect(closedOf([straight(), slanted()])).toEqual({ w2: [false, false], w1: [false, true] });
  });

  it('the lesser id keeps it where both turn as far, and one with a road beyond before all', () => {
    const longer = runOf(
      'w3',
      [
        [-20, 0],
        [50, 0]
      ],
      { approaches: [[], beyond] }
    );
    const closed = { w2: [false, false], w3: [false, true] };
    expect(closedOf([longer, straight()])).toEqual(closed);
    const none = { approaches: [[], []] } as Partial<BridgeRun>;
    expect(closedOf([straight(none), slanted()])).toEqual({
      w2: [false, true],
      w1: [false, false]
    });
  });

  it('gives the same answer in any order of the runs', () => {
    const third = runOf(
      'w3',
      [
        [0, -12],
        [50, 0]
      ],
      { approaches: [[], beyond] }
    );
    const runs = [straight(), slanted(), third];
    const closed = { w1: [false, true], w2: [false, false], w3: [false, true] };
    expect(closedOf(runs)).toEqual(closed);
    expect(closedOf(runs.toReversed())).toEqual(closed);
  });

  it('a road that passes through the point closes both', () => {
    const across = runOf('w3', [
      [50, -40],
      [50, 0],
      [50, 40]
    ]);
    across.connectors.splice(1, 0, { id: 'c50,0', alongM: 40 });
    const closed = closedOf([straight(), slanted(), across]);
    expect(closed).toEqual({ w2: [false, true], w1: [false, true], w3: [false, false] });
  });

  it('two that run on into each other close a third', () => {
    // c leaves at 100 degrees to a's way on, and so at 80 back along b
    const angle = (100 * Math.PI) / 180;
    const back = line([50, 0], [0, 0]);
    const runs = [
      runOf('a', [
        [0, 0],
        [50, 0]
      ]),
      runOf('b', [
        [50, 0],
        [100, 0]
      ]),
      runOf(
        'c',
        [
          [50, 0],
          [50 + 40 * Math.cos(angle), 40 * Math.sin(angle)]
        ],
        { approaches: [back, []] }
      )
    ];
    expect(closersOf(runs)[2][0]).toEqual([[0, 1]]);
    expect(closedOf(runs)).toEqual({ a: [false, true], b: [true, false], c: [true, false] });
    // c has the road beyond, a has none
    expect(closedOf(runs, 'b')).toMatchObject({ a: [false, true], c: [false, false] });
    // with one of its own that it leaves straighter, a keeps its way down
    runs[0].approaches[1] = beyond;
    expect(closedOf(runs)).toEqual({ a: [false, true], b: [true, false], c: [true, false] });
    expect(closedOf(runs, 'b')).toMatchObject({ a: [false, false], c: [true, false] });
  });

  it('a gap that is no bridge closes nothing', () => {
    const gap = runOf(
      'w3',
      [
        [50, 0],
        [100, 0]
      ],
      { flagged: false }
    );
    const runs = [straight(), slanted(), gap];
    expect(closedOf(runs)).toMatchObject({ w2: [false, true], w1: [false, true] });
    expect(closedOf(runs, 'w3')).toMatchObject({ w2: [false, false], w1: [false, true] });
  });

  it('a road is not closed by a rail that turns back, the rail is by the road', () => {
    // Third Street: a road and its tracks end at one point, and only a road goes on
    const rail = slanted({ paint: 'rail', kind: 'rail', approaches: [[], []] });
    expect(closedOf([straight(), rail])).toEqual({ w2: [false, false], w1: [false, true] });
  });

  it('paths keep their rule', () => {
    const path = slanted({ paint: 'path', kind: 'path' });
    expect(closedOf([straight(), path])).toEqual({ w2: [false, false], w1: [false, true] });
    const other = straight({ paint: 'path', kind: 'path' });
    expect(closedOf([other, path])).toEqual({ w2: [false, true], w1: [false, true] });
    // nor does a path close a rail
    const rail = straight({ paint: 'rail', kind: 'rail' });
    expect(closedOf([rail, path])).toEqual({ w2: [false, false], w1: [false, true] });
  });

  it('with no road beyond, both stay closed', () => {
    const none = { approaches: [[], []] } as Partial<BridgeRun>;
    expect(closedOf([straight(none), slanted(none)])).toEqual({
      w2: [false, true],
      w1: [false, true]
    });
  });
});
