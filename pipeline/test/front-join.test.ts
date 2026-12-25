import { beforeAll, describe, expect, it } from 'vitest';
import { FRONT_FOOT_DM, FRONT_KIND } from '../../src/lib/data/front-faces';
import { pieceSolid, solidEdgeUse, solidTriangles } from '../../src/lib/solids/piece';
import { area, difference, region, union } from '../../src/lib/solids/rings';
import type { Pt, Ring } from '../../src/lib/solids/rings';
import { frontFromBlobs, frontToBlobs } from '../lib/front-kit/blob';
import { emptyFrontCounts, frontRows, Outlines } from '../lib/front-kit/city';
import { siteOf } from '../lib/front-kit/frame';
import { houseFront, isTrap, type House, type HouseFront } from '../lib/front-kit/house';
import {
  addedTriangles,
  createFrontBuilder,
  laidOut,
  sectionOf,
  wholeOf,
  type BuiltFront,
  type FrontBuilder,
  type PieceWithFront
} from '../lib/front-kit/join';
import type { Front } from '../lib/front-kit/parts';
import { sideFrame } from '../lib/front-kit/pavement';
import { lookOf, prism } from '../lib/front-kit/solid';
import { frontOf } from '../lib/front-kit/types';
import { lngLatOf } from '../lib/fronts/place';
import { FRONT_TYPES } from '../fronts-config';
import type { FrontRecord } from '../lib/fronts/record';
import type { StreetSide } from '../lib/fronts/sides';
import { loadLibrary } from '../lib/towers/join';
import { GROUND_M, house, inCity, onGrid, pieceOn, record, rect, sideOf } from './front-house';

const UPPER = { doorLevel: 'upper', stair: 'straight' } as const;

let build: FrontBuilder;
beforeAll(async () => {
  build = await createFrontBuilder();
});

function built(h: House): HouseFront {
  const got = houseFront(build, h);
  if ('fallback' in got) throw new Error(`${got.fallback}: ${got.why}`);
  return got;
}
const only = (b: BuiltFront): PieceWithFront => [...b.pieces.values()][0];
/** The kit's own front for a house, with nothing tried again. */
const kitFront = (h: House, over: Partial<FrontRecord> = {}): Front =>
  frontOf(
    { ...h.record, ...over },
    siteOf(h.sides[0], { groundM: GROUND_M, roofM: 9, depthM: 15, neighbours: h.neighbours })
  );
const join = (h: House, front: Front) => build({ ...h, fronts: [{ front, side: h.sides[0] }] });
/** A front's vertices in the side's (u, v, z). */
const placesOf = (h: House, { front }: PieceWithFront): [number, number, number][] =>
  Array.from(front.x, (x, v) => [
    ...sideFrame(h.sides[0]).fromGrid(x, front.y[v]),
    front.zDm[v] === FRONT_FOOT_DM ? -40 : front.zDm[v] / 10
  ]);

const NO_TRIANGLES = {
  x: new Int32Array(),
  y: new Int32Array(),
  zDm: new Int16Array(),
  normals: new Int8Array(),
  gradient: new Uint8Array(),
  indices: new Uint32Array()
};
/** Six times the volume in steps and decimetres, below 0 when wound inwards; the foot at -400. */
function volumeOf(m: ReturnType<typeof wholeOf>): number {
  const at = (v: number) => [m.x[v] - m.x[0], m.y[v] - m.y[0], Math.max(-400, m.zDm[v])];
  let sum = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(m.indices[t + k]));
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]);
    sum += a[1] * (b[2] * c[0] - b[0] * c[2]);
    sum += a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum;
}

describe('laidOut', () => {
  it('keeps all of a region with a notch of a few millimetres, however it is turned', () => {
    // the ground behind the end of a real front: laid out through clipper again, it came back with
    // three of its corners and inside out, and the library aborted on the block it made of that
    const ground: Ring[] = [
      [
        [7.594, -1.836],
        [7.59, -1.836],
        [7.59, 0],
        [6.87, 0],
        [6.87, -1.887]
      ]
    ];
    for (let degrees = 0; degrees < 360; degrees += 4)
      for (let k = 0; k < 40; k++)
        for (const mirror of [1, -1]) {
          const [cos, sin] = [Math.cos, Math.sin].map((f) => f((degrees * Math.PI) / 180));
          const laid = laidOut(ground, ([u, v]) => [
            u * cos - v * sin + 0.0131 * k,
            mirror * (u * sin + v * cos) + 0.0077 * k
          ]);
          expect(area(laid), `${degrees} ${k} ${mirror}`).toBeCloseTo(area(ground), 2);
        }
    // a hole stays one
    const holed = [rect(0, 0, 4, 4), [...rect(1, 1, 2, 2)].reverse()];
    for (const mirror of [1, -1])
      expect(area(laidOut(holed, ([u, v]) => [mirror * u, v]))).toBeCloseTo(15);
  });
});

describe('sectionOf', () => {
  it('gives a section, and throws rather than give an empty one', async () => {
    const wasm = await loadLibrary();
    const ring = rect(0, 0, 4, 3);
    const section = sectionOf(wasm, [ring]);
    expect(section.area()).toBeCloseTo(12);
    section.delete();
    // the library reads an outline that is inside out, or has no width, as nothing, and an empty
    // block in a union can abort it
    for (const empty of [[], [[...ring].reverse()], [rect(0, 0, 4, 0)]])
      expect(() => sectionOf(wasm, empty)).toThrow(/a block with no ground/);
  });
});

