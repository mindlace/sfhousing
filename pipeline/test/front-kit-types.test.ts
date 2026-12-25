import { describe, expect, it } from 'vitest';
import {
  FRONT_DRAWN,
  FRONT_FLAG,
  FRONT_KIND,
  writeWall,
  type FrontFace
} from '../../src/lib/data/front-faces';
import { FRONT_KIT } from '../front-kit-config';
import type { FrontSite, TodaysRoof } from '../lib/front-kit/frame';
import { RAISED_DOOR_TYPES } from '../lib/front-kit/layouts';
import { levelsOf } from '../lib/front-kit/levels';
import type { Front, KitSolid } from '../lib/front-kit/parts';
import { frontOf } from '../lib/front-kit/types';
import type { FrontRecord, FrontType } from '../lib/fronts/record';
import { loadLibrary } from '../lib/towers/join';
import { extent, extentPast, leastGap, openEdges, trianglesOf, volumeOf } from './front-solids';

const TYPES = ['FCB', 'AP', 'MR'] as const;
/** Every type, as most of its records have it. */
const USUAL: Record<FrontType, Partial<FrontRecord>> = {
  GB: { roof: 'gable', doorLevel: 'upper', stair: 'straight', entry: 'porch' },
  CT: {
    roof: 'gable',
    floors: 2,
    bay: 'none',
    bays: 0,
    doorLevel: 'upper',
    stair: 'straight',
    entry: 'porch'
  },
  FC: { bay: 'none', bays: 0, doorLevel: 'upper', stair: 'straight' },
  FCB: {},
  SH: { bays: 2, garage: 'none', shop: true },
  DH: {
    roof: 'gable',
    floors: 2,
    bay: 'none',
    bays: 0,
    doorLevel: 'upper',
    stair: 'straight',
    entry: 'porch'
  },
  MR: { roof: 'tile' },
  SS: {
    roof: 'tile',
    floors: 2,
    bay: 'none',
    bays: 0,
    doorLevel: 'upper',
    stair: 'straight',
    entry: 'tunnel'
  },
  OG: { roof: 'hip', floors: 2, bay: 'none', bays: 0, overhang: true },
  PB: { roof: 'plain', floors: 2, bay: 'none', bays: 0, overhang: true },
  MB: { roof: 'plain', bay: 'none', bays: 0, garage: 'double' },
  AP: { bays: 2, floors: 4 },
  CO: { roof: 'plain', floors: 1, bay: 'none', bays: 0, garage: 'none' },
  CR: {
    roof: 'slope',
    floors: 2,
    bay: 'none',
    bays: 0,
    doorLevel: 'upper',
    stair: 'straight',
    entry: 'porch',
    garage: 'none'
  }
};
const ALL = Object.keys(USUAL) as FrontType[];
/** A front of a type on a site as high as its floors. */
const usual = (
  type: FrontType,
  over: Partial<FrontRecord> = {},
  at: Partial<FrontSite> = {},
  without: Parameters<typeof frontOf>[2] = {}
): Front => {
  const r = record(type, { ...USUAL[type], ...over });
  const isOnPlinth = r.floors === 1 || (r.garage === 'none' && !r.shop);
  return frontOf(
    r,
    site({
      roofM: isOnPlinth ? 3.3 * r.floors + 0.9 : 3 * r.floors,
      toLotLineM: 3,
      ...at
    }),
    without
  );
};

const record = (type: FrontType, over: Partial<FrontRecord> = {}): FrontRecord => ({
  bid: 'b',
  lot: '1',
  source: 'read',
  type,
  floors: 3,
  roof: 'cornice',
  bay: 'angled',
  bays: 1,
  doorSide: 'left',
  doorLevel: 'ground',
  entry: 'recessed',
  stair: 'none',
  garage: 'single',
  shop: false,
  overhang: false,
  tone: 'light',
  ...over
});
const site = (over: Partial<FrontSite> = {}): FrontSite => ({
  widthM: 7.6,
  depthM: 15,
  roofM: 9,
  pavementM: () => 0,
  toLotLineM: 0,
  roomLeftM: 0,
  roomRightM: 0,
  corner: false,
  ...over
});

const triangles = (f: Front): number => f.add.reduce((sum, s) => sum + s.faceOf.length, 0);
const ofKind = (f: Front, kind: number): { solid: KitSolid; face: number; look: FrontFace }[] =>
  [...f.add, ...f.cut].flatMap((solid) =>
    solid.faces.flatMap((look, face) => (look.kind === kind ? [{ solid, face, look }] : []))
  );
const solidsWith = (f: Front, kind: number): KitSolid[] => [
  ...new Set(ofKind(f, kind).map((k) => k.solid))
];
const windowed = (f: Front) =>
  Object.values(FRONT_KIND)
    .flatMap((kind) => ofKind(f, kind))
    .filter(({ look }) => look.columns > 0);
/** The levels above the base of the floors that have a window drawn. */
function windowFloors(f: Front): number[] {
  const levels = windowed(f).flatMap(({ solid, face, look }) => {
    const [low] = extent(solid, 2, face);
    const floorM = look.floorCm / 100;
    return Array.from(
      { length: Math.floor(look.topCm / look.floorCm + 0.05) },
      (_, k) => look.zeroCm / 100 + k * floorM
    ).filter((z) => z + 0.85 > low);
  });
  // a floor's height is stored in steps of 2 cm
  return levels.sort((a, b) => a - b).filter((z, k) => k === 0 || z - levels[k - 1] > 0.2);
}

const PAVEMENTS: [string, (u: number) => number][] = [
  ['level', () => 0],
  ['1.5 m up', () => 1.5],
  ['1.5 m down', () => -1.5],
  ['climbing 1 in 6', (u) => u / 6],
  ['falling 1 in 6', (u) => -u / 6]
];
const RECORDS: Partial<FrontRecord>[] = [
  {},
  { bays: 2, doorSide: 'right', garage: 'double' },
  { bays: 4, doorSide: 'centre', garage: 'more', entry: 'tunnel' },
  { bays: 2, doorLevel: 'upper', stair: 'straight' },
  { bays: 1, doorLevel: 'upper', stair: 'straight', bay: 'round', garage: 'none' },
  { bays: 2, bay: 'square', garage: 'none', doorSide: 'centre' },
  { bays: 0, bay: 'none', garage: 'none', doorSide: 'right', entry: 'tunnel' }
];

/** Another roof for each number of floors, and every small thing with it. */
const ROOFS: Record<number, Partial<FrontRecord>> = {
  1: { roof: 'shaped', entry: 'porch', shop: true, overhang: true },
  2: { roof: 'hip', entry: 'porch', garage: 'double', bay: 'angled', bays: 1 },
  3: { roof: 'gable', entry: 'porch', garage: 'double' },
  4: { roof: 'slope', entry: 'porch', garage: 'none', bay: 'full', bays: 1 },
  6: { roof: 'tile', shop: true, bay: 'square', bays: 2 }
};

/** How far a stair may go, and which neighbours stand before the front. */
const PLACES: Partial<FrontSite>[] = [
  { toLotLineM: 0 },
  { toLotLineM: 1.8 },
  { toLotLineM: 6 },
  { toLotLineM: 6, roomLeftM: -2.5 },
  { toLotLineM: 1.8, roomRightM: -2.5 },
  { toLotLineM: 6, roomLeftM: -0.05, roomRightM: -0.05 },
  { toLotLineM: 6, roomLeftM: -1, roomRightM: -3 }
];

