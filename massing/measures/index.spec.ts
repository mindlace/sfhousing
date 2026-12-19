import { describe, expect, it } from 'vitest';
import { bayHouseMassing, lotOf, onRoof, rect, wideRowLot } from '../test/fixtures';
import { STORY_M } from '../geom/massing';
import sample from '../test/sample.json';
import type { RealBuilding } from '../population/types';
import { measureBuilding, measureBuildingFresh, OUTLINE_MEASURE_IDS, partSizesOf } from './index';

describe('measureBuilding', () => {
  it('returns the outline measures', () => {
    const lot = lotOf(wideRowLot());
    expect(Object.keys(measureBuilding(bayHouseMassing(), lot, 10))).toEqual(
      expect.arrayContaining([...OUTLINE_MEASURE_IDS])
    );
  });
});

describe('the measuring memo', () => {
  const real = (sample as unknown as { buildings: RealBuilding[] }).buildings;

  it('gives what a fresh measuring gives, to the last bit, for a copy on another lot', () => {
    for (const b of real.slice(0, 6)) {
      const copy = structuredClone(b);
      copy.lot = { ...copy.lot, id: `${b.id}-copy`, outlineId: `${b.id}-copy`, block: 'Zcopy' };
      measureBuilding(b.massing, b.lot, 1);
      for (const homes of [1, 7]) {
        const fresh = measureBuildingFresh(copy.massing, copy.lot, homes);
        const memoed = measureBuilding(copy.massing, copy.lot, homes);
        expect(Object.keys(memoed)).toEqual(Object.keys(fresh));
        expect(Object.values(memoed).map(String)).toEqual(Object.values(fresh).map(String));
      }
      const cut = partSizesOf(copy.massing, copy.lot);
      expect(cut).toEqual(partSizesOf(b.massing, b.lot));
    }
  });

  it('hands out a copy: writing to one measuring does not change the next', () => {
    const lot = lotOf(wideRowLot());
    const first = measureBuilding(onRoof(30, 1), lot, 4);
    const was = { ...first };
    first.coverage = -1;
    expect(measureBuilding(onRoof(30, 1), lot, 4)).toEqual(was);
  });

  it('measures again when the neighbours, the street sides or the area differ', () => {
    const lot = lotOf(wideRowLot());
    const base = measureBuilding(bayHouseMassing(), lot, 4);
    const flipped = { ...lot, streetSides: lot.streetSides.map((s) => !s) };
    const taller = {
      ...lot,
      neighbours: { columns: [{ rings: [rect(-8, 0, 0, 12)], topM: 9 * STORY_M }] }
    };
    const larger = { ...lot, areaM2: lot.areaM2 * 2 };
    for (const changed of [flipped, taller, larger]) {
      const again = measureBuilding(bayHouseMassing(), changed, 4);
      expect(again).toEqual(measureBuildingFresh(bayHouseMassing(), changed, 4));
      expect(again).not.toEqual(base);
    }
  });

  it('refuses a number it cannot key on, and keys -0 apart from 0', () => {
    const lot = lotOf(wideRowLot());
    expect(() => measureBuilding(bayHouseMassing(), { ...lot, areaM2: NaN }, 4)).toThrow(/NaN/);
    expect(() => measureBuilding(bayHouseMassing(), { ...lot, areaM2: Infinity }, 4)).toThrow(
      /Infinity/
    );
    const moved = bayHouseMassing();
    moved.columns[0].rings[0][0] = [-0, 0.6];
    const zero = bayHouseMassing();
    zero.columns[0].rings[0][0] = [0, 0.6];
    expect(measureBuilding(moved, lot, 4)).toEqual(measureBuildingFresh(moved, lot, 4));
    expect(measureBuilding(zero, lot, 4)).toEqual(measureBuildingFresh(zero, lot, 4));
  });
});
