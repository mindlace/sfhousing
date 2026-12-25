import { describe, expect, it } from 'vitest';
import { FRONT_FLAG, FRONT_KIND, writeWall } from '../../src/lib/data/front-faces';
import { FRONT_KIT } from '../front-kit-config';
import { siteOf } from '../lib/front-kit/frame';
import {
  awning,
  balcony,
  bay,
  faceLine,
  garageRecess,
  mainWall,
  porch,
  projection,
  recess,
  shopBase,
  stairWedge,
  tunnel,
  verandah,
  wallLook,
  windowRow,
  type BaySpec,
  type KitSolid,
  type Opening
} from '../lib/front-kit/parts';
import {
  cornice,
  dormer,
  gable,
  hip,
  leanTo,
  shapedParapet,
  sideGable,
  tileStrip
} from '../lib/front-kit/roofs';
import { lookOf, prism } from '../lib/front-kit/solid';
import type { StreetSide } from '../lib/fronts/sides';
import { extent, leastGap, openEdges, trianglesOf, volumeOf } from './front-solids';

const WALL_V = -0.75;
const FOOT = -FRONT_KIT.footM;
const floors = { zeroM: 3, floorM: 3, topM: 9 };
const { wall } = FRONT_KIND;

const door: Opening = {
  part: 'recess',
  from: 0.35,
  to: 1.65,
  lowM: FOOT,
  highM: 2.4,
  depthM: 0.35,
  zeroM: 0
};
const garage: Opening = { ...door, part: 'garage', from: 3, to: 5.4, highM: 2.2, depthM: 0.3 };
const passage: Opening = { ...door, part: 'tunnel', depthM: 1.5, arch: true };
/** A doorway up a stair that begins inside: it goes through the wall, over two panels. */
const upStair: Opening = { ...passage, lowM: 1.2, highM: 5.3, depthM: 1.9, zeroM: 3 };

const wallWith = (openings: Opening[]): KitSolid =>
  mainWall({
    widthM: 7.6,
    wallV: WALL_V,
    topM: 9,
    tone: 5,
    openings,
    panels: [
      { from: 0, to: 7.6, lowM: FOOT, highM: 3, look: wallLook(wall, floors, 5) },
      { from: 0, to: 2, lowM: 3, highM: 9, look: wallLook(wall, floors, 5) },
      {
        from: 2,
        to: 7.6,
        lowM: 3,
        highM: 9,
        look: wallLook(wall, floors, 5, { row: windowRow(5.6, 1.1) })
      }
    ]
  });

const bayOf = (form: BaySpec['form'], more: Partial<BaySpec> = {}): KitSolid =>
  bay({
    form,
    from: 3,
    to: 6,
    wallV: WALL_V,
    outM: 0.75,
    lowM: 2.85,
    floors,
    windowM: 1.6,
    tone: 5,
    ...more
  });

