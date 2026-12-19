// A sim program that fails to compile (spec sec-shader; plan Task 6): its own file because
// vi.mock replaces ./sim-shaders for every test in the file.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKENS } from '../palette';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { createLotRuntime } from './lot-control';
import { mountMeshMap, type MeshMap } from './test/gpu-map';
import { B, STATE_CELL } from './test/sim-cells';

vi.mock('./sim-shaders', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sim-shaders')>();
  return { ...real, SIM_VERTEX_SHADER: `${real.SIM_VERTEX_SHADER}\nthis is not glsl;\n` };
});

type Rgb = [number, number, number];
const AT: [number, number] = [-122.4179679, 37.7601348];
const land = (): Rgb => {
  const h = TOKENS.light.land.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const diff = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i])));

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

describe('a broken sim program', () => {
  it('a broken sim program reports through onSimProgramError and tiles still draw', async () => {
    const errors: Error[] = [];
    const runtime = createLotRuntime();
    const m = await mountMeshMap({
      fog: false,
      camera: { center: AT, zoom: 17, pitch: 0, bearing: 0 },
      runtime,
      layerOptions: { onSimProgramError: (e) => errors.push(e) }
    });
    open = m;
    await m.settle();
    runtime.simBuildings.setClock({ day: B + 1250, theme: 'light', pulse: null });
    runtime.simBuildings.setTimelineCell(STATE_CELL, timelineLookups);
    for (let i = 0; i < 400 && runtime.simBuildings.pending > 0; i++) await m.frame();
    expect(runtime.simBuildings.pending).toBe(0);
    await m.settle();
    await m.frame();
    expect(errors.length).toBe(1);
    expect(errors[0]).toBeInstanceOf(Error);
    // The fixture tower still draws as a lit roof; no sim cell is drawn.
    expect(diff(m.pixelAt(AT), land())).toBeGreaterThan(20);
    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    expect(m.layer!.stats().simCellsDrawn).toBe(0);
  });
});
