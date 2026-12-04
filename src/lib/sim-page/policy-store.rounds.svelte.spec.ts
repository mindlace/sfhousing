// PolicyStore: the document's round setting as part of each undo entry.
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

describe('PolicyStore round setting', () => {
  it('setRounds is one step; undo and redo restore it, the policy and world kept', () => {
    const s = new PolicyStore(a, undefined, w1);
    s.setRounds('crunch-2021', 'Rounds: Crunch of 2021');
    expect(s.rounds).toBe('crunch-2021');
    expect(s.undo()).toBe('Rounds: Crunch of 2021');
    expect([s.policy, s.world, s.rounds]).toEqual([a, w1, undefined]);
    s.redo();
    expect([s.policy, s.world, s.rounds]).toEqual([a, w1, 'crunch-2021']);
  });

  it('interleaved edits undo one at a time', () => {
    const s = new PolicyStore(a);
    s.apply(() => b, 'p');
    s.setRounds('crunch-2021', 'r');
    s.setWorld(w1, 'w');
    s.undo();
    expect([s.policy, s.world, s.rounds]).toEqual([b, undefined, 'crunch-2021']);
    s.undo();
    expect([s.policy, s.world, s.rounds]).toEqual([b, undefined, undefined]);
  });

  it('the same id is no change; same-key edits coalesce', () => {
    const s = new PolicyStore(a, undefined, undefined, 'crunch-2021');
    s.setRounds('crunch-2021', 'r');
    expect(s.canUndo).toBe(false);
    s.setRounds('x-1', 'r', 'k');
    s.setRounds('x-2', 'r', 'k');
    s.undo();
    expect([s.rounds, s.canUndo]).toEqual(['crunch-2021', false]);
  });

  it('reset sets policy, world and rounds and clears history', () => {
    const s = new PolicyStore(a);
    s.setRounds('crunch-2021', 'r');
    s.reset(b, w1, 'x-1');
    expect([s.policy, s.world, s.rounds, s.canUndo]).toEqual([b, w1, 'x-1', false]);
    s.reset(a);
    expect(s.rounds).toBeUndefined();
  });

  it('undoTo a target walks back to the matching triple; without a target rounds are kept', () => {
    const s = new PolicyStore(a);
    s.setRounds('crunch-2021', 'r');
    s.undoTo(a, 'Reverted a change', { world: undefined, rounds: undefined });
    expect([s.rounds, s.canRedo]).toEqual([undefined, true]);
    s.undoTo(a, 'Reverted a change', { world: undefined, rounds: 'x-1' });
    expect([s.rounds, s.undoLabel]).toEqual(['x-1', 'Reverted a change']);
    s.undoTo(a, 'Reverted a change');
    expect(s.rounds).toBe('x-1');
  });

  it("undoTo with the page's target { world, rounds: store.rounds } keeps the setting in force", () => {
    const s = new PolicyStore(a);
    s.apply(() => b, 'p');
    s.setRounds('crunch-2021', 'r');
    s.undoTo(a, 'Reverted a change', { world: s.world, rounds: s.rounds });
    expect([s.policy, s.rounds]).toEqual([a, 'crunch-2021']);
  });
});
