import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { OPS_MAX, emptyPlan, quantize, type Plan, type PlanOp } from '$lib/plan';
import { createMapGround, type MapGroundOwner } from '$lib/map/ground/map-ground';
import { hillGrid } from '$lib/map/test/hill-grid';
import type { Manifest } from '$lib/data/manifest';
import { GRID_ORIGIN, gridLngLat } from '$lib/plan/fixtures/grid-20x20';
import { SimClient, type WorkerLike } from '$lib/sim/client';
import manifest1 from '$lib/sim/fixtures/data/fixture-1/manifest.json';
import { createSimHost } from '$lib/sim/host';
import type { ChunksResponse, DiffResponse, OpStats } from '$lib/sim/protocol';
import {
  BrushController,
  type BrushControllerDeps,
  type ControllerMap
} from './BrushController.svelte';
import { createEditor, type Editor } from './editor.svelte';
import { MSG } from './messages';
import type { OverlayCtors } from './overlay';
import { BrushState } from './state.svelte';

type Ev = 'move' | 'moveend' | 'zoom';

function fakeCtors(): OverlayCtors {
  const mk = () =>
    class {
      props: Record<string, unknown>;
      id: string;
      constructor(props: Record<string, unknown>) {
        this.props = props;
        this.id = props.id as string;
      }
    } as unknown as new (props: Record<string, unknown>) => Layer;
  return {
    ScatterplotLayer: mk(),
    PathLayer: mk(),
    GroundHugExtension: class {} as unknown as OverlayCtors['GroundHugExtension']
  };
}

interface Fixture {
  box: HTMLDivElement;
  canvas: HTMLCanvasElement;
  map: ControllerMap & {
    zoom: number;
    fire(ev: Ev): void;
    outOfBox: boolean;
    unproject(p: [number, number]): { lng: number; lat: number };
  };
  handle: {
    pan: boolean[];
    overlays: Layer[][];
    ground: MapGroundOwner;
    /** Whether the pixel is sky; every one of `groundAtPixel`'s points, in order. */
    sky(x: number, y: number): boolean;
    asked: [number, number][];
    /** Whether a hill hides the place; every one of `groundInSight`'s, in order. */
    hides(lng: number, lat: number): boolean;
    looked: [number, number][];
  };
  client: {
    rev: number;
    previews: { rev: number; op: PlanOp }[];
    commits: { rev: number; op: PlanOp }[];
    cancels: number[];
    undos: string[];
    prefetches: number[][];
  };
  editor: Editor;
  state: BrushState;
  crosshair: boolean[];
  flushRaf(): number;
  layers: OverlayCtors;
  ctl: BrushController;
}

let fx: Fixture;

interface SetupOpts {
  plan?: Plan;
  noPreview?: boolean;
  ground?: MapGroundOwner;
  /** In place of the recording client. */
  client?: BrushControllerDeps['client'];
}

function setup(opts: SetupOpts = {}): Fixture {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:300px';
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.width = 400;
  canvas.height = 300;
  box.appendChild(canvas);
  document.body.appendChild(box);

  const listeners = new Map<Ev, Set<() => void>>();
  const map: Fixture['map'] = {
    zoom: 17,
    outOfBox: false,
    getCanvas: () => canvas,
    getCanvasContainer: () => box,
    unproject: ([x, y]) =>
      map.outOfBox ? { lng: 0, lat: 0 } : { lng: -122.42 + x * 1e-5, lat: 37.76 - y * 1e-5 },
    getCenter: () => ({ lng: -122.42, lat: 37.76 }),
    getZoom: () => map.zoom,
    getBounds: () => ({
      getWest: () => -122.43,
      getSouth: () => 37.75,
      getEast: () => -122.41,
      getNorth: () => 37.77
    }),
    on: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    off: (ev, fn) => void listeners.get(ev)?.delete(fn),
    fire: (ev) => listeners.get(ev)?.forEach((fn) => fn())
  };

  const handle: Fixture['handle'] = {
    pan: [],
    overlays: [],
    ground: opts.ground ?? createMapGround(null),
    sky: () => false,
    asked: [],
    hides: () => false,
    looked: []
  };
  const client: Fixture['client'] = {
    rev: 0,
    previews: [],
    commits: [],
    cancels: [],
    undos: [],
    prefetches: []
  };
  const clientApi: BrushControllerDeps['client'] = {
    datasetVersion: 'fixture-0',
    preview: (op) => {
      const rev = ++client.rev;
      client.previews.push({ rev, op: structuredClone(op) });
      return rev;
    },
    cancelPreview: () => {
      const rev = ++client.rev;
      client.cancels.push(rev);
      return rev;
    },
    commit: (op) => {
      const rev = ++client.rev;
      client.commits.push({ rev, op: structuredClone(op) });
      return rev;
    },
    undo: (id) => {
      client.undos.push(id);
      return ++client.rev;
    },
    prefetch: (bbox) => void client.prefetches.push([...bbox])
  } as BrushControllerDeps['client'];
  if (opts.noPreview) {
    delete clientApi.preview;
    delete clientApi.cancelPreview;
  }

  const editor = createEditor(opts.plan ?? emptyPlan('fixture-0'));
  const state = new BrushState({ fine: true, storage: null });
  state.phase = 'ready';

  let seq = 0;
  const rafQ = new Map<number, () => void>();
  const flushRaf = () => {
    const fns = [...rafQ.values()];
    rafQ.clear();
    fns.forEach((f) => f());
    return fns.length;
  };
  const crosshair: boolean[] = [];

  const layers = fakeCtors();
  const ctl = new BrushController({
    handle: {
      setPanEnabled: (b) => void handle.pan.push(b),
      setOverlayLayers: (l) => void handle.overlays.push(l),
      ground: handle.ground,
      groundAtPixel: (x, y) => {
        handle.asked.push([x, y]);
        if (handle.sky(x, y)) return null;
        const { lng, lat } = map.unproject([x, y]);
        return [lng, lat];
      },
      groundInSight: (lng, lat) => {
        handle.looked.push([lng, lat]);
        return !handle.hides(lng, lat);
      }
    },
    map,
    client: opts.client ?? clientApi,
    editor,
    state,
    layers,
    raf: (cb) => {
      rafQ.set(++seq, cb);
      return seq;
    },
    cancelRaf: (h) => void rafQ.delete(h),
    dark: () => false,
    onCrosshair: (v) => void crosshair.push(v)
  });
  ctl.attach();
  flushSync();
  return { box, canvas, map, handle, client, editor, state, crosshair, flushRaf, layers, ctl };
}

interface P {
  id?: number;
  type?: string;
  button?: number;
  primary?: boolean;
}