describe('createFrontBuilder', () => {
  it.each(FRONT_TYPES)('closes body and front together: %s', (type) => {
    const h = { ...house(), record: record({ type, doorLevel: 'upper', stair: 'straight' }) };
    const { body, front } = only(built(h));
    expect(solidEdgeUse(wholeOf({ body, front })).open).toBe(0);
    expect(solidEdgeUse(body).open).toBeGreaterThan(0);
    // wound outwards as today's is, and little less of it
    const today = wholeOf({ body: h.pieces[0].mesh, front: { ...front, ...NO_TRIANGLES } });
    const share = volumeOf(wholeOf({ body, front })) / volumeOf(today);
    expect(share).toBeGreaterThan(0.9);
    expect(share).toBeLessThan(1.02);
    expect(body.zDm.some((z) => z === 0)).toBe(true);
    expect(front.zDm.some((z) => z === FRONT_FOOT_DM)).toBe(true);
    expect(front.faces.some((f) => f.kind === FRONT_KIND.door)).toBe(true);
  });

  it("takes the front metre off and leaves the rest of today's shape", () => {
    const h = house();
    const { body } = only(built(h));
    const today = h.pieces[0].mesh;
    const has = new Set(Array.from(today.x, (x, v) => `${x},${today.y[v]},${today.zDm[v]}`));
    const { setbackM } = kitFront(h);
    const frame = sideFrame(h.sides[0]);
    let behind = 0;
    for (let v = 0; v < body.x.length; v++) {
      const [, out] = frame.fromGrid(body.x[v], body.y[v]);
      // the front's own wall reaches 0.35 m behind the cut
      expect(out).toBeLessThan(-setbackM + 0.15);
      if (out > -setbackM - 0.6) continue;
      behind++;
      expect(has).toContain(`${body.x[v]},${body.y[v]},${body.zDm[v]}`);
    }
    expect(behind).toBeGreaterThan(8);
  });

  it('keeps the light and the normals of what it leaves', () => {
    const h = house();
    const { body } = only(built(h));
    const today = h.pieces[0].mesh;
    const rowsOf = (m: typeof today) =>
      Array.from(m.x, (x, v) =>
        [x, m.y[v], m.zDm[v], ...m.normals.subarray(3 * v, 3 * v + 3), m.gradient[v]].join()
      );
    const has = new Set(rowsOf(today));
    const frame = sideFrame(h.sides[0]);
    const back = rowsOf(body).filter((_, v) => frame.fromGrid(body.x[v], body.y[v])[1] < -14);
    expect(back.length).toBeGreaterThan(0);
    for (const row of back) expect(has).toContain(row);
  });

  it('gives what a low step in the roof leaves flat the look of the roof, not of the step', () => {
    const h = house();
    const [side] = h.sides;
    const steps = (plan: Pt[]) =>
      onGrid(side, plan).map(([x, y]): Pt => [x, y].map(Math.round) as Pt);
    // a decimetre higher along a wedge a few centimetres wide
    const mesh = pieceSolid([
      {
        rings: [
          steps([
            [0, -15],
            [5.6, -15],
            [5.65, -12],
            [5.6, 0],
            [0, 0]
          ])
        ],
        baseM: 0,
        heightM: 9
      },
      {
        rings: [
          steps([
            [5.6, -15],
            [7.6, -15],
            [7.6, 0],
            [5.6, 0],
            [5.65, -12]
          ])
        ],
        baseM: 0,
        heightM: 9.1
      }
    ]);
    const { body } = only(built({ ...h, pieces: [{ ...h.pieces[0], mesh }] }));
    let flat = 0;
    for (let t = 0; t < body.indices.length; t += 3) {
      const own = [...body.indices.subarray(t, t + 3)];
      const [a, b, c] = own.map((v) => [body.x[v], body.y[v]]);
      const twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const isRoof = own.every((v) => body.zDm[v] >= 90 && body.zDm[v] === body.zDm[own[0]]);
      if (!isRoof || Math.abs(twice) < 4) continue;
      flat++;
      for (const v of own) expect([body.normals[3 * v + 2], body.gradient[v]]).toEqual([127, 255]);
    }
    expect(flat).toBeGreaterThan(2);
  });

  it('puts a face with a corner between the foot and the base in the front part', () => {
    const h = house();
    // a hole in the side of the body from 2 m below the base to 1 m over it
    const front = kitFront(h);
    const hole = prism(
      [{ at: [-1, -8] }, { at: [-1, -6] }, { at: [2, -6] }, { at: [2, -8] }],
      -2,
      1
    );
    const got = join(h, { ...front, cut: [...front.cut, hole] });
    if ('fallback' in got) throw new Error(got.why);
    const { body, front: mesh } = only(got);
    const places = placesOf(h, only(got));
    const isWallSide = (v: number) => Math.abs(places[v][0]) < 0.1 && places[v][1] < -2;
    const sides = [...mesh.indices].filter(isWallSide);
    expect(sides.length).toBeGreaterThan(0);
    for (const v of sides) expect(mesh.faces[mesh.faceOf[v]].kind).toBe(FRONT_KIND.plain);
    expect(places.some(([, , z]) => z === -2)).toBe(true);
    // the body holds its foot and heights over the base alone, and the two still close
    expect(solidEdgeUse(wholeOf({ body, front: mesh })).open).toBe(0);
  });

  it('keeps each triangle in one face and shares no vertex between faces', () => {
    const { front } = only(built(house()));
    for (let t = 0; t < front.indices.length; t += 3) {
      const faces = [0, 1, 2].map((k) => front.faceOf[front.indices[t + k]]);
      expect(new Set(faces).size).toBe(1);
    }
    expect(front.faceOf).toHaveLength(front.x.length);
    expect(Math.max(...front.faceOf)).toBe(front.faces.length - 1);
    expect(front.alongCm).toHaveLength(front.x.length);
  });

  it('measures along a face from its left end seen from the street', () => {
    const h = house();
    const piece = only(built(h));
    const places = placesOf(h, piece);
    const { front } = piece;
    let walls = 0;
    places.forEach(([u], v) => {
      const face = front.faces[front.faceOf[v]];
      if (face.kind !== FRONT_KIND.wall) return;
      if (face.lengthCm !== 760) return;
      walls++;
      // the wall runs from side to side of the body, whose corners are rounded to half a step
      // in x and in y: 8.5 cm
      expect(Math.abs(front.alongCm[v] - Math.max(0, 100 * u))).toBeLessThan(9);
    });
    expect(walls).toBeGreaterThan(0);
  });

  it('keeps along and height right after the lot cut', () => {
    const whole = house([7.6]);
    const parted = house([3, 4.6]);
    const got = built(parted);
    const rowsOf = (h: House, p: PieceWithFront) =>
      placesOf(h, p).map(([u, v, z], i) => ({
        at: `${p.front.x[i]},${p.front.y[i]},${p.front.zDm[i]}`,
        u,
        v,
        z,
        along: p.front.alongCm[i],
        face: JSON.stringify(p.front.faces[p.front.faceOf[i]]),
        kind: p.front.faces[p.front.faceOf[i]].kind
      }));
    const [left, right] = ['A', 'B'].map((lot) => rowsOf(parted, got.pieces.get(lot)!));
    // the two halves of a wall name one face, its whole length and the same along at the cut
    const shared = left.filter((l) =>
      right.some((r) => r.at === l.at && r.face === l.face && l.kind !== FRONT_KIND.plain)
    );
    expect(shared.length).toBeGreaterThan(0);
    for (const l of shared)
      expect(right.filter((r) => r.at === l.at && r.face === l.face).map((r) => r.along)).toContain(
        l.along
      );
    const alongs = new Map(
      rowsOf(whole, only(built(whole))).map((r) => [`${r.at} ${r.face}`, r.along])
    );
    const known = [...left, ...right].filter((r) => alongs.has(`${r.at} ${r.face}`));
    expect(known.length).toBeGreaterThan(40);
    for (const r of known) expect(alongs.get(`${r.at} ${r.face}`)).toBe(r.along);
  });

  it('gives a bay on a lot line to both lots, each its half', () => {
    const h = { ...house([3.8, 3.8]), record: record({ type: 'AP' }) };
    const got = built(h);
    const spans = ['A', 'B'].map((lot) => {
      const piece = got.pieces.get(lot)!;
      expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
      const places = placesOf(h, piece);
      const at = places
        .filter((_, v) => piece.front.faces[piece.front.faceOf[v]].kind === FRONT_KIND.bay)
        .map(([u]) => u);
      return [Math.min(...at), Math.max(...at)];
    });
    expect(spans[0][0]).toBeLessThan(3);
    expect(spans[0][1]).toBeCloseTo(3.8, 0);
    expect(spans[1][0]).toBeCloseTo(3.8, 0);
    expect(spans[1][1]).toBeGreaterThan(4.6);
  });

  it('gives what stands over the pavement to the nearest lot', () => {
    // the lots end at the front line, so the bays and the stair stand on neither
    const h = house([3, 4.6]);
    const side = h.sides[0];
    h.lots = new Map([
      ['A', [onGrid(side, rect(0, -20, 3, 0))]],
      ['B', [onGrid(side, rect(3, -20, 7.6, 0))]]
    ]);
    const front = kitFront(h);
    const step = prism(
      rect(1, -1, 5, 1.5)
        .map((at) => ({ at }))
        .reverse(),
      -40,
      1,
      {
        top: lookOf({ kind: FRONT_KIND.steps })
      }
    );
    const got = join(h, { ...front, add: [front.add[0], step], cut: [] });
    if ('fallback' in got) throw new Error(got.why);
    const outOf = (lot: string) =>
      placesOf(h, got.pieces.get(lot)!)
        .filter(([, v]) => v > 0.5)
        .map(([u]) => u);
    const [left, right] = [outOf('A'), outOf('B')];
    expect(Math.min(...left)).toBeCloseTo(1, 0);
    expect(Math.max(...left)).toBeLessThan(3.15);
    expect(Math.min(...right)).toBeGreaterThan(2.85);
    expect(Math.max(...right)).toBeCloseTo(5, 0);
  });

  it('gives a lot with a sliver of the front none of it, and the next lot that part', () => {
    const h = house([0.2, 7.4]);
    const got = built(h);
    const reachOf = (lot: string) => {
      const places = placesOf(h, got.pieces.get(lot)!);
      return { u: Math.min(...places.map((p) => p[0])), v: Math.max(...places.map((p) => p[1])) };
    };
    const { front } = got.pieces.get('A')!;
    if (front.indices.length) expect(reachOf('A').v).toBeLessThan(-kitFront(h).setbackM + 0.15);
    expect(reachOf('B').u).toBeLessThan(0.1);
    for (const piece of got.pieces.values()) expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
  });

  it('gives a piece with nothing to draw today no front, but the lot beside it', () => {
    const whole = built(house([6.6, 1]));
    expect(whole.pieces.get('B')!.front.indices.length).toBeGreaterThan(0);
    const h = house([6.6, 1]);
    const none = { fallback: 'collapsed' as const, mesh: { ...h.pieces[1].mesh, ...NO_TRIANGLES } };
    h.pieces[1] = { ...h.pieces[1], ...none, mesh: { ...none.mesh, zDm: new Uint16Array() } };
    const got = built(h);
    expect(got.pieces.get('B')!.front.indices).toHaveLength(0);
    const us = placesOf(h, got.pieces.get('A')!).map(([u]) => u);
    expect(Math.max(...us)).toBeGreaterThan(7.4);
  });

  describe('where the wall lies back from the front line', () => {
    /** The house with its street wall `depthM` back between two places along the front. */
    const notched = (from: number, to: number, depthM: number): House => {
      const h = house([7.6], { side: { strayM: depthM } });
      const plan: Pt[] = [
        [0, -15],
        [7.6, -15],
        ...(to < 7.6
          ? ([
              [7.6, 0],
              [to, 0]
            ] as Pt[])
          : []),
        [to, -depthM],
        [from, -depthM],
        ...(from > 0
          ? ([
              [from, 0],
              [0, 0]
            ] as Pt[])
          : [])
      ];
      return { ...h, pieces: [pieceOn(h.sides[0], 'A', plan, 9)] };
    };
    /** The ground between two depths that has nothing over it, square metres. */
    const openM2 = (h: House, piece: PieceWithFront, v0: number, v1: number): number => {
      const { x, y, indices, normals } = wholeOf(piece);
      const frame = sideFrame(h.sides[0]);
      const roofs = Array.from({ length: indices.length / 3 }, (_, t) =>
        [0, 1, 2].map((k) => indices[3 * t + k])
      )
        .filter(([v]) => normals[3 * v + 2] > 0)
        .map((corners): Ring => corners.map((v) => frame.fromGrid(x[v], y[v])));
      return area(difference([rect(0.15, v0, 7.45, v1)], union(...roofs.map((r) => region([r])))));
    };

    it.each([
      ['1.3 m in the middle', 2.5, 5, 1.3],
      ['1.3 m at the left end', 0, 3, 1.3],
      ['1.3 m at the right end', 4.6, 7.6, 1.3],
      ['1.9 m in the middle', 2.5, 5, 1.9],
      ['1.9 m at one end', 0, 3, 1.9]
    ])('fills the space behind the front: %s', (_, from, to, depthM) => {
      const h = notched(from, to, depthM);
      for (const type of ['FCB', 'AP', 'MR'] as const) {
        const got = built({ ...h, record: record({ type, entry: 'tunnel' }) });
        const piece = only(got);
        expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
        expect(openM2(h, piece, -4, -1), type).toBeLessThan(0.05);
        // the door's way in still goes through it
        expect(piece.front.faces.some((f) => f.kind === FRONT_KIND.recess)).toBe(true);
        // never over the roof there
        const frame = sideFrame(h.sides[0]);
        for (let v = 0; v < piece.body.x.length; v++) {
          expect(piece.body.zDm[v]).toBeLessThanOrEqual(90);
          expect(frame.fromGrid(piece.body.x[v], piece.body.y[v])[1]).toBeLessThan(-0.6);
        }
      }
    });

    it("leaves today's shape as it is further back", () => {
      const h = notched(2.5, 5, 1.9);
      const frame = sideFrame(h.sides[0]);
      const backOf = (m: PieceWithFront['body']) =>
        [
          ...new Set(
            Array.from(m.x, (x, v) =>
              frame.fromGrid(x, m.y[v])[1] < -2.2 ? `${x},${m.y[v]},${m.zDm[v]}` : ''
            )
          )
        ].sort();
      expect(backOf(only(built(h)).body)).toEqual(backOf(h.pieces[0].mesh));
    });

    it('ends the fill with the house where a narrow part of the wall stands beside it', () => {
      const h = house([7.6]);
      // the last 0.15 m of the wall is near enough to need no fill, what is beside it is not
      const plan: Pt[] = [
        [0, -15],
        [7.6, -15],
        [7.6, 0],
        [1.5, 0],
        [1.5, -1.9],
        [0.15, -1.9],
        [0.15, -1.2],
        [0, -1.2]
      ];
      const piece = only(built({ ...h, pieces: [pieceOn(h.sides[0], 'A', plan, 9)] }));
      const frame = sideFrame(h.sides[0]);
      const { body } = piece;
      const outs = Array.from(body.x, (x, v) => frame.fromGrid(x, body.y[v])[1]);
      expect(Math.max(...outs)).toBeLessThan(-0.7);
      expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
    });

    it('leaves out what would lie in a neighbour', () => {
      const h = notched(4.6, 7.6, 1.9);
      const beside = inCity(h.sides[0], rect(6.6, -1.8, 14, -1.45));
      const [free, held] = [h, { ...h, neighbours: [beside] }].map((i) =>
        openM2(i, only(built(i)), -1.8, -1.45)
      );
      expect(free).toBeLessThan(0.02);
      expect(held).toBeGreaterThan(0.2);
    });

    it('fills land on no lot, and leaves out what is on a lot of another house', () => {
      const h = notched(4.6, 7.6, 1.9);
      const [side] = h.sides;
      // the house's own lot stops at its wall
      const own: Pt[] = [
        [0, -20],
        [7.6, -20],
        [7.6, -1.9],
        [4.6, -1.9],
        [4.6, 2],
        [0, 2]
      ];
      h.lots = new Map([['A', [onGrid(side, own)]]]);
      const openOf = (otherLots: Ring[][]): number =>
        openM2(h, only(built({ ...h, otherLots })), -1.8, -1.45);
      expect(openOf([])).toBeLessThan(0.02);
      expect(openOf([[inCity(side, rect(4.6, -1.9, 14, 2))]])).toBeGreaterThan(0.9);
      // a lot drawn over the house's own takes nothing, nor does a hand's breadth past the line
      h.lots = new Map([['A', [onGrid(side, rect(0, -20, 7.6, 2))]]]);
      expect(openOf([[inCity(side, rect(0, -20, 7.6, 2))]])).toBeLessThan(0.02);
      h.lots = new Map([['A', [onGrid(side, rect(0, -20, 7.4, 2))]]]);
      expect(openOf([[inCity(side, rect(7.4, -20, 14, 2))]])).toBeLessThan(0.05);
    });

    it.each([
      ['a third of its width', 2.5, 5, 'bent'],
      ['22% of its width', 3, 4.7, 'bent'],
      ['just under a fifth of its width', 3, 4.5, null]
    ])('keeps a house of two wings, open between them over %s', (_, from, to, fallback) => {
      const h = notched(from, to, 6);
      const got = houseFront(build, { ...h, sides: [{ ...h.sides[0], strayM: 0 }] });
      expect('fallback' in got ? got.fallback : null).toBe(fallback);
      if ('fallback' in got)
        expect(got.why).toMatch(/no wall of the house .* over [23]\d% of the front, more than 20%/);
    });

    it('shares the fill out by lot', () => {
      const h = notched(2.5, 5, 1.9);
      const [side] = h.sides;
      const halves = ['A', 'B'].map((lot, k) => {
        const [a, b] = k ? [3.8, 7.6] : [0, 3.8];
        const plan: Pt[] = k
          ? [
              [a, -15],
              [b, -15],
              [b, 0],
              [5, 0],
              [5, -1.9],
              [a, -1.9]
            ]
          : [
              [a, -15],
              [b, -15],
              [b, -1.9],
              [2.5, -1.9],
              [2.5, 0],
              [a, 0]
            ];
        h.lots = new Map([...h.lots, [lot, [onGrid(side, rect(a, -20, b, 2))]]]);
        return pieceOn(side, lot, plan, 9);
      });
      const got = built({ ...h, pieces: halves });
      for (const piece of got.pieces.values()) expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
      const reach = placesOf(h, got.pieces.get('A')!).map(([u]) => u);
      expect(Math.max(...reach)).toBeLessThan(3.95);
    });

    it('draws a house as before where the front reaches the wall itself', () => {
      const h = notched(2.5, 5, 0.6);
      const added = addedTriangles(built(h), h.pieces).get('A')!;
      const straight = house();
      expect(added).toBeLessThan(addedTriangles(built(straight), straight.pieces).get('A')! + 1);
    });
  });

  describe("where the house's side lies past the end of the front line", () => {
    /** A house whose front line is 6.4 m of a wall that may go on past it. */
    const wider = (plan: Pt[], neighbours: Pt[][] = []): House => {
      const h = house([6.4]);
      const [side] = h.sides;
      h.lots = new Map([['A', [onGrid(side, rect(-3, -20, 10, 2))]]]);
      const pieces = [pieceOn(side, 'A', plan, 9)];
      return { ...h, pieces, neighbours: neighbours.map((ring) => inCity(side, ring)) };
    };
    /** How far the front runs along the street side: its wall stands a metre behind the line. */
    const reachOf = (h: House): [number, number] => {
      const piece = only(built(h));
      expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
      const us = placesOf(h, piece)
        .filter(([, v]) => v > -1.15)
        .map(([u]) => u);
      return [Math.min(...us), Math.max(...us)];
    };

    it('runs on to it, up to a metre', () => {
      const [left, right] = reachOf(wider(rect(-0.6, -15, 7.3, 0)));
      expect(left).toBeCloseTo(-0.6, 0);
      expect(left).toBeLessThan(-0.45);
      expect(right).toBeGreaterThan(7.15);
      // a wall set back a little, and one that goes on for more than a metre
      const back: Pt[] = [
        [-0.8, -15],
        [8.4, -15],
        [8.4, 0],
        [0, 0],
        [0, -0.5],
        [-0.8, -0.5]
      ];
      const [set, far] = reachOf(wider(back));
      expect(set).toBeLessThan(-0.65);
      expect(far).toBeLessThan(6.6);
    });

    it("stops where a neighbour's building stands", () => {
      const back: Pt[] = [
        [-0.8, -15],
        [6.4, -15],
        [6.4, 0],
        [0, 0],
        [0, -1.2],
        [-0.8, -1.2]
      ];
      expect(reachOf(wider(back))[0]).toBeLessThan(-0.65);
      expect(reachOf(wider(back, [rect(-5, -1.1, -0.1, 0)]))[0]).toBeGreaterThan(-0.2);
    });

    const cut: Pt[] = [
      [0, -15],
      [7.2, -15],
      [7.2, -0.8],
      [6.4, 0],
      [0, 0]
    ];
    const slanted: Pt[] = [
      [0, -15],
      [9.4, -15],
      [6.4, 0],
      [0, 0]
    ];

    it('runs on past the slanted cheek of a bay to the straight side behind it', () => {
      expect(reachOf(wider(cut))[1]).toBeGreaterThan(7.05);
      expect(reachOf(wider(slanted))[1]).toBeLessThan(6.75);
    });

    it('stays within a cut corner and a slanted side at another street', () => {
      for (const [plan, from, to] of [
        [cut, [7.2, -0.8], [7.2, -15]],
        [slanted, [6.4, 0], [9.4, -15]]
      ] as [Pt[], Pt, Pt][]) {
        const h = wider(plan);
        const [a, b] = inCity(h.sides[0], [from, to]);
        const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const corner = { ...sideOf(lengthM), role: 'corner' as const, ordinal: 1, a, b };
        // up to the corner side's own cornice, 0.28 m behind its line
        expect(reachOf({ ...h, sides: [...h.sides, corner] })[1]).toBeLessThan(6.95);
      }
    });
  });

  it('shortens a front whose end would stand in a neighbour', () => {
    const h = house();
    const [side] = h.sides;
    // the house draws back at its right end, and the neighbour stands there
    const plan: Pt[] = [
      [0, -15],
      [7.6, -15],
      [7.6, -1.4],
      [6.8, -1.4],
      [6.8, 0],
      [0, 0]
    ];
    const pieces = [pieceOn(side, 'A', plan, 9)];
    const beside = inCity(side, rect(6.85, -12, 14, 0));
    const got = houseFront(build, { ...h, pieces, neighbours: [beside] });
    expect(got).toMatchObject({ retries: ['shortened'] });
    const piece = only(got as BuiltFront);
    expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
    const street = placesOf(h, piece).filter(([, v]) => v > -1.2);
    expect(Math.max(...street.map(([u]) => u))).toBeLessThan(7.1);
  });

  describe("in a neighbour's building, as drawn and beside today's shape", () => {
    const upOf = (h: House, m: { x: Int32Array; y: Int32Array; indices: Uint32Array }): Ring[] => {
      const { fromGrid } = sideFrame(h.sides[0]);
      const rings = Array.from({ length: m.indices.length / 3 }, (_, t) =>
        [0, 1, 2].map((k): Pt => {
          const v = m.indices[3 * t + k];
          return fromGrid(m.x[v], m.y[v]);
        })
      );
      const up = rings.filter((ring) => area([ring]) > 1e-9);
      return up.length ? union(...up.map((ring) => region([ring]))) : [];
    };
    /** The square metres of the drawn front there, outside today's shape of the house. */
    const heldM2 = (h: House, neighbour: Pt[]): number => {
      const today = upOf(h, (h.today ?? h.pieces)[0].mesh);
      const outside = difference(upOf(h, only(built(h)).front), today);
      return area(outside) - area(difference(outside, region([neighbour])));
    };
    const withPlan = (plan: Pt[], neighbour: Pt[], today?: Pt[]): House => {
      const h = house();
      const [side] = h.sides;
      return {
        ...h,
        pieces: [pieceOn(side, 'A', plan, 9)],
        ...(today && { today: [pieceOn(side, 'A', today, 9)] }),
        neighbours: [inCity(side, neighbour)]
      };
    };

    it('does not stretch the front to the end of a body that passes behind the neighbour', () => {
      const plan: Pt[] = [
        [-0.28, -15],
        [7.6, -15],
        [7.6, 0],
        [0, 0],
        [0, -0.8],
        [-0.28, -0.8]
      ];
      const beside = rect(-6, -0.78, -0.02, 0.5);
      const h = withPlan(plan, beside);
      // upper floors that stand on the line all along it
      h.record = record({ overhang: true, bay: 'full' });
      expect(heldM2(h, beside)).toBeLessThan(0.1);
    });

    it("counts what only the clean body has of the house's ground", () => {
      const today: Pt[] = [
        [0, -15],
        [7.6, -15],
        [7.6, -1.3],
        [7.1, -1.3],
        [7.1, 0],
        [0, 0]
      ];
      const beside = rect(7.15, -1.25, 14, 0.5);
      const h = withPlan(rect(0, -15, 7.6, 0), beside, today);
      expect(heldM2(h, beside)).toBeLessThan(0.1);
    });

    it('holds the front to it as the grid has it, wherever the house stands', () => {
      // a neighbour's outline all over the house: every bit of the front before the line counts
      const over = rect(-3, -18, 11, 3);
      for (let k = 0; k < 40; k++) {
        const h = withPlan(rect(0, -15, 7.6, 0), over);
        const [side] = h.sides;
        const moved = (p: Pt): Pt => [p[0] + 0.03 * k, p[1] + 0.017 * k];
        const own = { ...side, a: moved(side.a), b: moved(side.b) };
        const at: House = {
          ...h,
          sides: [own],
          pieces: [pieceOn(own, 'A', rect(0, -15, 7.6, 0), 9)],
          lots: new Map([['A', [onGrid(own, rect(0, -20, 7.6, 2))]]]),
          neighbours: [inCity(own, over)],
          record: record({ type: 'MB', bay: 'none', bays: 0, roof: 'plain' })
        };
        if (!('fallback' in houseFront(build, at)))
          expect(heldM2(at, over), `${k}`).toBeLessThanOrEqual(0.1);
      }
    });
  });

  it('names the side whose drawn front the grid takes into a neighbour', () => {
    const [main] = house().sides;
    const atFault: (string | undefined)[] = [];
    for (let k = 0; k < 60; k++) {
      const moved = (p: Pt): Pt => [p[0] + 0.03 * k, p[1] + 0.017 * k];
      const own = { ...main, a: moved(main.a), b: moved(main.b) };
      // the wall on the second street stands about where the corner front does
      const body = rect(0, -15, 7.6 - 0.3, 0);
      const [a, b] = inCity(own, [
        [7.6, 0],
        [7.6, -15]
      ]);
      const corner = { ...sideOf(15), role: 'corner' as const, ordinal: 1, a, b };
      const h: House = {
        ...house(),
        sides: [own, corner],
        pieces: [pieceOn(own, 'A', body, 9)],
        lots: new Map([['A', [onGrid(own, rect(0, -20, 9, 2))]]]),
        neighbours: [inCity(own, rect(3, -18, 11, -1.5))]
      };
      const seen: FrontBuilder = (i) => {
        const got = build(i);
        if ('fallback' in got && got.why.includes('drawn front')) atFault.push(got.side?.role);
        return got;
      };
      houseFront(seen, h);
    }
    expect(atFault.length).toBeGreaterThan(0);
    expect(new Set(atFault)).toEqual(new Set(['corner']));
  });

  it('gives a piece on no lot only the walls of the openings in it, and the only piece all', () => {
    const h = house();
    const side = h.sides[0];
    const strip = pieceOn(side, null, rect(0, -3, 7.6, 0), 9);
    const main = pieceOn(side, 'A', rect(0, -15, 7.6, -3), 9);
    const got = built({ ...h, pieces: [main, strip] });
    for (const [, v] of placesOf(h, got.pieces.get('')!))
      expect(v).toBeLessThan(-kitFront(h).setbackM + 0.15);
    expect(got.pieces.get('A')!.front.indices.length).toBeGreaterThan(0);
    const alone = built({ ...h, pieces: [{ ...h.pieces[0], parcelId: null }] });
    expect(alone.pieces.get('')!.front.indices.length).toBeGreaterThan(0);
  });

  it('leaves a piece the front does not reach as it is', () => {
    const h = house();
    const rear = pieceOn(h.sides[0], 'R', rect(0, -25, 7.6, -15), 5);
    h.lots = new Map([...h.lots, ['R', [onGrid(h.sides[0], rect(0, -30, 7.6, -15))]]]);
    const got = built({ ...h, pieces: [h.pieces[0], rear] });
    expect(got.pieces.get('R')!.body).toBe(rear.mesh);
    expect(got.pieces.get('R')!.front.indices).toHaveLength(0);
  });

  it('builds a corner house with the corner wall behind the main one', () => {
    const h = house();
    const main = h.sides[0];
    // the side on the right, from the front corner back
    const [a, b] = inCity(main, [
      [7.6, 0],
      [7.6, -15]
    ]);
    const corner = { ...sideOf(15), role: 'corner' as const, ordinal: 1, a, b };
    const got = houseFront(build, { ...h, sides: [main, corner] });
    if ('fallback' in got) throw new Error(got.why);
    expect(got.retries).toEqual([]);
    const piece = only(got);
    expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
    const places = placesOf(h, piece);
    const side = places.filter(
      (_, v) => piece.front.faces[piece.front.faceOf[v]].kind === FRONT_KIND.side
    );
    expect(side.length).toBeGreaterThan(0);
    for (const [u, v] of side) {
      expect(u).toBeCloseTo(7.6 - 0.3, 0);
      expect(v).toBeLessThan(-0.7);
    }
  });

  it.each([
    ['cornice', 'the same height', 9],
    ['cornice', 'the corner wall a little lower', 8.7],
    ['gable', 'the same height', 9]
  ] as const)(
    'carves both sides of a corner house and closes it: %s, %s',
    (roof, _, cornerRoofM) => {
      const h = { ...house(), record: record({ type: 'GB', roof }) };
      const main = h.sides[0];
      const [a, b] = inCity(main, [
        [7.6, 0],
        [7.6, -15]
      ]);
      const corner = { ...sideOf(15), role: 'corner' as const, ordinal: 1, a, b };
      // the house behind its front rooms, a little lower or not
      const ring = (plan: Pt[]) =>
        onGrid(main, plan).map(([x, y]): Pt => [Math.round(x), Math.round(y)]);
      const mesh = pieceSolid([
        { rings: [ring(rect(0, -3, 7.6, 0))], baseM: 0, heightM: 9 },
        { rings: [ring(rect(0, -15, 7.6, -3))], baseM: 0, heightM: cornerRoofM }
      ]);
      const pieces = [{ ...h.pieces[0], mesh }];
      const got = built({ ...h, pieces, sides: [main, corner] });
      expect(got.retries).toEqual([]);
      const piece = only(got);
      expect(solidEdgeUse(wholeOf(piece)).open).toBe(0);
      const { faces, faceOf } = piece.front;
      const at = placesOf(h, piece);
      const on = (kind: number) => at.filter((_, v) => faces[faceOf[v]].kind === kind);
      expect(on(FRONT_KIND.side).length).toBeGreaterThan(0);
      expect(on(FRONT_KIND.door).length).toBeGreaterThan(0);
      expect(on(FRONT_KIND.gable).length > 0).toBe(roof === 'gable');
      if (roof !== 'cornice') return;
      // the cornices of the two sides end at one height
      const trims = on(FRONT_KIND.trim);
      const topOf = (of: typeof trims) => Math.max(...of.map(([, , z]) => z));
      const beside = trims.filter(([, v]) => v < -3);
      expect(beside.length).toBeGreaterThan(0);
      expect(topOf(beside)).toBe(topOf(trims));
    }
  );

  describe('where the main front stands forward of a corner side', () => {
    /**
     * A block forward of the body by 2 m, the body `besideM` wider on the right, where a street is.
     */
    const forward = (besideM: number, startsAt: number): House => {
      const h = house([5]);
      const [main] = h.sides;
      const end = 5 + besideM;
      const plan: Pt[] = [
        [0, -15],
        [end, -15],
        [end, -2],
        [5, -2],
        [5, 0],
        [0, 0]
      ];
      h.lots = new Map([['A', [onGrid(main, rect(-3, -20, 10, 3))]]]);
      const [a, b] = inCity(main, [
        [end, startsAt],
        [end, -15]
      ]);
      const corner = {
        ...sideOf(15 + startsAt),
        role: 'corner' as const,
        ordinal: 1,
        a,
        b,
        strayM: besideM
      };
      return { ...h, sides: [main, corner], pieces: [pieceOn(main, 'A', plan, 9)] };
    };
    /** How far toward the main street the house stands beside the main front. */
    const besideMain = (h: House): number => {
      const got = built(h);
      expect(got.retries).toEqual([]);
      const piece = only(got);
      const mesh = wholeOf(piece);
      expect(solidEdgeUse(mesh).open).toBe(0);
      expect(piece.front.faces.some((f) => f.kind === FRONT_KIND.side)).toBe(true);
      const frame = sideFrame(h.sides[0]);
      const places = Array.from(mesh.x, (x, v) => frame.fromGrid(x, mesh.y[v]));
      return Math.max(...places.filter(([u]) => u > 5.35).map(([, v]) => v));
    };

    it.each([
      ['reaches the main front line', 0],
      ['ends short of it, where it would run on', -0.8]
    ])('ends the corner wall with the house where its line %s', (_, startsAt) => {
      expect(besideMain(forward(1.5, startsAt))).toBeLessThan(-1.85);
    });

    it('goes on to the end over a wall that is set back less than the front reaches', () => {
      // the corner wall itself stands 0.5 m behind its line
      expect(besideMain(forward(0.45 + 0.25, 0))).toBeGreaterThan(-0.2);
    });

    it('leaves out a corner side with no wall near its line', () => {
      const h = forward(1.5, 0);
      const plan = rect(0, -15, 5, 0);
      const got = built({ ...h, pieces: [pieceOn(h.sides[0], 'A', plan, 9)] });
      expect(got.retries).toEqual(['corner_left_out']);
    });
  });

  it('leaves no corner outside the shape it tidies', () => {
    // a house 1.5 m wider than its front line, with a low stoop before a slightly slanted wall:
    // tidied, the wall's sliver beside the front got a corner thousands of kilometres up
    for (const [lengthM, type, roof, end] of [
      [
        5.88,
        'GB',
        'plain',
        [
          [7.36, -16.8],
          [7.38, -1.42],
          [7.47, -1.42],
          [7.52, -0.68],
          [7.47, 1.95]
        ]
      ],
      [
        5.53,
        'GB',
        'plain',
        [
          [7.41, -16.8],
          [7.47, -1.14],
          [7.54, -1.14],
          [7.54, -0.51],
          [7.49, 1.95]
        ]
      ],
      [
        5.79,
        'GB',
        'plain',
        [
          [7.23, -16.8],
          [7.2, -1.62],
          [7.24, -1.62],
          [7.36, -0.49],
          [7.48, 1.95]
        ]
      ]
    ] as [number, FrontRecord['type'], FrontRecord['roof'], Pt[]][]) {
      const side = sideOf(lengthM, {
        toLotLineM: 2.86,
        strayM: 0.72,
        pavementM: Array.from({ length: 7 }, (_, k) => GROUND_M - 0.41 + 0.033 * k)
      });
      const wall = end.slice(0, 4);
      const ring = (plan: Pt[]) =>
        onGrid(side, plan).map(([x, y]): Pt => [Math.round(x), Math.round(y)]);
      const high: Pt[] = [[0, -16.8], ...wall, [3.95, -0.38], [3.97, -0.73], [0.05, -0.12]];
      const low: Pt[] = [
        [3.95, -0.38],
        wall[3],
        end[4],
        [5.95, 1.95],
        [5.94, -0.03],
        [3.94, -0.03]
      ];
      const mesh = pieceSolid([
        { rings: [ring(high)], baseM: 0, heightM: 6 },
        { rings: [ring(low)], baseM: 0, heightM: 1.8 }
      ]);
      const over = { floors: 2, bay: 'none', bays: 0, doorSide: 'right', ...UPPER } as const;
      const got = built({
        ...house(),
        record: record({ type, roof, ...over }),
        sides: [side],
        pieces: [{ ...pieceOn(side, 'A', high, 6), mesh }],
        lots: new Map([
          [
            'A',
            [
              onGrid(side, [
                [-0.1, -33],
                [7.5, -33],
                [7.54, 2.86],
                [-0.1, 2.86]
              ])
            ]
          ]
        ])
      });
      const whole = wholeOf(only(got));
      expect(solidEdgeUse(whole).open).toBe(0);
      const { fromGrid } = sideFrame(side);
      const places = Array.from(whole.x, (x, v) => fromGrid(x, whole.y[v]));
      const [us, vs] = [0, 1].map((k) => places.map((at) => at[k]));
      expect(Math.min(...us)).toBeGreaterThan(-0.3);
      expect(Math.max(...us)).toBeLessThan(7.8);
      expect(Math.min(...vs)).toBeGreaterThan(-17);
      expect(Math.max(...vs)).toBeLessThan(3);
      expect(Math.max(...whole.zDm)).toBeLessThanOrEqual(61);
      expect(got.untidied).toBe(1);
    }
    expect(built(house()).untidied).toBe(0);
  });

  it("takes a sliver of a wall that rounding lays flat out of the wall's own face", () => {
    const h = house();
    const front = kitFront(h);
    const look = lookOf({ kind: FRONT_KIND.garage, zeroCm: 0, topCm: 501 });
    // a step 3 cm high, which the grid has no height for, with a post through its front
    const step = prism(
      [{ at: [1, -2] }, { at: [1, 0.4], look }, { at: [6, 0.4] }, { at: [6, -2] }],
      5.01,
      5.04
    );
    const post = prism(
      [{ at: [3, 0] }, { at: [3, 0.8] }, { at: [3.5, 0.8] }, { at: [3.5, 0] }],
      4,
      5.025
    );
    const made = join(h, { ...front, add: [...front.add, step, post] });
    if ('fallback' in made) throw new Error(made.why);
    const { normals, faceOf, faces } = only(made).front;
    const flat = Array.from(faceOf)
      .map((face, v) => ({ kind: faces[face].kind, up: normals[3 * v + 2] }))
      .filter(({ up }) => up === 127);
    expect(flat.length).toBeGreaterThan(0);
    expect(flat.filter(({ kind }) => kind === FRONT_KIND.garage)).toEqual([]);
    expect(solidEdgeUse(wholeOf(only(made))).open).toBe(0);
  });

  it('draws nothing between the foot and the pavement', () => {
    for (const lowM of [0, -7]) {
      // a pavement that far under the house's base keeps the parts that stand on it
      const h = house([7.6], {
        side: { pavementM: Array.from({ length: 9 }, () => GROUND_M + lowM) }
      });
      h.record = record({ doorLevel: 'upper', stair: 'straight', floors: lowM ? 4 : 3 });
      const { front } = only(built(h));
      const deep = Array.from(front.zDm).filter((z) => z !== FRONT_FOOT_DM && z < -50);
      if (lowM === 0) expect(deep).toEqual([]);
      else expect(Math.min(...deep)).toBeGreaterThanOrEqual(-75);
    }
    // what lies deep is a cut through a wall that widens a little on its way down
    const h = house();
    const deepWall = prism(
      [{ at: [1, -1] }, { at: [1, -0.5] }, { at: [3, -0.5] }, { at: [3, -1] }],
      -20,
      -6
    );
    const front = kitFront(h);
    const made = join(h, { ...front, add: [...front.add, deepWall] });
    if ('fallback' in made) throw new Error(made.why);
    expect(solidEdgeUse(wholeOf(only(made))).open).toBe(0);
    for (const z of only(made).front.zDm) if (z !== FRONT_FOOT_DM) expect(z).toBeGreaterThan(-50);
  });

  it('falls back without throwing', () => {
    const fallbackOf = (h: House) => {
      const got = houseFront(build, h);
      return 'fallback' in got ? got.fallback : 'built';
    };
    expect(fallbackOf(house([2.8]))).toBe('narrow');
    expect(fallbackOf(house([3]))).toBe('built');
    const under = Array.from({ length: 9 }, () => GROUND_M + 7);
    expect(fallbackOf(house([7.6], { side: { pavementM: under } }))).toBe('low');
    expect(fallbackOf(house([7.6], { side: { strayM: 2.1 } }))).toBe('bent');
    // a neighbour before the front, which the kit was not told of
    const h = house([7.6], { side: { toLotLineM: 4 } });
    const stair = kitFront(h, { doorLevel: 'upper', stair: 'straight' });
    const before = inCity(h.sides[0], rect(-3, 0.5, 10, 2));
    expect(join({ ...h, neighbours: [before] }, stair)).toMatchObject({
      fallback: 'neighbour'
    });
    // one party wall drawn twice is no neighbour in the way
    const beside = inCity(h.sides[0], rect(-7, -15, 0.3, 0));
    expect(join({ ...h, neighbours: [beside] }, kitFront(h))).not.toHaveProperty('fallback');
  });

  it('falls back at 251 triangles added, not at 250', () => {
    const h = house();
    const front = kitFront(h);
    const own = join(h, front);
    if ('fallback' in own) throw new Error(own.why);
    const added = addedTriangles(own, h.pieces).get('A')!;
    // blocks apart from the house, each closed, bring the count to what is asked
    const block = (k: number, corners: number) =>
      prism(
        Array.from({ length: corners }, (_, i) => {
          const turn = (-2 * Math.PI * i) / corners;
          return { at: [1 + 2 * k + 0.7 * Math.cos(turn), 4 + 0.7 * Math.sin(turn)] as const };
        }),
        2,
        3
      );
    // a prism of n corners has 4n - 4 triangles
    const blocks = (total: number): ReturnType<typeof prism>[] => {
      const out: ReturnType<typeof prism>[] = [];
      for (let left = total; left > 0;) {
        const corners = left >= 16 ? 3 : left / 4 + 1;
        out.push(block(out.length, corners));
        left -= 4 * corners - 4;
      }
      return out;
    };
    const room = 250 - added;
    const more = room - (room % 4);
    const full = join(h, { ...front, add: [...front.add, ...blocks(more)] });
    expect('fallback' in full).toBe(false);
    const over = join(h, { ...front, add: [...front.add, ...blocks(more + 8)] });
    expect(over).toMatchObject({ fallback: 'triangles' });
  });

  it('names a thrown error', () => {
    const h = house();
    const front = kitFront(h);
    const bad = lookOf({ kind: 99 });
    const block = prism(
      rect(1, 3, 2, 4)
        .map((at) => ({ at }))
        .reverse(),
      1,
      2,
      { top: bad }
    );
    expect(join(h, { ...front, add: [...front.add, block] })).toEqual({
      fallback: 'failed',
      why: expect.stringContaining('kind')
    });
  });

  it('refuses a house whose shape today is open', () => {
    const h = house();
    const { mesh } = h.pieces[0];
    const open = { ...mesh, indices: mesh.indices.slice(3) };
    expect(join({ ...h, pieces: [{ ...h.pieces[0], mesh: open }] }, kitFront(h))).toMatchObject({
      fallback: 'open'
    });
  });
});

