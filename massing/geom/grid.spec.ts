import { describe, expect, it } from 'vitest';
import { cornerLot, courtBuilding, podiumTower, rowLot, skewLot, wedgeLot } from '../test/fixtures';
import { CELL_M, gridFloorAreaM2, rasterize, storiesOf, type HeightGrid } from './grid';
import type { Ring } from './frame';
import { boxesToMassing } from './massing';

const allFinite = (g: HeightGrid): boolean =>
  [g.top, g.toStreet, g.toSide, g.toRear].every((values) => values.every(Number.isFinite));

const at = (g: HeightGrid, i: number, j: number): number => j * g.nx + i;

describe('stories', () => {
  it('gives stories 0 under 2.4 m, 1 at 3 m, 3 at 9.3 m', () => {
    expect(storiesOf(0)).toBe(0);
    expect(storiesOf(2.39)).toBe(0);
    expect(storiesOf(2.4)).toBe(1); // round(1.2 / 3.1) = 0, raised to 1
    expect(storiesOf(3)).toBe(1); // round(1.8 / 3.1) = round(0.58) = 1
    expect(storiesOf(9.3)).toBe(3); // round(8.1 / 3.1) = round(2.61) = 3
    expect(storiesOf(15.5)).toBe(5); // round(14.3 / 3.1) = round(4.61) = 5
    expect(storiesOf(60)).toBe(19); // round(58.8 / 3.1) = round(18.97) = 19
  });
});

