// The overlay multiplexer: SimMap's single-owner setOverlayLayers shared by the height limits,
// the painted outlines and the brush ring, in a fixed order.
import { describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { createOverlayMux } from './overlay-mux';

const layer = (id: string) => ({ id }) as unknown as Layer;

describe('createOverlayMux', () => {
  it('concatenates slots in draw order whatever the write order', () => {
    const set = vi.fn();
    const mux = createOverlayMux(set);
    const [ring, lim, out] = ['brush-ring', 'sim-height-limits', 'sim-painted-outline'].map(layer);
    mux.slot('ring')([ring]);
    mux.slot('outline')([out]);
    mux.slot('limits')([lim]);
    expect(set).toHaveBeenLastCalledWith([lim, out, ring]);
  });

  it('clearing one slot leaves the others', () => {
    const set = vi.fn();
    const mux = createOverlayMux(set);
    mux.slot('limits')([layer('sim-height-limits')]);
    mux.slot('ring')([layer('brush-ring')]);
    mux.slot('limits')([]);
    expect(set.mock.lastCall![0].map((l: Layer) => l.id)).toEqual(['brush-ring']);
  });
});
