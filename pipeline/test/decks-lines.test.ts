// Runs with their heights to deck lines, on hand-made runs: metres east and north of one point.
import { describe, expect, it } from 'vitest';
import type { DeckLine, LngLat } from '../lib/decks/artifact';
import { deckLines, requestRuns } from '../lib/decks/lines';
import { alongOf, distanceToLineM, pointAt } from '../lib/decks/polyline';
import type { BridgeRun } from '../lib/decks/runs';
import { heightsOf, place, runOf, type Metres } from './deck-run';

const flat = (runs: BridgeRun[]) =>
  deckLines(
    runs,
    runs.map((run) => heightsOf(run))
  );
const lengthM = (line: Pick<DeckLine, 'stations'>) =>
  alongOf(line.stations.map(([lng, lat]): LngLat => [lng, lat])).at(-1)!;

describe('deckLines', () => {
  it('a sidewalk on a bridge has its height and no slab, and one again past it', () => {
    const road = runOf('w1', [
      [0, 0],
      [100, 0]
    ]);
    const walk = runOf(
      'w2',
      [
        [-60, 6],
        [160, 6]
      ],
      { paint: 'path', kind: 'path' }
    );
    // it leaves the deck for 10 m, too short a stretch for a deck of its own
    const isOn = (m: number) => m > 59 && m < 161 && !(m > 101 && m < 109);
    const heights = heightsOf(walk, (m) =>
      isOn(m) ? { topM: 10, rule: 'carried', on: 'w1' } : { topM: 9, rule: 'recovered' }
    );
    const [deck, ...walks] = deckLines([road, walk], [heightsOf(road), heights]);
    expect(deck.id).toBe('w1');
    expect(walks.map(({ id, slab, rule, square }) => ({ id, slab, rule, square }))).toEqual([
      { id: 'w2#1', slab: true, rule: 'recovered', square: [false, true] },
      { id: 'w2#2', slab: false, rule: 'carried', square: [true, true] },
      { id: 'w2#3', slab: true, rule: 'recovered', square: [true, false] }
    ]);
    expect(walks.map((w) => Math.round(lengthM(w)))).toEqual([60, 100, 60]);
    expect(walks[1].stations.map((s) => s[2]).filter((top) => top !== 10)).toEqual([9, 9]);
    // each goes on from where the one before it ends
    expect(walks[1].stations[0]).toEqual(walks[0].stations.at(-1));
    expect(walks[2].stations[0]).toEqual(walks[1].stations.at(-1));
  });

  it('a path has no slab for as little as 2 m on a deck, nor one for 10 m off it', () => {
    const walk = runOf(
      'w2',
      [
        [0, 6],
        [100, 6]
      ],
      { paint: 'path', kind: 'path' }
    );
    const slabs = (...on: [from: number, to: number][]) => {
      const heights = heightsOf(walk, (m) =>
        on.some(([from, to]) => m > from - 0.5 && m < to + 0.5) ? { rule: 'carried', on: 'w1' } : {}
      );
      return deckLines([walk], [heights]).map((l) => [l.slab, Math.round(lengthM(l))]);
    };
    expect(slabs([40, 42])).toEqual([
      [true, 40],
      [false, 2],
      [true, 58]
    ]);
    expect(slabs([0, 2])).toEqual([
      [false, 2],
      [true, 98]
    ]);
    // a deck that is only met, or a slab between two stretches on it
    expect(slabs([40, 40])).toEqual([[true, 100]]);
    expect(slabs([40, 44], [54, 58])).toEqual([
      [true, 40],
      [false, 18],
      [true, 42]
    ]);
  });

  it('a run that never rises 1 m has no slab', () => {
    const run = runOf('w1', [
      [0, 0],
      [30, 0]
    ]);
    const [low] = deckLines([run], [heightsOf(run, () => ({ topM: 3 }), { onGround: true })]);
    expect(low).toMatchObject({ id: 'w1', slab: false, rule: 'measured' });
    expect(low.stations.map((s) => s[2])).toEqual([3, 3]);
    expect(flat([run])[0].slab).toBe(true);
  });

  it('merges a gap that is a bridge with both neighbours, and drops one that is not', () => {
    // the last run is given the other way round, as its way's number wants
    const runs = [
      runOf('w20', [
        [0, 0],
        [50, 0]
      ]),
      runOf(
        'w9',
        [
          [80, 0],
          [50, 0]
        ],
        { flagged: false, levels: [[0, 0]] }
      ),
      runOf('w100', [
        [80, 0],
        [120, 0]
      ])
    ];
    const topAt = [
      (m: number) => ({ topM: 10 + m / 10, leftM: 5, rightM: 6 }),
      (m: number) => ({ topM: 18 - m / 10, leftM: 6, rightM: 5 }),
      (m: number) => ({ topM: 18 + m / 10, leftM: 5, rightM: 6 })
    ];
    const heights = runs.map((run, i) =>
      heightsOf(run, topAt[i], { approachTopM: i === 0 ? [[9], []] : [[], []] })
    );
    const road = [place([0, 0]), place([-50, 0])];
    runs[0].approaches[0] = road;
    const lines = deckLines(runs, heights);
    expect(lines.map((l) => l.id)).toEqual(['w20+w9+w100']);
    const [{ stations, approaches, square }] = lines;
    const near = (at: Metres, top: number, left: number, right: number) => [
      ...place(at).map((v) => expect.closeTo(v, 6)),
      ...[expect.closeTo(top, 1), left, right]
    ];
    expect(stations).toEqual([near([0, 0], 10, 5, 6), near([120, 0], 22, 5, 6)]);
    expect(approaches).toEqual([[[...pointAt(road, alongOf(road), 2), 9]], []]);
    expect(square).toEqual([false, false]);

    heights[1] = { ...heights[1], isBridge: false, stations: [] };
    const apart = deckLines(runs, heights);
    expect(apart.map((l) => l.id)).toEqual(['w100', 'w20']);
    expect(apart.map((l) => l.square)).toEqual([
      [false, false],
      [false, false]
    ]);
  });

  it('reads a merged run from its lower way number, not from the first in the alphabet', () => {
    const runs = [
      runOf('w100', [
        [0, 0],
        [50, 0]
      ]),
      runOf(
        'w50',
        [
          [50, 0],
          [80, 0]
        ],
        { flagged: false }
      ),
      runOf('w20', [
        [80, 0],
        [120, 0]
      ])
    ];
    expect(flat(runs).map((l) => l.id)).toEqual(['w20+w50+w100']);
  });

  it('ends square where it meets a deck, a cut or the edge of the grid', () => {
    const squares = (runs: BridgeRun[]) =>
      Object.fromEntries(flat(runs).map((l) => [l.id, l.square]));
    const road = runOf('w1', [
      [0, 0],
      [50, 0]
    ]);
    const ramp = runOf('w2', [
      [50, 0],
      [90, 20]
    ]);
    expect(squares([road, ramp])).toEqual({ w1: [false, true], w2: [true, false] });
    // a road runs on past a footbridge that ends there; the footbridge ends at its deck
    const walk = { ...ramp, id: 'w3', paint: 'path', kind: 'path' } as const;
    expect(squares([road, walk])).toEqual({ w1: [false, false], w3: [true, false] });
    expect(squares([{ ...road, atEdge: [false, true] }])).toEqual({ w1: [false, true] });
    // where the edge cuts the road past the end, the ground says how it ends
    const cut: BridgeRun = { ...road, approachAtEdge: [true, false] };
    expect(flat([cut])[0]).toMatchObject({ square: [false, false], approachAtEdge: [true, false] });
    // a cut: the two parts of a path that steps on to a deck
    const path = runOf(
      'w4',
      [
        [0, 5],
        [100, 5]
      ],
      { paint: 'path', kind: 'path' }
    );
    const steps = heightsOf(path, (m) => (m < 50 ? {} : { rule: 'carried', on: 'w1' }));
    expect(deckLines([path], [steps]).map((l) => l.square)).toEqual([
      [false, true],
      [true, true]
    ]);
  });

  it('an end inside an anchorage is square', () => {
    const run = runOf('w1', [
      [0, 0],
      [50, 0]
    ]);
    expect(flat([run])[0].square).toEqual([false, false]);
    const [line] = flat([{ ...run, endsInside: [false, true] }]);
    expect(line).toMatchObject({ square: [false, true], approaches: [[], []] });
  });

  it('a merged run keeps its end inside an anchorage, whichever way it is turned', () => {
    const runs = [
      runOf(
        'w20',
        [
          [0, 0],
          [50, 0]
        ],
        { endsInside: [true, false] }
      ),
      runOf(
        'w30',
        [
          [50, 0],
          [80, 0]
        ],
        { flagged: false }
      ),
      runOf('w9', [
        [80, 0],
        [120, 0]
      ])
    ];
    // read from w9, so the end inside comes last
    expect(flat(runs).map((l) => [l.id, l.square])).toEqual([['w9+w30+w20', [false, true]]]);
  });

  it('one of two ramps that meet comes down, the other ends against it', () => {
    const beyond = [place([50, 0]), place([100, 0])];
    const runs = [
      runOf(
        'w1',
        [
          [0, 0],
          [50, 0]
        ],
        { approaches: [[], beyond] }
      ),
      // given from the join, so the end that closes is its first
      runOf(
        'w2',
        [
          [50, 0],
          [0, 6]
        ],
        { approaches: [beyond, []] }
      )
    ];
    const heights = [
      heightsOf(runs[0], undefined, { approachTopM: [[], [9, 8]] }),
      heightsOf(runs[1])
    ];
    const lines = deckLines(runs, heights);
    expect(lines.map((l) => l.square)).toEqual([
      [false, false],
      [true, false]
    ]);
    expect(lines.map((l) => l.approaches.map((a) => a.map((at) => at[2])))).toEqual([
      [[], [9, 8]],
      [[], []]
    ]);
  });

  it('a merged run keeps what closes its two outer ends, whichever way it is turned', () => {
    // w20 and w9 with a gap between them, read from w9; a road leaves w20's far end straight on
    const runs = [
      runOf('w20', [
        [0, 0],
        [50, 0]
      ]),
      runOf(
        'w30',
        [
          [50, 0],
          [80, 0]
        ],
        { flagged: false }
      ),
      runOf('w9', [
        [80, 0],
        [120, 0]
      ]),
      runOf(
        'w5',
        [
          [0, 0],
          [-40, 0]
        ],
        { paint: 'link' }
      )
    ];
    const merged = flat(runs).find((l) => l.id === 'w9+w30+w20')!;
    expect(merged.square).toEqual([false, true]);
  });

  it('never moves a line by more than 0.1 m when it thins it', () => {
    const points = Array.from({ length: 61 }, (_, i): Metres => [
      5 * i,
      20 * Math.sin((5 * i) / 60)
    ]);
    const run = runOf('w1', points);
    const top = (m: number) => 10 + 4 * Math.sin(m / 40);
    const heights = heightsOf(run, (m) => ({ topM: top(m), leftM: m < 100 ? 5 : 8 }));
    const [{ stations }] = deckLines([run], [heights]);
    expect(stations.length).toBeLessThan(heights.stations.length / 3);
    const kept = stations.map(([lng, lat]): LngLat => [lng, lat]);
    const [along, keptAlong] = [alongOf(run.line), alongOf(kept)];
    let [moved, higher] = [0, 0];
    for (const station of heights.stations) {
      const at = pointAt(run.line, along, station.alongM);
      moved = Math.max(moved, distanceToLineM(at, kept));
      const share = station.alongM / along.at(-1)!;
      const next = keptAlong.findIndex((m) => m >= share * keptAlong.at(-1)!);
      const [a, b] = [Math.max(0, next - 1), next];
      const part =
        b === 0 ? 0 : (share * keptAlong.at(-1)! - keptAlong[a]) / (keptAlong[b] - keptAlong[a]);
      const between = stations[a][2] + part * (stations[b][2] - stations[a][2]);
      higher = Math.max(higher, Math.abs(between - station.topM));
    }
    expect(moved).toBeLessThanOrEqual(0.1);
    // the tops are rounded to the centimetre
    expect(higher).toBeLessThanOrEqual(0.11);
    // widths keep their step
    expect(stations.find((s) => s[3] === 8)).toBeDefined();
  });

  it('keeps two stations of a run under 1 m', () => {
    const run = runOf('w1', [
      [0, 0],
      [0.4, 0]
    ]);
    expect(flat([run])[0].stations).toHaveLength(2);
  });

  it('refuses heights of other runs', () => {
    const run = runOf('w1', [
      [0, 0],
      [50, 0]
    ]);
    expect(() => deckLines([run], [])).toThrow(/not those of the runs/);
    expect(() => deckLines([run], [{ ...heightsOf(run), id: 'w2' }])).toThrow(/not those/);
  });
});