describe('frontOf', () => {
  it.each(ALL)('%s fits its site', (type) => {
    const faults: string[] = [];
    const bytes = new DataView(new ArrayBuffer(16));
    for (const widthM of [5, 7.6, 12])
      for (const floors of type === 'AP' ? [1, 3, 6] : [1, 2, 4])
        for (const [slope, pavementM] of PAVEMENTS)
          for (const over of [USUAL[type], { ...USUAL[type], ...ROOFS[floors] }, ...RECORDS])
            for (const place of PLACES) {
              const s = site({ widthM, roofM: 1.5 + 3 * floors, pavementM, ...place });
              const f = frontOf(record(type, { floors, ...over }), s);
              const fault = (what: string) =>
                faults.push(
                  `${widthM} m, ${floors}, ${slope}, ${JSON.stringify([over, place])}: ${what}`
                );
              if (triangles(f) > 150) fault(`${triangles(f)} triangles`);
              for (const solid of [...f.add, ...f.cut]) {
                if (openEdges(solid) !== 0) fault('open');
                if (!(volumeOf(solid) > 0)) fault('inside out');
                if (leastGap(solid) < 0.25 - 1e-6) fault(`faces ${leastGap(solid)} apart`);
                for (const face of solid.faces) writeWall(bytes, 0, 0, face);
                const [u0, u1] = extent(solid, 0);
                const past = f.cut.includes(solid) ? 0.06 : 1e-9;
                if (u0 < -past || u1 > widthM + past) fault(`from ${u0} to ${u1}`);
              }
              for (const solid of f.add) {
                const isStair = solid.faces.some((l) => l.kind === FRONT_KIND.steps);
                const [, out] = extent(solid, 1);
                if (out > (isStair ? 3 : 1) + 1e-9) fault(`${out} m out`);
                if (isStair && out > s.toLotLineM + 1e-9) fault(`a stair ${out} m out`);
                // nothing before the front line where a neighbour stands
                const past = extentPast(solid, 0);
                if (
                  past &&
                  (past[0] < -s.roomLeftM - 1e-6 || past[1] > widthM + s.roomRightM + 1e-6)
                )
                  fault(`before a neighbour, ${past[0]} to ${past[1]}`);
              }
            }
    expect(faults).toEqual([]);
  });

  it('stands on a steep street, wherever its door is', () => {
    const faults: string[] = [];
    for (const type of TYPES)
      for (const doorSide of ['left', 'centre', 'right'] as const)
        for (const steep of [0.2, 0.23, 0.26, 0.29, 0.31])
          for (const slope of [steep, -steep])
            for (const widthM of [3.2, 4, 5, 7.6, 10, 12])
              for (const floors of [2, 3, 4])
                for (const over of [
                  { bay: 'none', bays: 0 },
                  { bay: 'angled', bays: 1 },
                  { bay: 'none', bays: 0, doorLevel: 'upper', stair: 'straight' }
                ] as const) {
                  const heightM = 2.6 * floors;
                  const pavementM = (u: number) => (u - widthM / 2) * slope;
                  const r = record(type, { doorSide, floors, garage: 'none', ...over });
                  try {
                    const f = frontOf(
                      r,
                      site({ widthM, roofM: heightM, pavementM, toLotLineM: 2 })
                    );
                    if (f.add.some((solid) => openEdges(solid) !== 0)) throw new Error('open');
                  } catch (e) {
                    faults.push(`${type}, ${doorSide}, ${slope}, ${widthM} m: ${String(e)}`);
                  }
                }
    expect(faults).toEqual([]);
  });

  it('keeps a raised door and its stair clear of a neighbour, or brings the door down', () => {
    const upper = { doorLevel: 'upper', stair: 'straight', bay: 'none', bays: 0 } as const;
    for (const type of ['FCB', 'MR'] as const) {
      const beside = frontOf(record(type, upper), site({ toLotLineM: 3, roomLeftM: -2.5 }));
      const [stair] = solidsWith(beside, FRONT_KIND.steps);
      expect(extent(stair, 0)[0]).toBeGreaterThanOrEqual(2.5);
      const between = frontOf(
        record(type, upper),
        site({ toLotLineM: 3, roomLeftM: -3, roomRightM: -3 })
      );
      expect(ofKind(between, FRONT_KIND.steps)).toEqual([]);
      expect(between.doorZeroM).toBe(0);
      expect(ofKind(between, FRONT_KIND.door)[0].look.zeroCm).toBe(0);
    }
  });

  it('puts a centre door in the middle, with one bay or a wall forward beside it', () => {
    for (const type of ['FCB', 'MR'] as const)
      for (const over of [{}, { doorLevel: 'upper', stair: 'straight' }] as const)
        for (const garage of ['single', 'none'] as const) {
          const f = frontOf(record(type, { doorSide: 'centre', garage, ...over }), site());
          expect(f.doorU).toBeCloseTo(3.8);
          expect(solidsWith(f, FRONT_KIND.bay)).toHaveLength(1);
        }
  });

  it('puts door and garage on their own pavement', () => {
    for (const type of TYPES)
      for (const pavementM of [(u: number) => u / 6, (u: number) => -u / 6]) {
        const f = frontOf(record(type), site({ pavementM, roofM: 10 }));
        expect(Math.abs(f.doorZeroM! - pavementM(f.doorU!))).toBeLessThan(0.3);
        expect(Math.abs(f.garageZeroM! - pavementM(f.garageU!))).toBeLessThan(0.3);
        const [door] = ofKind(f, FRONT_KIND.door);
        const [garage] = ofKind(f, FRONT_KIND.garage);
        expect(door.look.zeroCm / 100).toBeCloseTo(pavementM(f.doorU!), 1);
        expect(garage.look.zeroCm / 100).toBeCloseTo(pavementM(f.garageU!), 1);
        expect(f.garageU).not.toBeCloseTo(f.doorU!, 0);
      }
  });

  it('draws no floor below the pavement', () => {
    // 6 m from the pavement to the roof
    const f = frontOf(record('FCB'), site({ pavementM: () => 3 }));
    expect(f.doorZeroM).toBe(3);
    // the ground floor has the door and the garage, the one above it the windows
    const floors = windowFloors(f);
    expect(floors).toHaveLength(1);
    expect(floors[0]).toBeGreaterThan(5);
    const rooms = windowFloors(
      frontOf(record('FCB', { garage: 'none' }), site({ pavementM: () => 3 }))
    );
    expect(rooms).toHaveLength(2);
    expect(rooms[0]).toBeGreaterThanOrEqual(3);
  });

  it('draws no floor that a climbing pavement hides', () => {
    const pavementM = (u: number) => u / 6;
    const f = frontOf(record('AP', { bay: 'none', bays: 0 }), site({ widthM: 40, pavementM }));
    const walls = windowed(f);
    expect(walls.length).toBeGreaterThan(1);
    for (const { solid, face, look } of walls) {
      const [, right] = extent(solid, 0, face);
      expect(look.zeroCm / 100).toBeGreaterThan(pavementM(right) - 0.31);
    }
  });

  it('draws no bay on a floor that a climbing pavement hides', () => {
    let bays = 0;
    for (const type of TYPES)
      for (const [widthM, slope, roofM] of [
        [15, 0.31, 6.5],
        [20, 0.25, 6.5],
        [25, 1 / 6, 6.5],
        [25, 0.31, 9],
        [40, 1 / 6, 9]
      ])
        for (const doorSide of ['left', 'right'] as const) {
          const pavementM = (u: number) => u * slope;
          const r = record(type, { floors: 2, bays: 2, doorSide });
          const f = frontOf(r, site({ widthM, roofM, pavementM }));
          for (const { solid, face, look } of windowed(f)) {
            const [, right] = extent(solid, 0, face);
            expect(look.zeroCm / 100).toBeGreaterThan(pavementM(right) - 0.31);
          }
          // no cornice goes round a bay that is not there
          const forward = solidsWith(f, FRONT_KIND.bay);
          bays += forward.length;
          for (const lip of solidsWith(f, FRONT_KIND.trim))
            if (extent(lip, 2)[1] > roofM && forward.length === 0)
              expect(extent(lip, 1)[1]).toBeLessThan(type === 'MR' ? 0.23 : 0);
        }
    expect(bays).toBeGreaterThan(0);
  });

  it('lines up windows by floor across wall and bay', () => {
    for (const type of TYPES) {
      const walls = windowed(frontOf(record(type), site()));
      expect(new Set(walls.map((w) => w.look.kind)).size).toBe(2);
      const [{ look }] = walls;
      expect(new Set(walls.map((w) => w.look.floorCm)).size).toBe(1);
      // a wall over a floor with balconies counts from higher up, by whole floors
      for (const w of walls) {
        const floors = (w.look.zeroCm - look.zeroCm) / look.floorCm;
        expect(Math.abs(floors - Math.round(floors)) * look.floorCm).toBeLessThanOrEqual(2);
      }
    }
  });

  it('narrows a bay to the room beside it', () => {
    const bayEnds = (over: Partial<FrontSite>, doorSide: 'left' | 'right') => {
      const f = frontOf(record('FCB', { doorSide, garage: 'none' }), site(over));
      return extent(solidsWith(f, FRONT_KIND.bay)[0], 0);
    };
    const [left, right] = bayEnds({}, 'right');
    expect(left).toBeGreaterThanOrEqual(0);
    // a neighbour's building stands before part of the front
    const narrowed = bayEnds({ roomLeftM: -2.5 }, 'right');
    expect(narrowed[0]).toBeGreaterThanOrEqual(2.5);
    expect(narrowed[1] - narrowed[0]).toBeLessThan(right - left);
    expect(bayEnds({ roomRightM: -1 }, 'left')[1]).toBeLessThanOrEqual(6.6);
    expect(bayEnds({ widthM: 4.6, roomRightM: 0 }, 'left')[1]).toBeLessThanOrEqual(4.6);
  });

  it('keeps windows 0.7 to 2.4 m wide on a 3.2 m and a 60 m front', () => {
    for (const type of TYPES)
      for (const widthM of [3.2, 60])
        for (const over of RECORDS) {
          const f = frontOf(record(type, over), site({ widthM }));
          const walls = windowed(f);
          expect(walls.length).toBeGreaterThan(0);
          for (const { look } of walls) {
            expect(look.windowCm).toBeGreaterThanOrEqual(70);
            expect(look.windowCm).toBeLessThanOrEqual(240);
            if (look.columns > 1)
              expect(look.lengthCm / look.columns - look.windowCm).toBeGreaterThanOrEqual(59);
          }
          expect(triangles(f)).toBeLessThanOrEqual(150);
        }
  });

  it('gives FCB bays through the upper floors and a cornice that follows them', () => {
    for (const bays of [1, 2]) {
      const f = frontOf(record('FCB', { bays }), site());
      const solids = solidsWith(f, FRONT_KIND.bay);
      expect(solids).toHaveLength(bays);
      for (const s of solids) {
        const [low, high] = extent(s, 2);
        expect(high).toBe(9);
        expect(low).toBeGreaterThan(2);
        expect(low).toBeLessThan(3.2);
      }
      const [lip, ...others] = solidsWith(f, FRONT_KIND.trim);
      expect(others).toEqual([]);
      expect(extent(lip, 2)[0]).toBeCloseTo(8.83);
      expect(extent(lip, 2)[1]).toBeCloseTo(9.08);
      // it stands out from the wall, and from each bay
      const fronts = lip.faces.flatMap((look, face) => {
        const [back, out] = extent(lip, 1, face);
        return look.kind === FRONT_KIND.trim && out - back < 1e-9 ? [out] : [];
      });
      expect(fronts.filter((v) => Math.abs(v - (-0.75 + 0.22)) < 1e-9)).toHaveLength(bays + 1);
      expect(fronts.filter((v) => Math.abs(v - 0.22) < 1e-9)).toHaveLength(bays);
    }
    const plain = frontOf(record('FCB', { roof: 'plain' }), site());
    expect(solidsWith(plain, FRONT_KIND.trim)).toHaveLength(0);
  });

  it('gives MR three floors, a balcony and no bay on the ground floor', () => {
    for (const bay of ['angled', 'square', 'none'] as const) {
      const f = frontOf(record('MR', { bay, roof: 'plain' }), site());
      expect(windowFloors(f)).toHaveLength(2);
      expect(f.garageU).not.toBeNull();
      const [balcony, ...others] = solidsWith(f, FRONT_KIND.trim);
      expect(others).toHaveLength(0);
      expect(extent(balcony, 2)[1]).toBeGreaterThan(2);
      expect(windowed(f).some((w) => w.look.flags & FRONT_FLAG.rail)).toBe(true);
      for (const s of f.add)
        if (extent(s, 1)[1] > -0.5 + 1e-9) expect(extent(s, 2)[0]).toBeGreaterThan(2);
    }
  });

  it('draws a rail only where a balcony stands, as wide as the rail', () => {
    for (const bay of ['angled', 'square', 'none'] as const)
      for (const widthM of [5, 7.6, 12, 40])
        for (const over of [{}, { doorLevel: 'upper', stair: 'straight' }] as const) {
          const r = record('MR', { bay, roof: 'plain', ...over });
          const f = frontOf(r, site({ widthM, toLotLineM: 2 }));
          const slabs = solidsWith(f, FRONT_KIND.trim);
          const railed = windowed(f).filter(({ look }) => look.flags & FRONT_FLAG.rail);
          // one floor of windows a railed wall, one balcony a window
          expect(slabs).toHaveLength(railed.reduce((sum, { look }) => sum + look.columns, 0));
          // a broad front with a stair too has no triangles left for two balconies
          if (widthM < 12 || (widthM === 12 && r.stair === 'none'))
            expect(slabs.length).toBeGreaterThan(0);
          for (const { solid, face, look } of railed) {
            expect(Math.floor(look.topCm / look.floorCm + 0.05)).toBe(1);
            const [from, to] = extent(solid, 0, face);
            const own = slabs.filter((s) => extent(s, 0)[0] > from && extent(s, 0)[1] < to);
            expect(own).toHaveLength(look.columns);
            for (const slab of own) {
              const [left, right] = extent(slab, 0);
              expect(right - left).toBeCloseTo(look.windowCm / 100 + 0.3, 1);
              expect(extent(slab, 2)[1]).toBeCloseTo(look.zeroCm / 100 + 0.08, 1);
            }
          }
        }
  });

  it('gives AP equal windows and one entry, whatever its width', () => {
    for (const widthM of [5, 7.6, 12, 25, 60])
      for (const over of RECORDS) {
        const f = frontOf(record('AP', over), site({ widthM, roofM: 12 }));
        expect(f.cut.filter((c) => c.faces.some((l) => l.kind === FRONT_KIND.door))).toHaveLength(
          1
        );
        // a bay's narrow sides aside
        const fronts = windowed(f).filter(({ look }) => look.windowCm !== 70);
        expect(new Set(fronts.map((w) => w.look.windowCm))).toEqual(new Set([120]));
      }
  });

  it('gives a corner side windows and a cornice, and no door, stair or garage', () => {
    for (const type of TYPES) {
      const upStairs = { doorLevel: 'upper', stair: 'straight' } as const;
      const f = frontOf(record(type, upStairs), site({ widthM: 20, corner: true }));
      expect(f).toMatchObject({ doorU: null, doorZeroM: null, garageU: null, garageZeroM: null });
      expect(f.cut).toEqual([]);
      for (const kind of ['door', 'garage', 'steps', 'recess', 'bay'] as const)
        expect(ofKind(f, FRONT_KIND[kind])).toEqual([]);
      // one row over the garage and one beside it
      expect(windowed(f)).toHaveLength(2);
      expect(solidsWith(f, FRONT_KIND.trim)).toHaveLength(1);
    }
  });

  it('brings a raised door down to the pavement by one stair', () => {
    const upper = { doorLevel: 'upper', stair: 'straight' } as const;
    for (const toLotLineM of [0, 1, 3]) {
      const f = frontOf(record('FCB', upper), site({ toLotLineM, pavementM: () => 0.4 }));
      const [stair, ...others] = solidsWith(f, FRONT_KIND.steps);
      expect(others).toEqual([]);
      const steps = ofKind(f, FRONT_KIND.steps)[0];
      const [low, high] = extent(stair, 2, steps.face);
      const [back, out] = extent(stair, 1, steps.face);
      expect((high - low) / (out - back)).toBeCloseTo(0.8);
      expect(low).toBeCloseTo(0.4);
      expect(f.doorZeroM).toBe(0.4);
      // the door stands at the stair's top, behind all of it
      const [door] = ofKind(f, FRONT_KIND.door);
      expect(door.look.zeroCm / 100).toBeCloseTo(high, 1);
      expect(extent(door.solid, 1, door.face)[1]).toBeLessThan(back);
    }
  });

  it('keeps a stair that runs inside clear of its door in a shallow house', () => {
    const upper = {
      doorLevel: 'upper',
      stair: 'straight',
      entry: 'tunnel',
      garage: 'none'
    } as const;
    for (const depthM of [2.5, 3, 4, 15]) {
      const f = frontOf(record('MR', upper), site({ depthM, toLotLineM: 1, roofM: 12 }));
      const [stair] = solidsWith(f, FRONT_KIND.steps);
      if (!stair) continue;
      expect(openEdges(stair)).toBe(0);
      expect(volumeOf(stair)).toBeGreaterThan(0);
      const [steps] = ofKind(f, FRONT_KIND.steps);
      const [door] = ofKind(f, FRONT_KIND.door);
      expect(extent(door.solid, 1, door.face)[1]).toBeLessThan(extent(stair, 1, steps.face)[0]);
    }
  });

  it('puts the door at the pavement when no stair fits', () => {
    // a shallow house on its lot line
    const f = frontOf(
      record('FCB', { doorLevel: 'upper', stair: 'straight' }),
      site({ depthM: 3 })
    );
    expect(ofKind(f, FRONT_KIND.steps)).toEqual([]);
    expect(ofKind(f, FRONT_KIND.door)[0].look.zeroCm).toBe(0);
  });

  it('gives a blank wall where there is no room for a front', () => {
    for (const over of [
      { pavementM: () => 9 },
      { pavementM: () => 12 },
      { roofM: 2 },
      { widthM: 2 }
    ]) {
      const f = frontOf(record('FCB'), site(over));
      expect(f).toMatchObject({ doorU: null, garageU: null, cut: [] });
      expect(windowed(f)).toEqual([]);
      for (const s of f.add) {
        expect(openEdges(s)).toBe(0);
        expect(volumeOf(s)).toBeGreaterThan(0);
      }
    }
  });

  it('refuses a site that is not in numbers', () => {
    expect(() => frontOf(record('FCB'), site({ roofM: NaN }))).toThrow(/roof/);
    expect(() => frontOf(record('AP'), site({ pavementM: () => NaN }))).toThrow(/pavement/);
    expect(() => frontOf(record('MR'), site({ widthM: 0 }))).toThrow(/width/);
  });

  it('is the same front turned round with the door on the right', () => {
    const upper = { doorLevel: 'upper', stair: 'straight' } as const;
    for (const type of TYPES) {
      const left = frontOf(record(type, upper), site());
      const right = frontOf(record(type, { ...upper, doorSide: 'right' }), site());
      expect(right.doorU).toBeCloseTo(7.6 - left.doorU!);
      expect(right.garageU).toBeCloseTo(7.6 - left.garageU!);
      expect(triangles(right)).toBe(triangles(left));
      for (const [k, s] of left.add.entries())
        expect(volumeOf(right.add[k])).toBeCloseTo(volumeOf(s), 6);
    }
  });

  it.each(ALL)('%s joins to a body into one closed solid', async (type) => {
    const { Manifold, Mesh64 } = await loadLibrary();
    const sites = [
      site({ toLotLineM: 0.5 }),
      site({ widthM: 5, toLotLineM: 2, pavementM: (u) => u / 6 }),
      site({ widthM: 12, toLotLineM: 0, pavementM: (u) => -u / 4, roomRightM: -1 })
    ];
    for (const [over, s] of [USUAL[type], ...RECORDS].flatMap((o) =>
      sites.map((at) => [o, at] as const)
    )) {
      const f = frontOf(record(type, over), s);
      const partOf = new Map<number, KitSolid>();
      const solid = (part: KitSolid) => {
        const id = Manifold.reserveIDs(1);
        partOf.set(id, part);
        const mesh = new Mesh64({
          numProp: 3,
          vertProperties: part.positions,
          triVerts: part.indices,
          runIndex: Uint32Array.from([0, part.indices.length]),
          runOriginalID: Uint32Array.from([id]),
          faceID: Uint32Array.from(part.faceOf)
        });
        // turned as a street is, so that no plane falls on round numbers
        return new Manifold(mesh).rotate([0, 0, 33]);
      };
      const depthM = s.depthM - f.setbackM;
      const body = Manifold.cube([s.widthM, depthM, s.roofM + 40])
        .translate([0, -s.depthM, -40])
        .rotate([0, 0, 33]);
      const joined = f.cut
        .reduce((left, part) => left.subtract(solid(part)), body)
        .add(Manifold.union(f.add.map(solid)));
      expect(joined.status()).toBe('NoError');
      expect(joined.decompose()).toHaveLength(1);
      const mesh = joined.getMesh64();
      let doors = 0;
      mesh.runOriginalID.forEach((id, run) => {
        for (let t = mesh.runIndex[run] / 3; t < mesh.runIndex[run + 1] / 3; t++)
          if (partOf.get(id)?.faces[mesh.faceID[t]].kind === FRONT_KIND.door) doors++;
      });
      // the plain body is a box of 12
      const triangles = mesh.triVerts.length / 3;
      expect(doors).toBeGreaterThan(0);
      expect(triangles - 12).toBeLessThanOrEqual(150);
    }
  });

  it('gives every wall a tone and no top one', () => {
    const f = frontOf(record('FCB', { tone: 'dark' }), site());
    for (const { look } of ofKind(f, FRONT_KIND.wall)) expect(look.tone).toBe(-24);
    for (const s of f.add)
      for (const { normal, face } of trianglesOf(s))
        if (normal[2] > 0.99) expect(s.faces[face].tone).toBe(0);
    expect(f.setbackM).toBeGreaterThan(FRONT_KIT.setbackM.FCB);
  });
});

