// A real timelapse shader compile error reaches the error state (timelapse-render §4.8
// "Errors", ruling R13): the timeline's buildings are the mesh layer's sim programs (mesh lots
// stage 2), so a broken sim vertex shader is what fails. Own file: vi.mock is file-wide.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Manifest } from '$lib/data/manifest';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import type { GeneratedBuilding } from '$lib/generator';
import SimMap from './SimMap.svelte';
import genJson from './fixtures/generated-small.json';
import { packCell } from './pack';
import { DAYS, timelineSmall } from './fixtures/timeline-small';
import { timelineLookups } from './fixtures/timeline-lookups';
import type { SimMapHandle } from './types';

const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

// The real sim shaders, with the vertex shader made invalid GLSL (an undeclared name in main).
vi.mock('./mesh/sim-shaders', async (importOriginal) => {
  const real = await importOriginal<typeof import('./mesh/sim-shaders')>();
  const i = real.SIM_VERTEX_SHADER.lastIndexOf('}');
  return {
    ...real,
    SIM_VERTEX_SHADER: `${real.SIM_VERTEX_SHADER.slice(0, i)}  undeclared_x = 1.0;\n}\n`
  };
});

const ERROR_COPY = "The map couldn't load. Reload the page to try again.";

let hosts: HTMLElement[] = [];
let rejections: unknown[] = [];
const onRejection = (e: PromiseRejectionEvent) => rejections.push(e.reason);

beforeEach(() => {
  rejections = [];
  window.addEventListener('unhandledrejection', onRejection);
});

afterEach(() => {
  window.removeEventListener('unhandledrejection', onRejection);
  for (const h of hosts) h.remove();
  hosts = [];
  vi.restoreAllMocks();
});

describe('SimMap timelapse shader errors', { timeout: 30_000 }, () => {
  it('a GLSL error shows the error state, logged once, with no unhandled rejection', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // luma's shader source dump and debug hint.
    for (const m of ['log', 'info', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation(() => {});
    const target = document.createElement('div');
    target.style.cssText = 'width:600px;height:400px';
    document.body.appendChild(target);
    hosts.push(target);
    let resolveReady!: (h: SimMapHandle) => void;
    const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
    await render(SimMap, { target, props: { manifest, onready: resolveReady } });
    const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
    const h = await ready;
    h.setTimelineLookups(timelineLookups);
    h.setTime(DAYS.a.construction);
    h.applyTimeline(timelineSmall);
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('error');
    await expect.element(page.getByRole('alert')).toMatchTextContent(ERROR_COPY);
    // Further frames and calls add nothing: the controller is destroyed and logs once.
    h.setTime(DAYS.a.construction + 100);
    h.getMap()?.triggerRepaint();
    for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    const shaderLogs = error.mock.calls.filter((c) => c[0] === '[map] timelapse shader');
    expect(shaderLogs).toHaveLength(1);
    // The sim program's own error (the info log can be empty under SwiftShader).
    expect(String(shaderLogs[0][1])).toMatch(/mesh-lots sim/);
    expect(rejections).toEqual([]);
    expect(root.dataset.state).toBe('error');
  });

  it("/p: the generated buildings' first update shows the error state; the failure logs once", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const m of ['log', 'info', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation(() => {});
    const target = document.createElement('div');
    target.style.cssText = 'width:600px;height:400px';
    document.body.appendChild(target);
    hosts.push(target);
    let resolveReady!: (h: SimMapHandle) => void;
    const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
    await render(SimMap, { target, props: { manifest, onready: resolveReady } });
    const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
    const h = await ready;
    // Nothing to draw yet: the map stays usable.
    expect(root.dataset.state).toBe('ready');
    const pack = packCell(
      '50_25',
      (genJson as unknown as GeneratedBuilding[])
        .slice(0, 3)
        .map((b) => ({ building: b, existingUnits: 0 }))
    );
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: pack, rising: null }],
      removedCells: [],
      hide: { add: [], remove: [] }
    });
    // The programs compile with the first sim cell's frame: wait on frames, not a clock.
    while (root.dataset.state !== 'error') await new Promise((r) => requestAnimationFrame(r));
    await expect.element(page.getByRole('alert')).toMatchTextContent(ERROR_COPY);
    h.getMap()?.triggerRepaint();
    for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    const logs = error.mock.calls.filter((c) => c[0] === '[map] mesh sim programs');
    expect(logs).toHaveLength(1);
    expect(String(logs[0][1])).toMatch(/mesh-lots sim/);
    expect(rejections).toEqual([]);
  });
});
