// The rule for the ground under a pixel, on a made-up camera: a map 100 px a degree, drawn to
// 5 degrees north.
import { describe, expect, it, vi } from 'vitest';
import { groundAtPixel, type ClipOf, type PixelMap } from './pixel';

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