describe('the 1 m raster', () => {
  it('uses 1 m cells', () => {
    expect(CELL_M).toBe(1);
  });

  it('rasterizes a court as open cells enclosed by built ones', () => {
    const lot = cornerLot();
    const g = rasterize(
      boxesToMassing(lot.rings, courtBuilding(), lot.rings),
      lot.outer,
      lot.streetSides
    );
    expect([g.nx, g.ny]).toEqual([50, 60]);
    let open = 0;
    let enclosed = 0;
    for (let j = 0; j < g.ny; j++) {
      for (let i = 0; i < g.nx; i++) {
        const k = at(g, i, j);
        expect(g.inLot[k]).toBe(1);
        if (g.stories[k] > 0) continue;
        open++;
        // walking out along each axis meets a built cell before the grid ends
        const steps: [number, number][] = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1]
        ];
        const walled = steps.every(([di, dj]) => {
          for (
            let x = i + di, y = j + dj;
            x >= 0 && x < g.nx && y >= 0 && y < g.ny;
            x += di, y += dj
          )
            if (g.stories[at(g, x, y)] > 0) return true;
          return false;
        });
        if (walled) enclosed++;
      }
    }
    // the court is x 12 to 38, y 12 to 48: 26 × 36 = 936 cells, every one walled in
    expect(open).toBe(936);
    expect(enclosed).toBe(936);
    expect(g.stories[at(g, 25, 30)]).toBe(0);
    expect(g.stories[at(g, 25, 5)]).toBe(5);
    expect(g.top[at(g, 25, 5)]).toBeCloseTo(15.5, 5);
    // 3,000 − 936 = 2,064 built cells at 5 stories
    expect(gridFloorAreaM2(g)).toBe(10320);
  });

  it('samples a podium and tower by cell centre', () => {
    const lot = cornerLot();
    const g = rasterize(
      boxesToMassing(lot.rings, podiumTower(), lot.rings),
      lot.outer,
      lot.streetSides
    );
    expect(g.stories[at(g, 20, 20)]).toBe(19);
    expect(g.stories[at(g, 40, 50)]).toBe(4); // round(11.2 / 3.1) = round(3.61) = 4
    // 2,600 podium cells × 4 + 400 tower cells × 19 = 10,400 + 7,600
    expect(gridFloorAreaM2(g)).toBe(18000);
  });

  it('measures toStreet from street sides only', () => {
    const lot = cornerLot(); // streets on y = 0 and x = 0; sides on x = 50 and y = 60
    const g = rasterize({ columns: [] }, lot.outer, lot.streetSides);
    // cell (10, 40), centre (10.5, 40.5)
    expect(g.toStreet[at(g, 10, 40)]).toBeCloseTo(10.5, 5);
    expect(g.toSide[at(g, 10, 40)]).toBeCloseTo(19.5, 5); // 60 − 40.5, nearer than 50 − 10.5
    expect(g.toRear[at(g, 10, 40)]).toBeCloseTo(19.5, 5);
    // cell (45, 2), centre (45.5, 2.5)
    expect(g.toStreet[at(g, 45, 2)]).toBeCloseTo(2.5, 5);
    expect(g.toSide[at(g, 45, 2)]).toBeCloseTo(4.5, 5);
    expect(g.toRear[at(g, 45, 2)]).toBeCloseTo(57.5, 5);

    const row = rowLot(); // the street on the front only
    const r = rasterize({ columns: [] }, row.outer, row.streetSides);
    expect(r.toStreet[at(r, 0, 20)]).toBeCloseTo(20.5, 5); // not 0.5 to the side lot line
    expect(r.toSide[at(r, 0, 20)]).toBeCloseTo(0.5, 5);
  });

  it('gives the lot diagonal where no street side exists', () => {
    const row = rowLot();
    const g = rasterize({ columns: [] }, row.outer, [false, false, false, false]);
    // √(7.6² + 30.5²) = √(57.76 + 930.25) = √988.01 = 31.433
    expect(g.toStreet[at(g, 3, 3)]).toBeCloseTo(31.433, 3);
    expect(g.toSide[at(g, 3, 3)]).toBeCloseTo(3.5, 5); // centre (3.5, 3.5) to x = 0
    expect(allFinite(g)).toBe(true);
  });

  it('gives the lot diagonal where every side is a street', () => {
    const row = rowLot();
    const g = rasterize({ columns: [] }, row.outer, [true, true, true, true]);
    expect(g.toSide[at(g, 3, 3)]).toBeCloseTo(31.433, 3);
    expect(g.toStreet[at(g, 3, 3)]).toBeCloseTo(3.5, 5);
    expect(g.toRear[at(g, 3, 3)]).toBeCloseTo(27, 5); // the rear is still the side at y = 30.5
    expect(allFinite(g)).toBe(true);
  });

  it('refuses a height that is not a number', () => {
    const row = rowLot();
    const columns = [{ rings: [row.outer], topM: Number.NaN }];
    expect(() => rasterize({ columns }, row.outer, row.streetSides)).toThrow(/height/);
    const vertex = [
      {
        rings: [
          [
            [0, 0],
            [5, 0],
            [Number.NaN, 5]
          ] as Ring
        ],
        topM: 9.3
      }
    ];
    expect(() => rasterize({ columns: vertex }, row.outer, row.streetSides)).toThrow(/vertex/);
  });

  it('refuses a lot vertex that is not a number', () => {
    const row = rowLot();
    const outer: Ring = [
      [0, 0],
      [7.6, 0],
      [7.6, Number.NaN],
      [0, 30.5]
    ];
    expect(() => rasterize({ columns: [] }, outer, row.streetSides)).toThrow(/lot vertex/);
  });

  it('takes the rear as the side farthest from the front on a wedge', () => {
    const lot = wedgeLot(); // rear (46, 34) → (0, 50)
    const g = rasterize({ columns: [] }, lot.outer, lot.streetSides);
    // centre (0.5, 0.5) to the line through the rear: |(−46)(−33.5) − 16(−45.5)| / |(−46, 16)|
    // = 2,269 / 48.703 = 46.588, and its foot (15.8, 44.5) lies on the segment
    expect(g.toRear[at(g, 0, 0)]).toBeCloseTo(46.588, 2);
    expect(g.toStreet[at(g, 0, 0)]).toBeCloseTo(0.5, 5);
  });

  it('counts a cell in the lot by its centre on a lot not square to the cells', () => {
    const lot = skewLot(); // each row of centres spans exactly 40 m of the parallelogram
    const g = rasterize({ columns: [] }, lot.outer, lot.streetSides);
    expect([g.nx, g.ny]).toEqual([58, 35]);
    expect(g.inLot.reduce((s, v) => s + v, 0)).toBe(1400);
    expect(g.inLot[at(g, 0, 34)]).toBe(0); // (0.5, 34.5) lies left of the side at x = 17.6
    expect(g.toStreet[at(g, 0, 34)]).toBe(0);
    expect(gridFloorAreaM2(g)).toBe(0);
  });

  it('refuses a lot outside its frame', () => {
    const lot = rowLot();
    const moved = lot.outer.map(([x, y]) => [x - 5, y] as [number, number]);
    expect(() => rasterize({ columns: [] }, moved, lot.streetSides)).toThrow(/frame/);
    expect(() => rasterize({ columns: [] }, lot.outer, [true])).toThrow(/street/);
  });
});