function ptr(kind: string, x: number, y: number, p: P = {}): PointerEvent {
  const e = new PointerEvent(kind, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    pointerId: p.id ?? 1,
    pointerType: p.type ?? 'mouse',
    button: p.button ?? (kind === 'pointermove' ? -1 : 0),
    isPrimary: p.primary ?? true
  });
  fx.canvas.dispatchEvent(e);
  return e;
}
const down = (x: number, y: number, p?: P) => ptr('pointerdown', x, y, p);
const move = (x: number, y: number, p?: P) => ptr('pointermove', x, y, p);
const up = (x: number, y: number, p?: P) => ptr('pointerup', x, y, p);

function key(k: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}
function keyUp(k: string, target: EventTarget = document.body) {
  const e = new KeyboardEvent('keyup', { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

function diff(rev: number, phase: DiffResponse['phase'], stats?: OpStats): DiffResponse {
  return { type: 'diff', rev, phase, stats, complete: true } as unknown as DiffResponse;
}

/** A short drag from (0,0) to (60,0), acked so nothing is in flight, then pointer-up. */
function stroke(p: P = {}) {
  down(0, 0, p);
  for (let x = 10; x <= 60; x += 10) move(x, 0, p);
  fx.flushRaf();
  const last = fx.client.previews.at(-1);
  if (last) fx.ctl.onDiff(diff(last.rev, 'preview'), false);
  up(60, 0, p);
}

const lastPan = () => fx.handle.pan.at(-1);
const ids = (layers: Layer[] | undefined) => (layers ?? []).map((l) => l.id);

beforeEach(() => {
  fx = setup();
});

afterEach(() => {
  fx.ctl.destroy();
  fx.state.destroy();
  fx.box.remove();
});

describe('BrushController drag, previews and commit', () => {
  it('sends at most one preview in flight, once per raf, and commits the last preview path', () => {
    down(0, 0);
    expect(fx.ctl.stroking).toBe(true);
    let x = 0;
    const moves = (n: number) => {
      for (let i = 0; i < n; i++) move((x += 10), 0);
    };

    moves(3);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);
    const first = fx.client.previews[0].rev;

    moves(3);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1); // still in flight

    fx.ctl.onDiff(diff(first, 'preview'), false);
    moves(3);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2);

    moves(1); // x = 100
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2);
    fx.ctl.onDiff(diff(fx.client.previews[1].rev, 'preview'), false);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(3);
    fx.ctl.onDiff(diff(fx.client.previews[2].rev, 'preview'), false);
    expect(fx.flushRaf()).toBe(0);

    up(100, 0);
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.editor.plan.ops).toHaveLength(1);
    const op = fx.editor.plan.ops[0];
    expect(fx.client.commits).toHaveLength(1);
    expect(fx.client.commits[0].op).toEqual(op);
    expect(fx.ctl.lastCommitRev).toBe(fx.client.commits[0].rev);
    expect(fx.ctl.markedCommitRev).toBe(fx.client.commits[0].rev);
    // Acceptance 2: the committed op is the last preview.
    expect(op.path).toEqual(fx.client.previews[2].op.path);
    expect(op.id).toBe(fx.client.previews[2].op.id);
    expect(op.kind).toBe('paint');
    expect(op.kind === 'paint' && op.stories).toBe(6);
    expect(Number.isInteger(op.radiusM)).toBe(true);
    expect(fx.client.cancels).toHaveLength(0);
  });

  it('freezes an integer radius and the stories at pointer-down', () => {
    fx.state.setRadius(33.7);
    down(0, 0);
    move(30, 0);
    key(']');
    key('=');
    up(30, 0);
    const op = fx.editor.plan.ops[0];
    expect(op.radiusM).toBe(34);
    expect(Number.isInteger(op.radiusM)).toBe(true);
    expect(op.kind === 'paint' && op.stories).toBe(6);
    expect(fx.state.stories).toBe(7);
  });

  it('builds erase ops without a stories key', () => {
    fx.ctl.setTool('erase');
    stroke();
    const op = fx.editor.plan.ops[0];
    expect(op.kind).toBe('erase');
    expect('stories' in op).toBe(false);
    expect('stories' in fx.client.commits[0].op).toBe(false);
  });

  it('previews the final tail before committing when pointer-up lands in the same frame (F-4)', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    fx.ctl.onDiff(diff(fx.client.previews[0].rev, 'preview'), false); // acked: none in flight
    move(60, 0);
    up(60, 0); // no raf flush: the tail (30 → 60) was never previewed by the frame loop
    const last = fx.client.previews.at(-1)!;
    const commit = fx.client.commits[0];
    expect(fx.client.previews).toHaveLength(2);
    expect(last.op.path).toEqual(commit.op.path);
    expect(last.op.id).toBe(commit.op.id);
    expect(last.rev).toBeLessThan(commit.rev);
    expect(fx.flushRaf()).toBe(0); // nothing more goes out for the finished stroke
  });

  it('previews the final tail before committing while a preview is in flight (F-4)', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf(); // preview 1 in flight, never acked
    move(60, 0);
    fx.flushRaf(); // held back by the one-in-flight limit
    expect(fx.client.previews).toHaveLength(1);
    up(60, 0);
    expect(fx.client.previews).toHaveLength(2);
    expect(fx.client.previews[1].op.path).toEqual(fx.client.commits[0].op.path);
    expect(fx.client.previews[1].rev).toBeLessThan(fx.client.commits[0].rev);
  });

  it('sends no extra preview when the last preview already shows the whole path', () => {
    down(0, 0);
    move(60, 0);
    fx.flushRaf();
    fx.ctl.onDiff(diff(fx.client.previews[0].rev, 'preview'), false);
    up(60, 0);
    expect(fx.client.previews).toHaveLength(1);
    expect(fx.client.previews[0].op.path).toEqual(fx.client.commits[0].op.path);
  });

  it('commits a one-point stamp for a click with no movement', () => {
    down(5, 5);
    up(5, 5);
    expect(fx.editor.plan.ops).toHaveLength(1);
    expect(fx.editor.plan.ops[0].path).toHaveLength(1);
  });

  it('splits a stroke that reaches PATH_MAX_POINTS into two continuous ops', () => {
    fx.state.setRadius(5); // spacing 2.5 m; 3 px ≈ 2.6 m, so every move is kept
    down(0, 0);
    for (let i = 1; i <= 2010; i++) move(i * 3, (i % 2) * 0.5);
    expect(fx.client.commits).toHaveLength(1);
    expect(fx.editor.plan.ops).toEqual([]); // the plan takes the drag whole, on release
    up(2010 * 3, 0);
    expect(fx.editor.plan.ops).toHaveLength(2);
    const a = fx.editor.plan.ops[0];
    expect(a.path).toHaveLength(2000);
    const b = fx.editor.plan.ops[1];
    expect(b.id).not.toBe(a.id);
    expect(b.path[0]).toEqual(a.path.at(-1));
    expect(b.radiusM).toBe(5);
  });

  it('produces no op for an out-of-bbox stroke', () => {
    fx.map.outOfBox = true;
    stroke();
    expect(fx.editor.plan.ops).toHaveLength(0);
    expect(fx.client.commits).toHaveLength(0);
    expect(fx.client.previews).toHaveLength(0);
    expect(fx.client.cancels).toHaveLength(0);
  });

  it('sends cancelPreview on cancel only when a preview was sent', () => {
    down(0, 0);
    move(30, 0);
    key('Escape');
    expect(fx.client.cancels).toHaveLength(0);
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    key('Escape');
    expect(fx.client.cancels).toHaveLength(1);
    expect(fx.editor.plan.ops).toHaveLength(0);
  });

  it('refuses a commit at OPS_MAX, cancels the preview and announces', () => {
    fx.ctl.destroy();
    fx.box.remove();
    const ops: PlanOp[] = Array.from({ length: OPS_MAX }, (_, i) => ({
      kind: 'erase',
      radiusM: 5,
      path: [[-122.41, 37.76]],
      id: `o${i}`
    }));
    fx = setup({ plan: { schema: 1, datasetVersion: 'fixture-0', ops } });
    stroke();
    expect(fx.editor.plan.ops).toHaveLength(OPS_MAX);
    expect(fx.client.commits).toHaveLength(0);
    expect(fx.client.cancels).toHaveLength(1);
    expect(fx.state.announcement).toBe('Plan too large to save. Undo some strokes.');
    expect(fx.ctl.stroking).toBe(false);
  });

  it('announces the commit stats for the awaited op only', () => {
    stroke();
    const op = fx.editor.plan.ops[0];
    const stats: OpStats = {
      opId: op.id,
      kind: 'paint',
      stories: 6,
      covered: 3,
      ineligible: 0,
      underwater: 0,
      built: 2,
      notBigger: 1,
      removed: 0,
      partial: false
    };
    fx.ctl.onDiff(diff(fx.ctl.lastCommitRev!, 'commit', { ...stats, opId: 'other' }), false);
    expect(fx.state.announcement).toBe('');
    fx.ctl.onDiff(diff(fx.ctl.lastCommitRev!, 'commit', stats), false);
    expect(fx.state.announcement).toBe('6 stories on 3 lots');
  });

  it('ignores non-primary buttons and treats a pen like a mouse', () => {
    down(0, 0, { button: 2 });
    expect(fx.ctl.stroking).toBe(false);
    move(30, 0);
    up(30, 0, { button: 2 });
    expect(fx.editor.plan.ops).toHaveLength(0);

    stroke({ type: 'pen', id: 7 });
    expect(fx.editor.plan.ops).toHaveLength(1);
  });

  it('does not paint when read-only or before ready, even if state.tool is paint', () => {
    fx.state.phase = 'loading';
    flushSync();
    expect(lastPan()).toBe(true);
    down(0, 0);
    expect(fx.ctl.stroking).toBe(false);
    up(0, 0);

    fx.state.phase = 'ready';
    fx.editor.load(emptyPlan('fixture-0'), { readOnly: true });
    flushSync();
    expect(fx.state.tool).toBe('paint');
    expect(lastPan()).toBe(true);
    down(0, 0);
    expect(fx.ctl.stroking).toBe(false);
    up(0, 0);
    key('Enter', {}, fx.canvas);
    expect(fx.editor.plan.ops).toHaveLength(0);
  });
});

