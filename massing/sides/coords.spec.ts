import { describe, expect, it } from 'vitest';
import type { Pt } from '../geom/frame';
import { pointInRing } from '../geom/rings';
import {
  arcLot,
  bentLot,
  diagonalThroughLot,
  flaggedWallLot,
  joggedWallLot,
  nearlyStraightFrontLot,
  partStreetFrontLot,
  shortFlaggedPieceLot,
  smallCornerLot,
  splitStreetLot,
  bumpLot,
  chamferedNarrowLot,
  cornerLot,
  curved90Lot,
  curvedLot,
  diagonalBackLot,
  flagLot,
  flatironLot,
  kiteLot,
  lShapeLot,
  lotOf,
  narrowCornerLot,
  roundedCornerLot,
  rowLot,
  sCurveLot,
  slantedBackLot,
  spikeLot,
  steppedFrontLot,
  tabLot,
  throughLot
} from '../test/fixtures';
import { ROUND_TRIP_TOLERANCE_M, nearestSide, sideCoords, sidePoint, sidePoints } from './coords';
import { labelSides } from './label';
import type { Side } from './types';

describe('side coordinates', () => {
  it('round-trips a point through side coordinates, on a curve too', () => {
    const side = labelSides(lotOf(curvedLot())).sides.find((s) => s.label === 'street')!;
    const p = sidePoint(side, { alongM: 12, inM: 4 });
    const back = sideCoords(side, p);
    expect(back.alongM).toBeCloseTo(12, 6);
    expect(back.inM).toBeCloseTo(4, 6);
  });

  it('measures along from the first point and in from the side, inward positive', () => {
    const front = labelSides(lotOf(rowLot())).sides[0];
    const inside = sideCoords(front, [3, 5]);
    expect(inside.alongM).toBeCloseTo(3, 9);
    expect(inside.inM).toBeCloseTo(5, 9);
    expect(inside.inDomain).toBe(true);
    expect(sideCoords(front, [3, -2]).inM).toBeCloseTo(-2, 9);
  });

  it('projects a point beyond an end on the end segment line', () => {
    const front = labelSides(lotOf(rowLot())).sides[0];
    expect(sideCoords(front, [-2, 1]).alongM).toBeCloseTo(-2, 9);
    expect(sideCoords(front, [10, 1]).alongM).toBeCloseTo(10, 9);
  });

  it('finds the nearest side', () => {
    const { sides } = labelSides(lotOf(rowLot()));
    expect(nearestSide(sides, [3, 0.5]).role).toBe('front');
    expect(nearestSide(sides, [3, 30]).role).toBe('back');
    expect(nearestSide(sides, [7.4, 15]).role).toBe('right');
  });

  it('measures inward from either winding of the ring', () => {
    const lot = lotOf(rowLot());
    const outer = [...lot.outer].reverse();
    const clockwise = { ...lot, outer, rings: [outer], streetSides: [false, false, true, false] };
    const front = labelSides(clockwise).sides.find((s) => s.label === 'street')!;
    expect(sideCoords(front, [3, 5]).inM).toBeCloseTo(5, 9);
  });
});

/** Every grid point of the lot whose nearest side is `side` comes back from its own pair. */
function roundTrips(fixture: Parameters<typeof lotOf>[0], pick: (label: string) => boolean) {
  const lot = lotOf(fixture);
  const { sides } = labelSides(lot);
  const xs = lot.outer.map((p) => p[0]);
  const ys = lot.outer.map((p) => p[1]);
  let tried = 0;
  let worst = 0;
  for (const side of sides.filter((s) => pick(s.label))) {
    for (let x = Math.min(...xs) - 3; x <= Math.max(...xs) + 3; x += 0.7) {
      for (let y = Math.min(...ys) - 3; y <= Math.max(...ys) + 3; y += 0.7) {
        const p: Pt = [x, y];
        if (nearestSide(sides, p) !== side) continue;
        const got = sideCoords(side, p);
        expect(got.inDomain, `${fixture.id} ${x.toFixed(1)},${y.toFixed(1)}`).toBe(true);
        const back = sidePoint(side, got);
        worst = Math.max(worst, Math.hypot(back[0] - p[0], back[1] - p[1]));
        tried++;
      }
    }
  }
  return { tried, worst };
}

describe('side coordinates round-trip', () => {
  it('on a straight side, a 90 degree curve and a bent side, near points included', () => {
    for (const [fixture, pick] of [
      [rowLot(), () => true],
      [curvedLot(), (label: string) => label === 'street'],
      [curved90Lot(), (label: string) => label === 'street'],
      [bentLot(40), () => true],
      [bentLot(60), () => true]
    ] as const) {
      const { tried, worst } = roundTrips(fixture, pick);
      expect(tried, fixture.id).toBeGreaterThan(50);
      expect(worst, fixture.id).toBeLessThan(ROUND_TRIP_TOLERANCE_M);
    }
  });

  it('moves along by little between neighbouring grid points on a deep 90 degree arc', () => {
    const side = labelSides(lotOf(arcLot(90, 'tight', 12))).sides.find(
      (s) => s.label === 'street'
    )!;
    let pairs = 0;
    let worst = 0;
    const step = 0.25;
    for (let x = 0; x <= 17; x += step) {
      for (let y = 0; y <= 30; y += step) {
        const here = sideCoords(side, [x, y]);
        if (!here.inDomain) continue;
        for (const next of [sideCoords(side, [x + step, y]), sideCoords(side, [x, y + step])]) {
          if (!next.inDomain) continue;
          worst = Math.max(worst, Math.abs(next.alongM - here.alongM));
          pairs++;
        }
      }
    }
    expect(pairs).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(2);
  });

  it('says so for a point the map cannot invert, not a wrong pair', () => {
    // a 90 degree bend, 10 m legs: (0, 10) is as near one leg's far end as the other's
    const path: Pt[] = [
      [0, 0],
      [10, 0],
      [10, 10]
    ];
    const side: Side = {
      index: 0,
      label: 'side',
      role: 'left',
      edges: [0, 1],
      path,
      lengthM: 20,
      normal: [Math.SQRT1_2, -Math.SQRT1_2]
    };
    expect(sideCoords(side, [0, 10]).inDomain).toBe(false);
    expect(sideCoords(side, [3, 4]).inDomain).toBe(true);
  });
});

