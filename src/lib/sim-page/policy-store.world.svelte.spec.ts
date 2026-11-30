// PolicyStore: the document's world setting as part of each undo entry.
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import type { WorldSetting } from '$lib/timeline/world-setting';
import { PolicyStore } from './policy-store.svelte';

const a: SimPolicy4 = DEFAULT_POLICY4;
const b: SimPolicy4 = {
  ...DEFAULT_POLICY4,
  kinds: {
    zoning: [
      {
        id: 'z1',
        label: 'Zoning',
        preset: null,
        on: true,
        where: { tag: 'painted' },
        spans: []
      }
    ],
    permitting: [],
    money: []
  }
};
const w1: WorldSetting = { kind: 'named', outlook: 'tariffs-end' };
const w2: WorldSetting = { kind: 'named', outlook: 'base' };

describe('PolicyStore world setting', () => {
  it('setWorld is one step; undo and redo restore it, the policy kept', () => {
    const s = new PolicyStore(a);
    s.setWorld(w1, 'Outlook: Tariffs end');
    expect(s.undo()).toBe('Outlook: Tariffs end');
    expect([s.policy, s.world]).toEqual([a, undefined]);
    s.redo();
    expect(s.world).toBe(w1);
  });

  it('interleaved edits undo one at a time', () => {
    const s = new PolicyStore(a);
    s.apply(() => b, 'p');
    s.setWorld(w1, 'w');
    s.undo();
    expect([s.policy, s.world]).toEqual([b, undefined]);
  });

  it('same-key world edits coalesce; the same world is no change', () => {
    const s = new PolicyStore(a);
    s.setWorld(w1, 'x', 'k');
    s.setWorld(w2, 'x', 'k');
    s.setWorld(w2, 'y');
    s.undo();
    expect([s.world, s.canUndo]).toEqual([undefined, false]);
  });

  it('reset sets both and clears history', () => {
    const s = new PolicyStore(a);
    s.setWorld(w1, 'w');
    s.reset(b, w2);
    expect([s.policy, s.world, s.canUndo]).toEqual([b, w2, false]);
  });

  it('undoTo a pair walks back; a pair not in the past is one change; no target ignores the world', () => {
    const s = new PolicyStore(a);
    s.setWorld(w1, 'w');
    s.undoTo(a, 'Reverted a change', { world: undefined, rounds: undefined });
    expect([s.world, s.canRedo]).toEqual([undefined, true]);
    s.undoTo(a, 'Reverted a change', { world: w2, rounds: undefined });
    expect([s.world, s.undoLabel]).toEqual([w2, 'Reverted a change']);
    s.undoTo(a, 'Reverted a change');
    expect(s.world).toBe(w2);
  });
});
