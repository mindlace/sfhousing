import { describe, expect, it } from 'vitest';
import type { Lot } from '../population/types';
import {
  bentLot,
  bumpLot,
  chamferedNarrowLot,
  islandLot,
  narrowCornerLot,
  tabLot,
  tinyCornerLot,
  cornerLot,
  curved90Lot,
  curvedLot,
  diagonalBackLot,
  fallbackLot,
  flagLot,
  flatironLot,
  gappedStreetLot,
  kiteLot,
  lShapeLot,
  lotOf,
  repeatedPointLot,
  roundedCornerLot,
  rowLot,
  sCurveLot,
  slantedBackLot,
  spikeLot,
  steppedFrontLot,
  throughLot
} from '../test/fixtures';
import { SIDES, labelSides } from './label';
import { patternOf } from './patterns';

const labelsOf = (fixture: Parameters<typeof lotOf>[0]) =>
  labelSides(lotOf(fixture)).sides.map((s) => s.label);
const rolesOf = (fixture: Parameters<typeof lotOf>[0]) =>
  labelSides(lotOf(fixture)).sides.map((s) => s.role);

describe('labelSides', () => {
  it('labels a row lot street, side, rear, side', () => {
    expect(labelsOf(rowLot())).toEqual(['street', 'side', 'rear', 'side']);
    expect(rolesOf(rowLot())).toEqual(['front', 'right', 'back', 'left']);
  });

  it('gives a corner lot two street sides and a through lot no rear', () => {
    expect(labelsOf(cornerLot()).filter((l) => l === 'street')).toHaveLength(2);
    expect(labelsOf(throughLot())).not.toContain('rear');
  });

  it('keeps a curved frontage one street side of many edges', () => {
    const sides = labelSides(lotOf(curvedLot())).sides.filter((s) => s.label === 'street');
    expect(sides).toHaveLength(1);
    expect(sides[0].edges.length).toBeGreaterThan(5);
  });

  it('keeps a 40 degree bend in one side and cuts a 60 degree one', () => {
    const sidesOf = (deg: number) =>
      labelSides(lotOf(bentLot(deg))).sides.filter((s) => s.label === 'side');
    expect(sidesOf(40)).toHaveLength(2);
    expect(sidesOf(60)).toHaveLength(3);
  });

  it('labels a flatiron lot with one street side and no rear facing the street', () => {
    const { sides } = labelSides(lotOf(flatironLot()));
    expect(sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(sides.every((s) => s.label !== 'rear' || s.role === 'back')).toBe(true);
  });

  it('labels every edge of a fallback, a flag lot and a ring with a repeated point', () => {
    for (const lot of [fallbackLot(), lotOf(flagLot()), repeatedPointLot()]) {
      const { sides } = labelSides(lot);
      expect(sides.flatMap((s) => s.edges).sort((a, b) => a - b)).toEqual(
        lot.outer.map((_, k) => k)
      );
    }
    expect(labelSides(fallbackLot()).sides.find((s) => s.role === 'front')!.label).toBe('street');
    expect(patternOf(labelSides(fallbackLot()))).toBe('fallback');
  });

  it('joins a zero-length edge to the side before it', () => {
    const { sides } = labelSides(repeatedPointLot());
    expect(sides[0].edges).toEqual([0, 1]);
    expect(sides[0].label).toBe('street');
    expect(sides[0].lengthM).toBeCloseTo(7.6, 9);
  });

  it('does not make a flag lot pole a street side of its own', () => {
    const { sides } = labelSides(lotOf(flagLot()));
    expect(sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(sides.filter((s) => s.label === 'street')[0].edges).toEqual([0]);
  });

  it('names the pattern of each kind of lot', () => {
    const pattern = (fixture: Parameters<typeof lotOf>[0]) => patternOf(labelSides(lotOf(fixture)));
    expect(pattern(rowLot())).toBe('mid-block');
    expect(pattern(cornerLot())).toBe('corner');
    expect(pattern(throughLot())).toBe('through');
    expect(pattern(curvedLot())).toBe('curved');
    expect(pattern(flagLot())).toBe('flag');
    expect(pattern(flatironLot())).toBe('mid-block');
  });

  it('keeps a 90 degree curved frontage one street side, and a rounded corner two', () => {
    const streets = (fixture: Parameters<typeof lotOf>[0]) =>
      labelSides(lotOf(fixture)).sides.filter((s) => s.label === 'street');
    expect(streets(curved90Lot())).toHaveLength(1);
    expect(streets(curved90Lot())[0].edges).toHaveLength(12);
    expect(patternOf(labelSides(lotOf(curved90Lot())))).toBe('curved');
    expect(streets(roundedCornerLot())).toHaveLength(2);
    expect(patternOf(labelSides(lotOf(roundedCornerLot())))).toBe('corner');
  });

  it('keeps a street of collinear pieces with a short unflagged gap one side', () => {
    const { sides } = labelSides(lotOf(gappedStreetLot()));
    expect(sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(sides[0].edges).toEqual([0, 1, 2]);
    expect(patternOf(labelSides(lotOf(gappedStreetLot())))).toBe('mid-block');
  });

  it('finds a rear on a slanted, a pitched and a long diagonal back', () => {
    const rears = (fixture: Parameters<typeof lotOf>[0]) =>
      labelSides(lotOf(fixture))
        .sides.filter((s) => s.label === 'rear')
        .flatMap((s) => s.edges);
    expect(rears(slantedBackLot(50))).toEqual([2]);
    expect(rears(kiteLot())).toEqual([2, 3]);
    expect(rears(diagonalBackLot())).toEqual([2]);
  });

  it('keeps the corner of a narrow corner lot, with or without a chamfer', () => {
    const streets = (fixture: Parameters<typeof lotOf>[0]) =>
      labelSides(lotOf(fixture)).sides.filter((s) => s.label === 'street');
    for (const fixture of [narrowCornerLot(), chamferedNarrowLot(), tinyCornerLot()]) {
      expect(streets(fixture), fixture.id).toHaveLength(2);
      expect(patternOf(labelSides(lotOf(fixture))), fixture.id).toBe('corner');
    }
    expect(streets(islandLot())).toHaveLength(4);
  });

  it('calls an S-curve frontage curved', () => {
    const labelled = labelSides(lotOf(sCurveLot()));
    expect(labelled.sides.filter((s) => s.label === 'street')).toHaveLength(1);
    expect(patternOf(labelled)).toBe('curved');
  });

  it('takes small kinks out of the frontage', () => {
    const streets = (fixture: Parameters<typeof lotOf>[0]) =>
      labelSides(lotOf(fixture)).sides.filter((s) => s.label === 'street');
    expect(streets(spikeLot())).toHaveLength(1);
    expect(patternOf(labelSides(lotOf(spikeLot())))).toBe('mid-block');
    expect(streets(bumpLot())).toHaveLength(1);
    expect(patternOf(labelSides(lotOf(bumpLot())))).toBe('mid-block');
    expect(streets(steppedFrontLot(0.2))).toHaveLength(1);
    expect(streets(steppedFrontLot(1)).length).toBeGreaterThan(1);
  });

  it('cuts every 90 degree turn of a lot with a tab', () => {
    expect(labelSides(lotOf(tabLot())).sides).toHaveLength(8);
  });

  it('does not call an L-shape a flag lot', () => {
    expect(patternOf(labelSides(lotOf(lShapeLot())))).toBe('mid-block');
  });
});

/** Each side as its label, role and the edges it holds, named by their end points. */
function describeSides(lot: Lot): string[] {
  const edgeKey = (k: number): string => {
    const a = lot.outer[k].map((v) => v.toFixed(6)).join(',');
    const b = lot.outer[(k + 1) % lot.outer.length].map((v) => v.toFixed(6)).join(',');
    return a === b ? '' : [a, b].sort().join('|');
  };
  return labelSides(lot)
    .sides.map(
      (s) => `${s.label}/${s.role}/${s.edges.map(edgeKey).filter(Boolean).sort().join(';')}`
    )
    .sort();
}

describe('labelSides does not depend on the ring', () => {
  const lots = (): Lot[] => [
    lotOf(rowLot()),
    lotOf(cornerLot()),
    lotOf(throughLot()),
    lotOf(curvedLot()),
    lotOf(curved90Lot()),
    lotOf(roundedCornerLot()),
    lotOf(flagLot()),
    lotOf(flatironLot()),
    lotOf(bentLot(40)),
    lotOf(bentLot(60)),
    lotOf(slantedBackLot(50)),
    lotOf(kiteLot()),
    lotOf(diagonalBackLot()),
    lotOf(lShapeLot()),
    lotOf(gappedStreetLot()),
    lotOf(narrowCornerLot()),
    lotOf(chamferedNarrowLot()),
    lotOf(tinyCornerLot()),
    lotOf(islandLot()),
    lotOf(tabLot()),
    lotOf(spikeLot()),
    lotOf(bumpLot()),
    lotOf(steppedFrontLot(0.2)),
    lotOf(steppedFrontLot(1)),
    lotOf(sCurveLot()),
    fallbackLot(),
    repeatedPointLot()
  ];
  const rotated = (lot: Lot, by: number): Lot => {
    const n = lot.outer.length;
    const outer = lot.outer.map((_, i) => lot.outer[(i + by) % n]);
    return {
      ...lot,
      outer,
      rings: [outer],
      streetSides: outer.map((_, i) => lot.streetSides[(i + by) % n])
    };
  };
  const reversed = (lot: Lot): Lot => {
    const n = lot.outer.length;
    const outer = [...lot.outer].reverse();
    const streetSides = outer.map((_, m) => lot.streetSides[(((n - 2 - m) % n) + n) % n]);
    return { ...lot, outer, rings: [outer], streetSides };
  };

  it('gives no side shorter than the kink size', () => {
    for (const lot of lots()) {
      for (const side of labelSides(lot).sides) {
        expect(side.lengthM === 0 || side.lengthM >= SIDES.kinkM, `${lot.id}`).toBe(true);
      }
    }
  });

  it('gives the same sides for every start vertex', () => {
    for (const lot of lots()) {
      const base = describeSides(lot);
      for (let by = 1; by < lot.outer.length; by++) {
        expect(describeSides(rotated(lot, by)), `${lot.id} by ${by}`).toEqual(base);
      }
    }
  });

  it('gives the same sides for the reversed ring', () => {
    for (const lot of lots()) {
      const base = describeSides(lot);
      for (let by = 0; by < lot.outer.length; by++) {
        expect(describeSides(rotated(reversed(lot), by)), `${lot.id} by ${by}`).toEqual(base);
      }
    }
  });
});