describe('houseFront', () => {
  it('brings the door down where its stair would enter a neighbour', () => {
    const h = house([7.6], { side: { toLotLineM: 4 } });
    h.record = record({ doorLevel: 'upper', stair: 'straight' });
    expect(houseFront(build, h)).toMatchObject({ retries: [] });
    // before the door, further out than the kit looks
    const wall = inCity(h.sides[0], rect(-1, 1.2, 4, 3));
    const got = houseFront(build, { ...h, neighbours: [wall] });
    expect(got).toMatchObject({ retries: ['door_lowered'], door: { zeroM: GROUND_M } });
    const { front } = only(got as BuiltFront);
    expect(front.faces.some((f) => f.kind === FRONT_KIND.steps)).toBe(false);
    expect(front.faces.some((f) => f.kind === FRONT_KIND.door)).toBe(true);
  });

  it('tries a front with less on it when it has too many triangles', () => {
    const h = house();
    const seen: number[] = [];
    const count: FrontBuilder = (i) => {
      seen.push(i.fronts[0].front.add.length);
      return seen.length === 1 ? { fallback: 'triangles', why: '160' } : build(i);
    };
    expect(houseFront(count, h)).toMatchObject({ retries: ['simpler'] });
    expect(seen[1]).toBeLessThan(seen[0]);
    const never: FrontBuilder = () => ({ fallback: 'triangles', why: '160' });
    expect(houseFront(never, h)).toEqual({ fallback: 'triangles', why: '160' });
  });

  it("gives up a corner side's low windows before anything of the main front", () => {
    const h = house();
    const main = h.sides[0];
    const frame = sideFrame(main);
    const turned: StreetSide = {
      ...main,
      ordinal: 1,
      role: 'corner',
      a: frame.toCity(7.6, 0),
      b: frame.toCity(7.6, -15),
      lengthM: 15,
      pavementM: Array.from({ length: 16 }, () => GROUND_M)
    };
    h.sides = [main, turned];
    const seen: boolean[] = [];
    const wary: FrontBuilder = (i) => {
      seen.push(i.fronts[1].front.hasCornerWindows);
      return i.fronts[1].front.hasCornerWindows
        ? { fallback: 'triangles', why: 'the front adds 251 triangles' }
        : build(i);
    };
    const got = houseFront(wary, h);
    if ('fallback' in got) throw new Error(got.why);
    expect(seen).toEqual([true, false]);
    expect(got.retries).toEqual(['corner_windows']);
  });

  it('keeps the rows of its record where one more would add too many triangles', () => {
    // two floors of 4.1 m over the garage
    const h = house([7.6], { heightM: 11.3 });
    const seen: (number | null)[] = [];
    const wary: FrontBuilder = (i) => {
      const { floors, isParted } = i.fronts[0].front;
      seen.push(floors);
      return isParted ? { fallback: 'triangles', why: 'the front adds 251 triangles' } : build(i);
    };
    expect(houseFront(build, h)).toMatchObject({ retries: [] });
    expect(houseFront(wary, h)).toMatchObject({ retries: ['tall_floors'] });
    expect(seen).toEqual([3, 2]);
  });

  it('gives a corner side under the same roof edge the rows of the main one', () => {
    /** The rows of the main front and of a corner side whose pavement is `upM` higher. */
    const rows = (heightM: number, upM: number): (number | null)[] => {
      const h = house([7.6], { heightM });
      const main = h.sides[0];
      const frame = sideFrame(main);
      const corner: StreetSide = {
        ...main,
        ordinal: 1,
        role: 'corner',
        a: frame.toCity(7.6, 0),
        b: frame.toCity(7.6, -15),
        lengthM: 15,
        pavementM: Array.from({ length: 16 }, () => GROUND_M + upM)
      };
      const seen: (number | null)[][] = [];
      const seeing: FrontBuilder = (i) => {
        seen.push(i.fronts.map((f) => f.front.floors));
        return build(i);
      };
      expect(houseFront(seeing, { ...h, sides: [main, corner] })).toMatchObject({ retries: [] });
      // after it comes only the same house with its record's rows
      return seen[0];
    };
    // two floors of 4.1 m over the garage, drawn as three
    expect(rows(11.3, 0)).toEqual([3, 3]);
    expect(rows(11.3, 0.3)).toEqual([3, 3]);
    expect(rows(11.3, 2)).toEqual([3, 2]);
    // downhill the corner's own floors would be tall, and the main one's are not
    expect(rows(10.9, 0)).toEqual([2, 2]);
    expect(rows(10.9, -0.5)).toEqual([2, 2]);
    expect(rows(10.9, -1)).toEqual([2, 2]);
    expect(rows(11.3, -1.5)).toEqual([3, 3]);
  });

  describe('keeps the rows of its record where one more would cost it', () => {
    const own = (h: House, builder = build): HouseFront => {
      const got = houseFront(builder, h);
      if ('fallback' in got) throw new Error(got.why);
      return got;
    };
    const has = (h: HouseFront, kind: number): boolean =>
      only(h).front.faces.some((f) => f.kind === kind);

    it.each([8.4, 8.6, 8.8])('its stair, at a roof edge of %s m', (heightM) => {
      const type = { type: 'MR', roof: 'gable', bay: 'angled', bays: 1, floors: 2 } as const;
      const h = { ...house([7.6], { heightM }), record: record({ ...type, ...UPPER }) };
      const got = own(h);
      expect(got.retries).toEqual(['tall_floors_parts']);
      expect(has(got, FRONT_KIND.steps)).toBe(true);
    });

    it('its bay, for a stair that fits only then', () => {
      const h = house([7.6], { heightM: 8.4 });
      h.sides = [{ ...h.sides[0], toLotLineM: 0 }];
      const type = { type: 'SS', roof: 'gable', bay: 'round', bays: 1, floors: 1 } as const;
      const got = own({ ...h, record: record({ ...type, ...UPPER }) });
      expect(got.retries).toEqual(['tall_floors_parts']);
      expect(has(got, FRONT_KIND.bay)).toBe(true);
    });

    it('its door, which the joined house may be short of', () => {
      const doorless: FrontBuilder = (i) => {
        const got = build(i);
        if ('fallback' in got || !i.fronts[0].front.isParted) return got;
        for (const { front } of got.pieces.values())
          for (const f of front.faces) if (f.kind === FRONT_KIND.door) f.kind = FRONT_KIND.recess;
        return got;
      };
      const h = house([7.6], { heightM: 11.3 });
      expect(own(h).retries).toEqual([]);
      const got = own(h, doorless);
      expect(got.retries).toEqual(['tall_floors_parts']);
      expect(has(got, FRONT_KIND.door)).toBe(true);
    });
  });

  it('takes the roof part off a front with nothing else to give up', () => {
    const h = { ...house(), record: record({ type: 'SS', bay: 'none', bays: 0, roof: 'gable' }) };
    const roofs: boolean[] = [];
    const got = houseFront((i) => {
      const [{ front }] = i.fronts;
      roofs.push(front.add.some((s) => s.faces.some((f) => f.kind === FRONT_KIND.gable)));
      return roofs.length === 1 ? { fallback: 'triangles', why: 'too many' } : build(i);
    }, h);
    expect(roofs).toEqual([true, false]);
    expect(got).toMatchObject({ retries: ['simpler'] });
  });

  it('leaves out a corner side rather than the main front', () => {
    const h = house();
    const [a, b] = inCity(h.sides[0], [
      [7.6, 0],
      [7.6, -15]
    ]);
    const corner = { ...sideOf(15), role: 'corner' as const, a, b };
    const once: FrontBuilder = (i) =>
      i.fronts.length > 1 ? { fallback: 'cut', why: 'corner' } : build(i);
    expect(houseFront(once, { ...h, sides: [h.sides[0], corner] })).toMatchObject({
      retries: ['corner_left_out']
    });
  });

  it('leaves out the corner that is at fault at once, and starts the main front again', () => {
    const h = house([7.6], { side: { toLotLineM: 4 } });
    h.record = record({ doorLevel: 'upper', stair: 'straight', garage: 'double' });
    const [main] = h.sides;
    // the end of the corner's line stands before a wall 0.95 m back, with the building behind there
    const plan: Pt[] = [
      [0, -15],
      [6.65, -15],
      [6.65, -12],
      [7.6, -12],
      [7.6, 0],
      [0, 0]
    ];
    h.pieces = [pieceOn(main, 'A', plan, 9)];
    const [a, b] = inCity(main, [
      [7.6, 0],
      [7.6, -15]
    ]);
    const corner = { ...sideOf(15), role: 'corner' as const, ordinal: 1, a, b };
    const behind = inCity(main, rect(6.67, -24, 9, -12.05));
    const got = houseFront(build, { ...h, sides: [main, corner], neighbours: [behind] });
    expect(got).toMatchObject({ retries: ['corner_left_out'] });
    const alone = built({ ...h, neighbours: [behind] });
    expect(only(got as BuiltFront)).toEqual(only(alone));
    expect(only(alone).front.faces.some((f) => f.kind === FRONT_KIND.steps)).toBe(true);
  });

  it('gives the main front its record back once a corner is left out', () => {
    const h = house();
    const [a, b] = inCity(h.sides[0], [
      [7.6, 0],
      [7.6, -15]
    ]);
    const corner = { ...sideOf(15), role: 'corner' as const, a, b };
    const both: FrontBuilder = (i) =>
      i.fronts.length > 1 ? { fallback: 'triangles', why: '300' } : build(i);
    const got = houseFront(both, { ...h, sides: [h.sides[0], corner] });
    expect(got).toMatchObject({ retries: ['corner_left_out'] });
    expect(only(got as BuiltFront)).toEqual(only(built(h)));
  });

  it('notes a corner side that has no room for a wall', () => {
    const h = house();
    const [a, b] = inCity(h.sides[0], [
      [7.6, 0],
      [7.6, -2]
    ]);
    const corner = { ...sideOf(2), role: 'corner' as const, a, b };
    expect(houseFront(build, { ...h, sides: [h.sides[0], corner] })).toMatchObject({
      retries: ['corner_left_out']
    });
  });

  it('says where the door and the garage meet the pavement', () => {
    const climbing = Array.from({ length: 9 }, (_, k) => GROUND_M + k / 5);
    const got = houseFront(build, house([7.6], { side: { pavementM: climbing } }));
    if ('fallback' in got) throw new Error(got.why);
    const { door, garage } = got;
    expect(door!.lngLat[0]).toBeCloseTo(-122.42, 1);
    expect(garage!.zeroM).toBeGreaterThan(door!.zeroM);
    for (const { zeroM } of [door!, garage!]) {
      expect(zeroM).toBeGreaterThan(GROUND_M);
      expect(zeroM).toBeLessThan(GROUND_M + 1.6);
    }
  });
});

