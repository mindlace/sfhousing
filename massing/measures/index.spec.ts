import { describe, expect, it } from 'vitest';
import { bayHouseMassing, lotOf, onRoof, wideRowLot } from '../test/fixtures';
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

  it('measures again when the neighbours or the street sides differ', () => {
    const lot = lotOf(wideRowLot());
    const a = measureBuilding(bayHouseMassing(), lot, 4);
    const flipped = { ...lot, streetSides: lot.streetSides.map((s) => !s) };
    const b = measureBuilding(bayHouseMassing(), flipped, 4);
    expect(b).toEqual(measureBuildingFresh(bayHouseMassing(), flipped, 4));
    expect(b).not.toEqual(a);
  });
});