describe('BrushController pan mode and Space', () => {
  it('disables pan in paint mode and enables it for Move', () => {
    expect(lastPan()).toBe(false);
    expect(fx.box.style.cursor).toBe('crosshair');
    fx.ctl.setTool('move');
    flushSync();
    expect(lastPan()).toBe(true);
    expect(fx.box.style.cursor).toBe('');
  });

  it('claims touch-action in paint mode (no browser pointercancel) and returns it to MapLibre', () => {
    expect(fx.box.style.touchAction).toBe('none');
    key(' ');
    flushSync();
    expect(fx.box.style.touchAction).toBe('');
    keyUp(' ');
    flushSync();
    expect(fx.box.style.touchAction).toBe('none');
    fx.ctl.setTool('move');
    flushSync();
    expect(fx.box.style.touchAction).toBe('');
    fx.ctl.setTool('erase');
    flushSync();
    expect(fx.box.style.touchAction).toBe('none');
    fx.ctl.destroy();
    expect(fx.box.style.touchAction).toBe('');
  });

  it('Space while the Paint tool is chosen keeps temporary Move', () => {
    const e = key(' ');
    flushSync();
    expect(e.defaultPrevented).toBe(true);
    expect(lastPan()).toBe(true);
    expect(fx.box.style.cursor).toBe('grab');
    down(0, 0);
    expect(fx.ctl.stroking).toBe(false);
    up(0, 0);
    keyUp(' ');
    flushSync();
    expect(lastPan()).toBe(false);
  });

  it('Space while the tool is Move: no spaceHeld and the key is not handled', () => {
    fx.ctl.setTool('move');
    flushSync();
    const e = key(' ');
    flushSync();
    expect(e.defaultPrevented).toBe(false);
    expect(fx.state.spaceHeld).toBe(false);
    // A repeat while held is not handled either: nothing was taken.
    const r = key(' ', { repeat: true });
    expect(r.defaultPrevented).toBe(false);
    keyUp(' ');
    flushSync();
    expect(fx.state.spaceHeld).toBe(false);
    expect(lastPan()).toBe(true);
  });

  it('Space on a read-only editor: no spaceHeld and the key is not handled', () => {
    fx.editor.load(fx.editor.plan, { readOnly: true });
    flushSync();
    const e = key(' ');
    flushSync();
    expect(e.defaultPrevented).toBe(false);
    expect(fx.state.spaceHeld).toBe(false);
  });

  it('ignores Space during a stroke', () => {
    down(0, 0);
    const n = fx.handle.pan.length;
    const e = key(' ');
    flushSync();
    expect(e.defaultPrevented).toBe(false);
    expect(fx.handle.pan.slice(n)).not.toContain(true);
    move(30, 0);
    expect(fx.ctl.stroking).toBe(true);
    up(30, 0);
    expect(fx.editor.plan.ops).toHaveLength(1);
  });

  it('leaves Space alone on buttons and other controls', () => {
    const btn = document.createElement('button');
    const radio = document.createElement('div');
    radio.setAttribute('role', 'radio');
    document.body.appendChild(btn);
    document.body.appendChild(radio);
    for (const t of [btn, radio]) {
      const e = key(' ', {}, t);
      flushSync();
      expect(e.defaultPrevented).toBe(false);
      expect(fx.state.spaceHeld).toBe(false);
    }
    expect(lastPan()).toBe(false);
    btn.remove();
    radio.remove();
  });

  it('releases Space on window blur', () => {
    key(' ');
    flushSync();
    expect(lastPan()).toBe(true);
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(fx.state.spaceHeld).toBe(false);
    expect(lastPan()).toBe(false);
  });

  it('survives keyboard events with an undefined key', () => {
    const errors: unknown[] = [];
    const onErr = (e: ErrorEvent) => errors.push(e.error);
    window.addEventListener('error', onErr);
    const e = new KeyboardEvent('keydown', { bubbles: true });
    Object.defineProperty(e, 'key', { value: undefined });
    document.body.dispatchEvent(e);
    window.removeEventListener('error', onErr);
    expect(errors).toEqual([]);
  });
});

