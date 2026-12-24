// The ring is worked out afresh only when something it depends on changed, and a map at rest draws
// one frame to get its ring back. In a file of its own: vi.mock spies on ./tiles for every test in
// the file.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountMeshMap, type MeshMap } from './test/gpu-map';
import { aheadBudget, cacheCapBytes, JUST_SEEN_MS, tilesAhead } from './tiles';
import type { FromWorker, ToWorker } from './types';

vi.mock('./tiles', { spy: true });

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

it('a still view keeps its ring, and a moved camera has another worked out', async () => {
  const center: [number, number] = [-122.4, 37.79];
  const camera = { center, zoom: 15, pitch: 45, bearing: 20 };
  open = await mountMeshMap({ camera, layerOptions: { ahead: true } });
  await open.settle();
  await open.frame();
  const calls = vi.mocked(tilesAhead).mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  for (let i = 0; i < 5; i++) await open.frame();
  expect(tilesAhead).toHaveBeenCalledTimes(calls);
  open.map.jumpTo({ center: [center[0] + 0.0001, center[1]] });
  await open.frame();
  expect(vi.mocked(tilesAhead).mock.calls.length).toBeGreaterThan(calls);
});

describe('a map at rest whose cache is full of tiles just seen', () => {
  /** Of the cache here: every tile is empty, and counts this. */
  const TILE_BYTES = 64;
  const TILES_HELD = 4;
  /** The middle of a z15 tile: a 256 px view there wants it alone. */
  const at = (x: number): [number, number] => {
    const y = Math.PI * (1 - (2 * 12667.5) / 2 ** 15);
    return [((x + 0.5) / 2 ** 15) * 360 - 180, (Math.atan(Math.sinh(y)) * 180) / Math.PI];
  };
  const asked: string[] = [];
  let skippedMs = 0;

  /** Answers every tile at once, empty. */
  function createWorker(): Worker {
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(m: ToWorker) {
        if (m.type !== 'tile') return;
        const { z, x, y } = m;
        asked.push(`${z}/${x}/${y}`);
        const data: FromWorker = { type: 'tile', z, x, y, mesh: null, source: 'mvt', decodeMs: 0 };
        queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<FromWorker>));
      },
      terminate() {}
    };
    return worker as unknown as Worker;
  }

  function pass(ms: number): void {
    skippedMs += ms;
    vi.advanceTimersByTime(ms);
  }

  /** The map once it has seen this many places a tile each, at rest at the last. */
  async function seen(places: number): Promise<MeshMap> {
    asked.length = 0;
    skippedMs = 0;
    vi.mocked(cacheCapBytes).mockReturnValue(TILES_HELD * TILE_BYTES);
    vi.mocked(aheadBudget).mockReturnValue(2 * TILE_BYTES);
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + skippedMs);
    const camera = { center: at(5230), zoom: 15, pitch: 0, bearing: 0 };
    const m = (open = await mountMeshMap({
      camera,
      fog: false,
      layerOptions: { ahead: true, createWorker }
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < places; i++) {
      m.map.jumpTo({ center: at(5230 + i * 4) });
      for (let n = 0; n < 6; n++) await m.frame();
    }
    return m;
  }
  const drawn = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => requestAnimationFrame(r));
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(cacheCapBytes).mockReset();
    vi.mocked(aheadBudget).mockReset();
  });

  it.each([
    ['once the stop for a crowded cache ends', TILES_HELD + 1],
    ['once those tiles are seen long ago', TILES_HELD]
  ])('gets its ring %s, then goes idle', async (_, places) => {
    const { map, layer } = await seen(places);
    const before = asked.length;
    const repaint = vi.spyOn(map, 'triggerRepaint');
    expect(layer!.stats()).toMatchObject({ tilesAhead: 0, pendingAhead: 0 });
    pass(JUST_SEEN_MS / 2);
    await drawn();
    expect(repaint).not.toHaveBeenCalled();
    pass(JUST_SEEN_MS);
    await drawn();
    expect(asked.length).toBeGreaterThan(before);
    expect(layer!.stats()).toMatchObject({ tilesAhead: 2, pendingAhead: 0 });
    repaint.mockClear();
    for (let i = 0; i < 4; i++) {
      pass(JUST_SEEN_MS + 1);
      await drawn();
    }
    expect(repaint).not.toHaveBeenCalled();
  });

  it.each([
    ['removed', (m: MeshMap) => void m.map.removeLayer('mesh-lots')],
    ['without its context', (m: MeshMap) => void m.map.fire('webglcontextlost')]
  ])('waits for no frame once the layer is %s', async (_, end) => {
    const m = await seen(TILES_HELD + 1);
    const waiting = vi.getTimerCount();
    expect(waiting).toBeGreaterThan(0);
    end(m);
    expect(vi.getTimerCount()).toBe(waiting - 1);
  });
});
