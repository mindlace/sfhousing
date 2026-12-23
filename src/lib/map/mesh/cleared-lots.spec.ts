import { describe, expect, it, vi } from 'vitest';
import { ClearedLots } from './cleared-lots';
import { LotDays } from './lot-days';
import { LotStateStore } from './lot-state';
import { LotRegistry } from './registry';

function setup(keys = ['a', 'b']) {
  const registry = new LotRegistry();
  const store = new LotStateStore(registry);
  const days = new LotDays(registry);
  const cleared = new ClearedLots(Uint32Array.from(keys, (key) => registry.indexOf(key)));
  return { store, days, any: (day: number) => cleared.any(day, store, days) };
}

describe('ClearedLots', () => {
  it('follows its own lots’ views', () => {
    const { store, any } = setup();
    expect(any(0)).toBe(false);
    store.patch('sim', 'elsewhere', { view: 'cleared' });
    expect(any(0)).toBe(false);
    store.patch('sim', 'b', { view: 'cleared' });
    expect(any(0)).toBe(true);
    store.patch('sim', 'b', { view: 'hidden' });
    expect(any(0)).toBe(false);
  });

  it('follows the day through every lot’s windows', () => {
    const { days, any } = setup();
    days.replace([
      { parcelId: 'a', day: 10, until: 20 },
      { parcelId: 'b', day: 15, until: 30 },
      { parcelId: 'a', day: 40 }
    ]);
    expect(any(10)).toBe(false);
    days.commit(['a', 'b']);
    expect([9, 10, 25, 30, 39, 40, 1e5].map(any)).toEqual([
      false,
      true,
      true,
      false,
      false,
      true,
      true
    ]);
    days.replace([]);
    days.commit(['a', 'b']);
    expect(any(25)).toBe(false);
  });

  it('reads its lots again only once a lot is written', () => {
    const { days, any } = setup();
    days.replace([{ parcelId: 'a', day: 10 }]);
    days.commit(['a']);
    expect(any(50)).toBe(true);
    const read = vi.spyOn(days, 'texels', 'get');
    days.commit([]);
    expect(any(50)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    days.commit(['b']);
    expect(any(50)).toBe(true);
    expect(read).toHaveBeenCalled();
  });

  it('leaves a lot the simulation has a view of to that view', () => {
    const { store, days, any } = setup();
    days.replace([{ parcelId: 'a', day: 10 }]);
    days.commit(['a']);
    store.patch('sim', 'a', { view: 'standing' });
    expect(any(50)).toBe(false);
    store.patch('city', 'b', { view: 'cleared' });
    expect(any(50)).toBe(true);
  });
});