describe('BrushController touch', () => {
  it('cancels on a second touch and needs a fresh touch to paint again', () => {
    const t1 = { type: 'touch', id: 1 };
    down(0, 0, t1);
    move(40, 0, t1);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);
    down(50, 50, { type: 'touch', id: 2, primary: false });
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.client.cancels).toHaveLength(1);
    expect(fx.editor.plan.ops).toHaveLength(0);

    up(50, 50, { type: 'touch', id: 2, primary: false });
    move(80, 0, t1);
    fx.flushRaf();
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.client.previews).toHaveLength(1);
    up(80, 0, t1);
    expect(fx.editor.plan.ops).toHaveLength(0);

    stroke({ type: 'touch', id: 3 });
    expect(fx.editor.plan.ops).toHaveLength(1);
  });
});

describe('BrushController cancel paths', () => {
  it('cancels on Escape', () => {
    down(0, 0);
    move(30, 0);
    key('Escape');
    up(30, 0);
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.editor.plan.ops).toHaveLength(0);
  });

  it('cancels on window blur and pointercancel', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    window.dispatchEvent(new Event('blur'));
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.client.cancels).toHaveLength(1);
    up(30, 0);

    down(0, 0);
    ptr('pointercancel', 0, 0);
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.editor.plan.ops).toHaveLength(0);
  });

  it.each([
    ['e', 'erase'],
    ['v', 'move'],
    ['b', 'paint']
  ] as const)('cancels on %s mid-stroke and switches tool', (k, tool) => {
    if (tool === 'paint') fx.ctl.setTool('erase');
    down(0, 0);
    move(30, 0);
    key(k);
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.state.tool).toBe(tool);
    up(30, 0);
    expect(fx.editor.plan.ops).toHaveLength(0);
  });
});

describe('BrushController keyboard stamp, undo and redo', () => {
  it('stamps at the quantised centre on Enter only when the canvas is focused', () => {
    fx.canvas.focus();
    const e = key('Enter', {}, fx.canvas);
    expect(e.defaultPrevented).toBe(true);
    expect(fx.editor.plan.ops).toHaveLength(1);
    const op = fx.editor.plan.ops[0];
    expect(op.path).toEqual([[quantize(-122.42), quantize(37.76)]]);
    expect(fx.client.commits[0].op).toEqual(op);

    const btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.focus();
    key('Enter', {}, btn);
    expect(fx.editor.plan.ops).toHaveLength(1);
    btn.remove();
  });

  it('ignores undo mid-stroke, then undoes and redoes with announcements', () => {
    stroke();
    const id = fx.editor.plan.ops[0].id;
    down(0, 0);
    move(30, 0);
    const z = key('z', { ctrlKey: true });
    expect(z.defaultPrevented).toBe(true);
    expect(fx.client.undos).toEqual([]);
    expect(fx.editor.plan.ops).toHaveLength(1);
    key('Escape');

    key('z', { ctrlKey: true });
    expect(fx.client.undos).toEqual([id]);
    expect(fx.editor.plan.ops).toHaveLength(0);
    expect(fx.state.announcement).toBe('Undid paint, 6 stories');

    const strokeRev = fx.ctl.markedCommitRev;
    expect(strokeRev).toBe(fx.client.commits[0].rev);
    key('z', { ctrlKey: true, shiftKey: true });
    expect(fx.client.commits.at(-1)!.op.id).toBe(id);
    expect(fx.ctl.lastCommitRev).toBe(fx.client.commits.at(-1)!.rev);
    // A redo sets no pointerup mark, so the page must not measure it (it would span from the
    // stroke's pointerup): markedCommitRev stays on the stroke.
    expect(fx.ctl.markedCommitRev).toBe(strokeRev);
    expect(fx.ctl.markedCommitRev).not.toBe(fx.ctl.lastCommitRev);
    expect(fx.editor.plan.ops).toHaveLength(1);
    expect(fx.state.announcement).toBe('Redid paint, 6 stories');
  });

  it('steps stories and radius from the keyboard', () => {
    key('=');
    key('-');
    key('-');
    key(']');
    expect(fx.state.stories).toBe(5);
    expect(fx.state.radiusM).toBe(38);
  });

  it('leaves stories alone for + / = / - on the focused canvas, where MapLibre zooms (F-1)', () => {
    fx.canvas.focus();
    const before = fx.state.stories;
    key('+', { shiftKey: true }, fx.canvas);
    key('=', {}, fx.canvas);
    key('-', {}, fx.canvas);
    expect(fx.state.stories).toBe(before);
    fx.canvas.blur();
  });
});

describe('BrushController overlay, crosshair, prefetch', () => {
  it('shows the hover ring in paint mode and clears to [] for Move', () => {
    move(20, 20);
    flushSync();
    expect(ids(fx.handle.overlays.at(-1))).toContain('brush-ring');
    fx.ctl.setTool('move');
    flushSync();
    expect(fx.handle.overlays.at(-1)).toEqual([]);
  });

  it('draws only the ring during a stroke, never a swath (partner ruling 2026-10-12)', () => {
    for (const tool of ['paint', 'erase'] as const) {
      fx.ctl.setTool(tool);
      flushSync();
      fx.flushRaf(); // the other tool's ring is gone
      const n = fx.handle.overlays.length;
      down(0, 0);
      move(40, 0);
      move(0, 5);
      move(40, 10);
      flushSync();
      expect(ids(fx.handle.overlays.at(-1))).toEqual(['brush-ring']);
      expect(fx.handle.overlays.slice(n).flatMap(ids)).not.toContain('brush-swath');
      up(40, 10);
      flushSync();
    }
  });

  it('does not follow touch hover', () => {
    const n = fx.handle.overlays.length;
    move(20, 20, { type: 'touch' });
    flushSync();
    expect(fx.handle.overlays.slice(n).flatMap(ids)).not.toContain('brush-ring');
  });

  it('labels the canvas and reports the crosshair on focus', () => {
    expect(fx.canvas.getAttribute('aria-label')).toBe(MSG.mapLabel);
    fx.canvas.focus();
    expect(fx.crosshair.at(-1)).toBe(fx.canvas.matches(':focus-visible'));
    fx.canvas.blur();
    expect(fx.crosshair.at(-1)).toBe(false);
  });

  it('asks for the lots of a view already in place: attached, ready, or back from Move', () => {
    const view = [-122.43, 37.75, -122.41, 37.77];
    expect(fx.client.prefetches, 'attached to a map that has already moved').toEqual([view]);
    fx.ctl.setTool('move');
    flushSync();
    expect(fx.client.prefetches).toHaveLength(1);
    fx.ctl.setTool('paint');
    flushSync();
    expect(fx.client.prefetches, 'back from Move').toEqual([view, view]);
    fx.state.phase = 'loading';
    flushSync();
    fx.state.phase = 'ready';
    flushSync();
    expect(fx.client.prefetches, 'ready again').toEqual([view, view, view]);
    fx.ctl.setTool('erase');
    flushSync();
    expect(fx.client.prefetches, 'Paint to Erase: the same lots').toHaveLength(3);
  });

  it('prefetches the viewport on moveend at zoom ≥ 14 in paint mode only', () => {
    fx.client.prefetches.length = 0; // attaching asked for the view it found
    fx.map.fire('moveend');
    expect(fx.client.prefetches).toEqual([[-122.43, 37.75, -122.41, 37.77]]);
    fx.map.zoom = 13;
    fx.map.fire('moveend');
    fx.map.zoom = 17;
    fx.ctl.setTool('move');
    fx.map.fire('moveend');
    expect(fx.client.prefetches).toHaveLength(1);
  });

  it('removes its listeners on destroy', () => {
    fx.client.prefetches.length = 0;
    fx.ctl.destroy();
    down(0, 0);
    expect(fx.ctl.stroking).toBe(false);
    fx.map.fire('moveend');
    expect(fx.client.prefetches).toHaveLength(0);
  });
});

