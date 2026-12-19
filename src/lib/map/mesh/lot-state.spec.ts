import { beforeEach, describe, expect, it } from 'vitest';
import type { ModelId } from './lot-control';
import { LotRegistry } from './registry';
import {
  CLIP_NONE,
  clipByte,
  composeLot,
  encodeTexel,
  LotStateStore,
  TEXEL_SIM_VIEW
} from './lot-state';
import { STATE_W } from './types';

const M = 'model-1' as ModelId;

describe('composeLot', () => {
  it('defaults to a standing lot with nothing set', () => {
    expect(composeLot(undefined, undefined)).toEqual({
      view: 'standing',
      tint: null,
      clipM: null,
      model: null,
      modelHidden: false,
      simView: false
    });
  });

  it('the simulation wins the view and hides the city model', () => {
    expect(composeLot({ view: 'hidden', model: M }, { view: 'cleared' })).toEqual({
      view: 'cleared',
      tint: null,
      clipM: null,
      model: M,
      modelHidden: true,
      simView: true
    });
  });

  it('tint and clip take the simulation value when set, null included', () => {
    expect(composeLot({ tint: 'highlight', clipM: 40 }, { tint: null })).toMatchObject({
      tint: null,
      clipM: 40
    });
    expect(composeLot({ tint: 'highlight', clipM: 40 }, { clipM: null })).toMatchObject({
      tint: 'highlight',
      clipM: null
    });
  });

  it('the city layer can hide its own model', () => {
    expect(composeLot({ model: M, modelHidden: true }, undefined).modelHidden).toBe(true);
  });
});

describe('texel encoding', () => {
  it('clip rounds to 2 m and clamps', () => {
    expect([clipByte(null), clipByte(0), clipByte(3), clipByte(5), clipByte(9999)]).toEqual([
      255, 0, 2, 3, 254
    ]);
    expect(clipByte(-10)).toBe(0);
    expect(CLIP_NONE).toBe(255);
  });

  it('encodes the texel bytes', () => {
    const out = new Uint8Array(4);
    encodeTexel(
      {
        view: 'cleared',
        tint: 'highlight',
        clipM: 40,
        model: null,
        modelHidden: true,
        simView: false
      },
      out,
      0
    );
    expect([...out]).toEqual([1, 20, 1, 1]);
  });

  it('encodes at an offset and leaves the rest alone', () => {
    const out = new Uint8Array(8);
    encodeTexel(
      {
        view: 'hidden',
        tint: null,
        clipM: null,
        model: null,
        modelHidden: false,
        simView: false
      },
      out,
      4
    );
    expect([...out]).toEqual([0, 0, 0, 0, 2, 255, 0, 0]);
  });

  it('texel R carries the sim-view bit when the sim layer set the view', () => {
    expect(TEXEL_SIM_VIEW).toBe(128);
    const out = new Uint8Array(4);
    encodeTexel(composeLot({ view: 'hidden' }, { view: 'cleared' }), out, 0);
    expect(out[0]).toBe(1 | TEXEL_SIM_VIEW);
    encodeTexel(composeLot({ view: 'hidden' }, { tint: 'highlight' }), out, 0);
    expect(out[0]).toBe(2);
    encodeTexel(composeLot(undefined, { view: 'standing' }), out, 0);
    expect(out[0]).toBe(TEXEL_SIM_VIEW);
    // The store's texel follows a sim view set and reset.
    const registry = new LotRegistry();
    const store = new LotStateStore(registry);
    store.patch('sim', 'a', { view: 'hidden' });
    const i = registry.peek('a')!;
    expect(store.texels[i * 4]).toBe(2 | TEXEL_SIM_VIEW);
    store.reset('sim', 'a');
    expect(store.texels[i * 4]).toBe(0);
  });
});

