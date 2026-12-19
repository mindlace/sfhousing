import { describe, expect, it } from 'vitest';
import type { Lot } from '../population/types';
import {
  bentLot,
  bumpLot,
  arcLot,
  chamferedNarrowLot,
  diagonalThroughLot,
  backScrapLot,
  fiveMetreBackLot,
  holedArcLot,
  tailLot,
  threeStreetWrapLot,
  backScrapsLot,
  bottleLot,
  corneredTriangleLot,
  diagonalStepBackLot,
  holedFrontLot,
  joggedThroughLot,
  lThroughLot,
  steppedBackLot,
  threeStreetLot,
  flaggedWallLot,
  joggedWallLot,
  nearlyStraightFrontLot,
  partStreetFrontLot,
  shortFlaggedPieceLot,
  smallCornerLot,
  splitStreetLot,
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

/** Each side as `label[edges]`, in the order labelSides lists them. */
const brief = (fixture: Parameters<typeof lotOf>[0]): string[] =>
  labelSides(lotOf(fixture)).sides.map((s) => `${s.label}[${s.edges.join(',')}]`);
const pattern = (fixture: Parameters<typeof lotOf>[0]) => patternOf(labelSides(lotOf(fixture)));

describe('labelSides on the probe list', () => {
  it('labels the corners: 20 by 30, 7.6 by 30.5, 6 by 6, chamfered with the chamfer open', () => {
    for (const fixture of [smallCornerLot(), narrowCornerLot(), tinyCornerLot()]) {
      expect(brief(fixture), fixture.id).toEqual(['street[0]', 'side[1]', 'rear[2]', 'street[3]']);
      expect(pattern(fixture), fixture.id).toBe('corner');
    }
    expect(brief(chamferedNarrowLot(false))).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'street[3]',
      'side[4]'
    ]);
    expect(pattern(chamferedNarrowLot(false))).toBe('corner');
  });

  it('labels a through lot, a triangle and the 60 and 90 degree arcs', () => {
    expect(brief(throughLot())).toEqual(['street[0]', 'side[1]', 'street[2]', 'side[3]']);
    expect(brief(flatironLot())).toEqual(['street[0]', 'side[1]', 'rear[2]']);
    for (const degrees of [60, 90]) {
      const streets = labelSides(lotOf(arcLot(degrees))).sides.filter((s) => s.label === 'street');
      expect(streets, `${degrees}`).toHaveLength(1);
      expect(streets[0].edges, `${degrees}`).toHaveLength(12);
      expect(pattern(arcLot(degrees)), `${degrees}`).toBe('curved');
    }
  });

  it('keeps a street split in collinear flagged pieces one side', () => {
    expect(brief(splitStreetLot())).toEqual(['street[0,1,2,3]', 'side[4]', 'rear[5]', 'side[6]']);
    expect(brief(gappedStreetLot())[0]).toBe('street[0,1,2]');
  });
});