describe('a front that runs on past its house', () => {
  /** The house's left side from 15 m back to so far before the front line. */
  const sideTo = (h: House, outM: number): StreetSide => {
    const [a, b] = inCity(h.sides[0], [
      [0, -15],
      [0, outM]
    ]);
    const lengthM = 15 + outM;
    const pavementM = Array.from({ length: Math.ceil(lengthM) + 1 }, () => GROUND_M);
    return { ...h.sides[0], a, b, lengthM, pavementM, ordinal: 1, role: 'corner' };
  };
  const withCorner = (h: House, outM: number) => {
    const corner = sideTo(h, outM);
    const front = frontOf(
      h.record,
      siteOf(corner, { groundM: GROUND_M, roofM: 9, depthM: 7, neighbours: [] })
    );
    const fronts = [
      { front: kitFront(h), side: h.sides[0] },
      { front, side: corner }
    ];
    // no block is put behind it on ground that is another's
    const lots = new Map([['A', [onGrid(h.sides[0], rect(-1, -20, 7.6, 0.2))]]]);
    const otherLots = [[inCity(h.sides[0], rect(-3, 0.2, 9, 6))]];
    return { got: build({ ...h, lots, otherLots, fronts }), corner };
  };

  it('is told with its side where it stands over 2.5 m from the house', () => {
    const { got, corner } = withCorner(house(), 3.6);
    expect(got).toMatchObject({ fallback: 'bare', side: corner });
    expect(withCorner(house(), 1.5).got).not.toHaveProperty('fallback');
  });
});