describe('requestRuns', () => {
  it('names what a gap runs on from: the straightest of its paint', () => {
    const asked = requestRuns([
      runOf('w1', [
        [0, 0],
        [50, 0]
      ]),
      runOf(
        'w2',
        [
          [50, 0],
          [80, 0]
        ],
        { flagged: false }
      ),
      runOf('w3', [
        [120, 25],
        [80, 0]
      ]),
      runOf('w4', [
        [80, 0],
        [120, 0]
      ]),
      runOf(
        'w5',
        [
          [80, 0],
          [90, 0]
        ],
        { paint: 'link' }
      )
    ]) as { continues: unknown; joined: boolean; line: number[][]; atEdge: boolean[] }[];
    expect(asked.map((r) => r.continues)).toEqual([
      null,
      [
        [0, 1],
        [3, 0]
      ],
      ...[null, null, null]
    ]);
    expect(asked[0].line.map((p) => Math.round(p[2]))).toEqual([0, 50]);
    expect(asked[1].joined).toBe(false);
    expect(asked[1].atEdge).toEqual([false, false]);
  });

  it('passes the measured place of a run on as it is', () => {
    const points: Metres[] = [
      [0, 0],
      [50, 0]
    ];
    const placed = { axis: [place([0, 1]), place([50, 1])], sideM: 9.3, downM: 8.05 };
    const asked = requestRuns([runOf('w1', points, { placed }), runOf('w2', points)]);
    expect(asked).toMatchObject([{ placed }, { placed: null }]);
  });

  it('says what closes each end, by the place of the runs in the list', () => {
    const asked = requestRuns([
      runOf('w1', [
        [0, 0],
        [50, 0]
      ]),
      runOf('w2', [
        [90, 0],
        [50, 0]
      ])
    ]) as { closedBy: unknown }[];
    expect(asked.map((r) => r.closedBy)).toEqual([
      [[], [[1]]],
      [[], [[0]]]
    ]);
  });
});