describe('what looked wrong in the first three types', () => {
  const upper = { doorLevel: 'upper', stair: 'straight' } as const;
  const WIDTHS = [4.4, 5, 5.8, 6.4, 7, 7.6, 9, 12];

  it('leaves no slit beside a stair', () => {
    let stairs = 0;
    const slits: string[] = [];
    for (const type of TYPES)
      for (const widthM of WIDTHS)
        for (const over of RECORDS)
          for (const place of PLACES) {
            const s = site({ widthM, ...place });
            const f = frontOf(record(type, { ...over, ...upper }), s);
            const [stair] = solidsWith(f, FRONT_KIND.steps);
            if (!stair) continue;
            stairs++;
            const [from, to] = extent(stair, 0);
            const beside = f.add.filter(
              (o) => o !== stair && extent(o, 1)[1] > extent(f.add[0], 1)[1] + 0.3
            );
            const others = [
              // less what of a slanted side runs on into the wall
              ...beside.map((o) => [extent(o, 0)[0] + 0.06, extent(o, 0)[1] - 0.06]),
              [-1, Math.max(0, -s.roomLeftM)],
              [widthM + Math.min(0, s.roomRightM), widthM + 1]
            ];
            for (const [left, right] of others) {
              const gap = Math.max(left - to, from - right);
              if (gap > 1e-9 && gap < 0.25 - 1e-9)
                slits.push(`${type} ${widthM} ${JSON.stringify([over, place])}: ${gap}`);
            }
          }
    expect(stairs).toBeGreaterThan(50);
    expect(slits).toEqual([]);
  });

  it('makes a balcony as wide as the rail drawn over it', () => {
    let slabs = 0;
    for (const bay of ['angled', 'square', 'none'] as const)
      for (const widthM of WIDTHS) {
        const f = frontOf(record('MR', { bay, roof: 'plain' }), site({ widthM }));
        const railed = windowed(f).filter(({ look }) => look.flags & FRONT_FLAG.rail);
        for (const slab of solidsWith(f, FRONT_KIND.trim)) {
          const [left, right] = extent(slab, 0);
          const own = railed.find(({ solid, face }) => {
            const [from, to] = extent(solid, 0, face);
            return left >= from && right <= to;
          })!;
          slabs++;
          expect(right - left).toBeCloseTo(own.look.windowCm / 100 + 2 * FRONT_DRAWN.railPastM, 1);
        }
      }
    expect(slabs).toBeGreaterThan(10);
  });

  it('gives no floor less than its least height', () => {
    for (const type of TYPES)
      for (const garage of ['none', 'single'] as const)
        for (let floors = 1; floors <= 5; floors++)
          for (let roofM = 2.4; roofM < 16; roofM += 0.1) {
            const f = frontOf(
              record(type, { floors, garage, bay: 'none', bays: 0 }),
              site({ roofM })
            );
            for (const { look } of windowed(f)) expect(look.floorCm).toBeGreaterThanOrEqual(238);
            // the door's own floor is as high
            for (const { look } of ofKind(f, FRONT_KIND.wall))
              if (look.floorCm) expect(look.floorCm).toBeLessThanOrEqual(450);
          }
  });

  it('pushes the whole upper front out for a full bay', () => {
    for (const type of TYPES)
      for (const widthM of [5, 7.6, 12]) {
        const f = frontOf(record(type, { bay: 'full' }), site({ widthM }));
        const [wall, ...rest] = f.add;
        const out = rest.filter(
          (o) =>
            extent(o, 1)[1] > extent(wall, 1)[1] + 0.3 &&
            !o.faces.some((l) => l.kind === FRONT_KIND.trim)
        );
        const [from, to] = extent(out[0], 0);
        expect([from, to]).toEqual([0, widthM]);
        expect(extent(out[0], 2)[0]).toBeGreaterThan(2);
      }
  });

  it('leaves no wide stretch of the ground floor bare on an apartment house', () => {
    for (const garage of ['single', 'double', 'more'] as const)
      for (const doorSide of ['left', 'centre'] as const)
        for (const widthM of [12, 16, 24]) {
          const r = record('AP', { floors: 4, bays: 3, garage, doorSide });
          const f = frontOf(r, site({ widthM, roofM: 12.5 }));
          const wall = f.add[0];
          const taken = wall.faces.flatMap((look, face) => {
            const isGround = extent(wall, 2, face)[0] < 1;
            const isUsed = look.kind === FRONT_KIND.garage || look.columns > 0;
            return isGround && isUsed ? [extent(wall, 0, face)] : [];
          });
          const spans = [...taken, [f.doorU! - 0.95, f.doorU! + 0.95]].sort((a, b) => a[0] - b[0]);
          let at = 0;
          for (const [from, to] of [...spans, [widthM, widthM]]) {
            expect(from - at).toBeLessThan(3);
            at = Math.max(at, to);
          }
        }
  });

  it('stands no door half under a bay', () => {
    for (const [type, widths] of [
      ['FCB', [6.4, 7, 7.6, 9, 12]],
      ['AP', [7.6, 9.4, 12, 18]]
    ] as const)
      for (const widthM of widths)
        for (const doorSide of ['left', 'right', 'centre'] as const) {
          const f = frontOf(record(type, { bays: 2, doorSide }), site({ widthM }));
          for (const b of solidsWith(f, FRONT_KIND.bay)) {
            const [from, to] = extent(b, 0);
            const isClear = f.doorU! + 0.65 <= from + 1e-6 || f.doorU! - 0.65 >= to - 1e-6;
            const isUnder = Math.abs(f.doorU! - (from + to) / 2) < 0.01;
            expect(isClear || isUnder, `${type} ${widthM} ${doorSide}`).toBe(true);
          }
        }
    // at the width of most lots it stands between them
    const f = frontOf(record('FCB', { bays: 2 }), site());
    const [a, b] = solidsWith(f, FRONT_KIND.bay).map((o) => extent(o, 0));
    expect(f.doorU! - 0.65).toBeGreaterThan(a[1]);
    expect(f.doorU! + 0.65).toBeLessThan(b[0]);
  });

  it('gives a round bay one window a floor', () => {
    for (const widthM of [5, 7.6, 12]) {
      const f = frontOf(record('FCB', { bay: 'round' }), site({ widthM }));
      const glazed = ofKind(f, FRONT_KIND.bay).filter(({ look }) => look.columns > 0);
      expect(glazed.map(({ look }) => look.columns)).toEqual([1]);
      expect(glazed[0].look.windowCm).toBeGreaterThanOrEqual(90);
    }
  });

  it('draws a cornice as deep as the one that stands out', () => {
    expect(FRONT_KIT.cornice.belowM).toBe(FRONT_DRAWN.corniceM);
  });
});

