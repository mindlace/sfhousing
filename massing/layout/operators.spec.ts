import { describe, expect, it } from 'vitest';
import type { Pt, Ring } from '../geom/frame';
import { area, difference } from '../geom/rings';
import { sideCoords } from '../sides/coords';
import { labelSides } from '../sides/label';
import type { LabelledLot, Side, SideLabel } from '../sides/types';
import {
  cornerLot,
  curvedLot,
  flatironLot,
  lotOf,
  partStreetFrontLot,
  rect,
  rowLot,
  slantedBackLot,
  type FixtureLot
} from '../test/fixtures';
import { band, innerRect, remainder, repeatAlong, setBack } from './operators';

const row = labelSides(lotOf(rowLot()));
const sideOf = (lot: LabelledLot, label: SideLabel): Side =>
  lot.sides.find((s) => s.label === label)!;
const streetOf = (lot: LabelledLot): Side => sideOf(lot, 'street');
const rearOf = (lot: LabelledLot): Side => sideOf(lot, 'rear');

const s30: FixtureLot = {
  id: 's30',
  outer: rect(0, 0, 30, 20),
  rings: [rect(0, 0, 30, 20)],
  areaM2: 600,
  streetSides: [true, false, false, false]
};
const side30m = streetOf(labelSides(lotOf(s30)));

/** The largest `inM` over the band's points, measured from the street side. */
const maxInDistance = (lot: LabelledLot, g: Ring[]): number => {
  const street = streetOf(lot);
  return Math.max(...g.flat().map((p: Pt) => sideCoords(street, p).inM));
};

describe('layout operators', () => {
  it('bands a straight street side 14 m deep', () => {
    const g = band(row, streetOf(row), { fromM: 0, toM: 7.6, inM: 0, depthM: 14 });
    expect(area(g)).toBeCloseTo(7.6 * 14, 0);
  });

  it('bands part of a side, set in from it', () => {
    const g = band(row, streetOf(row), { fromM: 2, toM: 6, inM: 3, depthM: 5 });
    expect(area(g)).toBeCloseTo(4 * 5, 2);
    const ys = g.flat().map((p) => p[1]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([3, 8]);
  });

  it('follows a curved street with its inner edge', () => {
    const curved = labelSides(lotOf(curvedLot()));
    const street = streetOf(curved);
    const g = band(curved, street, { fromM: 0, toM: street.lengthM, inM: 0, depthM: 10 });
    // the lot is inside a 40 m arc of 40 degrees: the ground between radii 40 and 30 is
    // 40/360 of the ring's area (the brief's ratio to length * depth is 35/40, not 1)
    const ring = (Math.PI * (40 * 40 - 30 * 30) * 40) / 360;
    expect(Math.abs(area(g) / ring - 1)).toBeLessThan(0.05);
    expect(maxInDistance(curved, g)).toBeLessThan(10.3);
  });

  it('keeps a flatiron band inside the lot with no spike at the acute corner', () => {
    const flat = labelSides(lotOf(flatironLot()));
    const g = band(flat, flat.sides[0], {
      fromM: 0,
      toM: flat.sides[0].lengthM,
      inM: 0,
      depthM: 12
    });
    expect(area(g)).toBeGreaterThan(0);
    expect(area(difference(g, [flat.lot.outer]))).toBeLessThan(0.01);
  });

  it('sets back the rear 8 m', () => {
    expect(area(setBack(row, new Map([[rearOf(row).index, 8]])))).toBeCloseTo(7.6 * (30.5 - 8), 1);
  });

  it('sets back several sides, the strips meeting at the corner', () => {
    const corner = labelSides(lotOf(cornerLot()));
    const streets = corner.sides.filter((s) => s.label === 'street');
    const depths = new Map(streets.map((s) => [s.index, 4]));
    expect(area(setBack(corner, depths))).toBeCloseTo(46 * 56, 1);
  });

  it('takes nothing from a neighbour that is not set back, collinear or not', () => {
    const part = labelSides(lotOf(partStreetFrontLot(8)));
    const street = streetOf(part);
    expect(area(setBack(part, new Map([[street.index, 4]])))).toBeCloseTo(600 - 8 * 4, 1);
    const slanted = labelSides(lotOf(slantedBackLot(30)));
    const second = slanted.sides[1];
    const strip = band(slanted, second, { fromM: 0, toM: second.lengthM, inM: 0, depthM: 3 });
    expect(area(setBack(slanted, new Map([[second.index, 3]])))).toBeCloseTo(
      area(slanted.lot.rings) - area(strip),
      3
    );
  });

  it('leaves no sliver at the corner of two set-back sides on a slanted lot', () => {
    const slanted = labelSides(lotOf(slantedBackLot(30)));
    const depths = new Map(slanted.sides.map((s) => [s.index, 2]));
    const left = setBack(slanted, depths);
    // everything left is at least 2 m from every side: eroding by 1.99 m leaves it whole
    expect(area(left)).toBeGreaterThan(0);
    for (const side of slanted.sides) {
      for (const p of left.flat()) {
        expect(sideCoords(side, p).inM).toBeGreaterThan(2 - 0.05);
      }
    }
  });

  it('returns a region of its own when there is nothing to take away', () => {
    expect(setBack(row, new Map())).toEqual(row.lot.rings);
    expect(setBack(row, new Map())[0]).not.toBe(row.lot.rings[0]);
    expect(remainder(row, [])).toEqual(row.lot.rings);
    expect(remainder(row, [])[0]).not.toBe(row.lot.rings[0]);
  });

  it('fits a tower plate parallel to the street, or says it cannot', () => {
    const plate = innerRect([row.lot.outer], streetOf(row), { widthM: 6, depthM: 10 }, [3.8, 15])!;
    expect(area([plate])).toBeCloseTo(60, 3);
    expect(
      innerRect([row.lot.outer], streetOf(row), { widthM: 9, depthM: 10 }, [3.8, 15])
    ).toBeNull();
  });

  it('moves a plate as little as it must to fit', () => {
    const plate = innerRect([row.lot.outer], streetOf(row), { widthM: 6, depthM: 10 }, [0, 0])!;
    const xs = plate.map((p) => p[0]);
    const ys = plate.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(0, 2);
    expect(Math.max(...xs)).toBeCloseTo(6, 2);
    expect(Math.min(...ys)).toBeCloseTo(0, 2);
    expect(Math.max(...ys)).toBeCloseTo(10, 2);
  });

  it('fits a plate in a region with a court, outside the court', () => {
    const region = difference([rect(0, 0, 40, 40)], [rect(10, 10, 30, 30)]);
    const plate = innerRect(region, streetOf(row), { widthM: 6, depthM: 6 }, [20, 20])!;
    expect(plate).not.toBeNull();
    expect(area(difference([plate], region))).toBeLessThan(0.01);
  });

  it('repeats three wings symmetric about the side middle', () => {
    // 3 × 4 m + 2 × 5 m = 22 m, centred on 30 m: starts at 4
    expect(repeatAlong(side30m, 3, 4, 5)).toEqual([
      { fromM: 4, toM: 8 },
      { fromM: 13, toM: 17 },
      { fromM: 22, toM: 26 }
    ]);
  });

  it('leaves the court open as remainder', () => {
    const lot = labelSides(lotOf(cornerLot()));
    const ring = [rect(5, 5, 45, 55)];
    const hole = [rect(15, 15, 35, 45)];
    expect(area(remainder(lot, [difference(ring, hole)]))).toBeCloseTo(
      3000 - (40 * 50 - 20 * 30),
      1
    );
  });
});