const added: [string, KitSolid][] = [
  ['mainWall', wallWith([])],
  ['mainWall with a door and a garage', wallWith([door, garage])],
  ['mainWall with a tunnel', wallWith([passage, garage])],
  ['mainWall with a raised tunnel', wallWith([upStair, garage])],
  ['angled bay', bayOf('angled')],
  ['square bay', bayOf('square')],
  ['round bay', bayOf('round')],
  ['full bay', bayOf('full', { from: 0, to: 7.6 })],
  [
    'projection',
    projection({
      from: 3,
      to: 7.6,
      wallV: -0.5,
      outM: 0.5,
      lowM: 2.85,
      tone: 5,
      bands: [
        {
          highM: 6,
          look: wallLook(wall, { ...floors, topM: 6 }, 5, {
            row: windowRow(4.6, 2.2),
            flags: FRONT_FLAG.rail
          })
        },
        {
          highM: 9,
          look: wallLook(wall, { ...floors, zeroM: 6 }, 5, { row: windowRow(4.6, 2.2) })
        }
      ]
    })
  ],
  [
    'stairWedge',
    stairWedge({
      from: 0.2,
      to: 1.8,
      footV: 1.5,
      topV: WALL_V,
      backV: -1.2,
      footM: 0,
      topM: 1.8,
      tone: 5
    })
  ],
  ['cornice', cornice({ widthM: 7.6, wallV: WALL_V, roofM: 9, tone: 5 })],
  ...(['angled', 'square', 'round'] as const).map((form): [string, KitSolid] => [
    `cornice round two bays, ${form}`,
    cornice({
      widthM: 7.6,
      wallV: WALL_V,
      roofM: 9,
      tone: 5,
      steps: [
        { form, from: 0.35, to: 3.35, outM: 0.75 },
        { form, from: 4.25, to: 7.25, outM: 0.75 }
      ]
    })
  ]),
  [
    'cornice round a wall forward at one end',
    cornice({
      widthM: 7.6,
      wallV: WALL_V,
      roofM: 9,
      tone: 5,
      steps: [{ form: 'square', from: 3, to: 7.6, outM: 0.5 }]
    })
  ],
  ['balcony', balcony({ from: 3, to: 6, wallV: 0, floorM: 3, tone: 5 })]
];
const place = { from: 0, to: 7.6, frontV: 0.15, topM: 9, tone: 5 };
const roofParts: [string, KitSolid][] = [
  ['gable', gable({ ...place, backV: -6, riseM: 3.2, windowM: 1.1 })],
  ['gable over a front metre', gable({ ...place, backV: -1.1, riseM: 1, windowM: 1.1 })],
  ['hip', hip({ ...place, backV: -4.5, riseM: 1.4 })],
  ['hip of a deep house', hip({ ...place, to: 4, backV: -4.5, riseM: 1.4 })],
  ['sideGable', sideGable({ ...place, ridgeV: -4, backV: -6.5, riseM: 2.5 })],
  ['tileStrip', tileStrip(place)],
  ['leanTo', leanTo({ ...place, backV: -1.1, riseM: 0.6 })],
  ['shapedParapet', shapedParapet({ ...place, frontV: WALL_V })],
  ['dormer', dormer({ ...place, from: 2.6, to: 5, frontV: -1.1, backV: -3.8 })]
];
added.push(
  ...roofParts,
  ['porch', porch({ from: 0.2, to: 1.9, wallV: WALL_V, lowM: 5.4, tone: 5 })],
  ['awning', awning({ from: 1, to: 6, wallV: WALL_V, topM: 3 })],
  ...verandah({
    from: 1.8,
    to: 7.6,
    wallV: -1,
    frontV: 0,
    floorM: 1,
    isOnGround: true,
    roofM: 4,
    tone: 5
  }).map((solid, k): [string, KitSolid] => [`verandah ${k}`, solid]),
  [
    'verandah over a garage',
    verandah({
      from: 1.8,
      to: 7.6,
      wallV: -1,
      frontV: 0,
      floorM: 2.6,
      isOnGround: false,
      roofM: null,
      tone: 5
    })[0]
  ],
  [
    'shopBase in a wall',
    mainWall({
      widthM: 12,
      wallV: WALL_V,
      topM: 3,
      panels: shopBase({ from: 0, to: 12, highM: 3, pavementOf: () => 0, tone: 5 }),
      openings: [],
      tone: 5
    })
  ]
);
const cutAway: [string, KitSolid][] = [
  ['recess', recess(door, WALL_V, 5)],
  ['raised recess', recess({ ...door, lowM: 2.7, highM: 5.3, zeroM: 3 }, WALL_V, 5)],
  ['tunnel', tunnel(passage, WALL_V, 5)],
  ['raised tunnel', tunnel(upStair, WALL_V, 5)],
  ['garageRecess', garageRecess(garage, WALL_V, 5)]
];
const parts = [...added, ...cutAway];