/** The part of the solids over a level, along an axis. */
const reach = (solids: KitSolid[], axis: 0 | 1 | 2): [number, number] => {
  const all = solids.map((s) => extent(s, axis));
  return [Math.min(...all.map((e) => e[0])), Math.max(...all.map((e) => e[1]))];
};
const has = (f: Front, kind: number): boolean => ofKind(f, kind).length > 0;
/** What stands on the roof edge. */
const overRoof = (f: Front, roofM: number): KitSolid[] =>
  f.add.filter((s) => extent(s, 2)[0] >= roofM - 0.5 && extent(s, 2)[1] > roofM + 0.3);

const UPPER = { doorLevel: 'upper', stair: 'straight' } as const;
/** A roof that is a gable to the street, its eaves and ridge above the base. */
const gabled = (widthM: number, eaveM: number, ridgeM: number): TodaysRoof => ({
  heightAt: (u) => eaveM + (ridgeM - eaveM) * (1 - Math.abs((2 * u) / widthM - 1)),
  endsAt: () => [0, widthM]
});

describe('beside a neighbour that stands before it', () => {
  it.each(ALL)('%s has no roof over a door that is not all in the open', (type) => {
    for (const freeM of [-0.01, -1e-9, 0, 1e-9, 0.01, 0.3, 1.2, 1.6, 1.75, 2, 2.3])
      for (const side of ['roomLeftM', 'roomRightM'] as const)
        for (const doorLevel of ['ground', 'upper'] as const) {
          const over = { entry: 'porch', doorLevel, bay: 'none', bays: 0 } as const;
          const f = usual(type, over, { [side]: freeM - 7.6 });
          const [from, to] = side === 'roomLeftM' ? [7.6 - freeM, 7.6] : [0, freeM];
          for (const s of f.add) {
            expect(openEdges(s)).toBe(0);
            const past = extentPast(s, 0);
            if (!past) continue;
            expect(past[0]).toBeGreaterThanOrEqual(from - 1e-6);
            expect(past[1]).toBeLessThanOrEqual(to + 1e-6);
          }
          // a small roof covers the whole door
          const isRoof = (o: KitSolid): boolean =>
            extent(o, 2)[1] - extent(o, 2)[0] < 0.26 &&
            extent(o, 1)[1] - extent(o, 1)[0] > 0.8 &&
            o.faces.some((l) => l.kind === FRONT_KIND.roof);
          for (const s of f.add.filter(isRoof)) {
            expect(extent(s, 0)[0]).toBeLessThanOrEqual(f.doorU! - 0.65 + 1e-6);
            expect(extent(s, 0)[1]).toBeGreaterThanOrEqual(f.doorU! + 0.65 - 1e-6);
          }
        }
  });

  it('takes a wall past its end by rounding alone for a shared one', () => {
    for (const type of ['FCB', 'AP', 'GB', 'SH'] as const)
      for (const widthM of [4.1, 5.3, 7.6, 8.92, 12.3])
        for (const pastM of [1e-15, 1e-12, 1e-9, 1e-7])
          for (const [roomLeftM, roomRightM] of [
            [-pastM, 0],
            [0, -pastM],
            [-pastM, -pastM]
          ]) {
            const r = record(type, { bay: 'full' });
            const f = frontOf(r, site({ widthM, roomLeftM, roomRightM }));
            expect(f).toEqual(frontOf(r, site({ widthM })));
          }
  });
});