describe('BrushController stale touch and in-flight recovery', () => {
  it('a primary touch clears a stale tracked touch whose pointerup never arrived', () => {
    down(0, 0, { type: 'touch', id: 1 }); // its pointerup/cancel is lost
    fx.ctl.cancelStroke();
    stroke({ type: 'touch', id: 2 });
    expect(fx.editor.plan.ops).toHaveLength(1);
  });

  it('a primary touch resets touchBlocked left over from a lost pinch', () => {
    down(0, 0, { type: 'touch', id: 1 });
    down(50, 50, { type: 'touch', id: 2, primary: false }); // pinch: blocked
    expect(fx.ctl.stroking).toBe(false);
    // Neither pointerup arrives. A fresh primary touch paints.
    stroke({ type: 'touch', id: 3 });
    expect(fx.editor.plan.ops).toHaveLength(1);
  });

  it('window blur clears tracked touches', () => {
    down(0, 0, { type: 'touch', id: 1 }); // its pointerup is lost to the blur
    window.dispatchEvent(new Event('blur'));
    down(0, 0); // a mouse stroke
    expect(fx.ctl.stroking).toBe(true);
    // A stale touch id would make this lone touch count as a second finger and cancel the stroke.
    down(50, 50, { type: 'touch', id: 2, primary: false });
    expect(fx.ctl.stroking).toBe(true);
    up(0, 0);
  });

  it('onError clears an in-flight preview whose rev is at or below the error rev', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);
    const rev = fx.client.previews[0].rev;
    move(60, 0);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1); // blocked behind the in-flight one

    fx.ctl.onError(rev - 1); // an older error does not clear it
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);

    fx.ctl.onError(rev);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2); // the dirty path goes out
    up(60, 0);
  });

  it('previewDone at or above the in-flight rev lets the latest path out on the next frame', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);
    const first = fx.client.previews[0].rev;
    move(60, 0);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1); // waits: the first is never answered with a diff

    fx.ctl.previewDone(first - 1); // an older answer does not clear it
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);

    fx.ctl.previewDone(first);
    expect(fx.client.previews).toHaveLength(1); // not before the next frame
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2);
    // the latest path: it reaches past the first preview's end
    const [a, b] = fx.client.previews.map((p) => p.op.path.at(-1)![0]);
    expect(b).toBeGreaterThan(a);
    up(60, 0);
  });

  it('a new stroke after a commit does not wait on the previous stroke’s unanswered preview', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(1);
    up(30, 0); // commit sent; the preview reply never arrives
    expect(fx.client.commits).toHaveLength(1);

    down(0, 50);
    move(40, 50);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2);
    up(40, 50);
  });

  it('a new stroke after a cancel does not wait on the cancelled preview', () => {
    down(0, 0);
    move(30, 0);
    fx.flushRaf();
    key('Escape');
    expect(fx.client.cancels).toHaveLength(1);
    up(30, 0);

    down(0, 50);
    move(40, 50);
    fx.flushRaf();
    expect(fx.client.previews).toHaveLength(2);
    up(40, 50);
  });
});

describe('BrushController and Editor.load', () => {
  it('previews never change editor.plan; only the pointer-up commit does', () => {
    const before = fx.editor.plan;
    down(0, 0);
    for (let x = 10; x <= 60; x += 10) move(x, 0);
    fx.flushRaf();
    expect(fx.client.previews.length).toBeGreaterThan(0);
    fx.ctl.onDiff(diff(fx.client.previews.at(-1)!.rev, 'preview'), false);
    move(70, 0);
    fx.flushRaf();
    expect(fx.editor.plan).toBe(before);
    expect(fx.editor.plan.ops).toHaveLength(0);
    up(70, 0);
    expect(fx.editor.plan).not.toBe(before);
    expect(fx.editor.plan.ops).toHaveLength(1);
  });

  it('pan mode follows a load that toggles read-only, and a stroke in progress is cancelled', () => {
    expect(lastPan()).toBe(false);
    down(0, 0);
    move(10, 0);
    fx.flushRaf();
    expect(fx.ctl.stroking).toBe(true);
    fx.editor.load(emptyPlan('fixture-0'), { readOnly: true });
    flushSync();
    expect(lastPan()).toBe(true);
    expect(fx.ctl.stroking).toBe(false);
    expect(fx.box.style.touchAction).toBe('');
    fx.editor.load(emptyPlan('fixture-0'), { readOnly: false });
    flushSync();
    expect(lastPan()).toBe(false);
    expect(fx.box.style.touchAction).toBe('none');
  });
});

describe('BrushController without previews (/sim)', () => {
  it('commits once on pointer-up and never previews when the client has no preview', () => {
    fx.ctl.destroy();
    fx.state.destroy();
    fx.box.remove();
    fx = setup({ noPreview: true });
    down(0, 0);
    for (let x = 10; x <= 60; x += 10) move(x, 0);
    expect(fx.flushRaf()).toBe(0);
    up(60, 0);
    expect(fx.client.previews).toHaveLength(0);
    expect(fx.client.cancels).toHaveLength(0);
    expect(fx.client.commits).toHaveLength(1);
    expect(fx.client.commits[0].op.path.length).toBeGreaterThan(1);
    expect(fx.editor.plan.ops).toHaveLength(1);
  });
});

