import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rangeOfSum } from '../../reference/sizes/range';
import { readSizes } from '../../reference/sizes/read';
import { exactly, floorOf } from './floor';

describe('floor as an engine writes it', () => {
  it('says a size with no range', () => {
    const { spreads } = readSizes(resolve(import.meta.dirname, '../../reference/data'));
    expect(rangeOfSum([exactly(1000), exactly(500)], spreads)).toEqual({
      value: 1500,
      low: 1500,
      high: 1500
    });
  });

  it('refuses a number that is no size', () => {
    for (const none of [-1, NaN, Infinity]) {
      expect(() => exactly(none)).toThrow(`${none} is no size`);
      expect(() => floorOf({ housing: 9000, office: none })).toThrow('is no size');
    }
    expect(exactly(0).squareFeet).toBe(0);
  });

  it('leaves out a use of 0 and adds up the rest', () => {
    expect(floorOf({ housing: 9000, retail: 1000, office: 0 })).toEqual({
      uses: ['housing', 'retail'],
      total: exactly(10_000),
      byUse: { housing: exactly(9000), retail: exactly(1000) },
      known: null
    });
  });

  it('takes floor that is all 0 as none, and not as floor of unknown size', () => {
    expect(floorOf({ office: 0 })).toEqual({
      uses: [],
      total: exactly(0),
      byUse: {},
      known: null
    });
  });
});