describe('the lowest floor', () => {
  it('stands on a plinth as high as a stair where its door is up one', () => {
    for (const type of ['GB', 'CT', 'DH', 'CR', 'FCB', 'FC', 'MR'] as const)
      for (const floors of [1, 2, 3])
        for (const floorM of [2.8, 2.9, 3, 3.1, 3.2]) {
          const over = { floors, garage: 'none', bay: 'none', bays: 0, ...UPPER } as const;
          const f = frontOf(record(type, over), site({ roofM: floors * floorM, toLotLineM: 3 }));
          const what = `${type}, ${floors} of ${floorM} m`;
          const [flight] = ofKind(f, FRONT_KIND.steps);
          expect(flight, what).toBeDefined();
          const [low, high] = extent(flight.solid, 2, flight.face);
          expect(high - low, what).toBeGreaterThanOrEqual(0.35);
          expect(high - low, what).toBeLessThanOrEqual(0.61);
          for (const { look } of windowed(f))
            if (look.kind !== FRONT_KIND.gable)
              expect(look.floorCm, what).toBeGreaterThanOrEqual(238);
        }
    // no floor gives its height up for one
    const low = record('DH', { floors: 2, garage: 'none', bay: 'none', bays: 0, ...UPPER });
    expect(solidsWith(frontOf(low, site({ roofM: 4.9 })), FRONT_KIND.steps)).toEqual([]);
  });

  const over = { floors: 2, bay: 'none', bays: 0, ...UPPER } as const;

  it.each(['CT', 'CR'] as const)('lets a low %s have its rooms over a basement', (type) => {
    for (const roofM of [4, 4.2, 4.5, 4.7]) {
      const f = frontOf(record(type, over), site({ roofM, toLotLineM: 3 }));
      const what = `${type} of ${roofM} m`;
      expect(windowFloors(f).filter((z) => z < roofM - 1).length, what).toBe(1);
      expect(windowFloors(f)[0], what).toBeGreaterThanOrEqual(1.5);
      expect(solidsWith(f, FRONT_KIND.steps), what).toHaveLength(1);
      // a garage door only where it fits
      for (const { look } of ofKind(f, FRONT_KIND.garage))
        expect(look.topCm, what).toBeGreaterThanOrEqual(170);
    }
    // lower than that it has one floor, and none is made up
    const low = frontOf(record(type, over), site({ roofM: 3.8, toLotLineM: 3 }));
    expect(solidsWith(low, FRONT_KIND.steps)).toEqual([]);
    // nor is there one with no way up to it
    const shallow = frontOf(record(type, over), site({ roofM: 4.4, toLotLineM: 0, depthM: 1 }));
    expect(solidsWith(shallow, FRONT_KIND.steps)).toEqual([]);
    for (const s of shallow.cut) expect(extent(s, 2)[1]).toBeGreaterThan(1.9);
  });

  it('gives no other type a basement', () => {
    for (const type of ['GB', 'DH', 'FC', 'FCB', 'MR', 'SS'] as const) {
      const f = frontOf(record(type, over), site({ roofM: 4.4, toLotLineM: 3 }));
      expect(windowFloors(f).filter((z) => z > 0.5 && z < 3)).toEqual([]);
    }
  });

  it('counts floors to the roof edge, not to the eaves of a gable', () => {
    for (const type of ['CT', 'GB', 'DH'] as const) {
      const r = record(type, { ...over, roof: 'gable' });
      const roof = gabled(7.6, 4.4, 6.4);
      const f = frontOf(r, site({ roofM: 5.1, toLotLineM: 3, roof }));
      const rooms = windowed(f).filter(({ look }) => look.kind === FRONT_KIND.wall);
      expect(rooms.length, type).toBeGreaterThan(0);
      for (const { look } of rooms) {
        expect(look.zeroCm).toBeGreaterThanOrEqual(200);
        // a floor under the eaves is a little lower, and all of it is there for the window
        expect(look.floorCm).toBeGreaterThanOrEqual(198);
        expect(look.topCm).toBeGreaterThanOrEqual(look.floorCm);
      }
      expect(solidsWith(f, FRONT_KIND.steps), type).toHaveLength(1);
    }
  });
});

