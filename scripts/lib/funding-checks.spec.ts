import { describe, expect, it } from 'vitest';
import type { Calibration } from '../../src/lib/timelapse/types';
import type { WorldRun } from '../record-check';
import { fundingCheckLines } from './funding-checks';

describe('fundingCheckLines', () => {
  it('gives no line', () => {
    expect(fundingCheckLines({} as WorldRun, {} as Calibration)).toEqual([]);
  });
});
