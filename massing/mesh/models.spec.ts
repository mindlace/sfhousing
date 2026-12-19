import { describe, expect, it } from 'vitest';
import { foldsFor } from '../judge/run';
import { CannotRun } from '../lib/cannot-run';
import { STRATEGIES } from '../strategies/registry';
import { syntheticPopulation } from '../test/fixtures';
import { edgeUseOfMesh } from './open';
import { meshOfLot } from './models';

describe('meshOfLot', () => {
  const pop = syntheticPopulation();
  const building = foldsFor(pop)[0].hidden[0];

  it('makes the real building a closed mesh in model space', () => {
    const mesh = meshOfLot(pop, 'copy', building.id);
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(edgeUseOfMesh(mesh).open).toBe(0);
    expect(Math.max(...mesh.positions.filter((_, k) => k % 3 === 2))).toBeCloseTo(
      Math.max(...building.massing.columns.map((c) => c.topM)),
      3
    );
  });

  it('makes the layout rebuilt, and a strategy that gives solids, a mesh', () => {
    expect(meshOfLot(pop, 'round-trip', building.id).indices.length).toBeGreaterThan(0);
    const refit = STRATEGIES.find((s) => s.id === 'refit')!;
    expect(meshOfLot(pop, refit, building.id).indices.length).toBeGreaterThan(0);
  });

  it('refuses a lot the population does not hold', () => {
    expect(() => meshOfLot(pop, 'copy', 'nope')).toThrow(CannotRun);
    expect(() => meshOfLot(pop, 'copy', 'nope')).toThrow('no building on lot nope');
  });
});