describe('levelsOf', () => {
  it('leaves the rooms over a basement 2.4 m up to the roof edge, under eaves too', () => {
    const r = record('CT', { floors: 2, bay: 'none', bays: 0, ...UPPER });
    for (const edgeM of [4, 4.2, 4.4, 4.7])
      for (const eavesM of [0, 0.1, 0.3]) {
        const at = { roofM: edgeM - eavesM, edgeM, pavementM: 0, plinthMaxM: 1.2 };
        const { firstM, floors } = levelsOf(r, { ...at, isRaised: true, partsTall: true });
        const what = `${edgeM}, eaves ${eavesM} under it`;
        if (firstM >= 2.4) continue;
        expect(floors, what).toBe(1);
        expect(firstM, what).toBeGreaterThanOrEqual(1.6 - 1e-6);
        expect(edgeM - firstM, what).toBeGreaterThanOrEqual(2.4 - 1e-6);
      }
  });
});

describe('a tall floor', () => {
  /** On a level pavement, by its record and the height of its roof edge. */
  const levels = (r: FrontRecord, roofM: number, o: Partial<Parameters<typeof levelsOf>[1]> = {}) =>
    levelsOf(r, {
      roofM,
      edgeM: roofM,
      pavementM: 0,
      plinthMaxM: 1.7,
      isRaised: false,
      partsTall: true,
      ...o
    });

  it('of 4 m or more is parted by one floor more, or by as many as it takes', () => {
    const r = record('FCB', { floors: 3 });
    // over a garage of 3.1 m
    expect(levels(r, 11)).toMatchObject({ floors: 2, firstM: 3.1 });
    const parted = levels(r, 11.2);
    expect(parted).toMatchObject({ floors: 3, firstM: 3.1 });
    expect(parted.floorM).toBeCloseTo(2.7);
    expect(levels(r, 11.2, { partsTall: false })).toMatchObject({ floors: 2, firstM: 3.1 });
    // two floors of 5.3 m, less what the garage took of them before
    expect(levels(record('FCB', { floors: 2 }), 8.4)).toMatchObject({ floors: 2, firstM: 3.1 });
    expect(levels(record('FCB', { floors: 1 }), 17.9)).toMatchObject({ floors: 4 });
  });

  it('leaves the lowest level the height it had', () => {
    for (const over of [{}, { garage: 'none' as const }, { shop: true, garage: 'none' as const }])
      for (const isRaised of [false, true])
        for (let roofM = 7; roofM < 20; roofM += 0.1) {
          const r = record('FCB', { floors: 3, ...over });
          const [was, is] = [false, true].map((partsTall) =>
            levels(r, roofM, { isRaised, partsTall })
          );
          if (was.floors === is.floors) expect(is).toEqual(was);
          else if (was.floorM < 4.5 - 1e-6) expect(is.firstM).toBeCloseTo(was.firstM);
          // it gives back what it took of floors over their most
          else expect(is.firstM).toBeLessThanOrEqual(was.firstM + 1e-9);
        }
  });

  it('stays where the floors would come out under 2.6 m', () => {
    let kept = 0;
    for (const type of ALL)
      for (const garage of ['none', 'single'] as const)
        for (let floors = 1; floors <= 5; floors++)
          for (let roofM = 2.4; roofM < 22; roofM += 0.1) {
            // a CO of one floor is left alone, below
            if (type === 'CO' && floors === 1) continue;
            const r = record(type, { ...USUAL[type], floors, garage });
            const [was, is] = [false, true].map((partsTall) => levels(r, roofM, { partsTall }));
            if (is.floors > was.floors) expect(is.floorM).toBeGreaterThanOrEqual(2.6 - 1e-6);
            // two or more always have the room
            else if (is.floors === 1 && is.floorM >= 4) kept++;
            else if (is.floors > 1) expect(is.floorM).toBeLessThan(4);
          }
    expect(kept).toBeGreaterThan(20);
  });

  it('leaves a CO of one floor as it is', () => {
    const r = record('CO', { ...USUAL.CO, floors: 1 });
    for (let roofM = 3; roofM < 12; roofM += 0.1)
      expect(levels(r, roofM)).toEqual(levels(r, roofM, { partsTall: false }));
  });

  it('is parted on a corner side as on the main one, where that has the room', () => {
    const r = record('FCB', { floors: 3 });
    // the pavement there is higher, and its own two floors would do
    expect(levels(r, 10.9)).toMatchObject({ floors: 2 });
    const beside = levels(r, 10.9, { mainFloors: 3 });
    expect(beside).toMatchObject({ floors: 3, firstM: 3.1 });
    expect(beside.floorM).toBeCloseTo(2.6);
    expect(levels(r, 10.8, { mainFloors: 3 })).toEqual(levels(r, 10.8));
  });

  it('is never parted on a corner side into more than the main one has', () => {
    const r = record('FCB', { floors: 3 });
    // the pavement there is lower, and alone it would have three
    expect(levels(r, 11.4)).toMatchObject({ floors: 3 });
    expect(levels(r, 11.4, { mainFloors: 2 })).toEqual(levels(r, 11.4, { partsTall: false }));
    // no room for the main one's four, but for three
    expect(levels(r, 12.6, { mainFloors: 4 })).toMatchObject({ floors: 3 });
  });

  it('gives its rows to the wall, the bays and the balconies alike', () => {
    for (const type of ['FCB', 'MR', 'AP', 'SS', 'MB', 'PB'] as const) {
      const at = { roofM: 11.3, toLotLineM: 3 };
      const over = { floors: 3, garage: 'single' } as const;
      const [was, is] = [{ partsTall: false }, {}].map((o) => usual(type, over, at, o));
      expect([was.floors, is.floors], type).toEqual([2, 3]);
      expect([was.isParted, is.isParted], type).toEqual([false, true]);
      expect(windowFloors(is).length, type).toBe(windowFloors(was).length + 1);
      const heights = new Set(windowed(is).map(({ look }) => look.floorCm));
      expect(heights.size, type).toBe(1);
      expect([...heights][0], type).toBeLessThan(400);
    }
  });
});

describe('a front with too many triangles', () => {
  const flights = (f: Front): number => solidsWith(f, FRONT_KIND.steps).length;

  it('gives up what its type does not need before its stair', () => {
    const lost: string[] = [];
    let given = 0;
    for (const [type, needs] of [
      ['SS', 0],
      ['CT', 0],
      ['DH', 0],
      ['FC', 0],
      ['GB', 1]
    ] as const)
      for (const widthM of [6, 7.6, 9, 11, 13])
        for (const floors of [2, 3, 4])
          for (const bay of ['angled', 'square', 'round'] as const)
            for (const roof of ['gable', 'cornice', 'shaped', 'tile'] as const)
              for (const toLotLineM of [0.5, 2, 4]) {
                const at = { widthM, toLotLineM };
                const more = { ...UPPER, floors, bay, roof, garage: 'more' } as const;
                const most = usual(type, { ...more, bays: needs }, at);
                const f = usual(type, { ...more, bays: needs + 1 }, at);
                if (solidsWith(f, FRONT_KIND.bay).length <= needs) given++;
                if (flights(f) < flights(most))
                  lost.push(`${type} ${widthM} ${floors} ${bay} ${roof} ${toLotLineM}`);
              }
    expect(given).toBeGreaterThan(20);
    expect(lost).toEqual([]);
  });

  it('keeps the stair and porch of a CR', () => {
    const lost: string[] = [];
    for (const widthM of [6, 7.6, 9, 11, 13])
      for (const floors of [1, 2, 3])
        for (const garage of ['none', 'single', 'double'] as const)
          for (const toLotLineM of [0.5, 1, 2, 4]) {
            const f = usual('CR', { floors, garage }, { widthM, toLotLineM });
            const isPorch = f.add.some(
              (s) =>
                extent(s, 0)[1] - extent(s, 0)[0] >= 1.5 &&
                extent(s, 1)[1] === 0 &&
                extent(s, 2)[1] < 6
            );
            if (!flights(f) || !isPorch) lost.push(`${widthM} ${floors} ${garage} ${toLotLineM}`);
          }
    expect(lost).toEqual([]);
  });
});