describe('the domain of the sides', () => {
  const fixtures = () => [
    rowLot(),
    cornerLot(),
    throughLot(),
    curvedLot(),
    curved90Lot(),
    roundedCornerLot(),
    flagLot(),
    flatironLot(),
    bentLot(40),
    bentLot(60),
    slantedBackLot(50),
    kiteLot(),
    diagonalBackLot(),
    lShapeLot(),
    narrowCornerLot(),
    chamferedNarrowLot(),
    tabLot(),
    spikeLot(),
    bumpLot(),
    steppedFrontLot(1),
    steppedFrontLot(0.2),
    sCurveLot(),
    arcLot(90, 'tight', 12),
    arcLot(60),
    smallCornerLot(),
    splitStreetLot(),
    partStreetFrontLot(8),
    nearlyStraightFrontLot(),
    flaggedWallLot(),
    shortFlaggedPieceLot(2.5),
    diagonalThroughLot(),
    joggedWallLot(1)
  ];

  it('covers every point of each fixture lot through some side', () => {
    for (const fixture of fixtures()) {
      const lot = lotOf(fixture);
      const { sides } = labelSides(lot);
      const xs = lot.outer.map((p) => p[0]);
      const ys = lot.outer.map((p) => p[1]);
      let inside = 0;
      let covered = 0;
      for (let x = Math.min(...xs) + 0.05; x <= Math.max(...xs); x += 0.5) {
        for (let y = Math.min(...ys) + 0.05; y <= Math.max(...ys); y += 0.5) {
          if (!pointInRing([x, y], lot.outer)) continue;
          inside++;
          if (sides.some((side) => sideCoords(side, [x, y]).inDomain)) covered++;
        }
      }
      expect(inside, fixture.id).toBeGreaterThan(0);
      expect(covered / inside, fixture.id).toBe(1);
    }
  });

  it('holds every point of each fixture lot whose nearest side it is, and returns it', () => {
    for (const fixture of fixtures()) {
      const lot = lotOf(fixture);
      const { sides } = labelSides(lot);
      const xs = lot.outer.map((p) => p[0]);
      const ys = lot.outer.map((p) => p[1]);
      let inside = 0;
      let worst = 0;
      const outside: string[] = [];
      for (let x = Math.min(...xs) + 0.05; x <= Math.max(...xs); x += 0.5) {
        for (let y = Math.min(...ys) + 0.05; y <= Math.max(...ys); y += 0.5) {
          if (!pointInRing([x, y], lot.outer)) continue;
          inside++;
          const side = nearestSide(sides, [x, y]);
          const got = sideCoords(side, [x, y]);
          if (!got.inDomain) {
            outside.push(`${x.toFixed(2)},${y.toFixed(2)}`);
            continue;
          }
          const back = sidePoint(side, got);
          worst = Math.max(worst, Math.hypot(back[0] - x, back[1] - y));
        }
      }
      expect(inside, fixture.id).toBeGreaterThan(0);
      expect(outside.slice(0, 5), fixture.id).toEqual([]);
      expect(worst, fixture.id).toBeLessThan(ROUND_TRIP_TOLERANCE_M);
    }
  });

  it('keeps most of a deep 90 degree arc lot and of an S-curve lot in the street side own domain', () => {
    for (const [fixture, share] of [
      [arcLot(90, 'tight', 12), 0.9],
      [sCurveLot(), 0.95]
    ] as const) {
      expect(ownShare(fixture), fixture.id).toBeGreaterThan(share);
    }
  });
});

describe('side points in a batch', () => {
  it('gives what sidePoint gives for each, on a curve and beyond its ends', () => {
    const side = labelSides(lotOf(curvedLot())).sides.find((s) => s.label === 'street')!;
    const ats = [-3, 0, 5.5, 12, side.lengthM, side.lengthM + 4].map((alongM) => ({
      alongM,
      inM: 3
    }));
    expect(sidePoints(side, ats)).toEqual(ats.map((at) => sidePoint(side, at)));
  });
});

/** The share of a 0.25 m grid inside the lot in its street side's own domain. */
function ownShare(fixture: Parameters<typeof lotOf>[0]): number {
  const lot = lotOf(fixture);
  const street = labelSides(lot).sides.find((s) => s.label === 'street')!;
  const xs = lot.outer.map((p) => p[0]);
  const ys = lot.outer.map((p) => p[1]);
  let inside = 0;
  let own = 0;
  for (let x = Math.min(...xs) + 0.03; x <= Math.max(...xs); x += 0.25) {
    for (let y = Math.min(...ys) + 0.03; y <= Math.max(...ys); y += 0.25) {
      if (!pointInRing([x, y], lot.outer)) continue;
      inside++;
      if (sideCoords(street, [x, y]).inDomain) own++;
    }
  }
  return own / inside;
}
