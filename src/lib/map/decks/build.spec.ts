import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inflateRawBody } from '$lib/data/column-file';
import { DECK_PAINTS, decodeDecks, type Deck } from '$lib/data/decks-codec';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { EARTH_CIRCUMFERENCE_M, lngLatToGrid } from '$lib/data/mesh-grid';
import { farGroundM } from '../ground/far';
import { FAR_FOOT_M } from '../ground/stand';
import { placeInstance, unitsPerMetre } from '../mesh/models';
import { hillGrid, offset, RUSSIAN_HILL } from '../test/hill-grid';
import { buildDeckMesh, DECK_STRIDE, DECK_THICK_M, structuresOf, type DeckMesh } from './build';

const LEVEL = hillGrid(() => 20);

/** A deck through points that many metres east and north of Russian Hill, 30 m up. */
function deckOf(points: [eastM: number, northM: number][], o: Partial<Deck> = {}): Deck {
  const places = points.map(([e, n]) => offset(e, n));
  const all = (value: number) => new Float32Array(points.length).fill(value);
  return {
    id: 'w1',
    structure: null,
    paint: 'major',
    slab: true,
    rule: 'measured',
    ends: ['square', 'landed'],
    lng: Float64Array.from(places, (p) => p[0]),
    lat: Float64Array.from(places, (p) => p[1]),
    topM: all(30),
    leftM: all(8),
    rightM: all(8),
    ...o
  };
}

const STRAIGHT: [number, number][] = [
  [0, 0],
  [2, 0],
  [4, 0],
  [6, 0]
];

function verticesOf(mesh: DeckMesh) {
  const dv = new DataView(mesh.vertices);
  return Array.from({ length: dv.byteLength / DECK_STRIDE }, (_, i) => {
    const o = i * DECK_STRIDE;
    const [u, v, dirU, dirV, widthM, heightM, overGroundM, alongM, unitsPerM] = Array.from(
      { length: 9 },
      (_, k) => dv.getFloat32(o + 4 * k, true)
    );
    return {
      ...{ u, v, dirU, dirV, widthM, heightM, overGroundM, alongM, unitsPerM },
      kind: DECK_PAINTS[dv.getUint8(o + 36)],
      side: dv.getUint8(o + 37) === 0 ? 'left' : 'right',
      isPaint: dv.getUint8(o + 38) > 0,
      isSoftEdge: dv.getUint8(o + 38) === 2,
      faceM: dv.getUint8(o + 39) / 10,
      risePerM: dv.getFloat32(o + 40, true),
      landing: [44, 48].map((at) => dv.getFloat32(o + at, true))
    };
  });
}
type Vertex = ReturnType<typeof verticesOf>[number];
type Point = [eastM: number, southM: number, upM: number];

/** Where the shader puts a vertex, metres from the first one's place: its real width out, or
 *  `widthM`, and half a metre more at the paint's soft edge. */
function placer(vertices: Vertex[], widthM?: number): (x: Vertex) => Point {
  const { u, v, unitsPerM } = vertices[0];
  return (x) => {
    const outM = (widthM ?? x.widthM) + (x.isSoftEdge ? 0.5 : 0);
    return [
      (x.u - u) / unitsPerM + x.dirU * outM,
      (x.v - v) / unitsPerM + x.dirV * outM,
      x.heightM
    ];
  };
}

const trianglesOf = (indices: Uint32Array) =>
  Array.from({ length: indices.length / 3 }, (_, t) => [...indices.subarray(3 * t, 3 * t + 3)]);

/** The way a triangle faces, as the tiles' winding gives it: x east, y south, z up. */
function facing([a, b, c]: Point[]): Point {
  const [p, q] = [b, c].map((x) => x.map((value, k) => value - a[k]));
  return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
}

/** The vertices of a deck's paint strip on its slab's edges, a left and a right each station. */
function edgesOf(deck: Deck) {
  const vertices = verticesOf(buildDeckMesh([deck], LEVEL));
  const of = (side: string) =>
    vertices.filter((x) => x.isPaint && !x.isSoftEdge && x.side === side);
  return { left: of('left'), right: of('right') };
}