describe('BrushController in the sky', () => {
  const at = (x: number, y: number): [number, number] => {
    const { lng, lat } = fx.map.unproject([x, y]);
    return [quantize(lng), quantize(lat)];
  };
  const rowOf = ([, lat]: number[]) => Math.round((37.76 - lat) * 1e5);
  const paths = () => fx.client.commits.map((c) => c.op.path);

  beforeEach(() => {
    fx.handle.sky = (_, y) => y < 20;
  });

  it('starts no stroke in the sky', () => {
    down(600, 10);
    expect(fx.ctl.stroking).toBe(false);
    move(620, 12);
    fx.flushRaf();
    up(620, 12);
    expect(fx.client.commits).toHaveLength(0);
    expect(fx.client.previews).toHaveLength(0);
    expect(fx.ctl.ring).toBeNull();
    expect(fx.editor.plan.ops).toHaveLength(0);
  });

  it('hides the ring over the sky and brings it back on the ground', () => {
    move(60, 40);
    flushSync();
    expect(fx.ctl.ring).not.toBeNull();
    expect(ids(fx.handle.overlays.at(-1))).toEqual(['brush-ring']);
    move(60, 10);
    flushSync();
    expect(fx.ctl.ring).toBeNull();
    expect(fx.handle.overlays.at(-1)).toEqual([]);
    move(60, 40);
    flushSync();
    expect(ids(fx.handle.overlays.at(-1))).toEqual(['brush-ring']);
  });

  it('paints only the ground part of a stroke that crosses the skyline', () => {
    down(0, 60);
    for (let y = 50; y >= 0; y -= 10) move(0, y);
    flushSync();
    expect(fx.ctl.stroking).toBe(true); // the button is still down
    expect(fx.ctl.ring).toBeNull();
    up(0, 0);
    expect(paths()).toHaveLength(1);
    expect(paths()[0][0]).toEqual(at(0, 60));
    expect(Math.min(...paths()[0].map(rowOf))).toBe(20);
  });

  it('does not join the two sides of a stroke across ground it never swept', () => {
    down(0, 40);
    move(0, 20);
    move(100, 5); // the sky, far along
    move(200, 5);
    move(200, 20);
    move(200, 60);
    up(200, 60);
    expect(paths()).toHaveLength(2);
    expect(paths()[0][0]).toEqual(at(0, 40));
    expect(paths()[0].at(-1)).toEqual(at(0, 20));
    expect(paths()[1][0]).toEqual(at(200, 20));
    expect(paths()[1].at(-1)).toEqual(at(200, 60));
    const [a, b] = fx.client.commits.map((c) => c.op);
    expect(b.id).not.toBe(a.id);
    expect([b.kind, b.radiusM]).toEqual([a.kind, a.radiusM]);
  });

  it('keeps one stroke when it comes back inside the ring it left', () => {
    down(0, 40);
    move(0, 20);
    move(5, 15);
    move(20, 20); // about 18 m along, under a 30 m brush
    move(60, 20);
    up(60, 20);
    expect(paths()).toHaveLength(1);
    expect(paths()[0].at(-1)).toEqual(at(60, 20));
  });

  it('gives no ring to a touch that lifts in the sky', () => {
    const t = { type: 'touch', id: 4 };
    down(0, 40, t);
    move(0, 10, t);
    up(0, 10, t);
    expect(paths()).toHaveLength(1);
    expect(fx.ctl.ring).toBeNull();
  });

  it('asks for the ground once per pointer event', () => {
    move(60, 40);
    flushSync();
    expect(fx.handle.asked).toEqual([[60, 40]]);
    down(60, 40);
    move(80, 40);
    move(90, 40);
    fx.flushRaf();
    flushSync();
    up(90, 40);
    expect(fx.handle.asked).toHaveLength(4);
  });
});

describe('BrushController on the ground', () => {
  const RING: [number, number] = [-122.42, 37.76];
  const ringZ = () =>
    ((fx.handle.overlays.at(-1)![0].props as unknown as { data: number[][][] }).data[0][0] ??
      [])[2];

  function remake(ground: MapGroundOwner): void {
    fx.ctl.destroy();
    fx.state.destroy();
    fx.box.remove();
    fx = setup({ ground });
  }

  it('draws the ring again when the ground arrives, and as today when it goes', () => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    remake(ground);
    move(20, 20);
    flushSync();
    const { ScatterplotLayer: Flat } = fx.layers;
    expect(fx.handle.overlays.at(-1)![0]).toBeInstanceOf(Flat);

    // Deck matches layers by id and keeps the old one's state, so another class waits until the
    // old layer is gone: one frame.
    const n = fx.handle.overlays.length;
    ground.arrive(hillGrid(() => 80, { at: RING }));
    flushSync();
    move(22, 20);
    flushSync();
    expect(fx.handle.overlays.slice(n)).toEqual([[]]);
    fx.flushRaf();
    flushSync();
    expect(fx.handle.overlays.at(-1)![0]).toBeInstanceOf(fx.layers.PathLayer);
    expect(ringZ()).toBeCloseTo(80, 1);

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ground.fail('no terrain');
    vi.restoreAllMocks();
    flushSync();
    expect(fx.handle.overlays.at(-1)).toEqual([]);
    fx.flushRaf();
    flushSync();
    const [l] = fx.handle.overlays.at(-1)!;
    expect(l).toBeInstanceOf(Flat);
    expect((l.props as unknown as { getRadius: number }).getRadius).toBe(fx.state.radiusM);
  });

  it('takes the flat paint ring off for a frame before the erase ring', () => {
    move(20, 20);
    flushSync();
    const n = fx.handle.overlays.length;
    key('e');
    flushSync();
    expect(fx.handle.overlays.slice(n)).toEqual([[]]);
    fx.flushRaf();
    flushSync();
    expect(fx.handle.overlays.slice(n + 1).map(ids)).toEqual([['brush-ring']]);
    expect(fx.handle.overlays.at(-1)![0]).toBeInstanceOf(fx.layers.PathLayer);
  });

  it('waits that frame too when the ring left and came back within one', () => {
    move(20, 20);
    flushSync();
    ptr('pointerleave', 20, 20);
    flushSync();
    key('e');
    const n = fx.handle.overlays.length;
    move(20, 20);
    flushSync();
    expect(fx.handle.overlays.slice(n).flat()).toEqual([]);
    fx.flushRaf();
    flushSync();
    expect(fx.handle.overlays.at(-1)![0]).toBeInstanceOf(fx.layers.PathLayer);
  });

  it('asks again, once, for the ground under a resting pointer when the ground changes', () => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    remake(ground);
    move(20, 20);
    flushSync();
    const at = fx.ctl.ring!;
    const flat = fx.map.unproject;
    fx.map.unproject = (p) => ({ lng: flat(p).lng, lat: flat(p).lat + 1e-3 }); // a hill's shift
    ground.arrive(hillGrid(() => 80, { at: RING }));
    flushSync();
    expect(fx.handle.asked).toEqual([
      [20, 20],
      [20, 20]
    ]);
    expect(fx.ctl.ring![1]).toBeCloseTo(at[1] + 1e-3, 9);

    ptr('pointerleave', 20, 20);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ground.fail('no terrain');
    vi.restoreAllMocks();
    flushSync();
    expect(fx.handle.asked).toHaveLength(2); // no pointer over the map
    expect(fx.ctl.ring).toBeNull();
  });

  it('swaps the paint and erase rings in place on the ground', () => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(hillGrid(() => 80, { at: RING }));
    remake(ground);
    move(20, 20);
    flushSync();
    const n = fx.handle.overlays.length;
    key('e');
    flushSync();
    expect(fx.handle.overlays.slice(n).map(ids)).toEqual([['brush-ring']]);
  });

  it('covers the same path of points on a hill as on the flat map', () => {
    stroke();
    const flat = fx.client.commits[0].op.path;
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(hillGrid((e, n) => 80 + e / 3 + n / 4, { at: RING }));
    remake(ground);
    stroke();
    expect(fx.client.commits[0].op.path).toEqual(flat);
  });
});

