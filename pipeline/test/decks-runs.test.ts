// Runs of bridge, on hand-made segments: metres east and north of a point well inside the grid.
import type { VectorTile } from '@mapbox/vector-tile';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DECKS } from '../decks-config';
import { GROUND } from '../ground-config';
import type { LngLat } from '../lib/decks/artifact';
import { basemapBridges, joinTiles, tileBridges } from '../lib/decks/basemap-bridges';
import type { BasemapBridge } from '../lib/decks/basemap-bridges';
import { deckLines } from '../lib/decks/lines';
import { alongOf, distanceToLineM, eastNorthM, metresApart } from '../lib/decks/polyline';
import {
  bridgeRuns,
  cutRun,
  missingGapWarnings,
  numberDecks,
  twoRoadProblems,
  type BridgeRun
} from '../lib/decks/runs';
import { gridBounds } from '../lib/ground/terrain';
import type { RoadSegment } from '../sources/overture-roads';
import { tileBounds } from '../sources/land';
import { STRUCTURES } from '../structures';
import { heightsOf } from './deck-run';
import { OVERPASS, lngLatAt } from './fixtures/mini/mini-decks';

const ORIGIN: LngLat = [-122.42, 37.76];
/** Metres in a degree at the origin. */
const [LNG_M, LAT_M] = [88_117.9, 110_991.9];

type Metres = readonly [east: number, north: number];
const place = ([east, north]: Metres): LngLat => [
  Math.round((ORIGIN[0] + east / LNG_M) * 1e7) / 1e7,
  Math.round((ORIGIN[1] + north / LAT_M) * 1e7) / 1e7
];
const metresOf = (line: readonly LngLat[]) =>
  line.map((p) => eastNorthM(ORIGIN, p).map((v) => Math.round(v) + 0));
const lengthM = (run: BridgeRun) => alongOf(run.line).at(-1)!;

type Span = [from: number, to: number];
interface Road {
  id: string;
  /** Vertices, in metres; every one is a connector unless `connectors` names some. */
  points: Metres[];
  connectors?: Metres[];
  class?: string;
  subclass?: string;
  subtype?: RoadSegment['subtype'];
  /** Shares of the length; true is all of it. */
  bridge?: Span[] | true;
  tunnel?: true;
  construction?: true;
  level?: [value: number, span: Span | null][];
  /** Ways, each to a share of the length; one of the segment's own by default. */
  ways?: [way: number, to: number][];
}

/** A connector where two roads name one place, whatever their ids. */
const connectorAt = ([east, north]: Metres) => `c${east},${north}`;

function road(o: Road): RoadSegment {
  const line = o.points.map(place);
  const along = alongOf(line);
  const total = along.at(-1)!;
  const spans = (flag: string, on: Span[] | true | undefined) =>
    on === undefined
      ? []
      : on === true
        ? [{ values: [flag], between: null }]
        : on.map((between) => ({ values: [flag], between }));
  const flags = [
    ...spans('is_bridge', o.bridge),
    ...spans('is_tunnel', o.tunnel),
    ...spans('is_under_construction', o.construction)
  ];
  const isRail = o.subtype === 'rail';
  let from = 0;
  return {
    id: o.id,
    subtype: o.subtype ?? 'road',
    class: o.class ?? 'motorway',
    subclass: o.subclass ?? null,
    road_flags: isRail ? null : flags,
    rail_flags: isRail ? flags : null,
    level_rules: o.level?.map(([value, between]) => ({ value, between })) ?? null,
    connectors: (o.connectors ?? o.points).map((p) => ({
      connector_id: connectorAt(p),
      at: along[o.points.findIndex((q) => q[0] === p[0] && q[1] === p[1])] / total
    })),
    sources: [
      ...(o.ways ?? [[Number(o.id.replace(/\D/g, '')) || 1, 1] as [number, number]]).map(
        ([way, to]) => {
          const source = {
            property: '',
            record_id: `w${way}@3`,
            between: [from, to] as Span
          };
          from = to;
          return source;
        }
      ),
      { property: '/routes', record_id: 'r99@1', between: null }
    ],
    line
  };
}

/** The other way round, as another release might draw it. */
function reversed(segment: RoadSegment): RoadSegment {
  const turn = (span: Span | null): Span | null => span && [1 - span[1], 1 - span[0]];
  const ranges = <T extends { between: Span | null }>(list: T[] | null) =>
    list && list.map((r) => ({ ...r, between: turn(r.between) })).reverse();
  return {
    ...segment,
    line: segment.line.toReversed(),
    road_flags: ranges(segment.road_flags),
    rail_flags: ranges(segment.rail_flags),
    level_rules: ranges(segment.level_rules),
    connectors: segment.connectors.map((c) => ({ ...c, at: 1 - c.at })).reverse(),
    sources: ranges(segment.sources)!
  };
}

const runsOf = (...roads: Road[]) => bridgeRuns(roads.map(road), []);

