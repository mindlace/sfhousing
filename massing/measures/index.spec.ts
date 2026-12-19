import { describe, expect, it } from 'vitest';
import { bayHouseMassing, lotOf, wideRowLot } from '../test/fixtures';
import { measureBuilding, OUTLINE_MEASURE_IDS } from './index';

describe('measureBuilding', () => {
  it('returns the outline measures', () => {
    const lot = lotOf(wideRowLot());
    expect(Object.keys(measureBuilding(bayHouseMassing(), lot, 10))).toEqual(
      expect.arrayContaining([...OUTLINE_MEASURE_IDS])
    );
  });
});