describe('BrushController over a ridge', () => {
  const paths = () => fx.client.commits.map((c) => c.op.path);
  const xOf = ([lng]: number[]) => Math.round((lng + 122.42) * 1e5);

  beforeEach(() => {
    fx.ctl.destroy();
    fx.state.destroy();
    fx.box.remove();
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(hillGrid(() => 80, { at: [-122.42, 37.76] }));
    fx = setup({ ground });
  });

  it('ends a piece where the run to the next sample passes hidden ground', () => {
    fx.handle.hides = (lng) => xOf([lng, 0]) > 40 && xOf([lng, 0]) < 180;
    down(0, 0);
    move(30, 0);
    move(200, 0); // about 150 m on
    move(220, 0);
    up(220, 0);
    expect(paths().map((path) => [xOf(path[0]), xOf(path.at(-1)!)])).toEqual([
      [0, 30],
      [200, 220]
    ]);
  });

  it('keeps the ends of the run that show, looking at no place twice', () => {
    fx.handle.hides = (lng) => xOf([lng, 0]) > 150 && xOf([lng, 0]) < 250;
    down(26, 0);
    move(400, 0); // 10 places, 34 apart
    up(400, 0);
    expect(paths().map((path) => path.map(xOf))).toEqual([
      [26, 128],
      [264, 400]
    ]);
    const places = fx.handle.looked.map(xOf);
    expect(places.length).toBeLessThanOrEqual(10);
    expect(new Set(places).size).toBe(places.length);
  });

  it('keeps only the two ends of a run with two hidden stretches', () => {
    const inside = (x: number, from: number, to: number) => x > from && x < to;
    fx.handle.hides = (lng) => {
      const x = xOf([lng, 0]);
      return inside(x, 120, 140) || inside(x, 250, 280);
    };
    down(26, 0);
    move(400, 0);
    up(400, 0);
    expect(paths().map((path) => path.map(xOf))).toEqual([
      [26, 94],
      [298, 400]
    ]);
  });

  it('joins a fast move over ground in sight', () => {
    down(0, 0);
    move(300, 0);
    up(300, 0);
    expect(paths()).toHaveLength(1);
    expect(fx.handle.looked.length).toBeGreaterThan(5);
  });

  it('looks at nothing for a move within the radius, nor on a flat map', () => {
    down(0, 0);
    for (let x = 30; x <= 210; x += 30) move(x, 0); // 26 m each, under a 30 m brush
    up(210, 0);
    expect(fx.handle.looked).toEqual([]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fx.handle.ground.fail('no terrain');
    down(0, 0);
    move(300, 0);
    up(300, 0);
    expect(fx.handle.looked).toEqual([]);
    expect(paths()).toHaveLength(2);
  });

  it('looks at 16 places at most for a run, 32 for one pointer event', () => {
    fx.state.setRadius(5);
    down(0, 0);
    move(5000, 0);
    expect(fx.handle.looked).toHaveLength(16);
    const lngs = fx.handle.looked.map(xOf);
    const gaps = lngs.slice(1).map((x, i) => x - lngs[i]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    fx.handle.looked.length = 0;
    const e = new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true
    });
    const each = Array.from(
      { length: 8 },
      (_, i) => new PointerEvent('pointermove', { clientX: 5000 - 500 * (i + 1), clientY: 0 })
    );
    e.getCoalescedEvents = () => each;
    fx.canvas.dispatchEvent(e);
    expect(fx.handle.looked).toHaveLength(32);
    up(1000, 0);
  });
});