describe('the parts of a front', () => {
  it.each(parts)('%s is closed and wound outward', (_, solid) => {
    expect(openEdges(solid)).toBe(0);
    expect(volumeOf(solid)).toBeGreaterThan(0);
  });

  it.each(parts)('%s has no two parallel faces nearer than 0.25 m', (_, solid) => {
    expect(leastGap(solid)).toBeGreaterThan(0.25 - 1e-6);
  });

  it.each(parts)('%s has a face for each triangle that the tiles can hold', (_, solid) => {
    const bytes = new DataView(new ArrayBuffer(16));
    expect(solid.faceOf).toHaveLength(solid.indices.length / 3);
    expect(new Set(solid.faceOf).size).toBe(solid.faces.length);
    for (const face of solid.faces) expect(() => writeWall(bytes, 0, 0, face)).not.toThrow();
  });

  it.each(parts)('%s has each face as long as it says, from its left end', (name, solid) => {
    const isCut = cutAway.some(([cut]) => cut === name);
    solid.faces.forEach((face, f) => {
      const line = faceLine(solid, f, isCut);
      expect(face.lengthCm / 100).toBeCloseTo(line?.lengthM ?? 0, 1);
      if (!line) return;
      const along = trianglesOf(solid)
        .filter((t) => t.face === f)
        .flatMap((t) => t.corners)
        .map(([u, v]) => (u - line.from[0]) * line.right[0] + (v - line.from[1]) * line.right[1]);
      expect(Math.min(...along)).toBeCloseTo(0, 9);
      expect(Math.max(...along)).toBeCloseTo(line.lengthM, 9);
    });
  });

  it('stands each roof part on its edge, sunk in it, and runs it back as far as asked', () => {
    for (const [name, solid] of roofParts) {
      const [low, high] = extent(solid, 2);
      expect(low, name).toBeLessThan(9);
      expect(low, name).toBeGreaterThan(8.7);
      expect(high, name).toBeGreaterThan(9.3);
    }
    const [, first] = roofParts[0];
    expect(extent(first, 1)).toEqual([-6, 0.15]);
    // its slopes as they are drawn on its wall, to the ridge
    const [wall] = first.faces.filter((f) => f.kind === FRONT_KIND.gable);
    expect([wall.rakeLeftCm, wall.rakeRightCm]).toEqual([320, 320]);
    expect((wall.zeroCm + wall.topCm) / 100).toBeCloseTo(extent(first, 2)[1], 6);
  });

  it('parts a shop where it is long or the pavement climbs', () => {
    const shopsOn = (to: number, slope: number) =>
      shopBase({
        from: 0,
        to,
        highM: 2.9,
        pavementOf: (_: number, right: number) => slope * right,
        tone: 5
      });
    expect(shopsOn(7, 0)).toHaveLength(1);
    expect(shopsOn(16, 0)).toHaveLength(3);
    expect(shopsOn(7, 0.15)).toHaveLength(2);
    // too low over the pavement for a shop
    expect(shopsOn(7, 0.15).map((p) => p.look.kind)).toEqual([FRONT_KIND.shop, FRONT_KIND.wall]);
    for (const p of shopsOn(16, 0.05)) expect(p.look.zeroCm / 100).toBeCloseTo(0.05 * p.to, 1);
  });

  it('keeps a wall as big as its openings leave it', () => {
    const whole = volumeOf(wallWith([]));
    const pocket = (o: Opening): number => (o.to - o.from) * (o.highM - o.lowM) * o.depthM;
    expect(volumeOf(wallWith([door, garage]))).toBeCloseTo(whole - pocket(door) - pocket(garage));
    // a tunnel takes the wall's whole thickness
    expect(volumeOf(wallWith([upStair]))).toBeCloseTo(whole - 1.3 * 4.1 * FRONT_KIT.wall.thickM);
  });

  it('looks into an opening from the street', () => {
    const wallSolid = wallWith([door, garage]);
    for (const [solid, isCut] of [
      [wallSolid, false],
      [garageRecess(garage, WALL_V, 5), true]
    ] as const) {
      const face = solid.faces.findIndex((f) => f.kind === FRONT_KIND.garage);
      const line = faceLine(solid, face, isCut)!;
      expect(line.right).toEqual([1, 0]);
      expect(line.from[0]).toBeCloseTo(3);
      expect(line.from[1]).toBeCloseTo(-1.05);
      expect(solid.faces[face]).toMatchObject({ zeroCm: 0, topCm: 220, lengthCm: 240 });
    }
  });

  it('refuses an opening that passes the side of its panel', () => {
    for (const [from, to] of [
      [1.5, 2.8],
      [-0.1, 1.2]
    ])
      expect(() => wallWith([{ ...upStair, from, to }])).toThrow(/passes the side of its panel/);
  });

  it('refuses an opening that no panel can hold', () => {
    expect(() => wallWith([{ ...door, lowM: 1, highM: 2 }])).toThrow(/cross one edge/);
  });

  it('measures the treads of a stair across it, from its foot', () => {
    const [, stair] = added.find(([name]) => name === 'stairWedge')!;
    const steps = stair.faces.findIndex((f) => f.kind === FRONT_KIND.steps);
    expect(stair.faces[steps]).toMatchObject({ zeroCm: 0, topCm: 180, lengthCm: 160 });
    expect(faceLine(stair, steps)!.right).toEqual([1, 0]);
    expect(stair.faces.filter((f) => f.kind === FRONT_KIND.steps)).toHaveLength(1);
  });

  it('puts a window in each side of an angled bay and none in the sides of another', () => {
    const columns = (s: KitSolid): number[] =>
      s.faces.filter((f) => f.kind === FRONT_KIND.bay).map((f) => f.columns);
    expect(columns(bayOf('angled'))).toEqual([1, 1, 1]);
    expect(columns(bayOf('round'))).toEqual([0, 0, 1, 0, 0]);
    expect(columns(bayOf('square'))).toEqual([0, 2, 0]);
  });

  it('keeps a corner in the middle of a straight side', () => {
    const solid = prism(
      [{ at: [0, 0] }, { at: [0, 1] }, { at: [1, 1] }, { at: [2, 1] }, { at: [2, 0] }],
      0,
      1
    );
    expect(solid.faceOf).toHaveLength(16);
    expect(openEdges(solid)).toBe(0);
    expect(solid.faces[1]).toEqual({ ...lookOf(), lengthCm: 100 });
  });
});

