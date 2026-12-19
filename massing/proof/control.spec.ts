import { describe, expect, it } from 'vitest';
import type { Interval } from '../judge/bootstrap';
import { cleanSolids, columnsToSolids } from '../geom/clean';
import { floorAreaM2, simplifyToDetail, solidsToMassing } from '../geom/massing';
import { foldsFor, runStrategy } from '../judge/run';
import type { StrategyScore } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import { rect, syntheticPopulation } from '../test/fixtures';
import {
  BAND_NAMES,
  meshPathControl,
  meshPathReference,
  meshPathRun,
  meshPathStrategy,
  PIECES_STAGE_MESSAGE,
  ROUND_TRIP_BAR,
  roundTripGate,
  roundTripRun,
  roundTripStrategy,
  roundTripTally,
  two
} from './control';

const at = (estimate: number): Interval => ({
  estimate,
  low: estimate - 0.01,
  high: estimate + 0.01,
  skipped: 0
});

/** A score with the given overall and band estimates; nothing else is read by the gate. */
function scoreOf(overall: number, bands: number[], groups = [0, 1, 2, 3, 4]): StrategyScore {
  return {
    strategy: 'test',
    groups,
    tellingApart: { headline: at(overall), byBand: bands.map(at) }
  } as unknown as StrategyScore;
}

const refit = scoreOf(0.72, [0.79, 0.77, 0.68, 0.64]);

describe('roundTripGate', () => {
  it('passes 0.58 overall with every band under refit', () => {
    const gate = roundTripGate(scoreOf(0.58, [0.6, 0.6, 0.55, 0.5]), refit);
    expect(ROUND_TRIP_BAR).toBe(0.6);
    expect(gate.passed).toBe(true);
    expect(gate.lines.length).toBeGreaterThan(0);
  });

  it('fails 0.61 overall', () => {
    const gate = roundTripGate(scoreOf(0.61, [0.6, 0.6, 0.55, 0.5]), refit);
    expect(gate.passed).toBe(false);
    expect(gate.lines.join('\n')).toContain('0.61');
  });

  it('fails 0.55 overall with one band above refit, naming the band', () => {
    const gate = roundTripGate(scoreOf(0.55, [0.6, 0.6, 0.7, 0.5]), refit);
    expect(gate.passed).toBe(false);
    expect(gate.lines.join('\n')).toContain('3,000 to 10,000 m²');
  });

  it('throws when the two scores are of different groups', () => {
    expect(() => roundTripGate(scoreOf(0.5, [0.5, 0.5, 0.5, 0.5], [0]), refit)).toThrow(/groups/);
  });
});

describe('roundTripStrategy', () => {
  const pop = syntheticPopulation();

  it('gives every hidden lot solids on its own lot and tallies the build', () => {
    const strategy = roundTripStrategy(pop, 'volume');
    const run = runStrategy(pop, strategy, 0);
    const hidden = foldsFor(pop).reduce((n, fold) => n + fold.hidden.length, 0);
    expect(run.lots).toHaveLength(hidden);
    for (const lot of run.lots) {
      expect(lot.error, lot.lotId).toBeNull();
      expect(lot.invalidReason, lot.lotId).toBeNull();
      expect(lot.output?.solids.length, lot.lotId).toBeGreaterThan(0);
    }
    const tally = roundTripTally(strategy);
    expect(tally.lots).toBe(hidden);
    expect(tally.rearYardsSkipped).toBeGreaterThanOrEqual(0);
    expect(tally.outlineFallbacks).toBeGreaterThanOrEqual(0);
  });

  it('counts the lots that came back with nothing, threw or were invalid', () => {
    const { failures } = roundTripRun(pop, 'volume');
    expect(failures).toEqual({ nothing: 0, threw: 0, invalid: 0 });
  });

  it('shares its band names and number format with the command', () => {
    expect(BAND_NAMES).toHaveLength(4);
    expect(two(0.456)).toBe('0.46');
    expect(two(NaN)).toBe('–');
    expect(PIECES_STAGE_MESSAGE).toContain('Task 35');
  });

  it('cannot run the pieces stage yet', () => {
    expect(() => roundTripStrategy(pop, 'pieces')).toThrow(CannotRun);
    expect(() => roundTripStrategy(pop, 'pieces')).toThrow(/Task 35/);
  });
});

describe('the mesh path control', () => {
  const pop = syntheticPopulation();

  it('sends real solids to a mesh and back, within 1% of the reference on every lot', () => {
    const reading = meshPathRun(pop);
    expect(meshPathControl(pop).strategy).toBe('real through a mesh');
    expect(reading.lots).toHaveLength(300);
    for (const lot of reading.lots) {
      expect(Math.abs(lot.groundOff), lot.lotId).toBeLessThan(0.01);
      expect(Math.abs(lot.floorOff), lot.lotId).toBeLessThan(0.01);
    }
    expect(reading.score.guards.nothing).toBe(0);
    expect(reading.score.guards.triangles!.median).toBeGreaterThan(0);
    expect(meshPathStrategy(pop).run).toBeTypeOf('function');
  }, 120_000);

  it('reads one group when asked', () => {
    expect(meshPathControl(pop, { groups: [0] }).rows.length).toBeLessThan(600);
    expect(meshPathControl(pop, { groups: [0] }).groups).toEqual([0]);
  }, 60_000);

  it('reads a lot with nothing built as out, never as no difference', () => {
    const empty = {
      ...pop,
      buildings: pop.buildings.map((b) => ({ ...b, massing: { columns: [] } }))
    };
    const reading = meshPathRun(empty, { groups: [0] });
    for (const lot of reading.lots)
      expect(Math.abs(lot.floorOff) <= 0.01 && Math.abs(lot.groundOff) <= 0.01).toBe(false);
  }, 60_000);

  it('measures a lot against the real solids tidied as often as the mesh path tidies them', () => {
    // a 0.5 m strip a story and a half under the block beside it: the tidy raises it, +1.6% floor
    const hiddenId = foldsFor(pop)[0].hidden[0].id;
    const thin = {
      ...pop,
      buildings: pop.buildings.map((b) =>
        b.id === hiddenId
          ? {
              ...b,
              massing: {
                columns: [
                  { rings: [rect(0, 0, 10, 8)], topM: 9.3 },
                  { rings: [rect(10, 0, 10.5, 8)], topM: 6.2 }
                ]
              }
            }
          : b
      )
    };
    const first = thin.buildings.find((b) => b.id === hiddenId)!;
    const realFloor = floorAreaM2(first.massing);
    const reference = meshPathReference(first);
    const once = cleanSolids(columnsToSolids(first.massing), first.lot.rings);
    const twice = cleanSolids(once, first.lot.rings);
    expect(reference).toEqual(simplifyToDetail(solidsToMassing(twice)));
    // the old comparison, with the real building before any tidy, calls the lot out
    expect(Math.abs(floorAreaM2(reference) - realFloor) / realFloor).toBeGreaterThan(0.01);
    const lot = meshPathRun(thin, { groups: [0] }).lots.find((l) => l.lotId === hiddenId)!;
    expect(Math.abs(lot.floorOff)).toBeLessThan(0.01);
    expect(Math.abs(lot.groundOff)).toBeLessThan(0.01);
  }, 60_000);
});
