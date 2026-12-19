import { describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { STORY_M } from '../geom/massing';
import type { Strategy } from '../strategies/types';
import { rect, syntheticPopulation } from '../test/fixtures';
import { homesWanted } from './fitted';
import { foldsOf } from './folds';
import { foldsFor, runStrategy } from './run';
import { scoreRun } from './score';

const pop = syntheticPopulation();

describe('runStrategy', () => {
  it('runs only the groups asked for', () => {
    const copyLike: Strategy = {
      id: 'copy-like',
      name: 'copy-like',
      version: 1,
      run: ({ lot }) => ({
        solids: [{ ring: lot.outer, bottomM: 0, topM: 3 * STORY_M, stories: 3 }],
        sources: []
      })
    };
    const run = runStrategy(pop, copyLike, 0, { groups: [0] });
    const hidden0 = foldsFor(pop)[0].hidden.map((b) => b.id);
    expect(run.lots.map((l) => l.lotId)).toEqual(hidden0);
    expect(run.groups).toEqual([0]);
    expect(runStrategy(pop, copyLike, 0).groups).toEqual([0, 1, 2, 3, 4]);
  });

  it("counts a throwing strategy's lot as nothing and keeps scoring the rest", () => {
    const seen = new Map<string, { homes: number; seed: number }>();
    // every tenth lot throws, every tenth from the fifth returns nothing, the rest are slabs
    const flaky: Strategy = {
      id: 'flaky',
      name: 'flaky',
      version: 1,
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
    // a lot that gave nothing keeps both rows, the simulated one marked
    expect(score.rows).toHaveLength(2 * 300);
    const marked = new Set(score.rows.filter((row) => row.nothing).map((row) => row.id));
    expect(marked.size).toBe(60);
    expect(marked.has('L0010')).toBe(true);
    expect(marked.has('L0015')).toBe(true);
    expect(marked.has('L0011')).toBe(false);
    expect(score.rows.filter((row) => row.label === 1 && !row.nothing)).toHaveLength(240);
    expect(score.tellingApart.headline.estimate).toBeGreaterThan(0.9);
  });

  it('refuses a run of another population', () => {
    const run = runStrategy(pop, { id: 'none', name: 'none', version: 1, run: () => null }, 1);
    expect(() => scoreRun({ ...pop, key: 'another' }, run)).toThrow(/population/);
  });

  it("counts the judge's failure on odd solids as invalid, with its message", () => {
    // every tenth lot's solid cannot be read when the judge makes it a height field
    const odd: Strategy = {
      id: 'odd',
      name: 'odd',
      version: 1,
      run: ({ lot }) => {
        const k = Number(lot.id.slice(1));
        const solid = { ring: lot.outer, bottomM: 0, topM: 3 * STORY_M, stories: 3 };
        if (k % 10 !== 0) return { solids: [solid], sources: [] };
        return {
          solids: [
            {
              ...solid,
              get ring(): typeof solid.ring {
                throw new Error(`odd solid on ${lot.id}`);
              }
            }
          ],
          sources: []
        };
      }
    };
    const run = runStrategy(pop, odd, 1);
    const failed = run.lots.find((lot) => lot.lotId === 'L0010')!;
    expect(failed).toMatchObject({
      massing: null,
      error: null,
      invalidReason: 'odd solid on L0010'
    });
    expect(failed.output).not.toBeNull();
    const score = scoreRun(pop, run);
    expect(score.guards).toMatchObject({ lots: 300, nothing: 0, errors: 0, invalid: 30 });
    expect(score.rows).toHaveLength(2 * 300);
    expect(score.rows.some((row) => row.id === 'L0010' && row.nothing)).toBe(true);
  });

  it('counts the real side of the guards over the lots the simulated side counts', () => {
    // a 3 m box on even lots, nothing on odd ones
    const half: Strategy = {
      id: 'half',
      name: 'half',
      version: 1,
      run: ({ lot }) =>
        Number(lot.id.slice(1)) % 2
          ? null
          : {
              solids: [{ ring: rect(0, 0, 3, 3), bottomM: 0, topM: STORY_M, stories: 1 }],
              sources: []
            }
    };
    const score = scoreRun(pop, runStrategy(pop, half, 1));
    const built = pop.buildings.filter((b) => Number(b.id.slice(1)) % 2 === 0);
    expect(score.guards.nothing).toBe(150);
    expect(score.guards.realModern).toBe(built.filter((b) => b.era === '1990-2022').length);
    expect(score.guards.realModern).toBeLessThan(
      pop.buildings.filter((b) => b.era === '1990-2022').length
    );
  });
});