describe('bridgeRuns', () => {
  it('joins two segments of one bridge into a run, whichever way each was drawn', () => {
    const west = road({
      id: 's1',
      points: [
        [0, 0],
        [100, 0]
      ],
      bridge: true
    });
    const east = road({
      id: 's2',
      points: [
        [100, 0],
        [220, 0]
      ],
      bridge: true
    });
    const want = {
      id: 'w1+w2',
      structure: null,
      paint: 'highway',
      kind: 'road',
      flagged: true,
      line: [place([0, 0]), place([100, 0]), place([220, 0])],
      levels: [[0, 0]],
      crosses: [],
      approaches: [[], []],
      atEdge: [false, false]
    };
    for (const a of [west, reversed(west)]) {
      for (const b of [east, reversed(east)]) {
        const [run, ...rest] = bridgeRuns([b, a], []);
        expect(rest).toEqual([]);
        expect(run).toMatchObject(want);
        expect(run.connectors.map((c) => [c.id, Math.round(c.alongM)])).toEqual([
          ['c0,0', 0],
          ['c100,0', 100],
          ['c220,0', 220]
        ]);
      }
    }
  });

  it('cuts a segment that is a bridge for part of its length, at the flag’s end', () => {
    const [run, ...rest] = runsOf({
      id: 's1',
      points: [
        [0, 0],
        [100, 0],
        [150, 0],
        [200, 0],
        [400, 0]
      ],
      connectors: [
        [0, 0],
        [150, 0],
        [400, 0]
      ],
      bridge: [[0.25, 0.5]]
    });
    expect(rest).toEqual([]);
    expect(metresOf(run.line)).toEqual([
      [100, 0],
      [150, 0],
      [200, 0]
    ]);
    expect(run.connectors.map((c) => Math.round(c.alongM))).toEqual([0, 50, 100]);
    expect(run.connectors[1].id).toBe('c150,0');
  });

  it('carries on through a change of level, and through a ramp by the straighter road', () => {
    const runs = runsOf(
      {
        id: 's1',
        points: [
          [0, 0],
          [100, 0],
          [200, 0]
        ],
        bridge: true,
        level: [
          [1, [0, 0.5]],
          [2, [0.5, 1]]
        ]
      },
      {
        id: 's2',
        points: [
          [200, 0],
          [300, 5]
        ],
        bridge: true,
        level: [[2, null]]
      },
      {
        id: 's3',
        points: [
          [200, 0],
          [280, 60]
        ],
        bridge: true,
        level: [[2, null]]
      }
    );
    expect(runs.map((r) => r.id)).toEqual(['w1+w2', 'w3']);
    expect(runs[0].levels.map(([m, level]) => [Math.round(m), level])).toEqual([
      [0, 1],
      [100, 2]
    ]);
    expect(runs[1].connectors.map((c) => c.id)).toContain('c200,0');
    expect(runs[0].connectors.map((c) => c.id)).toContain('c200,0');
  });

  it('turns by up to 60 degrees where three roads meet, and by up to 90 where three paths do', () => {
    /** One arm `degrees` off straight on, another nearly doubling back. */
    const fork = (degrees: number, cls: string) => {
      const arm = (turn: number): Metres => {
        const angle = (turn * Math.PI) / 180;
        return [100 + 50 * Math.cos(angle), 50 * Math.sin(angle)];
      };
      return runsOf(
        {
          id: 's1',
          class: cls,
          points: [
            [0, 0],
            [100, 0]
          ],
          bridge: true
        },
        { id: 's2', class: cls, points: [[100, 0], arm(degrees)], bridge: true },
        { id: 's3', class: cls, points: [[100, 0], arm(170)], bridge: true }
      ).length;
    };
    expect([fork(55, 'motorway'), fork(65, 'motorway')]).toEqual([2, 3]);
    expect([fork(85, 'footway'), fork(95, 'footway')]).toEqual([2, 3]);
  });

  it('ends two ramps that meet at a hairpin, both keeping the connector', () => {
    const runs = runsOf(
      {
        id: 's1',
        subclass: 'link',
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        subclass: 'link',
        points: [
          [100, 0],
          [20, 10]
        ],
        bridge: true
      }
    );
    expect(runs.map((r) => r.id)).toEqual(['w1', 'w2']);
    for (const run of runs) expect(run.connectors.map((c) => c.id)).toContain('c100,0');
  });

  it('ends at a change of paint, both sides keeping the connector', () => {
    const runs = runsOf(
      {
        id: 's1',
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        points: [
          [100, 0],
          [200, 0]
        ],
        subclass: 'link',
        bridge: true
      }
    );
    expect(runs.map((r) => [r.id, r.paint])).toEqual([
      ['w1', 'highway'],
      ['w2', 'link']
    ]);
    for (const run of runs) expect(run.connectors.map((c) => c.id)).toContain('c100,0');
    expect(runs.map((r) => r.approaches)).toEqual([
      [[], []],
      [[], []]
    ]);
  });

  it('offers a gap of 108 m as a run that is not flagged, and not one of 160 m', () => {
    const between = (gapM: number) =>
      runsOf(
        {
          id: 's1',
          points: [
            [0, 0],
            [100, 0]
          ],
          bridge: true
        },
        {
          id: 's2',
          points: [
            [100, 0],
            [140, 0],
            [100 + gapM, 0]
          ]
        },
        {
          id: 's3',
          points: [
            [100 + gapM, 0],
            [400, 0]
          ],
          bridge: true
        }
      );
    const near = between(108);
    expect(near.map((r) => [r.id, r.flagged])).toEqual([
      ['w1', true],
      ['w2', false],
      ['w3', true]
    ]);
    expect(metresOf(near[1].line)).toEqual([
      [100, 0],
      [140, 0],
      [208, 0]
    ]);
    // Until Task 13 says it is a bridge, the road past its neighbours lies on it.
    expect(metresOf(near[0].approaches[1]).at(-1)).toEqual([200, 0]);
    expect(near[1].approaches).toEqual([[], []]);
    expect(between(160).map((r) => r.id)).toEqual(['w1', 'w3']);
  });

  it('offers a gap whole before a shorter one that branches off it', () => {
    const cls = 'cycleway';
    const runs = runsOf(
      {
        id: 's1',
        class: cls,
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        class: cls,
        points: [
          [100, 0],
          [160, 0],
          [200, 0]
        ]
      },
      {
        id: 's3',
        class: cls,
        points: [
          [200, 0],
          [300, 0]
        ],
        bridge: true
      },
      {
        id: 's4',
        class: cls,
        points: [
          [160, 0],
          [155, 8]
        ]
      },
      {
        id: 's5',
        class: cls,
        points: [
          [155, 8],
          [130, 60]
        ],
        bridge: true
      }
    );
    const gaps = runs.filter((r) => !r.flagged);
    expect(gaps.map((r) => [r.id, Math.round(lengthM(r))])).toEqual([
      ['w2', 100],
      ['w4', 9]
    ]);
  });

  it('offers a gap whole though a bridge or two end at a fork on it', () => {
    const cls = 'cycleway';
    const through: Road[] = [
      {
        id: 's1',
        class: cls,
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        class: cls,
        points: [
          [100, 0],
          [160, 0]
        ]
      },
      {
        id: 's3',
        class: cls,
        points: [
          [160, 0],
          [200, 0]
        ]
      },
      {
        id: 's4',
        class: cls,
        points: [
          [200, 0],
          [300, 0]
        ],
        bridge: true
      }
    ];
    const toFork = (id: string, from: Metres): Road => ({
      ...{ id, class: cls, points: [from, [160, 0]], bridge: true }
    });
    const gapsWith = (...bridges: Road[]) =>
      runsOf(...through, ...bridges)
        .filter((r) => !r.flagged)
        .map((r) => r.id);
    expect(gapsWith(toFork('s5', [130, 60]))).toEqual(['w2+w3']);
    // Both carry on into the same piece, the same way: neither found the gap from its far end.
    expect(gapsWith(toFork('s5', [130, 60]), toFork('s6', [130, 40]))).toEqual(['w2+w3']);
  });

  it('offers a listed gap that ends at another paint, a bridge or a gap itself, and no other', () => {
    const [x, y] = eastNorthM(ORIGIN, [...DECKS.joinedGaps[0]]);
    const gapsOf = (north: number, highway: 'gap' | 'bridge' | 'ground') => {
      const at = (east: number, up: number): Metres => [x + east, y + north + up];
      const isRoad = highway === 'ground';
      return runsOf(
        { id: 's1', subclass: 'link', points: [at(-100, 0), at(-20, 0)], bridge: true },
        { id: 's2', subclass: 'link', points: [at(-20, 0), at(40, 0)] },
        { id: 's3', points: [at(-60, 60), at(-10, 30)], ...(!isRoad && { bridge: true }) },
        {
          id: 's4',
          points: [at(-10, 30), at(40, 0), at(100, -36)],
          ...(highway === 'bridge' && { bridge: true })
        },
        { id: 's5', points: [at(100, -36), at(150, -66)], ...(!isRoad && { bridge: true }) }
      ).filter((r) => !r.flagged);
    };
    const gaps = gapsOf(0, 'gap');
    expect(gaps.map((r) => [r.id, r.paint, Math.round(lengthM(r))])).toEqual([
      ['w2', 'link', 60],
      ['w4', 'highway', 128]
    ]);
    const [link, highway] = gaps.map((r) => new Set(r.connectors.map((c) => c.id)));
    expect(link.intersection(highway).size).toBe(1);
    expect(gapsOf(0, 'bridge').map((r) => r.id)).toEqual(['w2']);
    expect(gapsOf(0, 'ground')).toEqual([]);
    expect(gapsOf(12, 'gap').map((r) => r.id)).toEqual(['w4']);

    // What is listed and not offered is said, place by place.
    expect(missingGapWarnings(gaps)).toEqual([]);
    const missing = missingGapWarnings([]);
    expect(missing).toHaveLength(DECKS.joinedGaps.length);
    expect(missing[0]).toContain(DECKS.joinedGaps[0].join(', '));
    // One that is flagged now is no gap any more.
    expect(missingGapWarnings(gaps.map((r) => ({ ...r, flagged: true })))).toEqual(missing);
  });

  it('offers a longer gap that DECKS.joinedGaps lists, whole, though a road leaves it', () => {
    const [[lng, lat]] = DECKS.joinedGaps;
    const by = (east: number, north: number): LngLat => [lng + east / LNG_M, lat + north / LAT_M];
    const busway = (flagged: boolean, line: LngLat[]): BasemapBridge => ({
      ...{ paint: 'path', kind: 'road', flagged, line }
    });
    const offered = (north: number) =>
      bridgeRuns(
        [],
        [
          busway(true, [by(-200, north), by(-110, north)]),
          busway(false, [by(-110, north), by(0, north), by(110, north)]),
          busway(false, [by(0, north), by(0, north - 90)]),
          busway(true, [by(110, north), by(200, north)])
        ]
      ).filter((r) => !r.flagged);
    expect(offered(3).map((r) => Math.round(lengthM(r)))).toEqual([220]);
    expect(offered(12)).toEqual([]);
  });

  it('cuts basemap lines where they share a vertex, and carries on by the straighter', () => {
    const busway = (...points: Metres[]): BasemapBridge => ({
      ...{ paint: 'path', kind: 'road', flagged: true, line: points.map(place) }
    });
    // A fork's two arms drawn as one line; its stem alone, or on past it as a third arm.
    const arms = busway([0, 40], [100, 0], [0, -10]);
    for (const [stem, lengths] of [
      [busway([100, 0], [200, 0]), [108, 201]],
      [busway([60, 60], [100, 0], [200, 0]), [72, 108, 201]]
    ] as const) {
      const runs = bridgeRuns([], [arms, stem]);
      const rounded = runs.map((r) => Math.round(lengthM(r)));
      expect(rounded.toSorted((a, b) => a - b)).toEqual(lengths);
      const connectors = runs.map((r) => new Set(r.connectors.map((c) => c.id)));
      expect(connectors.reduce((a, b) => a.intersection(b)).size).toBe(1);
    }
  });

  it('gives the same ids when the release splits a way elsewhere or shuffles its rows', () => {
    const whole: Road[] = [
      {
        id: 's7',
        points: [
          [0, 0],
          [50, 0],
          [100, 0]
        ],
        bridge: true,
        ways: [
          [70, 0.5],
          [8, 1]
        ]
      },
      {
        id: 's3',
        points: [
          [100, 0],
          [200, 0]
        ],
        bridge: true,
        ways: [[300, 1]]
      },
      {
        id: 's4',
        points: [
          [0, 300],
          [90, 300]
        ],
        class: 'footway',
        bridge: true
      }
    ];
    const split: Road[] = [
      {
        id: 'x1',
        points: [
          [0, 0],
          [50, 0]
        ],
        bridge: true,
        ways: [[70, 1]]
      },
      {
        id: 'x2',
        points: [
          [50, 0],
          [100, 0],
          [160, 0]
        ],
        bridge: true,
        ways: [
          [8, 50 / 110],
          [300, 1]
        ]
      },
      {
        id: 'x3',
        points: [
          [160, 0],
          [200, 0]
        ],
        bridge: true,
        ways: [[300, 1]]
      },
      {
        id: 'x4',
        points: [
          [0, 300],
          [90, 300]
        ],
        class: 'footway',
        bridge: true,
        ways: [[4, 1]]
      }
    ];
    const named = (roads: RoadSegment[]) =>
      bridgeRuns(roads, []).map((r) => [r.id, metresOf([r.line[0], r.line.at(-1)!])]);
    const want = named(whole.map(road));
    expect(want).toEqual([
      [
        'w4',
        [
          [0, 300],
          [90, 300]
        ]
      ],
      [
        'w70+w8+w300',
        [
          [0, 0],
          [200, 0]
        ]
      ]
    ]);
    expect(named(split.map(road))).toEqual(want);
    expect(named(split.map(road).map(reversed))).toEqual(want);

    // A ring of footbridges has no end to start from.
    const corner = (k: number): Metres => {
      const angle = (2 * Math.PI * (k % 5)) / 5;
      return [Math.round(50 * Math.cos(angle)), 500 + Math.round(50 * Math.sin(angle))];
    };
    const ring = Array.from({ length: 5 }, (_, k): Road => {
      const points = [corner(k), corner(k + 1)];
      return { id: `r${10 + k}`, class: 'footway', points, bridge: true };
    });
    const rows = [...whole, ...ring].map(road);
    const runs = bridgeRuns(rows, []);
    expect(runs).toHaveLength(3);
    expect(bridgeRuns(rows.toReversed(), [])).toEqual(runs);
  });

  it('cuts a run at both ends of a structure, and leaves one that only crosses it alone', () => {
    const span = STRUCTURES.find((s) => s.id === 'bay-bridge-west')!;
    const [from, to] = span.along;
    const beyond = (share: number): LngLat => [
      from[0] + (to[0] - from[0]) * share,
      from[1] + (to[1] - from[1]) * share
    ];
    const middle = beyond(0.5);
    const onMap = (line: LngLat[], id: string): RoadSegment => ({
      ...road({
        id,
        points: [
          [0, 0],
          [1, 0]
        ],
        bridge: true
      }),
      connectors: [
        { connector_id: `${id} from`, at: 0 },
        { connector_id: `${id} to`, at: 1 }
      ],
      line
    });
    const runs = bridgeRuns(
      [
        onMap([beyond(-0.2), beyond(1.2)], 's1'),
        onMap(
          [
            [middle[0] - 0.003, middle[1] + 0.003],
            [middle[0] + 0.003, middle[1] - 0.003]
          ],
          's2'
        )
      ],
      []
    );
    expect(runs.map((r) => [r.id, r.structure])).toEqual([
      ['w1#1', null],
      ['w1#2', 'bay-bridge-west'],
      ['w1#3', null],
      ['w2', null]
    ]);
    const spanM = alongOf(span.along).at(-1)!;
    // 40 m past each end of `along` is still within 40 m of it.
    expect(lengthM(runs[1])).toBeCloseTo(spanM + 80, 0);
    const [a, b, c] = runs.map((r) => r.connectors.map((k) => k.id));
    expect(a.at(-1)).toBe(b[0]);
    expect(b.at(-1)).toBe(c[0]);
    expect(runs[1].approaches).toEqual([[], []]);
  });

  describe('the two roads of the Bay Bridge', () => {
    const { along } = STRUCTURES.find((s) => s.id === 'bay-bridge-west')!;
    /** On the axis, X metres from the central anchorage towards Yerba Buena. */
    const at = (x: number): LngLat => {
      const share = (1447 - x) / (1447 + 1680);
      return [
        along[0][0] + share * (along[1][0] - along[0][0]),
        along[0][1] + share * (along[1][1] - along[0][1])
      ];
    };
    type Over = Pick<Road, 'bridge' | 'level'>;
    /** A road through `line`, whose ends are joined to others of its `name` that end there. */
    const through = (id: string, name: string, line: LngLat[], over: Over): RoadSegment => {
      const points: Metres[] = [
        [0, 0],
        [1, 0]
      ];
      const ends = [line[0], line.at(-1)!].map((p) => p.map((v) => v.toFixed(7)).join());
      const connectors = ends.map((end, i) => ({ connector_id: `${name} ${end}`, at: i }));
      return { ...road({ id, points, ...over }), line, connectors };
    };
    const onAxis = (id: string, name: string, from: number, to: number, over: Over) =>
      through(id, name, [at(from), at(to)], over);
    const deck = (level: number): Over => ({ bridge: true, level: [[level, null]] });
    const upper = onAxis('s1', 'upper', 1600, -1850, deck(2));
    /** As the roads are: the lower one's flag ends at the anchorage's mouth, and a gap goes on. */
    const withGap = [
      upper,
      onAxis('s2', 'lower', 1560, 1438, {}),
      onAxis('s3', 'lower', 1438, -1705.2, deck(1)),
      onAxis('s4', 'lower', -1705.2, -1824.4, {}),
      onAxis('s5', 'lower', -1824.4, -1850, deck(1))
    ];
    const ends = (line: readonly LngLat[]) =>
      [line[0], line.at(-1)!].map((p) => metresApart(at(0), p) * (p[0] > at(0)[0] ? 1 : -1));
    const isNear = (x: number) => expect.closeTo(x, 0);
    /** Which end of a run is the one at Yerba Buena. */
    const eastOf = (line: readonly LngLat[]) => (line[0][0] > line.at(-1)![0] ? 0 : 1);
    const inside = (runs: BridgeRun[]) => runs.filter((r) => r.structure === 'bay-bridge-west');
    const lowerOf = (runs: BridgeRun[]) => inside(runs).filter((r) => r.placed?.downM);

    it('takes in the Bay Bridge from anchorage to anchorage', () => {
      const [run, ...others] = inside(bridgeRuns([upper], []));
      expect(others).toEqual([]);
      const west: LngLat = [-122.3904856, 37.7863805];
      const east = eastOf(run.line);
      expect(metresApart(run.line.at(east === 0 ? -1 : 0)!, west)).toBeLessThan(1);
      expect(metresApart(run.line.at(east === 0 ? 0 : -1)!, at(1487))).toBeLessThan(1);
    });

    it('gives the two roads of the Bay Bridge their measured place', () => {
      const runs = bridgeRuns([upper, onAxis('s2', 'lower', 1600, -1850, deck(1))], []);
      const placed = runs.map((r) => [r.id, r.structure, r.placed]);
      expect(placed).toEqual([
        ['w1#1', null, null],
        ['w1#2', 'bay-bridge-west', { axis: along, sideM: 11.1, downM: null }],
        ['w1#3', null, null],
        ['w2#1', null, null],
        ['w2#2', 'bay-bridge-west', { axis: along, sideM: 9.3, downM: 8.05 }],
        ['w2#3', null, null]
      ]);
      expect(runs.map((r) => r.endsInside)).toEqual(runs.map(() => [false, false]));
    });

    it('names the structure whose two roads are not two levels, and gives them no place', () => {
      const one = bridgeRuns([upper], []);
      expect(one.map((r) => r.placed)).toEqual([null, null, null]);
      expect(twoRoadProblems(one)).toEqual([
        'bay-bridge-west has two roads in pipeline/structures.ts, one over the other: ' +
          'the data has 1 road there, of level 2'
      ]);
      const level = bridgeRuns([upper, onAxis('s2', 'lower', 1600, -1850, deck(2))], []);
      expect(level.every((r) => r.placed === null)).toBe(true);
      expect(twoRoadProblems(level)).toEqual([expect.stringMatching(/2 roads there, of level 2$/)]);
      const three = bridgeRuns([...withGap, onAxis('s6', 'third', 200, -200, deck(3))], []);
      expect(three.every((r) => r.placed === null)).toBe(true);
      expect(twoRoadProblems(three)).toEqual([
        expect.stringMatching(/3 roads there, of levels 1, 2, 3$/)
      ]);
    });

    it('says nothing of two roads as they should be, nor of a map area with neither', () => {
      expect(twoRoadProblems(bridgeRuns(withGap, []))).toEqual([]);
      // a road that is no bridge, and a footbridge, are none of the two
      const path = { ...onAxis('s2', 'path', 1000, 500, { bridge: true }), class: 'footway' };
      expect(twoRoadProblems(bridgeRuns([onAxis('s1', 'street', 900, 0, {}), path], []))).toEqual(
        []
      );
      expect(twoRoadProblems([])).toEqual([]);
    });

    it('the lower road ends inside the anchorage', () => {
      const rows = [
        upper,
        onAxis('s2', 'lower', 1560, 1438, {}),
        onAxis('s3', 'lower', 1438, -1850, deck(1))
      ];
      for (const some of [rows, rows.map(reversed)]) {
        const [lower, ...others] = lowerOf(bridgeRuns(some, []));
        expect(others).toEqual([]);
        const east = eastOf(lower.line);
        expect(ends(lower.line)[east]).toBeCloseTo(1438, 0);
        expect(lower.approaches).toEqual([[], []]);
        expect(lower.approachAtEdge).toEqual([false, false]);
        expect(lower.endsInside[east]).toBe(true);
        expect(lower.endsInside[1 - east]).toBe(false);
      }
    });

    it('a gap that runs on from the lower road is part of it up to the cut', () => {
      for (const rows of [withGap, withGap.map(reversed)]) {
        const runs = bridgeRuns(rows, []);
        const gaps = runs.filter((r) => !r.flagged);
        expect(gaps).toHaveLength(2);
        const [inner, outer] = gaps.toSorted((a, b) => lengthM(a) - lengthM(b));
        expect(inner).toMatchObject({
          structure: 'bay-bridge-west',
          placed: { axis: along, sideM: 9.3, downM: 8.05 },
          endsInside: [false, false]
        });
        expect(ends(inner.line).sort((a, b) => a - b)).toEqual([isNear(-1720), isNear(-1705.2)]);
        expect(outer).toMatchObject({ structure: null, placed: null, endsInside: [false, false] });
        expect(ends(outer.line).sort((a, b) => a - b)).toEqual([isNear(-1824.4), isNear(-1720)]);

        const road = lowerOf(runs).find((r) => r.flagged)!;
        const east = eastOf(road.line);
        expect([road.endsInside[east], road.endsInside[1 - east]]).toEqual([true, false]);

        const lines = deckLines(
          runs,
          runs.map((run) => heightsOf(run))
        );
        const decks = lines.map(({ structure, stations, square }) => {
          const line = stations.map(([lng, lat]): LngLat => [lng, lat]);
          const [west, last] = ends(line).sort((a, b) => a - b);
          return { structure, west, east: last, square };
        });
        expect(decks).toHaveLength(5);
        expect(decks).toContainEqual({
          structure: 'bay-bridge-west',
          west: isNear(-1720),
          east: isNear(1438),
          square: [true, true]
        });
        // past the cut the gap goes on with the bridge after it
        expect(decks).toContainEqual(
          expect.objectContaining({ structure: null, west: isNear(-1850), east: isNear(-1720) })
        );
      }
    });

    it('no other structure has a place given, and a gap there stays whole', () => {
      const bridge = STRUCTURES.find((s) => s.id === 'golden-gate-bridge')!.along;
      const [before, last] = bridge.slice(-2);
      const past = (m: number): LngLat => {
        const share = m / metresApart(before, last);
        return [last[0] + share * (last[0] - before[0]), last[1] + share * (last[1] - before[1])];
      };
      const runs = bridgeRuns(
        [
          through('s1', 'upper', bridge, deck(2)),
          through('s2', 'lower', bridge, deck(1)),
          through('s3', 'lower', [last, past(100)], {}),
          through('s4', 'lower', [past(100), past(130)], deck(1))
        ],
        []
      );
      expect(runs.map((r) => [r.id, r.structure, Math.round(lengthM(r))])).toEqual([
        ['w1', 'golden-gate-bridge', expect.any(Number)],
        ['w2', 'golden-gate-bridge', expect.any(Number)],
        ['w3', null, 100],
        ['w4', null, 30]
      ]);
      expect(runs.map((r) => r.placed)).toEqual([null, null, null, null]);
      expect(runs.map((r) => r.endsInside)).toEqual(runs.map(() => [false, false]));
    });
  });

  it('follows the road 100 m past an end, and stops where the road or the grid does', () => {
    const [run] = runsOf(
      {
        id: 's1',
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        points: [
          [100, 0],
          [160, 0]
        ]
      },
      {
        id: 's3',
        points: [
          [160, 0],
          [160, 200]
        ]
      },
      {
        id: 's4',
        points: [
          [160, 0],
          [260, 10]
        ],
        subclass: 'link'
      },
      {
        id: 's5',
        points: [
          [-30, 0],
          [0, 0]
        ]
      },
      {
        id: 's6',
        points: [
          [-90, 0],
          [-30, 0]
        ],
        tunnel: true
      }
    );
    expect(metresOf(run.approaches[0])).toEqual([
      [0, 0],
      [-30, 0]
    ]);
    expect(metresOf(run.approaches[1])).toEqual([
      [100, 0],
      [160, 0],
      [200, 4]
    ]);
    expect(alongOf(run.approaches[1]).at(-1)).toBeCloseTo(DECKS.approachM, 1);

    const [, , east] = gridBounds(GROUND.grid);
    const edgeM = Math.round(eastNorthM(ORIGIN, [east, ORIGIN[1]])[0]);
    const [near, across] = runsOf(
      {
        id: 's1',
        points: [
          [edgeM - 150, 0],
          [edgeM - 40, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        points: [
          [edgeM - 40, 0],
          [edgeM + 200, 0]
        ]
      },
      {
        id: 's3',
        points: [
          [edgeM - 100, 50],
          [edgeM + 300, 50]
        ],
        bridge: true
      }
    );
    expect(alongOf(near.approaches[1]).at(-1)).toBeCloseTo(40, -1);
    expect(near.approaches[1].at(-1)![0]).toBeCloseTo(east, 6);
    expect(near.atEdge).toEqual([false, false]);
    expect(near.approachAtEdge).toEqual([false, true]);
    expect(across.approachAtEdge).toEqual([false, false]);
    expect(run.approachAtEdge).toEqual([false, false]);
    // Past DECKS.approachM the edge no longer matters.
    const [far] = runsOf(
      {
        id: 's1',
        points: [
          [edgeM - 250, 0],
          [edgeM - 120, 0]
        ],
        bridge: true
      },
      {
        id: 's2',
        points: [
          [edgeM - 120, 0],
          [edgeM + 200, 0]
        ]
      }
    );
    expect(far.approachAtEdge).toEqual([false, false]);
    expect(cutRun(near, [50]).map((r) => r.approachAtEdge)).toEqual([
      [false, false],
      [false, true]
    ]);
    expect(across.atEdge).toEqual([false, true]);
    expect(across.line.at(-1)![0]).toBeCloseTo(east, 6);
    expect(across.approaches[1]).toEqual([]);
  });

  it('takes a basemap bridge 6 m from any other, and not one 4 m away', () => {
    const overture = road({
      id: 's1',
      class: 'footway',
      points: [
        [0, 0],
        [100, 0]
      ],
      bridge: true
    });
    const beside = (offM: number, over: Partial<BasemapBridge> = {}): BasemapBridge => ({
      paint: 'path',
      kind: 'path',
      flagged: true,
      line: [place([0, offM]), place([100, offM])],
      ...over
    });
    expect(bridgeRuns([overture], [beside(4)]).map((r) => r.id)).toEqual(['w1']);
    const [added, own] = bridgeRuns([overture], [beside(6)]);
    expect(own.id).toBe('w1');
    expect(added).toMatchObject({ kind: 'path', paint: 'path', flagged: true });
    const [lng, lat] = place([50, 6]);
    expect(added.id).toBe(`b${lng.toFixed(5)},${lat.toFixed(5)}`);
    // Of another kind, an Overture bridge says nothing of it.
    expect(bridgeRuns([overture], [beside(4, { kind: 'rail', paint: 'rail' })])).toHaveLength(2);
  });

  it('leaves out construction', () => {
    expect(
      runsOf(
        {
          id: 's1',
          points: [
            [0, 0],
            [100, 0]
          ],
          bridge: true,
          construction: true
        },
        {
          id: 's2',
          points: [
            [0, 50],
            [100, 50]
          ],
          bridge: true
        },
        {
          id: 's3',
          points: [
            [100, 50],
            [200, 50]
          ],
          construction: true
        }
      ).map((r) => [r.id, r.approaches])
    ).toEqual([['w2', [[], []]]]);
  });

  it.each([
    ['motorway', 'highway'],
    ['trunk', 'major'],
    ['primary', 'major'],
    ['secondary', 'major'],
    ['tertiary', 'major'],
    ['residential', 'minor'],
    ['unclassified', 'minor'],
    ['service', 'service'],
    ['busway', 'path'],
    ['footway', 'path']
  ])('paints %s as %s', (cls, paint) => {
    const points: Metres[] = [
      [0, 0],
      [100, 0]
    ];
    const [run] = runsOf({ id: 's1', class: cls, points, bridge: true });
    expect(run).toMatchObject({ paint, kind: cls === 'footway' ? 'path' : 'road' });
    const [link] = runsOf({ id: 's1', class: cls, subclass: 'link', points, bridge: true });
    expect(link.paint).toBe('link');
    const [rail] = runsOf({ id: 's1', class: 'subway', subtype: 'rail', points, bridge: true });
    expect(rail).toMatchObject({ paint: 'rail', kind: 'rail' });
  });

  it('names what is not a bridge beneath it, and not what meets it or runs in a tunnel', () => {
    const [run, over] = runsOf(
      {
        id: 's1',
        points: [
          [0, 0],
          [60, 0],
          [200, 0]
        ],
        bridge: true,
        level: [[1, null]]
      },
      {
        id: 's2',
        points: [
          [30, -50],
          [30, 50]
        ],
        class: 'residential'
      },
      {
        id: 's3',
        points: [
          [90, -50],
          [90, 50]
        ],
        class: 'footway'
      },
      {
        id: 's4',
        points: [
          [120, -50],
          [120, 50]
        ],
        class: 'light_rail',
        subtype: 'rail'
      },
      {
        id: 's5',
        points: [
          [150, -50],
          [150, 50]
        ],
        tunnel: true
      },
      {
        id: 's6',
        points: [
          [60, 0],
          [60, 50]
        ],
        class: 'footway'
      },
      {
        id: 's7',
        points: [
          [170, -50],
          [170, 50]
        ],
        bridge: true,
        level: [[2, null]]
      },
      {
        id: 's8',
        points: [
          [180, -50],
          [180, 50]
        ],
        class: 'footway',
        level: [[2, null]]
      }
    );
    expect(run.crosses.map((c) => [Math.round(c.alongM), c.kind])).toEqual([
      [30, 'road'],
      [90, 'path'],
      [120, 'rail']
    ]);
    expect(over.crosses).toEqual([]);
  });
});

describe('cutRun', () => {
  it('shares its levels, connectors and crossings out, both parts keeping one at the cut', () => {
    const [run] = runsOf(
      {
        id: 's1',
        points: [
          [0, 0],
          [100, 0]
        ],
        bridge: true,
        level: [[1, null]]
      },
      {
        id: 's2',
        points: [
          [100, 0],
          [200, 0]
        ],
        bridge: true,
        level: [[2, null]]
      },
      {
        id: 's3',
        points: [
          [150, -50],
          [150, 50]
        ]
      },
      {
        id: 's4',
        points: [
          [-20, 0],
          [0, 0]
        ]
      }
    );
    const parts = cutRun(run, [120, 0, 200]);
    expect(parts.map((p) => p.id)).toEqual(['w1+w2#1', 'w1+w2#2']);
    expect(parts.map((p) => metresOf(p.line))).toEqual([
      [
        [0, 0],
        [100, 0],
        [120, 0]
      ],
      [
        [120, 0],
        [200, 0]
      ]
    ]);
    const rounded = (list: readonly (readonly [number, number])[]) =>
      list.map(([m, level]) => [Math.round(m), level]);
    expect(parts.map((p) => rounded(p.levels))).toEqual([
      [
        [0, 1],
        [100, 2]
      ],
      [[0, 2]]
    ]);
    expect(parts.map((p) => p.connectors.map((c) => Math.round(c.alongM)))).toEqual([
      [0, 100, 120],
      [0, 80]
    ]);
    expect(parts[0].connectors[2].id).toBe(parts[1].connectors[0].id);
    expect(parts.map((p) => p.crosses.map((c) => Math.round(c.alongM)))).toEqual([[], [30]]);
    expect(parts.map((p) => p.approaches.map((a) => a.length))).toEqual([
      [2, 0],
      [0, 0]
    ]);
    expect(cutRun(run, [])).toEqual([run]);
  });

  it('numbers decks that share their ways again, in their order', () => {
    const ids = (list: string[]) => numberDecks(list.map((id) => ({ id }))).map((d) => d.id);
    expect(ids(['w1#1', 'w1#2#1', 'w1#2#2', 'w2#1', 'w3'])).toEqual([
      'w1#1',
      'w1#2',
      'w1#3',
      'w2',
      'w3'
    ]);
  });
});

describe('basemapBridges', () => {
  const [X, Y] = [5240, 12667];
  type Properties = Record<string, string | boolean>;
  /** A decoded tile of roads, in lng/lat. */
  const tileOf = (...roads: [Properties, LngLat[]][]) => {
    const features = roads.map(([properties, coordinates]) => ({
      type: 2,
      properties,
      toGeoJSON: () => ({ geometry: { type: 'LineString', coordinates } })
    }));
    const layer = { length: features.length, feature: (i: number) => features[i] };
    return { layers: { roads: layer } } as unknown as Pick<VectorTile, 'layers'>;
  };
  const [west, south, east, north] = tileBounds(15, X, Y);
  const LAT = (south + north) / 2;
  /** A place on the grid of 1e-7 degrees that lines are kept in. */
  const at = (lng: number, lat = LAT): LngLat => [
    Math.round(lng * 1e7) / 1e7,
    Math.round(lat * 1e7) / 1e7
  ];
  const acrossEdge = [at(east - 0.001), at(east + 0.0001)];
  const pier = { kind: 'path', kind_detail: 'pier', is_bridge: true };

  it('cuts a line at its tile, and joins it to the next tile’s', () => {
    const left = tileBridges(tileOf([pier, acrossEdge]), X, Y);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ paint: 'path', kind: 'path', flagged: true });
    expect(left[0].line).toHaveLength(2);
    expect(metresApart(left[0].line[1], [east, LAT])).toBeLessThan(0.02);
    const rest = [at(east + 0.0005), at(east - 0.0001, LAT + 1e-6)];
    const right = tileBridges(tileOf([pier, rest]), X + 1, Y);
    const [whole, ...others] = joinTiles([...right, ...left]);
    expect(others).toEqual([]);
    expect([whole.line[0], whole.line.at(-1)].toSorted((a, b) => a![0] - b![0])).toEqual([
      acrossEdge[0],
      rest[0]
    ]);
    expect(whole.line).toHaveLength(3);
  });

  it('takes bridges in the paint of their layer, and a busway’s road between its bridges', () => {
    const line: LngLat[] = [
      [west + 0.001, LAT],
      [west + 0.002, LAT]
    ];
    const of = (properties: Properties) =>
      tileBridges(tileOf([properties, line]), X, Y).map((b) => [b.paint, b.kind, b.flagged]);
    const bridge = { is_bridge: true };
    expect(of({ kind: 'highway', kind_detail: 'motorway', ...bridge })).toEqual([
      ['highway', 'road', true]
    ]);
    expect(of({ kind: 'highway', is_link: true, ...bridge })).toEqual([['link', 'road', true]]);
    expect(of({ kind: 'major_road', ...bridge })).toEqual([['major', 'road', true]]);
    expect(of({ kind: 'minor_road', kind_detail: 'residential', ...bridge })).toEqual([
      ['minor', 'road', true]
    ]);
    expect(of({ kind: 'minor_road', kind_detail: 'service', ...bridge })).toEqual([
      ['service', 'road', true]
    ]);
    expect(of({ kind: 'rail', kind_detail: 'subway', ...bridge })).toEqual([
      ['rail', 'rail', true]
    ]);
    expect(of({ kind: 'other', kind_detail: 'busway', ...bridge })).toEqual([
      ['path', 'road', true]
    ]);
    expect(of({ kind: 'other', kind_detail: 'busway' })).toEqual([['path', 'road', false]]);
    expect(of({ kind: 'other', kind_detail: 'busway', is_tunnel: true })).toEqual([]);
    expect(of({ kind: 'major_road' })).toEqual([]);
  });

  it('reads the mini basemap’s overpass', async () => {
    const file = path.join(import.meta.dirname, 'fixtures/mini/raw/protomaps-basemap.pmtiles');
    const major = (await basemapBridges(file)).filter((b) => b.paint === 'major');
    expect(major).toHaveLength(1);
    const ends = [OVERPASS.fromX, OVERPASS.toX].map((x) => lngLatAt(x, OVERPASS.y));
    for (const end of ends) expect(distanceToLineM(end, major[0].line)).toBeLessThan(0.5);
    expect(alongOf(major[0].line).at(-1)).toBeCloseTo(OVERPASS.toX - OVERPASS.fromX, 0);
  });
});