describe('LotStateStore', () => {
  let registry: LotRegistry;
  let store: LotStateStore;
  beforeEach(() => {
    registry = new LotRegistry();
    store = new LotStateStore(registry);
  });

  it('a write to a lot never seen registers it and its texel waits', () => {
    store.patch('sim', 'never-seen', { view: 'cleared' });
    const i = registry.peek('never-seen')!;
    expect(i).toBe(1);
    expect(store.texels[i * 4]).toBe(1 | TEXEL_SIM_VIEW);
  });

  it('patch leaves undefined fields alone and get returns {} when unset', () => {
    expect(store.get('city', 'a')).toEqual({});
    store.patch('city', 'a', { tint: 'highlight', clipM: 10 });
    store.patch('city', 'a', { view: 'cleared', clipM: undefined });
    expect(store.get('city', 'a')).toEqual({ view: 'cleared', tint: 'highlight', clipM: 10 });
    expect(store.get('sim', 'a')).toEqual({});
  });

  it('composed of a lot with no state is the default and registers nothing', () => {
    expect(store.composed('nobody')).toEqual({
      view: 'standing',
      tint: null,
      clipM: null,
      model: null,
      modelHidden: false,
      simView: false
    });
    expect(registry.peek('nobody')).toBeUndefined();
  });

  it('resetAll on the simulation restores the city layer untouched', () => {
    store.patch('city', 'a', { tint: 'highlight' });
    store.setCityModel('a', M);
    store.patch('sim', 'a', { view: 'cleared' });
    store.resetAll('sim');
    expect(store.composed('a')).toEqual({
      view: 'hidden',
      tint: 'highlight',
      clipM: null,
      model: M,
      modelHidden: false,
      simView: false
    });
    const i = registry.peek('a')!;
    expect([...store.texels.subarray(i * 4, i * 4 + 4)]).toEqual([2, 255, 1, 0]);
  });

  it('resetAll with a filter clears only matching lots', () => {
    store.patch('sim', 'a', { view: 'cleared' });
    store.patch('sim', 'b', { view: 'hidden' });
    store.resetAll('sim', (s) => s.view === 'cleared');
    expect(store.get('sim', 'a')).toEqual({});
    expect(store.get('sim', 'b')).toEqual({ view: 'hidden' });
    expect(store.texels[registry.peek('a')! * 4]).toBe(0);
    expect(store.texels[registry.peek('b')! * 4]).toBe(2 | TEXEL_SIM_VIEW);
  });

  it('reset clears one owner on one lot', () => {
    store.patch('city', 'a', { clipM: 20 });
    store.patch('sim', 'a', { clipM: 4 });
    store.reset('sim', 'a');
    expect(store.composed('a').clipM).toBe(20);
    expect(store.texels[registry.peek('a')! * 4 + 1]).toBe(10);
  });

  it('setCityModel(null) returns the city view to unset', () => {
    store.patch('city', 'a', { view: 'cleared' });
    store.setCityModel('a', M);
    expect(store.composed('a').view).toBe('hidden');
    store.setCityModel('a', null);
    expect(store.composed('a').view).toBe('standing');
    expect(store.composed('a').model).toBeNull();
  });

  it('setCityModelHidden sets the alpha byte', () => {
    store.setCityModel('a', M);
    store.setCityModelHidden('a', true);
    const i = registry.peek('a')!;
    expect(store.texels[i * 4 + 3]).toBe(1);
    store.setCityModelHidden('a', false);
    expect(store.texels[i * 4 + 3]).toBe(0);
    expect(store.get('city', 'a')).toEqual({ view: 'hidden', model: M });
  });

  it('dirty rows cover every written lot, then clear', () => {
    store.takeDirtyRows();
    store.patch('sim', 'first', { view: 'cleared' });
    expect(registry.peek('first')).toBe(1);
    for (let i = 2; i < STATE_W * 3 + 5; i++) registry.indexOf(`k${i}`);
    store.patch('sim', 'far', { view: 'cleared' });
    expect(registry.peek('far')).toBe(STATE_W * 3 + 5);
    expect(store.takeDirtyRows()).toEqual([0, 3]);
    expect(store.takeDirtyRows()).toBeNull();
  });

  it('a write in one row marks only that row', () => {
    for (let i = 1; i < STATE_W + 2; i++) registry.indexOf(`k${i}`);
    store.markAllDirty();
    store.takeDirtyRows();
    store.patch('sim', `k${STATE_W + 1}`, { view: 'hidden' });
    expect(store.takeDirtyRows()).toEqual([1, 1]);
  });

  it('markAllDirty covers every row', () => {
    store.takeDirtyRows();
    store.markAllDirty();
    expect(store.takeDirtyRows()).toEqual([0, store.rows - 1]);
  });

  it('grows rows by doubling and new texels have no clip', () => {
    const oldRows = store.rows;
    expect(oldRows).toBe(1);
    expect(store.texels[1]).toBe(255);
    for (let i = 1; i < STATE_W * oldRows; i++) registry.indexOf(`k${i}`);
    store.patch('sim', 'grow', { view: 'cleared' });
    expect(registry.peek('grow')).toBe(STATE_W * oldRows);
    expect(store.rows).toBe(oldRows * 2);
    expect(store.texels.length).toBe(STATE_W * store.rows * 4);
    expect(store.texels[STATE_W * oldRows * 4]).toBe(1 | TEXEL_SIM_VIEW);
    expect(store.texels[(STATE_W * oldRows + 1) * 4 + 1]).toBe(255);
  });

  it('texels cover every registered lot, written or not', () => {
    for (let i = 1; i <= STATE_W; i++) registry.indexOf(`k${i}`);
    expect(store.rows).toBe(2);
    expect(store.texels.length).toBe(STATE_W * 2 * 4);
  });
});