describe('windowRow', () => {
  it('adds windows to a wide wall and leaves them out of a short one', () => {
    expect(windowRow(1.2, 1.1)).toEqual({ columns: 0, windowM: 0 });
    expect(windowRow(1.4, 1.1).windowM).toBeCloseTo(0.8);
    expect(windowRow(3, 1.1)).toEqual({ columns: 1, windowM: 1.1 });
    expect(windowRow(60, 1.1)).toEqual({ columns: 20, windowM: 1.1 });
    expect(windowRow(3.2, 9).windowM).toBe(2.4);
    expect(windowRow(4.6, 2.2)).toEqual({ columns: 1, windowM: 2.2 });
  });
});

describe('siteOf', () => {
  // the front looks south; the building's base is 20 m up
  const side: StreetSide = {
    bid: 'b',
    ordinal: 0,
    cnn: '1',
    street: 'A ST',
    a: [10, 5],
    b: [17.5, 5],
    lengthM: 7.5,
    strayM: 0,
    addresses: 1,
    role: 'main',
    toLotLineM: 1.2,
    pavementM: [21, 21.2, 21.4, 21.6, 21.8, 22, 22.2, 22.4, 22.5]
  };
  const box = (x0: number, x1: number, y0: number, y1: number): [number, number][] => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
  const at = (neighbours: [number, number][][], over: Partial<StreetSide> = {}) =>
    siteOf({ ...side, ...over }, { groundM: 20, roofM: 9, depthM: 14, neighbours });

  it('takes the side as metres along it and above the base', () => {
    const site = at([]);
    expect(site).toMatchObject({ widthM: 7.5, depthM: 14, roofM: 9, toLotLineM: 1.2 });
    expect(site.corner).toBe(false);
    expect(site.pavementM(0)).toBeCloseTo(1);
    expect(site.pavementM(2.5)).toBeCloseTo(1.5);
    // the last step is half a metre
    expect(site.pavementM(7.25)).toBeCloseTo(2.45);
    expect(site.pavementM(7.5)).toBeCloseTo(2.5);
    expect(site.pavementM(99)).toBeCloseTo(2.5);
    expect(at([], { role: 'corner' }).corner).toBe(true);
  });

  it('measures the room to the neighbours', () => {
    const site = at([box(0, 10, 5, 20), box(19, 25, 4, 20)]);
    expect(site.roomLeftM).toBe(0);
    expect(site.roomRightM).toBeCloseTo(1.5);
    expect(at([]).roomLeftM).toBe(FRONT_KIT.room.mostM);
    // one behind the house is not beside it
    expect(at([box(0, 9, 8, 20)]).roomLeftM).toBe(FRONT_KIT.room.mostM);
  });

  it('takes the room away where a neighbour stands before the front', () => {
    expect(at([box(0, 10.6, 4, 20)]).roomLeftM).toBeCloseTo(-0.6);
    // an outline that only laps over a party wall takes none
    expect(at([box(0, 10.6, 5, 20)]).roomLeftM).toBe(0);
  });
});
