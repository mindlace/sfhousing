import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { boxesToMassing, solidsToMassing, type Box, type Massing } from '../geom/massing';
import type { Lot } from '../population/types';
import {
  cornerLot,
  courtBuilding,
  podiumTower,
  rect,
  rowLot,
  skewLot,
  slab,
  wedgeLot,
  type FixtureLot
} from '../test/fixtures';
import sample from '../test/sample.json';
import { measureBuilding } from './index';
import { MEASURES, type Measures } from './registry';

interface SampleBuilding {
  massing: Massing;
  lot: Lot;
  homesRoll: number;
}
const asLot = (f: FixtureLot): Lot => ({ ...f, neighbours: { columns: [] } }) as unknown as Lot;
const measure = (f: FixtureLot, boxes: Box[], homes = 10): Measures =>
  measureBuilding(boxesToMassing(f.rings, boxes, f.rings), asLot(f), homes);
const plain = (outer: Ring): FixtureLot => ({
  id: 'plain',
  outer,
  rings: [outer],
  areaM2: 200,
  streetSides: [true, false, false, false]
});
/** 10 m wide, 20 m deep, the street on the front: 200 cells. */
const narrow = (): FixtureLot => plain(rect(0, 0, 10, 20));
const tall = (): FixtureLot => plain(rect(0, 0, 10, 30));

