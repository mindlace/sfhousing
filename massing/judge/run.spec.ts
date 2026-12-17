import { describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { STORY_M } from '../geom/massing';
import type { Strategy } from '../strategies/types';
import { syntheticPopulation } from '../test/fixtures';
import { homesWanted } from './fitted';
import { foldsOf } from './folds';
import { runStrategy } from './run';
import { scoreRun } from './score';

const pop = syntheticPopulation();

describe('runStrategy', () => {
  it("counts a throwing strategy's lot as nothing and keeps scoring the rest", () => {
    const seen = new Map<string, { homes: number; seed: number }>();
    // every tenth lot throws, every tenth from the fifth returns nothing, the rest are slabs
    const flaky: Strategy = {
      id: 'flaky',
      name: 'flaky',
      run: ({ lot, homes, seed }) => {
        seen.set(lot.id, { homes, seed });
        const k = Number(lot.id.slice(1));
        if (k % 10 === 0) throw new Error(`no room on ${lot.id}`);
        if (k % 10 === 5) return null;
        return {
          solids: [{ ring: lot.outer, bottomM: 0, topM: 3 * STORY_M, stories: 3 }],
          sources: []
        };
      }
    };
    const run = runStrategy(pop, flaky, 7);
    expect(run).toMatchObject({
      strategy: 'flaky',
      source: 'building-boxes',
      detail: pop.detail,
      populationKey: 'synthetic',
      seed: 7
    });
    expect(run.lots).toHaveLength(300);

    // each lot asked for the homes its fold's library wants, with its own seed
    for (const fold of foldsOf(pop))
      for (const b of fold.hidden) {
        expect(seen.get(b.id)).toEqual({
          homes: homesWanted(b, fold.library.floorPerHome),
          seed: (fnv1a32(b.id) ^ 7) >>> 0
        });
        expect(run.lots.find((lot) => lot.lotId === b.id)!.homes).toBe(seen.get(b.id)!.homes);
      }

    const thrown = run.lots.find((lot) => lot.lotId === 'L0010')!;
    expect(thrown).toMatchObject({ output: null, massing: null, error: 'no room on L0010' });
    expect(run.lots.find((lot) => lot.lotId === 'L0015')).toMatchObject({
      output: null,
      massing: null,
      error: null
    });
    expect(run.lots.find((lot) => lot.lotId === 'L0011')!.massing!.columns).toHaveLength(1);

    const score = scoreRun(pop, run);
    expect(score.guards).toMatchObject({ lots: 300, nothing: 60, errors: 30, invalid: 0 });
    // a lot that gave nothing is dropped whole, real and simulated
    expect(score.rows).toHaveLength(2 * 240);
    const ids = new Set(score.rows.map((row) => row.id));
    expect(ids.has('L0010')).toBe(false);
    expect(ids.has('L0015')).toBe(false);
    expect(ids.has('L0011')).toBe(true);
    expect(score.rows.filter((row) => row.label === 1)).toHaveLength(240);
    expect(score.tellingApart.headline.estimate).toBeGreaterThan(0.9);
  });

  it('refuses a run of another population', () => {
    const run = runStrategy(pop, { id: 'none', name: 'none', run: () => null }, 1);
    expect(() => scoreRun({ ...pop, key: 'another' }, run)).toThrow(/population/);
  });
});