describe('labelSides cuts where the street flag changes', () => {
  it('keeps the flag of each piece of a straight front flagged for part of it', () => {
    for (const flaggedM of [5, 8, 15]) {
      const front = partStreetFrontLot(flaggedM);
      expect(brief(front), front.id).toEqual([
        'street[0]',
        'side[1]',
        'side[2]',
        'rear[3]',
        'side[4]'
      ]);
      expect(labelSides(lotOf(front)).sides[1].role, front.id).toBe('front');
      expect(pattern(front), front.id).toBe('mid-block');
    }
  });

  it('makes a flagged piece of a nearly straight run a street side of its own', () => {
    expect(brief(nearlyStraightFrontLot())).toEqual([
      'side[0]',
      'street[1]',
      'side[2]',
      'side[3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(labelSides(lotOf(nearlyStraightFrontLot())).sides[1].role).toBe('front');
    expect(brief(flaggedWallLot())).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'side[3]',
      'street[4]'
    ]);
    expect(pattern(flaggedWallLot())).toBe('corner');
  });

  it('keeps a short street side between two street sides street', () => {
    expect(brief(steppedFrontLot(1))).toEqual([
      'street[0]',
      'street[1]',
      'street[2]',
      'side[3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(pattern(steppedFrontLot(1))).toBe('mid-block');
  });

  it('makes a flagged piece a street side only from 2 m', () => {
    expect(brief(shortFlaggedPieceLot(1.5))).toEqual([
      'street[0]',
      'side[1,2,3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(pattern(shortFlaggedPieceLot(1.5))).toBe('mid-block');
    expect(brief(shortFlaggedPieceLot(2.5))).toEqual([
      'street[0]',
      'side[1]',
      'street[2]',
      'side[3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(pattern(shortFlaggedPieceLot(2.5))).toBe('corner');
  });
});

describe('labelSides finds the rear', () => {
  it('gives a side running from one street to another no rear', () => {
    expect(brief(diagonalThroughLot())).toEqual(['street[0]', 'side[1]', 'street[2]', 'side[3]']);
    expect(pattern(diagonalThroughLot())).toBe('through');
    expect(brief(cornerLot())).toContain('rear[2]');
  });

  it('gives a through lot no rear, whatever lies between its streets', () => {
    expect(brief(bottleLot())).toEqual([
      'street[0]',
      'side[1]',
      'side[2]',
      'side[3]',
      'street[4]',
      'side[5]',
      'side[6]',
      'side[7]'
    ]);
    expect(pattern(bottleLot())).toBe('through');
    for (const fixture of [lThroughLot(), joggedThroughLot()]) {
      expect(
        brief(fixture).filter((s) => s.startsWith('rear')),
        fixture.id
      ).toEqual([]);
      expect(pattern(fixture), fixture.id).toBe('through');
    }
  });

  it('keeps the rear of a lot with no street facing the back', () => {
    expect(brief(threeStreetLot())).toEqual(['street[0]', 'street[1]', 'rear[2]', 'street[3]']);
    expect(brief(corneredTriangleLot())).toEqual(['street[0]', 'rear[1]', 'street[2]']);
    expect(brief(backScrapsLot())).toContain('rear[3]');
  });

  it('calls a lot through only on 5 m of back frontage, the same in the pattern', () => {
    expect(brief(threeStreetWrapLot())).toEqual([
      'street[0]',
      'street[1]',
      'street[2]',
      'rear[3]',
      'street[4]'
    ]);
    expect(pattern(threeStreetWrapLot())).toBe('corner');
    expect(brief(backScrapLot())).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'street[3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(pattern(backScrapLot())).not.toBe('through');
    expect(SIDES.throughFrontageM).toBe(5);
    expect(brief(fiveMetreBackLot())).toEqual([
      'street[0]',
      'side[1]',
      'street[2]',
      'side[3]',
      'side[4]'
    ]);
    expect(pattern(fiveMetreBackLot())).toBe('through');
  });

  it('keeps the walls of a tail side between two rear runs', () => {
    expect(brief(tailLot())).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'side[3]',
      'rear[4]',
      'side[5]',
      'rear[6]',
      'side[7]'
    ]);
    expect(SIDES.rearStepDeg).toBe(80);
  });

  it('calls an arc cut by holes a corner when its ends face apart', () => {
    expect(labelSides(lotOf(holedArcLot())).sides.filter((s) => s.label === 'street')).toHaveLength(
      3
    );
    expect(pattern(holedArcLot())).toBe('corner');
  });

  it('makes a side between two rear runs rear', () => {
    expect(brief(diagonalStepBackLot())).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'rear[3]',
      'rear[4]',
      'side[5]'
    ]);
  });

  it('keeps both pieces of a stepped back line rear', () => {
    expect(brief(steppedBackLot())).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'rear[3]',
      'rear[4]',
      'side[5]'
    ]);
  });

  it('calls a frontage with a hole one frontage', () => {
    expect(brief(holedFrontLot())).toEqual([
      'street[0]',
      'side[1]',
      'street[2]',
      'side[3]',
      'rear[4]',
      'side[5]'
    ]);
    expect(pattern(holedFrontLot())).toBe('mid-block');
  });

  it('does not take a short jog in a side wall for the rear', () => {
    expect(brief(joggedWallLot(1))).toEqual([
      'street[0]',
      'side[1]',
      'rear[2]',
      'side[3]',
      'side[4]',
      'side[5]'
    ]);
    expect(SIDES.wallJogM).toBe(3);
    expect(brief(joggedWallLot(3.5))).toContain('rear[4]');
  });
});

/** Each side as its label, role and the edges it holds, named by their end points. */
function describeSides(lot: Lot): string[] {
  const edgeKey = (k: number): string => {
    const a = lot.outer[k].map((v) => v.toFixed(6)).join(',');
    const b = lot.outer[(k + 1) % lot.outer.length].map((v) => v.toFixed(6)).join(',');
    return a === b ? '' : [a, b].sort().join('|');
  };
  const labelled = labelSides(lot);
  return labelled.sides
    .map((s) => `${s.label}/${s.role}/${s.edges.map(edgeKey).filter(Boolean).sort().join(';')}`)
    .sort()
    .concat(`pattern ${patternOf(labelled)}`);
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
    lotOf(smallCornerLot()),
    lotOf(chamferedNarrowLot(false)),
    lotOf(arcLot(60)),
    lotOf(splitStreetLot()),
    lotOf(partStreetFrontLot(8)),
    lotOf(partStreetFrontLot(15)),
    lotOf(nearlyStraightFrontLot()),
    lotOf(flaggedWallLot()),
    lotOf(shortFlaggedPieceLot(1.5)),
    lotOf(shortFlaggedPieceLot(2.5)),
    lotOf(diagonalThroughLot()),
    lotOf(joggedWallLot(1)),
    lotOf(joggedWallLot(3.5)),
    lotOf(bottleLot()),
    lotOf(lThroughLot()),
    lotOf(joggedThroughLot()),
    lotOf(threeStreetLot()),
    lotOf(corneredTriangleLot()),
    lotOf(backScrapsLot()),
    lotOf(diagonalStepBackLot()),
    lotOf(holedFrontLot()),
    lotOf(steppedBackLot()),
    lotOf(threeStreetWrapLot()),
    lotOf(backScrapLot()),
    lotOf(fiveMetreBackLot()),
    lotOf(tailLot()),
    lotOf(holedArcLot()),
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