describe('the lot measures', () => {
  it('measures a full-lot slab: coverage near 1, one roof level, nothing enclosed', () => {
    const x = measure(narrow(), [{ ring: null, baseM: 0, topM: 9.3 }]);
    // 9.3 m is round((9.3 - 1.2) / 3.1) = 3 stories on every one of the 200 cells
    expect(x.coverage).toBe(1);
    expect(x.floorAreaRatio).toBe(3);
    expect(x.topStories).toBe(3);
    expect(x.meanStories).toBe(3);
    expect(x.roofLevels).toBe(1);
    expect(x.enclosedCourt).toBe(0);
    expect(x.upperShare).toBe(1);
    expect(x.crownShare).toBe(1);
    expect(x.stepPerArea).toBe(0);
    // every band is built through: the bands hold 0 to 7, 7 to 14 and 14 to 21 m, and the rear
    // is beyond 0.7 of the farthest centre, 19.5 m
    expect([x.builtNearStreet, x.builtMiddle, x.builtDeep, x.builtRear]).toEqual([1, 1, 1, 1]);
    // a 10 × 20 m rectangle: 60 m of wall over 4 sqrt(200); the estimate is within 4% (corners and the 2.5% angle error)
    expect(x.wallPerArea).toBeGreaterThan((15 / Math.sqrt(200)) * 0.96);
    expect(x.wallPerArea).toBeLessThan((15 / Math.sqrt(200)) * 1.04);
    // the built ground is its own hull
    expect(x.hullFill).toBeCloseTo(1, 10);
    expect(x.logLotArea).toBeCloseTo(Math.log(200), 10);
    expect(x.logHomes).toBeCloseTo(Math.log(10), 10);
  });

  it('finds the enclosed court of a perimeter block', () => {
    const f = cornerLot();
    const x = measure(f, courtBuilding());
    // the court is 26 × 36 = 936 cells of 3,000; the bars are 15.5 m, 5 stories
    expect(x.enclosedCourt).toBeCloseTo(936 / 3000, 10);
    expect(x.coverage).toBeCloseTo(2064 / 3000, 10);
    expect(x.floorAreaRatio).toBeCloseTo((5 * 2064) / 3000, 10);
    expect(x.roofLevels).toBe(1);
    // an open yard to the street is not a court
    const yard = measure(f, [
      { ring: rect(0, 12, 50, 60), baseM: 0, topM: 15.5 },
      { ring: rect(0, 0, 12, 12), baseM: 0, topM: 15.5 }
    ]);
    expect(yard.enclosedCourt).toBe(0);
  });

  it('measures a podium tower: two roof levels, a small crown share', () => {
    const x = measure(cornerLot(), podiumTower());
    // podium 12.4 m is 4 stories, tower 60 m is 19; the tower is 400 of 3,000 built cells
    expect(x.topStories).toBe(19);
    expect(x.roofLevels).toBe(2);
    expect(x.meanStories).toBeCloseTo((2600 * 4 + 400 * 19) / 3000, 10);
    expect(x.crownShare).toBeCloseTo(400 / 3000, 10);
    expect(x.upperShare).toBeCloseTo(400 / 3000, 10);
    // the tower's edge is a step of 80 m on top of a 220 m wall
    expect(x.stepPerArea).toBeGreaterThan((80 / Math.sqrt(3000)) * 0.95);
    expect(x.stepPerArea).toBeLessThan((80 / Math.sqrt(3000)) * 1.05);
  });

  it('measures a set-back front as less built near the street', () => {
    const front = measure(tall(), [{ ring: rect(0, 0, 10, 10), baseM: 0, topM: 9.3 }]);
    const back = measure(tall(), [{ ring: rect(0, 10, 10, 20), baseM: 0, topM: 9.3 }]);
    // cell centres sit at j + 0.5 from the street: bands are rows 0 to 6, 7 to 13, 14 to 20
    expect(front.builtNearStreet).toBe(1);
    expect(back.builtNearStreet).toBe(0);
    expect(back.builtMiddle).toBeCloseTo(4 / 7, 10); // rows 10 to 13
    expect(back.builtDeep).toBeCloseTo(6 / 7, 10); // rows 14 to 19 of 14 to 20
    expect(back.builtRear).toBe(0); // rear is beyond 0.7 × 29.5 = 20.65: rows 21 and up
    expect(front.builtMiddle).toBeCloseTo(3 / 7, 10); // rows 7 to 9 of 7 to 13
  });

  it('measures the same building alike on a lot turned by 37 degrees', () => {
    const turn = (ring: Ring, shift: [number, number]): Ring => {
      const c = Math.cos((37 * Math.PI) / 180);
      const s = Math.sin((37 * Math.PI) / 180);
      return ring.map(([x, y]) => [x * c - y * s + shift[0], x * s + y * c + shift[1]]);
    };
    const upright = plain(rect(0, 0, 30, 40));
    upright.areaM2 = 1200;
    const body: Box[] = [
      { ring: rect(4, 4, 26, 36), baseM: 0, topM: 12.4 },
      { ring: rect(4, 20, 26, 36), baseM: 12.4, topM: 18.6 }
    ];
    const shift: [number, number] = [40 * Math.sin((37 * Math.PI) / 180), 0];
    const turned = plain(turn(upright.outer, shift));
    turned.areaM2 = 1200;
    const a = measure(upright, body);
    const b = measure(
      turned,
      body.map((box) => ({ ...box, ring: turn(box.ring!, shift) }))
    );
    for (const m of MEASURES) {
      if (m.kind !== 'lot' || m.id === 'logLotArea') continue;
      const tolerance = Math.max(0.02, 0.05 * Math.abs(a[m.id]));
      expect(Math.abs(a[m.id] - b[m.id]), `${m.id}: ${a[m.id]} against ${b[m.id]}`).toBeLessThan(
        tolerance
      );
    }
  });

  describe('how full the outline is', () => {
    /** 40 × 50 m, the street on the front: room for each shape below, in line with the grid. */
    const open = (): FixtureLot => ({ ...plain(rect(0, 0, 40, 50)), areaM2: 2000 });
    const fill = (f: FixtureLot, rings: Ring[]): number =>
      measure(
        f,
        rings.map((ring) => ({ ring, baseM: 0, topM: 12.4 }))
      ).hullFill;

    it('reads a rectangle in line with the grid as full', () => {
      // 22 × 32 m: the outline is its own hull, 704 m² over 704 m²
      expect(fill(open(), [rect(4, 4, 26, 36)])).toBeCloseTo(1, 10);
    });

    it('hardly moves for a 0.15 m saw-tooth along one wall', () => {
      // teeth 0.15 m deep every 1 m up the 32 m right wall: about 2.4 m² more built and 4.8 m²
      // more hull, 706.4 / 708.8 = 0.997 against 1
      const teeth: Ring = [[4, 4]];
      for (let y = 4; y < 36; y += 1) teeth.push([26, y], [26.15, y + 0.5], [26, y + 1]);
      teeth.push([4, 36]);
      const sawn = fill(open(), [teeth]);
      expect(Math.abs(sawn - fill(open(), [rect(4, 4, 26, 36)]))).toBeLessThan(0.02);
    });

    it('reads an L as part full', () => {
      // a 26 × 12 m bar and a 10 × 24 m wing: 312 + 240 = 552 m² built. The hull runs
      // (2, 2), (28, 2), (28, 14), (12, 38), (2, 38): by the shoelace, from (2, 2),
      // 26·12 + (26·36 − 10·12) + 10·36 = 312 + 816 + 360 = 1,488, half is 744 m². 552 / 744
      expect(fill(open(), [rect(2, 2, 28, 14), rect(2, 14, 12, 38)])).toBeCloseTo(552 / 744, 10);
    });

    it('counts an enclosed court as not built', () => {
      // a 30 × 40 m block round a 14 × 24 m court: 1,200 − 336 = 864 m² built, hull 1,200 m²
      const x = measure(
        open(),
        [rect(5, 5, 35, 13), rect(5, 37, 35, 45), rect(5, 13, 13, 37), rect(27, 13, 35, 37)].map(
          (ring) => ({ ring, baseM: 0, topM: 12.4 })
        )
      );
      expect(x.enclosedCourt).toBeCloseTo(336 / 2000, 10);
      expect(x.hullFill).toBeCloseTo(864 / 1200, 10);
    });

    it('reads two buildings on one lot by the hull round both', () => {
      // 8 × 10 m and 10 × 6 m: 140 m² built. The hull runs (2, 2), (10, 2), (26, 6), (26, 12),
      // (2, 12); (16, 6) falls inside it (the lower chain turns right there). From (2, 2):
      // 8·4 + (24·10 − 24·4) + 24·10 = 32 + 144 + 240 = 416, half is 208 m². 140 / 208
      const lot = { ...plain(rect(0, 0, 30, 20)), areaM2: 600 };
      expect(fill(lot, [rect(2, 2, 10, 12), rect(16, 6, 26, 12)])).toBeCloseTo(140 / 208, 10);
    });

    it('gives 0 with no building on the lot', () => {
      expect(fill(open(), [])).toBe(0);
    });
  });

  it('gives the same measures for the same massing given as boxes or as solids', () => {
    const f = cornerLot();
    const byBoxes = measure(f, podiumTower());
    const bySolids = measureBuilding(
      solidsToMassing([
        { ring: f.outer, bottomM: 0, topM: 12.4, stories: 4 },
        { ring: rect(10, 10, 30, 30), bottomM: 12.4, topM: 60, stories: 15 }
      ]),
      asLot(f),
      10
    );
    expect(bySolids).toEqual(byBoxes);
  });

  it('gives a finite number for every measure of the sample and of odd cases', () => {
    const cases: [Massing, Lot, number][] = (sample.buildings as unknown as SampleBuilding[]).map(
      (b) => [b.massing, b.lot, b.homesRoll]
    );
    expect(cases.length).toBeGreaterThan(5);
    const tiny = plain(rect(0, 0, 5, 5));
    const fixtures: [Massing, Lot, number][] = [
      [{ columns: [] }, asLot(rowLot()), 1],
      [{ columns: [] }, asLot(tiny), 0],
      [
        boxesToMassing(tiny.rings, [{ ring: null, baseM: 0, topM: 6.2 }], tiny.rings),
        asLot(tiny),
        3
      ],
      [boxesToMassing(rowLot().rings, slab(), rowLot().rings), asLot(rowLot()), 4],
      [boxesToMassing(wedgeLot().rings, podiumTower(), wedgeLot().rings), asLot(wedgeLot()), 90],
      [boxesToMassing(skewLot().rings, courtBuilding(), skewLot().rings), asLot(skewLot()), 20],
      [
        boxesToMassing(cornerLot().rings, courtBuilding(), cornerLot().rings),
        asLot({ ...cornerLot(), streetSides: [true, true, true, true] }),
        30
      ]
    ];
    for (const [m, lot, homes] of [...cases, ...fixtures]) {
      const x = measureBuilding(m, lot, homes);
      for (const def of MEASURES)
        expect(Number.isFinite(x[def.id]), `${lot.id} ${def.id}: ${x[def.id]}`).toBe(true);
    }
  });
});
