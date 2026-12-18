// Lighting parity on the fixture: the mesh layer against a copy of today's fill-extrusion layer
// (test/reference-fill-extrusion.ts), fog off, over the ground alone. The live-data measurement at
// the bench cameras is e2e/bench/mesh-parity.bench.ts's.
import { describe, expect, it } from 'vitest';
import type { CameraFrame, Theme } from '../types';
import { mountMeshMap } from './test/gpu-map';
import { parityStats } from './test/parity';

/** The middle of the fixture's buildings around parcel 3512014. */
const CENTRE: [number, number] = [-122.41869, 37.76006];
const CAMERAS: Record<string, CameraFrame> = {
  'top-down z16': { center: CENTRE, zoom: 16, pitch: 0, bearing: 0 },
  'pitch 55 z16': { center: CENTRE, zoom: 16, pitch: 55, bearing: 0 }
};

async function shot(
  theme: Theme,
  camera: CameraFrame,
  layers: { withMesh: boolean; withReference: boolean }
): Promise<Uint8Array> {
  const m = await mountMeshMap({ theme, camera, fog: false, ...layers });
  try {
    await m.settle();
    return m.pixels();
  } finally {
    m.destroy();
  }
}

describe('mesh lighting parity with fill-extrusion', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const [name, camera] of Object.entries(CAMERAS)) {
      it(`the mesh matches fill-extrusion within 6% mean channel difference (${theme}, ${name})`, async () => {
        const mesh = await shot(theme, camera, { withMesh: true, withReference: false });
        const reference = await shot(theme, camera, { withMesh: false, withReference: true });
        const ground = await shot(theme, camera, { withMesh: false, withReference: false });
        const stats = parityStats(mesh, reference, ground);
        expect(stats.meanPct, JSON.stringify(stats)).toBeLessThanOrEqual(6);
        expect(stats.buildingPx).toBeGreaterThan(500);
      });
    }
  }
});