const lengthOf = (x: Vertex) => Math.hypot(x.dirU, x.dirV);

/** How far a vertex at its real width is from the line through two stations, metres. */
function offLine(x: Vertex, from: Vertex, to: Vertex): number {
  const at = [x.u / x.unitsPerM + x.dirU * x.widthM, x.v / x.unitsPerM + x.dirV * x.widthM];
  const [fu, fv] = [from.u / x.unitsPerM, from.v / x.unitsPerM];
  const [du, dv] = [to.u / x.unitsPerM - fu, to.v / x.unitsPerM - fv];
  return ((at[0] - fu) * dv - (at[1] - fv) * du) / Math.hypot(du, dv);
}

describe('buildDeckMesh', () => {
  it('makes a closed slab: every body edge is shared by two triangles, front faces outward', () => {
    const kinds: Deck['ends'][] = [
      ['square', 'landed'],
      ['solid', 'solid'],
      ['landed', 'solid']
    ];
    for (const ends of kinds) {
      const { body, vertices } = buildDeckMesh([deckOf(STRAIGHT, { ends })], LEVEL);
      const edges = trianglesOf(body).flatMap(([a, b, c]) => [
        [a, b],
        [b, c],
        [c, a]
      ]);
      const names = new Set(edges.map(([a, b]) => `${a}>${b}`));
      expect(names.size).toBe(edges.length);
      for (const [a, b] of edges) expect(names.has(`${b}>${a}`)).toBe(true);
      expect(new Set(body).size).toBe(
        4 * STRAIGHT.length + 2 * ends.join().split('solid').length - 2
      );
      expect(vertices.byteLength % DECK_STRIDE).toBe(0);
    }
    const mesh = buildDeckMesh([deckOf(STRAIGHT)], LEVEL);
    const vertices = verticesOf(mesh);
    const place = placer(vertices);
    for (const t of trianglesOf(mesh.body)) {
      const corners = t.map((i) => place(vertices[i]));
      const normal = facing(corners);
      const middle = [3, 0, 30 - DECK_THICK_M / 2];
      const out = normal.reduce(
        (sum, n, k) => sum + n * ((corners[0][k] + corners[1][k] + corners[2][k]) / 3 - middle[k]),
        0
      );
      expect(Math.hypot(...normal)).toBeGreaterThan(0.1);
      expect(out).toBeGreaterThan(0);
    }
    for (const t of trianglesOf(mesh.paint))
      expect(facing(t.map((i) => place(vertices[i])))[2]).toBeGreaterThan(0.1);
  });

  it('puts the underside 1.5 m under the top', () => {
    const topM = Float32Array.from([30, 31, 33, 32]);
    const mesh = buildDeckMesh([deckOf(STRAIGHT, { topM })], LEVEL);
    const heights = verticesOf(mesh).filter((x) => !x.isPaint);
    for (const [station, top] of topM.entries()) {
      const there = heights.filter((x) => Math.abs(x.alongM - 2 * station) < 0.1);
      expect(there.map((x) => x.heightM).sort()).toEqual([top - 1.5, top - 1.5, top, top]);
    }
  });

  it('runs a solid end 10 m under the ground, and a landed one no deeper than the slab', () => {
    // falls 1 m in 4 to the south, so the two feet of a face differ
    const grid = hillGrid((_, n) => 20 + n / 4);
    const deck = deckOf(STRAIGHT, { ends: ['landed', 'solid'] });
    const mesh = buildDeckMesh([deck], grid);
    const vertices = verticesOf(mesh);
    const place = placer(vertices);
    const body = [...new Set(mesh.body)].map((i) => vertices[i]);
    const feet = body.filter((x) => x.heightM < 30 - DECK_THICK_M);
    expect(feet.map((x) => x.side).sort()).toEqual(['left', 'right']);
    for (const foot of feet) {
      expect(foot.alongM).toBeCloseTo(6, 1);
      expect(foot.heightM).toBeCloseTo((foot.side === 'left' ? 22 : 18) - 10, 0);
      expect(foot.overGroundM).toBeCloseTo(-10, 3);
    }
    // the wall under the slab is seen from beyond the end and from under the deck
    const wall = trianglesOf(mesh.body)
      .map((t) => t.map((i) => vertices[i]))
      .filter((t) => t.some((x) => feet.includes(x)))
      .map((t) => Math.sign(Math.round(facing(t.map(place))[0])));
    expect(wall.sort()).toEqual([-1, -1, 1, 1, 1]);
  });

  it('runs a solid end at a cliff’s top down to the ground its far tiles draw', () => {
    // the end stands 3 m back from a drop of 60 m
    const cliff = hillGrid((e) => (e < 9 ? 80 : 20));
    const topM = new Float32Array(4).fill(85);
    const deck = deckOf(STRAIGHT, { topM, ends: ['square', 'solid'] });
    const vertices = verticesOf(buildDeckMesh([deck], cliff));
    const feet = vertices.filter((x) => x.heightM < 85 - DECK_THICK_M);
    expect(feet.map((x) => x.side)).toEqual(['left', 'right']);
    for (const [i, northM] of [8, -8].entries()) {
      const farM = farGroundM(cliff, ...lngLatToGrid(...offset(6, northM)));
      expect(farM).toBeLessThan(70);
      expect(feet[i].heightM).toBeCloseTo(farM - FAR_FOOT_M, 1);
    }
  });

  it('never lifts a solid end’s foot over the slab where the ground covers the deck', () => {
    const mesh = buildDeckMesh(
      [deckOf(STRAIGHT, { ends: ['square', 'solid'] })],
      hillGrid(() => 60)
    );
    expect(Math.max(...verticesOf(mesh).map((x) => x.heightM))).toBe(30);
    expect(Math.min(...verticesOf(mesh).map((x) => x.heightM))).toBe(28.5);
  });

  it('mitres a bend so both edges keep their width, and holds a hairpin to twice it', () => {
    const bends: [number, number][] = [
      [40, 0],
      [70, 30],
      [70, 60],
      [40, 65]
    ];
    const path: [number, number][] = [[0, 0], ...bends];
    const leftM = new Float32Array(5).fill(4);
    const rightM = new Float32Array(5).fill(9);
    const { left, right } = edgesOf(deckOf(path, { leftM, rightM }));
    for (let i = 0; i + 1 < path.length; i++)
      for (const [edge, wantM] of [
        [left, 4],
        [right, -9]
      ] as const) {
        expect(offLine(edge[i], left[i], left[i + 1])).toBeCloseTo(wantM, 1);
        expect(offLine(edge[i + 1], left[i], left[i + 1])).toBeCloseTo(wantM, 1);
      }
    // back on itself, nearly and wholly, whichever way it turns: finite, twice the width, apart
    for (const back of [2, -2, 0.001, 0]) {
      const hairpin = edgesOf(
        deckOf([
          [0, 0],
          [50, 0],
          [0, back]
        ])
      );
      expect(lengthOf(hairpin.left[1])).toBeCloseTo(2, 5);
      expect(hairpin.right[1].dirU).toBe(-hairpin.left[1].dirU);
      expect(Math.abs(hairpin.left[1].dirU)).toBeCloseTo(2, 1);
      for (const x of [...hairpin.left, ...hairpin.right]) expect(lengthOf(x)).toBeLessThan(2.0001);
    }
  });

  it('keeps left and right apart on an uneven deck', () => {
    const uneven = { leftM: new Float32Array(4).fill(4), rightM: new Float32Array(4).fill(9) };
    const mesh = buildDeckMesh([deckOf(STRAIGHT, uneven)], LEVEL);
    const vertices = verticesOf(mesh);
    const place = placer(vertices);
    // it runs east: left is north
    for (const x of vertices) {
      expect(x.widthM).toBe(x.side === 'left' ? 4 : 9);
      const outM = x.widthM + (x.isSoftEdge ? 0.5 : 0);
      expect(place(x)[1]).toBeCloseTo(x.side === 'left' ? -outM : outM, 1);
    }
  });

  it('gives each vertex its height over the ground and the metres along its deck', () => {
    // rises to the east and to the north, so each side has its own ground
    const grid = hillGrid((e, n) => 10 + e / 10 + n / 4);
    const path: [number, number][] = [
      [0, 0],
      [30, 0],
      [30, 40]
    ];
    const deck = deckOf(path);
    const vertices = verticesOf(buildDeckMesh([deck], grid));
    const [origin] = vertices;
    const place = placer(vertices);
    for (const x of vertices.filter(({ isSoftEdge }) => !isSoftEdge)) {
      const [eastM, southM] = place(x);
      expect(x.heightM - x.overGroundM).toBeCloseTo(10 + eastM / 10 - southM / 4, 0);
      expect(x.unitsPerM).toBeCloseTo(unitsPerMetre(RUSSIAN_HILL[1]), 3);
    }
    const metres = (isPaint: boolean) => [
      ...new Set(vertices.filter((x) => x.isPaint === isPaint).map((x) => Math.round(x.alongM)))
    ];
    expect(metres(false)).toEqual([0, 30, 70]);
    expect(metres(true)).toEqual([0, 30, 70, 71]);
    // the frame the models are drawn in
    const model = placeInstance([deck.lng[0], deck.lat[0]], {}, 0, { baseM: 0, footM: 0 });
    expect(origin.u).toBeCloseTo(model.u, 1);
    expect(origin.v).toBeCloseTo(model.v, 1);
  });

  it('says how much of the way in from each landed end a place is, and past it of any other', () => {
    const landings = (lengthM: number, ends: Deck['ends'], grid = hillGrid(() => 30)) => {
      const line: [number, number][] = [
        [0, 0],
        [lengthM, 0]
      ];
      const mesh = buildDeckMesh([deckOf(line, { ends })], grid);
      const body = verticesOf(mesh).filter((x) => !x.isPaint);
      return [0, lengthM].map((at) => {
        const there = body.filter((x) => Math.abs(x.alongM - at) < 0.5);
        const [first, ...rest] = there.map((x) => x.landing.map((v) => Math.round(v * 10) / 10));
        for (const other of rest) expect(other).toEqual(first);
        return first;
      });
    };
    // 30 m of a long deck, a third of a short one: two landings never meet
    expect(landings(120, ['landed', 'landed'])).toEqual([
      [0, 4],
      [4, 0]
    ]);
    expect(landings(30, ['landed', 'landed'])).toEqual([
      [0, 3],
      [3, 0]
    ]);
    expect(landings(120, ['square', 'landed'])).toEqual([
      [1, 4],
      [1, 0]
    ]);
    expect(landings(120, ['solid', 'square'])).toEqual([
      [1, 1],
      [1, 1]
    ]);
    // whole at once 2 m over the ground, but not where only the land beside the road is lower
    const over = (overM: number) => hillGrid(() => 30 - overM);
    expect(landings(120, ['landed', 'square'], over(2))[0]).toEqual([1, 1]);
    expect(landings(120, ['landed', 'square'], over(0.5))[0]).toEqual([0, 1]);
    const falling = hillGrid((_, n) => 30 + Math.min(0, n + 4));
    expect(landings(120, ['landed', 'square'], falling)[0]).toEqual([0, 1]);
  });

  it('gives a deck with no slab a road and no body', () => {
    const mesh = buildDeckMesh([deckOf(STRAIGHT, { slab: false, paint: 'path' })], LEVEL);
    expect(mesh.body).toHaveLength(0);
    expect(mesh.bodyRanges).toEqual([]);
    expect(mesh.paint).toHaveLength(54);
    expect(mesh.paintRanges).toEqual([{ structure: null, from: 0, count: 54 }]);
    const vertices = verticesOf(mesh);
    expect(vertices).toHaveLength(16);
    for (const x of vertices)
      expect(x).toMatchObject({ kind: 'path', isPaint: true, heightM: 30, faceM: 0 });
  });

  describe('past an end', () => {
    const northEast: [number, number][] = [
      [0, 0],
      [30, 30],
      [60, 60]
    ];
    /** How far the first deck's road runs past its two ends. */
    function pastEnds(decks: Deck[]): [number, number] {
      const vertices = verticesOf(buildDeckMesh(decks, LEVEL)).filter(
        (x) => x.kind === decks[0].paint && x.side === 'left' && !x.isSoftEdge && x.isPaint
      );
      const long = Math.hypot(60, 60);
      const [first, last] = [vertices[0], vertices.at(-1)!];
      const { unitsPerM } = first;
      const [du, dv] = [(last.u - first.u) / unitsPerM, (last.v - first.v) / unitsPerM];
      // on its line all the same
      expect(du + dv).toBeCloseTo(0, 1);
      expect(last.alongM - first.alongM).toBeCloseTo(Math.hypot(du, dv), 1);
      return [Math.round(-first.alongM) + 0, Math.round(last.alongM - long)];
    }
    const other = (from: [number, number], topM: number, o: Partial<Deck> = {}) =>
      deckOf([from, [from[0] + 50, from[1]]], {
        paint: 'link',
        topM: new Float32Array(2).fill(topM),
        ...o
      });

    it('runs the road a metre on at a landed end, over its face', () => {
      for (const [ends, want] of [
        [
          ['landed', 'landed'],
          [1, 1]
        ],
        [
          ['landed', 'square'],
          [1, 0]
        ],
        [
          ['solid', 'landed'],
          [0, 1]
        ],
        [
          ['square', 'square'],
          [0, 0]
        ]
      ] as const)
        expect(pastEnds([deckOf(northEast, { ends: [...ends] })]), ends.join()).toEqual(want);
    });

    it('runs it on at a square end only where another deck’s end is', () => {
      const square = deckOf(northEast, { ends: ['square', 'square'] });
      for (const [what, neighbour, want] of [
        ['at its end', other([60, 60], 30), [0, 1]],
        ['0.5 m off and up', other([60.4, 60.3], 30.5, { ends: ['solid', 'square'] }), [0, 1]],
        ['at its start, with no slab', other([0, 0], 30, { slab: false }), [1, 0]],
        ['a level down', other([60, 60], 24), [0, 0]],
        ['2 m away', other([62, 60], 30), [0, 0]],
        ['passing its end', other([35, 60], 30), [0, 0]]
      ] as const)
        expect(pastEnds([square, neighbour]), what).toEqual(want);
      // not its own other end
      const ring = deckOf([...northEast, [0, 0]], { ends: ['square', 'square'] });
      const alongs = edgesOf(ring).left.map((x) => x.alongM);
      expect(alongs).toHaveLength(4);
    });

    it('never runs it on past a solid end, nor off a deck with no slab', () => {
      const at = other([60, 60], 30);
      expect(pastEnds([deckOf(northEast, { ends: ['solid', 'solid'] }), at])).toEqual([0, 0]);
      const bare = deckOf(northEast, { slab: false, ends: ['landed', 'square'] });
      expect(pastEnds([bare, at])).toEqual([0, 0]);
    });
  });

  it('gives each side what a metre farther out adds to its height over the ground', () => {
    // up to the north, the deck's left
    const risesOf = (ground: (n: number) => number, widthM = 8) => {
      const all = new Float32Array(4).fill(widthM);
      const deck = deckOf(STRAIGHT, { leftM: all, rightM: all });
      const vertices = verticesOf(
        buildDeckMesh(
          [deck],
          hillGrid((_, n) => ground(n), { spanM: 400 })
        )
      );
      return (['left', 'right'] as const).map((side) => {
        const own = vertices.filter((x) => x.side === side).map((x) => x.risePerM);
        expect(Math.max(...own) - Math.min(...own)).toBeLessThan(0.01);
        return own[0];
      });
    };
    for (const widthM of [2, 8, 15]) {
      const [left, right] = risesOf((n) => 10 + n / 4, widthM);
      expect(left).toBeCloseTo(-0.25, 2);
      expect(right).toBeCloseTo(0.25, 2);
    }
    // over 60 m, not the deck's own 4
    const [left, right] = risesOf((n) => (n < 0 ? 10 : 12), 2);
    expect(left).toBeCloseTo(-2 / 60, 2);
    expect(right).toBeCloseTo(2 / 60, 2);
    // a ridge has no cross slope
    for (const rise of risesOf((n) => 20 - Math.abs(n) / 4)) expect(rise).toBeCloseTo(0, 2);
  });

  it('gives each place on the body the height of its face', () => {
    const deck = deckOf(STRAIGHT, { ends: ['landed', 'solid'] });
    const faces = (grid: GroundGrid) =>
      verticesOf(buildDeckMesh([deck], grid)).flatMap((x) => (x.isPaint ? [] : [x.faceM]));
    // the solid end's two feet are 10 m under ground 10 m down
    expect(faces(LEVEL)).toEqual([...new Array<number>(16).fill(1.5), 20, 20]);
    expect(faces(hillGrid(() => 0)).slice(-2)).toEqual([25.5, 25.5]);
  });

  it('orders the paint by kind, and its ranges and the bodies’ cover the indices', () => {
    const east = (n: number): [number, number][] => STRAIGHT.map(([e]) => [e, n]);
    const decks = [
      deckOf(east(0), { paint: 'rail', structure: 'a' }),
      deckOf(east(30), { paint: 'major', structure: 'b', ends: ['solid', 'solid'] }),
      deckOf(east(60), { paint: 'path', structure: 'c', slab: false }),
      deckOf(east(90), { paint: 'major', structure: 'd' })
    ];
    const mesh = buildDeckMesh(decks, LEVEL);
    const vertices = verticesOf(mesh);
    expect(mesh.bodyRanges.map((r) => r.structure)).toEqual(['a', 'b', 'd']);
    expect(mesh.paintRanges.map((r) => r.structure)).toEqual(['c', 'b', 'd', 'a']);
    for (const [ranges, indices, isPaint] of [
      [mesh.bodyRanges, mesh.body, false],
      [mesh.paintRanges, mesh.paint, true]
    ] as const) {
      let next = 0;
      for (const { structure, from, count } of ranges) {
        expect(from).toBe(next);
        next += count;
        const deck = decks.find((d) => d.structure === structure)!;
        const own = verticesOf(buildDeckMesh([deck], LEVEL));
        for (const i of indices.subarray(from, from + count)) {
          expect(vertices[i]).toMatchObject({ kind: deck.paint, isPaint });
          expect(Math.abs(vertices[i].v - own[0].v)).toBeLessThan(0.1);
        }
      }
      expect(next).toBe(indices.length);
    }
  });

  it('tells the structures it has decks of, those with no slab too', () => {
    const decks = [
      deckOf(STRAIGHT, { structure: 'a' }),
      deckOf(STRAIGHT, { structure: 'b', slab: false }),
      deckOf(STRAIGHT, { structure: 'a' }),
      deckOf(STRAIGHT)
    ];
    expect(structuresOf(buildDeckMesh(decks, LEVEL))).toEqual(new Set(['a', 'b']));
    expect(structuresOf(buildDeckMesh([deckOf(STRAIGHT)], LEVEL))).toEqual(new Set());
  });

  // The shader widens the strip with the painted road, so an inner edge may turn back between
  // stations: those faces turn over, and the rest must still cover the road.
  it.each([8, 30])('covers a sharp bend of short stations when drawn %i m to a side', (widthM) => {
    const arc: [number, number][] = [
      [-1, 0],
      [0, 0],
      [0.9, 0.3],
      [1.5, 0.9],
      [1.8, 1.8],
      [1.8, 2.8]
    ];
    const legs = Array.from({ length: 40 }, (_, i) => 2 * (40 - i));
    const path: [number, number][] = [
      ...legs.map((m): [number, number] => [-1 - m, 0]),
      ...arc,
      ...legs.toReversed().map((m): [number, number] => [1.8, 2.8 + m])
    ];
    const mesh = buildDeckMesh([deckOf(path, { ends: ['square', 'square'] })], LEVEL);
    const vertices = verticesOf(mesh);
    const place = placer(vertices, widthM);
    const fronts = trianglesOf(mesh.paint)
      .map((t) => t.map((i) => place(vertices[i])))
      .filter((t) => facing(t)[2] > 0);
    const isCovered = (x: number, y: number) =>
      fronts.some((t) =>
        t.every(([ax, ay], k) => {
          const [bx, by] = t[(k + 1) % 3];
          return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= -0.05;
        })
      );
    const stations = edgesOf(deckOf(path, { ends: ['square', 'square'] })).left;
    expect(stations).toHaveLength(path.length);
    const bare = { ...stations[0], dirU: 0, dirV: 0 };
    const centre = stations.map((x) => place({ ...bare, u: x.u, v: x.v }));
    const missed: string[] = [];
    for (let i = 0; i + 1 < centre.length; i++) {
      const [[ax, ay], [bx, by]] = [centre[i], centre[i + 1]];
      const long = Math.hypot(bx - ax, by - ay);
      for (const across of [-0.99, -0.6, -0.2, 0.2, 0.6, 0.99]) {
        const x = (ax + bx) / 2 + ((by - ay) / long) * across * widthM;
        const y = (ay + by) / 2 - ((bx - ax) / long) * across * widthM;
        if (!isCovered(x, y)) missed.push(`${i} ${across}`);
      }
    }
    expect(missed).toEqual([]);
  });

  it('takes no direction from stations a hand’s breadth apart, at an end or a bend', () => {
    const path: [number, number][] = [
      [0, 0],
      [0.03, 0.05],
      [20, 0],
      [20, 0],
      [20.02, -0.04],
      [40, 0],
      [39.98, 0.06]
    ];
    const { left } = edgesOf(deckOf(path));
    for (const x of left) {
      expect(x.dirU).toBeCloseTo(0, 1);
      expect(x.dirV).toBeCloseTo(-1, 2);
    }
    // and the metre past its landed end
    expect(left.at(-1)!.alongM - left[0].alongM).toBeCloseTo(41.1, 0);
  });

  it('squares each end face to its own last stretch', () => {
    const { left, right } = edgesOf(
      deckOf([
        [0, 0],
        [0, 1],
        [30, 1],
        [31, 2]
      ])
    );
    expect(left[0].dirU).toBeCloseTo(-1, 2);
    expect(left[0].dirV).toBeCloseTo(0, 2);
    expect(left[3].dirU).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(left[3].dirV).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(right[3].dirU).toBe(-left[3].dirU);
  });

  it('draws a deck whose stations are all in one place as finite', () => {
    const mesh = buildDeckMesh(
      [
        deckOf([
          [0, 0],
          [0, 0]
        ])
      ],
      LEVEL
    );
    for (const x of verticesOf(mesh)) expect(lengthOf(x)).toBeCloseTo(1, 5);
  });

  it('makes nothing of no decks', () => {
    const mesh = buildDeckMesh([], LEVEL);
    expect([mesh.vertices.byteLength, mesh.body.length, mesh.paint.length]).toEqual([0, 0, 0]);
  });

  it('meshes the test dataset’s overpass', async () => {
    const file = readFileSync('e2e/fixtures/data/fixture-0/decks.bin');
    const [deck] = decodeDecks(await inflateRawBody(new Uint8Array(file)));
    const at: [number, number] = [deck.lng[12], deck.lat[12]];
    const grid = hillGrid(() => 20, { at });
    const vertices = verticesOf(buildDeckMesh([deck], grid));
    // four of the slab and four of the paint a station, a solid end's feet, a row past a landed end
    expect(deck.ends.toSorted()).toEqual(['landed', 'solid']);
    expect(vertices).toHaveLength(8 * deck.lng.length + 2 + 4);
    expect(Math.min(...vertices.map((x) => x.heightM))).toBeCloseTo(groundAt(grid, ...at) - 10, 1);
    const metresPerDegree = EARTH_CIRCUMFERENCE_M / 360;
    const spanM = Math.hypot(
      (deck.lng.at(-1)! - deck.lng[0]) * metresPerDegree * Math.cos((at[1] * Math.PI) / 180),
      (deck.lat.at(-1)! - deck.lat[0]) * metresPerDegree
    );
    const slab = vertices.filter((x) => !x.isPaint);
    expect(Math.max(...slab.map((x) => x.alongM))).toBeCloseTo(spanM, 0);
  });
});
