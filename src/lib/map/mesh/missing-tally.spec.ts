import { describe, expect, it } from 'vitest';
import { MissingTally } from './test/missing-tally';
import { followTravel, planFrame, tileKey, tilesAhead, type Travel } from './tiles';
import { tilePx, viewTestAt, wantedAt, type PanCamera } from './test/pan-view';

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

  it('is nothing before a frame, and with nothing wanted', () => {
    const t = new MissingTally();
    expect(t.report()).toMatchObject({ frames: 0, meanShare: 0, longestMs: 0 });
    t.frame({ wanted: 0, missing: [] }, 0);
    expect(t.report()).toMatchObject({ frames: 1, meanShare: 0, worstShare: 0 });
  });
});

/**
 * A pan west over the plan alone, with a made-up wait for every tile: frames of 1/60 s at the pitch
 * and speed given, from a view already loaded. No clock and no network: the same every time.
 */
function pan(o: { ahead: boolean; pitch: number; pxPerS: number; waitMs: number }) {
  const frameMs = 1000 / 60;
  const loaded = new Set<string>();
  const sent = new Map<string, number>();
  const tally = new MissingTally();
  let travel: Travel | null = null;
  const camera: PanCamera = { at: [5243.2, 12664.4], zoom: 15, pitch: o.pitch, bearing: 0 };
  const depth = 640 / tilePx(camera.zoom);
  for (let ms = -6000; ms < 4000; ms += frameMs) {
    if (ms >= 0) camera.at[0] -= (o.pxPerS * frameMs) / 1000 / tilePx(camera.zoom);
    const view = viewTestAt(camera);
    const want = wantedAt(camera, view);
    for (const [key, at] of sent) {
      if (ms - at < o.waitMs) continue;
      sent.delete(key);
      loaded.add(key);
    }
    travel = followTravel(travel, [...camera.at], ms, 2);
    const tiles = o.ahead ? tilesAhead(want, view, depth, travel.dir) : [];
    const p = planFrame(want, (k) => loaded.has(k), new Set(sent.keys()), new Set(), undefined, {
      tiles,
      room: Infinity
    });
    for (const t of p.cancel) sent.delete(tileKey(t));
    for (const t of p.request) sent.set(tileKey(t), ms);
    if (ms < 0) continue;
    const lacking = want.map(tileKey).filter((k) => !loaded.has(k));
    tally.frame({ wanted: want.length, missing: missing(...lacking) }, ms);
  }
  return tally.report();
}

describe('a pan with 150 ms a tile', () => {
  it.each([360, 1200])('at %i px/s the ring leaves no wanted tile missing', (pxPerS) => {
    const off = pan({ ahead: false, pitch: 55, pxPerS, waitMs: 150 });
    const on = pan({ ahead: true, pitch: 55, pxPerS, waitMs: 150 });
    expect(off.missed).toBeGreaterThan(10);
    expect(off.longestMs).toBeGreaterThanOrEqual(150);
    expect(on).toMatchObject({ missed: 0, worstShare: 0, longestMs: 0 });
  });
});
