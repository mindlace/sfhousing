// The rule for the ground under a pixel, on a made-up camera: a map 100 px a degree, drawn to
// 5 degrees north.
import { describe, expect, it, vi } from 'vitest';
import { groundAtPixel, groundInSight, type ClipOf, type PixelMap } from './pixel';

/** Column-major: x = 100 lng, y = 100 lat, z = w - 1 + lat / 5, w = 10. */
const MATRIX = [100, 0, 0, 0, 0, 100, 0.2, 0, 0, 0, 0, 0, 0, 0, 9, 10];
const clipOf: ClipOf = ([lng, lat, heightM]) =>
  [0, 1, 2, 3].map(
    (i) => MATRIX[i] * lng + MATRIX[4 + i] * lat + MATRIX[8 + i] * heightM + MATRIX[12 + i]
  ) as [number, number, number, number];

function fakeMap(o: Partial<PixelMap> = {}): PixelMap {
  return {
    getTerrain: () => ({ source: 'terrain' }),
    unproject: ([x, y]) => ({ lng: x / 100, lat: y / 100 }),
    project: ([lng, lat]) => ({ x: lng * 100, y: lat * 100 }),
    queryTerrainElevation: () => 42,
    ...o
  };
}

describe('groundAtPixel', () => {
  it('gives the place and the ground’s height there', () => {
    expect(groundAtPixel(fakeMap(), 200, 300, clipOf)).toEqual({ lngLat: [2, 3], groundM: 42 });
  });

  it('gives none past the drawn frame’s far plane, though the point projects back', () => {
    expect(groundAtPixel(fakeMap(), 200, 500, clipOf)).not.toBeNull();
    expect(groundAtPixel(fakeMap(), 200, 501, clipOf)).toBeNull();
  });

  it('gives none where the point projects back over 3 px away', () => {
    const offBy = (dx: number, dy: number) =>
      fakeMap({ project: ([lng, lat]) => ({ x: lng * 100 + dx, y: lat * 100 + dy }) });
    expect(groundAtPixel(offBy(0, 4), 200, 300, clipOf)).toBeNull();
    expect(groundAtPixel(offBy(-4, 0), 200, 300, clipOf)).toBeNull();
    expect(groundAtPixel(offBy(0, 2.9), 200, 300, clipOf)).not.toBeNull();
  });

  it('gives none with no point, no elevation or no drawn frame', () => {
    const noElevation = fakeMap({ queryTerrainElevation: () => null });
    expect(groundAtPixel(noElevation, 200, 300, clipOf)).toBeNull();
    expect(groundAtPixel(fakeMap({ unproject: () => undefined }), 200, 300, clipOf)).toBeNull();
    expect(groundAtPixel(fakeMap(), 200, 300, () => null)).toBeNull();
  });

  it('gives none behind the camera', () => {
    expect(groundAtPixel(fakeMap(), 200, 300, () => [0, 0, -2, -1])).toBeNull();
  });

  it('gives a map with no terrain its own unproject and 0, in the sky too', () => {
    const noFrame = vi.fn(() => null);
    const flat = fakeMap({ getTerrain: () => null, queryTerrainElevation: () => null });
    expect(groundAtPixel(flat, 200, 900, noFrame)).toEqual({ lngLat: [2, 9], groundM: 0 });
    expect(noFrame).not.toHaveBeenCalled();
  });
});

describe('groundInSight', () => {
  const SIZE = { width: 200, height: 200 };
  /** Any point is drawn at the canvas's middle, 10 px of eye distance off. */
  const middle: ClipOf = () => [0, 0, 1, 10];
  /** The ray there meets the ground `w` off. */
  const meeting = (w: number) => {
    const asked: [number, number][] = [];
    const map = fakeMap({
      unproject: (at) => {
        asked.push(at);
        return { lng: 5, lat: 5 };
      },
      project: () => ({ x: 100, y: 100 })
    });
    const clip: ClipOf = ([lng]) => (lng === 5 ? [0, 0, 1, w] : middle([lng, 0, 0]));
    return { map, clip, asked };
  };

  it('asks once, at the pixel the point is drawn at', () => {
    const { map, clip, asked } = meeting(12);
    expect(groundInSight(map, SIZE, [1, 1, 30], clip)).toBe(true);
    expect(asked).toEqual([[100, 100]]);
  });

  it('is hidden by nearer ground only', () => {
    const near = meeting(9);
    expect(groundInSight(near.map, SIZE, [1, 1, 30], near.clip)).toBe(false);
    const same = meeting(10);
    expect(groundInSight(same.map, SIZE, [1, 1, 30], same.clip)).toBe(true);
  });

  it('is in sight with no ground drawn there, before a frame and behind the camera', () => {
    const { map, clip, asked } = meeting(9);
    const sky = { ...map, unproject: () => undefined };
    expect(groundInSight(sky, SIZE, [1, 1, 30], clip)).toBe(true);
    expect(groundInSight(map, SIZE, [1, 1, 30], () => null)).toBe(true);
    expect(groundInSight(map, SIZE, [1, 1, 30], () => [0, 0, -2, -1])).toBe(true);
    expect(asked).toEqual([]);
  });
});
