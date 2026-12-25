import { describe, expect, it } from 'vitest';
import {
  FRONT_DRAWN,
  FRONT_FLAG,
  FRONT_KIND,
  writeWall,
  type FrontFace
} from '../../src/lib/data/front-faces';
import { FRONT_KIT } from '../front-kit-config';
import type { FrontSite } from '../lib/front-kit/frame';
import type { Front, KitSolid } from '../lib/front-kit/parts';
import { frontOf } from '../lib/front-kit/types';
import type { FrontRecord, FrontType } from '../lib/fronts/record';
import { loadLibrary } from '../lib/towers/join';
import { extent, extentPast, leastGap, openEdges, trianglesOf, volumeOf } from './front-solids';

const TYPES = ['FCB', 'AP', 'MR'] as const;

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
  it.each(TYPES)('%s fits its site', (type) => {
    const faults: string[] = [];
    const bytes = new DataView(new ArrayBuffer(16));
    for (const widthM of [5, 7.6, 12])
      for (let floors = 1; floors <= (type === 'AP' ? 6 : 4); floors++)
        for (const [slope, pavementM] of PAVEMENTS)
          for (const over of RECORDS)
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
                if (u0 < -1e-9 || u1 > widthM + 1e-9) fault(`from ${u0} to ${u1}`);
              }
              for (const solid of f.add) {
                const isStair = solid.faces.some((l) => l.kind === FRONT_KIND.steps);
                const [, out] = extent(solid, 1);
                if (out > (isStair ? 3 : 1)) fault(`${out} m out`);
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
      expect(windowed(f)).toHaveLength(1);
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

  it('refuses a site that is not in numbers, and a type it has no kit for', () => {
    expect(() => frontOf(record('FCB'), site({ roofM: NaN }))).toThrow(/roof/);
    expect(() => frontOf(record('AP'), site({ pavementM: () => NaN }))).toThrow(/pavement/);
    expect(() => frontOf(record('MR'), site({ widthM: 0 }))).toThrow(/width/);
    expect(() => frontOf(record('GB'), site())).toThrow('no kit for GB');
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

  it.each(TYPES)('%s joins to a body into one closed solid', async (type) => {
    const { Manifold, Mesh64 } = await loadLibrary();
    const sites = [
      site({ toLotLineM: 0.5 }),
      site({ widthM: 5, toLotLineM: 2, pavementM: (u) => u / 6 }),
      site({ widthM: 12, toLotLineM: 0, pavementM: (u) => -u / 4, roomRightM: -1 })
    ];
    for (const [over, s] of RECORDS.flatMap((o) => sites.map((at) => [o, at] as const))) {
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
