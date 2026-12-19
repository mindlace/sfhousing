import { beforeAll, describe, expect, it } from 'vitest';
import { cleanSolids } from '../geom/clean';
import { simplifyToDetail, solidsToMassing, type Solid } from '../geom/massing';
import { MEASURES, measureVector } from '../measures/registry';
import { measureBuilding } from '../measures';
import type { Lot } from '../population/types';
import { area } from '../geom/rings';
import { buildLayout, prismsToSolids, volumeColumns, type Prism } from '../layout/build';
import { layoutOf, sidesOfSource } from '../layout/read';
import type { RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import {
  coplanarOverlaps,
  courtPrisms,
  floorOf,
  floorOfPrisms,
  groundOf,
  groundOfPrisms,
  unmatchedEdges
} from '../test/mesh-checks';
import { lotOf, rect, rowLot, cornerLot } from '../test/fixtures';
import { flattenMesh, meshSolids } from './flatten';
import { meshOfPrisms, toModelSpace } from './make';

describe('flattenMesh', () => {
  it('flattens a mesh back to its prisms, court open', () => {
    const back = flattenMesh(meshOfPrisms(courtPrisms()));
    expect(Math.abs(floorOf(back) / floorOfPrisms(courtPrisms()) - 1)).toBeLessThan(0.01);
    expect(area(groundOf(back))).toBeCloseTo(area(groundOfPrisms(courtPrisms())), 1);
  });

  it('reads an overhang as solid under it', () => {
    const box: Prism = { rings: [rect(0, 1, 10, 12)], bottomM: 0, topM: 9.3, partIndex: 0 };
    const bay: Prism = { rings: [rect(3, 0, 5, 1)], bottomM: 3.1, topM: 9.3, partIndex: 1 };
    const flat = flattenMesh(meshOfPrisms([box, bay]));
    expect(area(groundOf(flat))).toBeCloseTo(10 * 11 + 2 * 1, 1);
    expect(flat.every((s) => s.bottomM === 0)).toBe(true);
  });

  it('keeps the highest surface over each point', () => {
    const base: Prism = { rings: [rect(0, 0, 20, 20)], bottomM: 0, topM: 9.3, partIndex: 0 };
    const tower: Prism = { rings: [rect(5, 5, 10, 10)], bottomM: 9.3, topM: 31, partIndex: 1 };
    const flat = flattenMesh(meshOfPrisms([base, tower]));
    const tops = new Set(flat.map((s) => Math.round(s.topM * 10) / 10));
    expect([...tops].sort((a, b) => a - b)).toEqual([9.3, 31]);
    const tall = flat.find((s) => s.topM > 30);
    expect(area([tall!.ring])).toBeCloseTo(25, 1);
    expect(flat.reduce((sum, s) => sum + area([s.ring]), 0)).toBeCloseTo(400, 1);
  });

  it('gives nothing for an empty mesh', () => {
    expect(flattenMesh(meshOfPrisms([]))).toEqual([]);
  });
});

describe('meshSolids', () => {
  it('reads a mesh in model space as the plain form the judge sees', () => {
    const lot = lotOf(cornerLot(), 20);
    const mesh = toModelSpace(meshOfPrisms(courtPrisms()), lot);
    const solids = meshSolids(mesh, lot);
    expect(area(groundOf(solids))).toBeCloseTo(area(groundOfPrisms(courtPrisms())), 0);
    expect(Math.abs(floorOf(solids) / floorOfPrisms(courtPrisms()) - 1)).toBeLessThan(0.02);
  });

  it('reads the row lot frame the same at any turn', () => {
    const prism: Prism = { rings: [rect(1, 1, 6.6, 20)], bottomM: 0, topM: 9.3, partIndex: 0 };
    const a = meshSolids(
      toModelSpace(meshOfPrisms([prism]), lotOf(rowLot(), 0)),
      lotOf(rowLot(), 0)
    );
    const b = meshSolids(
      toModelSpace(meshOfPrisms([prism]), lotOf(rowLot(), 75)),
      lotOf(rowLot(), 75)
    );
    expect(area(groundOf(b))).toBeCloseTo(area(groundOf(a)), 1);
  });
});

describe('real outlines', () => {
  const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;

  // one test to a sample building
  for (const b of buildings)
    it(`closes the mesh of ${b.id} and flattens it to its floor within 0.5%`, () => {
      const columns = volumeColumns(
        buildLayout(layoutOf(b), sidesOfSource(b), { mirror: false }).prisms
      );
      const mesh = meshOfPrisms(columns);
      expect(unmatchedEdges(mesh), b.id).toBe(0);
      // same-facing only: a sample that pinches (a slit in its ground) has zero-width fins
      // facing opposite ways, which `meshOfPrismsChecked` reports as `pinched`
      expect(coplanarOverlaps(mesh, { oppositeFacing: false }), b.id).toBe(0);
      const want = floorOf(cleanSolids(prismsToSolids(columns), b.lot.rings));
      const got = floorOf(meshSolids(toModelSpace(mesh, b.lot), b.lot));
      expect(Math.abs(got / want - 1), b.id).toBeLessThan(0.005);
    });
});

describe('what the judge measures', () => {
  const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
  /** Counts of levels, stories and parts: the same both ways, exactly. */
  const COUNTS = ['topStories', 'roofLevels', 'smallRoofParts', 'hasNeighbours'];
  /** The other measures, within this share of the larger of the two (or 0.01 beside zero). */
  const CONTINUOUS_SHARE = 0.03;
  /** Outline measures turn on a sliver of a few millimetres: within 0.25 (of values up to 3). */
  const OUTLINE_SENSITIVE = ['edgeJogs', 'streetFeatures'];

  const vectorOf = (solids: Solid[], lot: Lot): Float64Array =>
    measureVector(measureBuilding(simplifyToDetail(solidsToMassing(solids)), lot, 10));

  function expectSameMeasures(want: Solid[], got: Solid[], lot: Lot, label: string): void {
    expectSameVectors(vectorOf(want, lot), vectorOf(got, lot), label);
  }

  function expectSameVectors(a: Float64Array, b: Float64Array, label: string): void {
    MEASURES.forEach((m, k) => {
      if (COUNTS.includes(m.id)) expect(b[k], `${label} ${m.id}`).toBe(a[k]);
      else if (OUTLINE_SENSITIVE.includes(m.id))
        expect(Math.abs(b[k] - a[k]), `${label} ${m.id} ${a[k]} ${b[k]}`).toBeLessThanOrEqual(0.25);
      else
        expect(Math.abs(b[k] - a[k]), `${label} ${m.id} ${a[k]} ${b[k]}`).toBeLessThanOrEqual(
          Math.max(0.01, CONTINUOUS_SHARE * Math.max(Math.abs(a[k]), Math.abs(b[k])))
        );
    });
  }

  it('reads two heights as the same two heights, to the millimetre', () => {
    const lot = lotOf(rowLot());
    const prisms: Prism[] = [
      { rings: [rect(0, 0, 7.6, 20)], bottomM: 0, topM: 7.4, partIndex: 0 },
      { rings: [rect(0, 20, 7.6, 30)], bottomM: 0, topM: 13.6, partIndex: 1 }
    ];
    const want = cleanSolids(prismsToSolids(prisms), lot.rings);
    const got = meshSolids(toModelSpace(meshOfPrisms(prisms), lot), lot);
    expect(got.map((s) => s.topM).sort()).toEqual(want.map((s) => s.topM).sort());
    expectSameMeasures(want, got, lot, 'two heights');
  });

  // each sample building's two measurings are made in a hook of its own
  for (const b of buildings)
    describe(`sample building ${b.id}`, () => {
      let want: Float64Array;
      let got: Float64Array;
      beforeAll(() => {
        const columns = volumeColumns(
          buildLayout(layoutOf(b), sidesOfSource(b), { mirror: false }).prisms
        );
        want = vectorOf(cleanSolids(prismsToSolids(columns), b.lot.rings), b.lot);
        got = vectorOf(meshSolids(toModelSpace(meshOfPrisms(columns), b.lot), b.lot), b.lot);
      });

      it('gets the measures of its solids', () => {
        expectSameVectors(want, got, b.id);
      });
    });
});