describe('BrushController: a split drag is one act', () => {
  const statsOf = (op: PlanOp, covered: number, more: Partial<OpStats> = {}): OpStats => ({
    opId: op.id,
    kind: op.kind,
    ...(op.kind === 'paint' ? { stories: op.stories } : {}),
    covered,
    ineligible: 0,
    underwater: 0,
    built: covered,
    notBigger: 0,
    removed: 0,
    partial: false,
    ...more
  });
  /** The worker's answer to the nth commit. */
  const answer = (n: number, covered: number, more?: Partial<OpStats>) => {
    const { rev, op } = fx.client.commits[n];
    fx.ctl.onDiff(diff(rev, 'commit', statsOf(op, covered, more)), false);
  };

  interface Case {
    prepare(): void;
    /** The moves between the two sides. */
    across(p?: P): void;
  }
  const SKY: Case = {
    prepare: () => (fx.handle.sky = (x, y) => x > 90 && y < 20),
    across: (p) => void move(100, 5, p)
  };
  const RIDGE: Case = {
    prepare() {
      fx.ctl.destroy();
      fx.state.destroy();
      fx.box.remove();
      const ground = createMapGround({ terrain: 't', ground: 'g' });
      ground.arrive(hillGrid(() => 80, { at: [-122.42, 37.76] }));
      fx = setup({ ground });
      const xOf = (lng: number) => (lng + 122.42) * 1e5;
      fx.handle.hides = (lng) => xOf(lng) > 40 && xOf(lng) < 180;
    },
    across: () => {}
  };
  const CASES: [name: string, c: Case][] = [
    ['the sky', SKY],
    ['a ridge', RIDGE]
  ];

  /** A drag in two pieces, the button still down at (200, 60). */
  function drag(c: Case, p?: P): void {
    down(0, 40, p);
    move(0, 20, p);
    c.across(p);
    move(200, 20, p);
    move(200, 60, p);
    expect(fx.ctl.stroking).toBe(true);
  }

  it.each(CASES)('over %s: one message, after the last answer, for all its pieces', (_, c) => {
    c.prepare();
    drag(c);
    answer(0, 40, { ineligible: 1 });
    expect(fx.state.announcement).toBe('');
    up(200, 60);
    expect(fx.client.commits).toHaveLength(2);
    expect(fx.state.announcement).toBe('');
    answer(1, 3, { ineligible: 2, partial: true });
    expect(fx.state.announcement).toBe('6 stories on 43 lots · 3 not eligible · still loading');
  });

  it.each(CASES)('over %s: a last piece with no lots, answered first, hides nothing', (_, c) => {
    c.prepare();
    drag(c);
    up(200, 60);
    answer(1, 0);
    expect(fx.state.announcement).toBe('');
    answer(0, 40);
    expect(fx.state.announcement).toBe('6 stories on 40 lots');
  });

  it('says so when no piece covers a lot', () => {
    SKY.prepare();
    drag(SKY);
    up(200, 60);
    answer(0, 0);
    answer(1, 0);
    expect(fx.state.announcement).toBe('No lots under that stroke');
  });

  it('counts the pieces of a drag that ends off the map', () => {
    SKY.prepare();
    drag(SKY);
    fx.map.outOfBox = true;
    fx.handle.sky = () => true;
    move(200, 5);
    fx.handle.sky = () => false;
    move(210, 60); // a new piece, with no point in the box
    expect(fx.client.commits).toHaveLength(2);
    up(210, 60);
    expect(fx.editor.plan.ops).toHaveLength(2);
    answer(0, 4);
    answer(1, 5);
    expect(fx.state.announcement).toBe('6 stories on 9 lots');
  });

  const CANCELS: [name: string, cancel: () => void][] = [
    ['Escape', () => void key('Escape')],
    ['a second finger', () => void down(50, 50, { type: 'touch', id: 9, primary: false })],
    ['a window blur', () => void window.dispatchEvent(new Event('blur'))],
    ['a pointer cancel', () => void ptr('pointercancel', 200, 60)],
    ['a tool key', () => void key('v')]
  ];

  it.each(CASES.flatMap(([d, c]) => CANCELS.map(([n, cancel]) => [d, n, c, cancel] as const)))(
    'over %s, cancelled by %s: every piece goes, the plan and its history as they were',
    (_, name, c, cancel) => {
      c.prepare();
      stroke();
      stroke();
      key('z', { ctrlKey: true });
      const { plan } = fx.editor;
      fx.client.commits.length = fx.client.undos.length = 0;
      drag(c, name === 'a second finger' ? { type: 'touch', id: 3 } : {});
      expect(fx.client.commits).toHaveLength(1);
      expect(fx.editor.plan).toBe(plan); // so nothing is saved
      cancel();
      expect(fx.ctl.stroking).toBe(false);
      expect(fx.client.undos).toEqual([fx.client.commits[0].op.id]);
      expect(fx.editor.plan).toBe(plan);
      expect([fx.editor.canUndo, fx.editor.canRedo]).toEqual([true, true]);
      const said = fx.state.announcement;
      answer(0, 7);
      expect(fx.state.announcement).toBe(said);
      key('z', { ctrlKey: true, shiftKey: true });
      expect(fx.editor.plan.ops).toHaveLength(2);
    }
  );

  it.each(CASES)('over %s: one step to undo and one to redo', (_, c) => {
    c.prepare();
    drag(c);
    up(200, 60);
    const ids = fx.client.commits.map((c) => c.op.id);
    expect(fx.editor.plan.ops.map((op) => op.id)).toEqual(ids);
    key('z', { ctrlKey: true });
    expect(fx.editor.plan.ops).toEqual([]);
    expect(fx.client.undos).toEqual([ids[1], ids[0]]); // the worker takes back its last op only
    expect(fx.state.announcement).toBe('Undid paint, 6 stories');
    key('z', { ctrlKey: true, shiftKey: true });
    expect(fx.editor.plan.ops.map((op) => op.id)).toEqual(ids);
    expect(fx.client.commits.slice(2).map((c) => c.op.id)).toEqual(ids);
    expect(fx.state.announcement).toBe('Redid paint, 6 stories');
  });

  it('a drag the plan has no room for is refused whole', () => {
    const plan: Plan = {
      ...emptyPlan('fixture-0'),
      ops: Array.from({ length: OPS_MAX - 1 }, (_, i) => ({
        kind: 'erase' as const,
        radiusM: 5,
        path: [[-122.42, 37.76]] as [number, number][],
        id: `s${i}`
      }))
    };
    fx.ctl.destroy();
    fx.state.destroy();
    fx.box.remove();
    fx = setup({ plan });
    SKY.prepare();
    drag(SKY);
    up(200, 60);
    expect(fx.editor.plan).toBe(plan);
    expect(fx.client.commits).toHaveLength(1);
    expect(fx.client.undos).toEqual([fx.client.commits[0].op.id]);
    expect(fx.state.announcement).toBe(MSG.tooLarge);
  });

  it('names the pieces the plan does not hold yet', () => {
    SKY.prepare();
    drag(SKY);
    expect(fx.ctl.sent.map((op) => op.id)).toEqual(fx.client.commits.map((c) => c.op.id));
    up(200, 60);
    expect(fx.ctl.sent).toEqual([]);
  });

  it('split at PATH_MAX_POINTS, counts what the same stroke unsplit does (the real worker host)', async () => {
    const commits: string[] = [];
    const chunks: ChunksResponse['status'] = {};
    const worker: WorkerLike = {
      onmessage: null,
      postMessage: (msg) => {
        if (msg.type === 'commit') commits.push(msg.op.id);
        host.handle(msg);
      },
      terminate: () => host.dispose()
    };
    const host = createSimHost({
      // the fixture's chunk files, off the test server
      fetch: (url) =>
        fetch(url.replace('/data/fixture-1/', '/src/lib/sim/fixtures/data/fixture-1/')),
      // a worker's answers come after the call that asked
      post: (msg) => queueMicrotask(() => worker.onmessage?.({ data: msg })),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
      generate: () => null
    });
    const plan = emptyPlan('fixture-1');
    const client = new SimClient(
      worker,
      {
        onDiff: (d) => fx.ctl.onDiff(d, client.isStalePreview(d)),
        onChunks: (c) => void Object.assign(chunks, c.status)
      },
      () => plan
    );
    client.init(manifest1 as unknown as Manifest);
    client.load(plan);
    const [east, north] = gridLngLat(20, 20);
    client.prefetch([...GRID_ORIGIN, east, north]);
    await expect.poll(() => Object.values(chunks)).toEqual(Array(4).fill('ready'));

    fx.ctl.destroy();
    fx.state.destroy();
    fx.box.remove();
    fx = setup({ plan, client });
    fx.state.setRadius(5);
    // canvas px as metres on the fixture's grid of lots, the stroke along its third row
    fx.map.unproject = ([x, y]) => {
      const [lng, lat] = gridLngLat(x / 10, y / 10);
      return { lng, lat };
    };
    /** `n` moves of 3 m, to and fro over the row's 189 m. */
    const sweep = async (n: number) => {
      down(0, 20);
      let x = 0;
      for (let i = 1; i <= n; i++) move((x = 3 * Math.abs(((i + 63) % 126) - 63)), 20);
      up(x, 20);
      await expect.poll(() => fx.state.announcement).toContain('lots');
      const said = fx.state.announcement;
      key('z', { ctrlKey: true });
      return said;
    };
    const once = await sweep(63);
    expect(once).toBe('6 stories on 17 lots · 3 not eligible');
    expect(commits).toHaveLength(1);
    expect(await sweep(2010)).toBe(once);
    expect(commits).toHaveLength(3); // two pieces
    client.dispose();
  });
});