describe('the pavement before the door and the garage of a front that was moved', () => {
  /** A hillside: 0.15 up a metre to the north, 0.1 to the east. */
  const groundAt = ([lng, lat]: Pt) =>
    GROUND_M + 0.15 * (lat - 37.7597) * 111_000 + 0.1 * (lng + 122.4193) * 88_000;
  /** The levels as `streetSides` reads them: on the ground, at the side's one distance. */
  const measured = (side: StreetSide): StreetSide => {
    const { toCity } = sideFrame(side);
    return {
      ...side,
      pavementM: side.pavementM.map((_, k) =>
        groundAt(lngLatOf(toCity(Math.min(k, side.lengthM), side.toLotLineM + 1)))
      )
    };
  };
  const onHill = (h: House): House => {
    const sides = h.sides.map(measured);
    const groundM = sides[0].pavementM[4];
    return { ...h, sides, pieces: h.pieces.map((p) => ({ ...p, groundM, groundMinM: groundM })) };
  };
  const drawnBack: Pt[] = [
    [0, -15],
    [7.6, -15],
    [7.6, -1.4],
    [6.8, -1.4],
    [6.8, 0],
    [0, 0]
  ];
  const wider = rect(-0.7, -15, 7.6 + 0.7, 0);
  const whole = house();
  const [side] = whole.sides;

  it.each<[string, House, number]>([
    ['as it is, its last step 0.6 m', whole, 7.6],
    ['a last step of 5 cm', house([7.05]), 7.05],
    [
      'shortened',
      {
        ...whole,
        pieces: [pieceOn(side, 'A', drawnBack, 9)],
        neighbours: [inCity(side, rect(6.85, -12, 14, 0))]
      },
      6.85
    ],
    ['run on past both ends', { ...whole, pieces: [pieceOn(side, 'A', wider, 9)] }, 9]
  ])('%s', (_, h, widthM) => {
    const seen: StreetSide[] = [];
    const watched: FrontBuilder = (i) => {
      seen.push(i.fronts[0].side);
      return build(i);
    };
    const got = houseFront(watched, onHill(h));
    if ('fallback' in got) throw new Error(got.why);
    const drawn = seen.at(-1)!;
    expect(drawn.lengthM).toBeCloseTo(widthM, 0);
    expect(drawn.pavementM).toHaveLength(Math.ceil(drawn.lengthM) + 1);
    const { toCity } = sideFrame(drawn);
    drawn.pavementM.forEach((levelM, k) => {
      const at = toCity(Math.min(k, drawn.lengthM), drawn.toLotLineM + 1);
      expect(levelM, `step ${k}`).toBeCloseTo(groundAt(lngLatOf(at)), 3);
    });
    for (const { lngLat, zeroM } of [got.door!, got.garage!])
      expect(zeroM).toBeCloseTo(groundAt(lngLat), 3);
  });
});

