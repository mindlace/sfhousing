import { describe, expect, it } from 'vitest';
import { MissingTally } from './test/missing-tally';
import downtownSizes from './test/downtown-tile-sizes.json';
import { backAndForth, oneWay, panOverCache, type PanRun } from './test/pan-cache';
import type { PanCamera } from './test/pan-view';

const missing = (...keys: string[]) => keys.map((key) => ({ key, bare: key.startsWith('b') }));

describe('the tally of missing tiles', () => {
  it('gives the mean and worst share a frame, and the longest wait of one tile', () => {
    const t = new MissingTally();
    t.frame({ wanted: 4, missing: missing('a', 'b') }, 100);
    t.frame({ wanted: 4, missing: missing('b') }, 110);
    t.frame({ wanted: 5, missing: [] }, 130);
    t.frame({ wanted: 4, missing: missing('b') }, 140);
    const r = t.report();
    expect(r).toMatchObject({ frames: 4, worstShare: 0.5, worstBareShare: 0.25, missed: 3 });
    expect(r.meanShare).toBeCloseTo((0.5 + 0.25 + 0 + 0.25) / 4);
    expect(r.meanBareShare).toBeCloseTo((0.25 + 0.25 + 0 + 0.25) / 4);
    expect(r.longestMs).toBe(30);
  });

  it('counts apart the tiles that turned out to have no buildings', () => {
    const t = new MissingTally();
    t.frame({ wanted: 3, missing: missing('a', 'b') }, 0);
    t.frame({ wanted: 3, missing: [] }, 10);
    t.frame({ wanted: 3, missing: missing('a') }, 20);
    expect(t.report((key) => key === 'a')).toMatchObject({ missed: 3, missedEmpty: 2 });
  });

  it('is nothing before a frame, and with nothing wanted', () => {
    const t = new MissingTally();
    expect(t.report()).toMatchObject({ frames: 0, meanShare: 0, longestMs: 0 });
    t.frame({ wanted: 0, missing: [] }, 0);
    expect(t.report()).toMatchObject({ frames: 1, meanShare: 0, worstShare: 0 });
  });
});

/** GPU bytes of the tiles these pans touch, dataset 2026-12-23-b67dcf17; the rest are empty. */
const sizes: Record<string, number> = downtownSizes;
const run = (o: Pick<PanRun, 'ahead' | 'camera' | 'westPx' | 'panMs'>) =>
  panOverCache({ ...o, waitMs: 150, capBytes: 256 * 2 ** 20, bytesOf: (key) => sizes[key] });
/** Downtown. */
const at: [number, number] = [5243.2, 12664.4];

describe('a pan one way with 150 ms a tile', () => {
  it.each([360, 1200])('at %i px/s the ring leaves no wanted tile missing', (pxPerS) => {
    const camera: PanCamera = { at, zoom: 15, pitch: 55, bearing: 0 };
    const pan = { camera, westPx: oneWay(pxPerS), panMs: 4000 };
    const off = run({ ahead: false, ...pan });
    expect(off.missed).toBeGreaterThan(10);
    expect(off.longestMs).toBeGreaterThanOrEqual(149);
    expect(run({ ahead: true, ...pan })).toMatchObject({ missed: 0, worstShare: 0, longestMs: 0 });
  });
});

describe('a pan back and forth over downtown, whose view alone nearly fills the cache', () => {
  const views: [string, PanCamera][] = [
    ['1920 by 1000', { at, zoom: 15, pitch: 60, bearing: 225, size: [1920, 1000] }],
    ['1728 by 1000', { at, zoom: 15, pitch: 60, bearing: 225, size: [1728, 1000] }],
    ['1440 by 900', { at, zoom: 14.6, pitch: 55, bearing: 225, size: [1440, 900] }],
    ['2560 by 1300', { at, zoom: 15, pitch: 55, bearing: 225, size: [2560, 1300] }],
    ['2560 by 1300, pitch 70', { at, zoom: 14.3, pitch: 70, bearing: 0, size: [2560, 1300] }]
  ];
  it.each(views)('%s: the ring misses no more and asks at most 3 times as often', (_, camera) => {
    const pan = { camera, westPx: backAndForth(600, 1000), panMs: 10_000 };
    const off = run({ ahead: false, ...pan });
    const on = run({ ahead: true, ...pan });
    expect(off.missed).toBeGreaterThan(0);
    expect(on.missed).toBeLessThanOrEqual(off.missed);
    expect(on.requests).toBeLessThanOrEqual(off.requests * 3);
  });
});