describe('the dormer of a CR', () => {
  it('goes after the windows beside a garage', () => {
    const lost: string[] = [];
    let given = 0;
    const isDormer = (f: Front): boolean => solidsWith(f, FRONT_KIND.gable).length > 0;
    for (const widthM of [7.6, 9, 9.5, 10, 10.5, 11, 13])
      for (const floors of [2, 3])
        for (const toLotLineM of [1, 2, 4])
          for (const [climb, pavementM] of PAVEMENTS) {
            const over = { floors, garage: 'single', doorSide: 'centre' } as const;
            const at = { widthM, toLotLineM, roofM: 3 * floors, pavementM };
            if (!isDormer(usual('CR', over, at, { hasGroundWindows: false }))) continue;
            given++;
            if (!isDormer(usual('CR', over, at)))
              lost.push(`${widthM} m, ${floors} floors, ${toLotLineM}, ${climb}`);
          }
    expect(given).toBeGreaterThan(20);
    expect(lost).toEqual([]);
  });
});

describe('a corner side', () => {
  const corner = (
    over: Partial<FrontRecord> = {},
    at: Partial<FrontSite> = {},
    o?: Parameters<typeof frontOf>[2]
  ): Front => frontOf(record('FCB', over), site({ widthM: 21, corner: true, ...at }), o);
  const low = (f: Front) => windowed(f).filter(({ solid, face }) => extent(solid, 2, face)[0] < -9);

  it('has windows on its ground floor, about under every second column', () => {
    for (const [widthM, above, below] of [
      [4, 1, 1],
      [8, 2, 1],
      [13, 3, 1],
      [21, 5, 2],
      [25, 6, 3],
      [30, 7, 3]
    ]) {
      const f = corner({}, { widthM });
      const [ground, ...others] = low(f);
      expect(others).toEqual([]);
      const upper = windowed(f).filter((w) => w !== ground && w.face !== ground.face);
      expect(upper.map(({ look }) => look.columns)).toEqual([above]);
      expect(ground.look.columns).toBe(below);
      expect(ground.look.kind).toBe(FRONT_KIND.side);
      if (above % 2 === 0 || above === 1) continue;
      // each in line with one above
      const [from, to] = extent(ground.solid, 0, ground.face);
      const cell = widthM / above;
      for (let k = 0; k < below; k++) {
        const middle = from + ((k + 0.5) * (to - from)) / below;
        expect((middle / cell) % 1).toBeCloseTo(0.5);
      }
    }
  });

  it('has them only with a sill a metre over the pavement', () => {
    for (const climb of [0, 0.03, 0.08, -0.08, 0.2]) {
      const pavementM = (u: number): number => u * climb;
      for (const { solid, face, look } of low(corner({}, { pavementM }))) {
        const [from, to] = extent(solid, 0, face);
        const highM = Math.max(pavementM(from), pavementM(to));
        expect(look.zeroCm / 100 + 0.85).toBeGreaterThanOrEqual(highM + 1 - 0.011);
        expect(look.floorCm).toBeGreaterThanOrEqual(218);
      }
    }
    expect(low(corner({}, { pavementM: (u) => u * 0.08 })).length).toBe(1);
    // high at both ends: too little is left under the floor above
    const dip = (u: number): number => (Math.abs(u - 10.5) < 1 ? 0 : 1.5);
    expect(low(corner({}, { pavementM: dip }))).toEqual([]);
  });

  it('has none beside a shop, and none when it is to give them up', () => {
    expect(low(corner({ shop: true }))).toEqual([]);
    expect(corner().hasCornerWindows).toBe(true);
    const less = corner({}, {}, { hasCornerWindows: false });
    expect(low(less)).toEqual([]);
    expect(less.hasCornerWindows).toBe(false);
  });
});

