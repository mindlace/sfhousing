import { describe, expect, it } from 'vitest';
import type { Line } from '../lib/form';
import { tables } from './measures';

const line = (id: string, family: Line['family']): Line => ({
  id,
  family,
  title: 'Homes authorised',
  yearly: true,
  manyRecords: false,
  needs: []
});

describe('the tables of measures', () => {
  it('prints each family, line and cell with its range, and a dash for no value', () => {
    expect(
      tables(
        [line('pace/x', 'pace'), line('size/y', 'size')],
        [
          { line: 'pace/x', cell: '2005', value: 10, low: 8, high: 12, n: 3 },
          { line: 'size/y', cell: '1', value: 1 / 3, low: null, high: null, n: 0 }
        ]
      )
    ).toEqual([
      '== pace',
      'pace/x  Homes authorised',
      '  2005              10      8 to 12       n 3',
      '== size',
      'size/y  Homes authorised',
      '  1              0.333      - to -        n 0'
    ]);
  });
});
