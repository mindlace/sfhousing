import { describe, expect, it } from 'vitest';
import { terrainWaitMs } from './terrain-retry';

describe('terrainWaitMs', () => {
  it('asks again after 1, 3 and 9 seconds, then gives up', () => {
    const waits = [0, 1, 2, 3].map((asked) => terrainWaitMs(asked, 'Bad response code: 503'));
    expect(waits).toEqual([1000, 3000, 9000, null]);
  });

  it('gives up at once on a file that is not there', () => {
    expect(terrainWaitMs(0, 'Bad response code: 404')).toBeNull();
    expect(terrainWaitMs(0, 'Bad response code: 4040')).toBe(1000);
  });
});