describe('the types', () => {
  const { bay, garage, gable, shop, steps, awning, roof, modern, trim } = FRONT_KIND;

  it('puts a door up a stair for the types that say so, and for no other', () => {
    // an MR on a narrow front gives up its stair before a garage and its balconies
    const upper = {
      doorLevel: 'upper',
      stair: 'straight',
      entry: 'recessed',
      garage: 'none'
    } as const;
    const raised = ALL.filter(
      (type) =>
        ofKind(frontOf(record(type, { ...USUAL[type], ...upper }), site({ toLotLineM: 6 })), steps)
          .length
    );
    expect(raised).toEqual(ALL.filter((type) => RAISED_DOOR_TYPES.has(type)));
  });

  it('gives each type what its row of the table names', () => {
    const missing: string[] = [];
    const wants = (type: FrontType, what: string, isThere: boolean) => {
      if (!isThere) missing.push(`${type}: ${what}`);
    };
    const f = Object.fromEntries(ALL.map((type) => [type, usual(type)])) as Record<
      FrontType,
      Front
    >;
    const cornerless = (type: FrontType) => solidsWith(f[type], trim);
    /** A small roof over the door. */
    const isPorch = (s: KitSolid): boolean => {
      const [low, high] = extent(s, 2);
      return (
        high - low < 0.3 &&
        extent(s, 1)[1] - extent(s, 1)[0] > 0.8 &&
        low > 3 &&
        high < 8.7 &&
        s.faces.some((l) => l.kind === roof)
      );
    };

    wants('GB', 'one bay', solidsWith(f.GB, bay).length === 1);
    wants(
      'GB',
      'a gable over its bay',
      has(f.GB, gable) && reach(solidsWith(f.GB, gable), 1)[1] > reach(solidsWith(f.GB, bay), 1)[1]
    );
    wants('GB', 'a steep gable', extent(solidsWith(f.GB, gable)[0], 2)[1] > 9 + 0.35 * 7.6);
    wants('GB', 'a stair up to its door', has(f.GB, steps));
    wants('GB', 'a porch', f.GB.add.some(isPorch));

    wants('CT', 'one floor over a garage', windowFloors(f.CT).filter((z) => z < 5.5).length === 1);
    wants('CT', 'a garage', has(f.CT, garage));
    wants('CT', 'a stair', has(f.CT, steps));
    wants('CT', 'its roof', has(f.CT, gable));

    wants('FC', 'no bay', !has(f.FC, bay));
    wants(
      'FC',
      'no solid cornice',
      overRoof(f.FC, 9).length === 0 && cornerless('FC').length === 0
    );
    wants(
      'FC',
      'a wide window',
      windowed(f.FC).some(({ look }) => look.windowCm >= 220 && look.flags & FRONT_FLAG.wide)
    );
    wants(
      'FC',
      'few windows',
      windowed(f.FC).every(({ look }) => look.columns === 1)
    );

    wants(
      'SH',
      'a shop from the pavement',
      ofKind(f.SH, shop).some(({ look }) => look.zeroCm === 0)
    );
    wants('SH', 'an awning', has(f.SH, awning));
    wants(
      'SH',
      'bays above',
      solidsWith(f.SH, bay).length === 2 && reach(solidsWith(f.SH, bay), 2)[0] > 2.4
    );

    wants('DH', 'a gable', has(f.DH, gable));
    wants('DH', 'a hip', overRoof(usual('DH', { roof: 'hip' }), 6).length === 1);
    wants(
      'DH',
      'a porch',
      f.DH.add.some((s) => extent(s, 2)[1] - extent(s, 2)[0] < 0.3)
    );

    wants(
      'SS',
      'one wide window over the garage',
      windowed(f.SS).length === 1 &&
        windowed(f.SS)[0].look.columns === 1 &&
        windowed(f.SS)[0].look.windowCm >= 220
    );
    wants(
      'SS',
      'an arched entry',
      ofKind(f.SS, FRONT_KIND.door).some(({ look }) => look.flags & FRONT_FLAG.arch)
    );
    wants('SS', 'a straight stair', has(f.SS, steps));

    const [upper] = f.OG.add.filter((s) => extent(s, 1)[1] === 0 && extent(s, 2)[0] > 2);
    wants(
      'OG',
      'an upper floor 0.5 forward',
      Math.abs(extent(ofKind(f.OG, garage)[0].solid, 1)[1] + 0.5) < 0.01
    );
    wants(
      'OG',
      'a garage under it',
      extent(upper, 0)[0] < f.OG.garageU! && extent(upper, 0)[1] > f.OG.garageU!
    );
    const wing = f.OG.add.find(
      (s) => extent(s, 2)[1] < 4 && s.faces.some((l) => l.kind === FRONT_KIND.door)
    );
    wants(
      'OG',
      'a low wing with the door in it',
      wing !== undefined && extent(wing, 0)[1] <= extent(upper, 0)[0] + 1e-6
    );

    const planes = new Set(
      ofKind(f.PB, modern).map(({ solid, face }) => extent(solid, 1, face)[1].toFixed(2))
    );
    wants('PB', 'two planes', planes.size === 2);
    wants(
      'PB',
      'larger windows',
      windowed(f.PB).some(({ look }) => look.windowCm >= 180)
    );

    wants(
      'MB',
      'big panes',
      windowed(f.MB).every(({ look }) => look.kind === modern && look.windowCm >= 200)
    );
    wants(
      'MB',
      'decks',
      has(f.MB, trim) && windowed(f.MB).some(({ look }) => look.flags & FRONT_FLAG.rail)
    );

    wants('CO', 'a shop base on one floor', has(f.CO, shop) && windowFloors(f.CO).length === 0);
    const offices = usual('CO', { floors: 2 }, { widthM: 14 });
    wants(
      'CO',
      'plain wide windows',
      !has(offices, bay) &&
        !has(offices, shop) &&
        windowed(offices).some(({ look }) => look.windowCm >= 180)
    );
    wants(
      'CO',
      'one entry',
      ofKind(offices, FRONT_KIND.door).length > 0 && new Set(offices.cut).size === 1
    );

    wants(
      'CR',
      'a side gable',
      overRoof(f.CR, 7.5).some(
        (s) =>
          s.faces.filter((l) => l.kind === roof).length === 2 &&
          !s.faces.some((l) => l.kind === gable)
      )
    );
    wants('CR', 'one dormer', solidsWith(f.CR, gable).length === 1);
    wants('CR', 'a low stair', has(f.CR, steps));
    const deck = f.CR.add.filter((s) => extent(s, 1)[1] === 0 && extent(s, 2)[1] < 5);
    wants(
      'CR',
      'a porch across the front',
      deck.some((s) => extent(s, 0)[1] - extent(s, 0)[0] > 4.5)
    );
    expect(missing).toEqual([]);
  });

  it('hangs no awning nearer than a hand under what is over it', () => {
    let seen = 0;
    for (const type of ['SH', 'FCB', 'AP'] as const)
      for (const roofM of [6.2, 6.6, 7, 9, 9.6])
        for (const widthM of [6, 7.6, 12]) {
          const over = { bays: 2, shop: true, floors: 3, garage: 'none' } as const;
          const f = usual(type, over, { roofM, widthM });
          for (const shade of solidsWith(f, awning)) {
            const [from, to] = extent(shade, 0);
            for (const b of solidsWith(f, bay)) {
              if (extent(b, 0)[0] >= to || extent(b, 0)[1] <= from) continue;
              seen++;
              expect(extent(b, 2)[0] - extent(shade, 2)[1]).toBeGreaterThanOrEqual(0.25 - 1e-6);
            }
          }
        }
    expect(seen).toBeGreaterThan(10);
  });

  it('gives PB no cornice, bay, trim or awning, whatever its record says', () => {
    for (const over of [
      ...RECORDS,
      { shop: true, entry: 'porch', roof: 'cornice', bay: 'full', bays: 3 }
    ] as Partial<FrontRecord>[])
      for (const widthM of [5, 7.6, 14]) {
        const f = usual('PB', over, { widthM });
        for (const kind of [bay, trim, awning]) expect(ofKind(f, kind)).toEqual([]);
        for (const { look } of [...ofKind(f, FRONT_KIND.wall), ...ofKind(f, modern)])
          expect(look.flags & FRONT_FLAG.cornice).toBe(0);
      }
  });

  it('raises a street gable, hip or tile strip over a flat roof when the record says so', () => {
    for (const type of ['GB', 'CT', 'DH', 'OG', 'PB', 'SS'] as const)
      for (const [roofOf, leastM] of [
        ['gable', 0.8],
        ['hip', 0.8],
        ['tile', 0.3]
      ] as const) {
        const over = overRoof(usual(type, { roof: roofOf }, { roofM: 6 }), 6);
        expect(over, `${type} ${roofOf}`).toHaveLength(1);
        expect(extent(over[0], 2)[1]).toBeGreaterThanOrEqual(6 + leastM);
        expect(over[0].faces.some((l) => l.kind === gable)).toBe(roofOf === 'gable');
      }
  });

  it("adds no gable where today's roof already pitches to the street", () => {
    // eaves at 6 m, the ridge over the middle at 8.5
    const heightAt = (u: number): number => 8.5 - (2.5 * Math.abs(u - 3.8)) / 3.8;
    const gabled = { heightAt, endsAt: (): [number, number] => [0, 7.6] };
    for (const type of ['GB', 'CT', 'DH', 'PB'] as const) {
      const f = usual(type, { roof: 'gable' }, { roofM: 7.2, roof: gabled });
      // the front metre alone is closed under the same ridge
      const [end, ...others] = solidsWith(f, gable);
      expect(others).toEqual([]);
      expect(extent(end, 2)[1]).toBeCloseTo(8.6, 0);
      expect(extent(end, 1)[0]).toBeGreaterThanOrEqual(-f.setbackM - 0.11);
      for (const s of f.add) expect(extent(s, 2)[1]).toBeLessThan(8.5 + 0.25);
    }
    // up from the street to a ridge as high as the gable's would be
    const rising = {
      heightAt: (_: number, backM: number) => 6 + 0.55 * Math.min(backM, 7.5),
      endsAt: (): [number, number] => [0, 7.6]
    };
    const f = usual('DH', { roof: 'gable' }, { roofM: 6.1, roof: rising });
    expect(ofKind(f, gable)).toEqual([]);
    const [slope] = overRoof(f, 6.1);
    expect(extent(slope, 2)[1]).toBeCloseTo(6 + 0.55 * (f.setbackM + 0.1), 0);
  });

  it('keeps a roof part on the house, however its walls run', () => {
    const narrowing = (fromM: number) => ({
      heightAt: () => 9,
      endsAt: (backM: number): [number, number] => (backM < fromM ? [0, 7.6] : [2, 7.6])
    });
    const deep = usual('GB', {}, { roof: narrowing(4) });
    expect(extent(solidsWith(deep, gable)[0], 1)[0]).toBeGreaterThan(-4);
    expect(extent(solidsWith(deep, gable)[0], 1)[0]).toBeLessThan(-3);
    const shallow = usual('GB', {}, { roof: narrowing(1) });
    expect(extent(solidsWith(shallow, gable)[0], 1)[0]).toBeGreaterThan(-1.6);
    // nor before a neighbour's building
    const beside = usual('GB', {}, { roomLeftM: -2.5 });
    expect(extent(solidsWith(beside, gable)[0], 1)[1]).toBeLessThan(0);
  });

  it('draws no steps but one wedge', () => {
    for (const type of ALL)
      for (const garageOf of ['none', 'single'] as const) {
        const f = usual(type, { garage: garageOf, doorLevel: 'upper', stair: 'straight' });
        expect(ofKind(f, steps).length, type).toBeLessThanOrEqual(1);
      }
    for (const type of ['GB', 'CT', 'DH', 'SS', 'CR', 'FC'] as const)
      expect(ofKind(usual(type), steps), type).toHaveLength(1);
  });

  it('gives FC one small bay with a window in it, on one floor', () => {
    const f = usual('FC', { bay: 'square', bays: 1 });
    const [oriel, ...others] = solidsWith(f, bay);
    expect(others).toEqual([]);
    expect(extent(oriel, 2)[1] - extent(oriel, 2)[0]).toBeLessThan(3);
    const [front] = windowed(f).filter(({ solid }) => solid === oriel);
    expect(front.look.columns).toBe(1);
    // a floor as high as the whole of it, or none is drawn
    expect(front.look.topCm).toBeGreaterThanOrEqual(front.look.floorCm);
  });

  it('gives a shop glass on its own pavement, and no shop to a floor under it', () => {
    const f = usual('SH', { bays: 3 }, { widthM: 20, pavementM: (u) => u / 20 });
    const fronts = ofKind(f, shop);
    expect(fronts.length).toBeGreaterThan(1);
    for (const { solid, face, look } of fronts) {
      const [left, right] = extent(solid, 0, face);
      expect(right - left).toBeLessThanOrEqual(7.5 + 1e-6);
      expect(look.zeroCm / 100).toBeCloseTo((left + right) / 40, 1);
    }
  });
});