describe('frontRows', () => {
  const cityOf = (h: House, records: FrontRecord[]) => ({
    records: new Map(records.map((r) => [r.bid, r])),
    sides: new Map([['b', h.sides]]),
    neighbours: new Outlines(),
    lots: new Outlines(),
    build
  });
  const lotsOf = (h: House) => new Map([...h.lots].map(([lot, rings]) => [lot, [rings]]));

  it('leaves a tower and a building with no record alone', () => {
    const h = house();
    const counts = emptyFrontCounts();
    const tower = { ...h.pieces[0], bid: 'tower', method: 'modelled' as const };
    const under = { ...h.pieces[0], bid: 'under', replaced: true };
    const shop = { ...h.pieces[0], bid: 'shop' };
    const was = structuredClone(h.pieces);
    // the tower and the building it stands in for still have records, from before its file was made
    const records = [h.record, record({ bid: 'tower' }), record({ bid: 'under' })];
    const city = cityOf(h, records);
    for (const bid of ['tower', 'under']) city.sides.set(bid, h.sides);
    const rows = frontRows(city, [tower, under, ...h.pieces, shop], lotsOf(h), counts);
    expect(rows.map((r) => r.bid)).toEqual(['b']);
    expect(rows[0].level_m).toBe(GROUND_M);
    expect(h.pieces).toEqual(was);
    expect(counts).toMatchObject({
      'solids.fronts': 1,
      'solids.fronts.read': 1,
      'solids.fronts.guessed': 0,
      'solids.fronts.type.FCB': 1
    });
    for (const f of ['low', 'failed']) expect(counts[`solids.fronts.fallback.${f}`]).toBe(0);
    expect(counts['solids.fronts.max_added']).toBe(rows[0].added_triangles);
    expect(counts['solids.fronts.added_mean_x10']).toBe(10 * counts['solids.fronts.max_added']);
  });

  it('says what level a house with no ground stands on: the pavement at the middle', () => {
    const h = house([7.6], { side: { pavementM: [31, 31, 31, 32, 33, 33, 33, 33, 33] } });
    const pieces = [{ ...h.pieces[0], groundM: null, groundMinM: null }];
    const [row] = frontRows(cityOf(h, [h.record]), pieces, lotsOf(h), emptyFrontCounts());
    expect(row).toMatchObject({ fallback: null, level_m: 33 });
  });

  it('names an error thrown anywhere in a house, and goes on with the next', () => {
    const h = house();
    const bad = { ...h.sides[0], a: [NaN, 0] as Pt };
    const counts = emptyFrontCounts();
    const city = cityOf(h, [h.record, record({ bid: 'bad' }), record({ bid: 'blob' })]);
    city.sides.set('bad', [bad]).set('blob', h.sides);
    // a front no blob can hold
    const build2: FrontBuilder = (i) => {
      const got = build(i);
      if (i.pieces[0].bid === 'blob' && !('fallback' in got))
        only(got).front.faces[0].kind = 99 as never;
      return got;
    };
    const [badPiece, blobPiece] = ['bad', 'blob'].map((bid) => ({ ...h.pieces[0], bid }));
    const rows = frontRows(
      { ...city, build: build2 },
      [badPiece, blobPiece, ...h.pieces],
      lotsOf(h),
      counts
    );
    expect(rows.map((r) => [r.bid, r.fallback])).toEqual([
      ['b', null],
      ['bad', 'failed'],
      ['blob', 'failed']
    ]);
    expect(rows[1].why).toMatch(/finite/);
    expect(counts).toMatchObject({ 'solids.fronts': 1, 'solids.fronts.fallback.failed': 2 });
  });

  it('stops on a library in doubt, naming the building', () => {
    const h = house();
    const overflow = (() => {
      const down = (): number => 1 + down();
      try {
        return down();
      } catch (error) {
        return error;
      }
    })();
    for (const trap of [new WebAssembly.RuntimeError('unreachable'), overflow]) {
      const stop: FrontBuilder = () => {
        throw trap;
      };
      const run = () =>
        frontRows(
          { ...cityOf(h, [h.record]), build: stop },
          h.pieces,
          lotsOf(h),
          emptyFrontCounts()
        );
      expect(run).toThrow(
        expect.objectContaining({
          message: `building b: ${(trap as Error).message}`,
          cause: trap
        })
      );
      expect(isTrap(trap)).toBe(true);
    }
    expect(isTrap(new RangeError('front kit: a width of -1 m'))).toBe(false);
  });

  it("finds the buildings near a side, less the house's own outline", () => {
    const h = house();
    const all = new Outlines();
    const at = (u: number) => inCity(h.sides[0], rect(u, -15, u + 7, 0));
    all.add('b', [at(0.3)]);
    all.add('next', [at(7.6)]);
    all.add('far', [at(60)]);
    expect(all.near(['b'], h.sides)).toEqual([[at(7.6)]]);
  });
});

describe('the front blobs', () => {
  it('give the mesh back', () => {
    const { front } = only(built(house()));
    const { vertices, indices, faces } = frontToBlobs(front);
    expect(frontFromBlobs(vertices, indices, faces)).toEqual(front);
    expect(solidTriangles(front as never)).toBeGreaterThan(20);
  });

  it('refuse bytes that are not whole, and numbers past the end', () => {
    const { vertices, indices, faces } = frontToBlobs(only(built(house())).front);
    expect(() => frontFromBlobs(vertices.subarray(1), indices, faces)).toThrow(/vertex bytes/);
    expect(() => frontFromBlobs(vertices, indices.subarray(1), faces)).toThrow(/index bytes/);
    expect(() => frontFromBlobs(vertices.subarray(0, 40), indices, faces)).toThrow(/past 2/);
    expect(() => frontFromBlobs(vertices, indices, faces.subarray(0, 16))).toThrow(/past 1 faces/);
  });
});
