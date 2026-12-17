import { describe, expect, it } from 'vitest';
import type { Interval } from '../judge/bootstrap';
import type { JudgeRow } from '../judge/forest';
import { emptyGuards, type Giveaway, type StrategyScore } from '../judge/score';
import { rngFor } from '../lib/rng';
import type { MeasureId } from '../measures';
import type { BandIndex } from '../population/types';
import { syntheticPopulation } from '../test/fixtures';
import { checkControl, checkDamage, checkToday } from './checks';
import { realControl } from './control';
import type { DamageId } from './damage';

const at = (estimate: number): Interval => ({
  estimate,
  low: estimate - 0.01,
  high: estimate + 0.01,
  skipped: 0
});

/**
 * 200 pairs a band on 100 blocks, each row scored at random, except in `separated` bands where
 * every simulated row scores above every real one.
 */
function rowsAndScores(separated: BandIndex[] = []) {
  const rows: JudgeRow[] = [];
  const scores: number[] = [];
  const rng = rngFor('checks-spec');
  for (const band of [0, 1, 2, 3] as BandIndex[])
    for (let k = 0; k < 400; k++) {
      const label = (k % 2) as 0 | 1;
      rows.push({
        id: `${band}-${k}`,
        block: `${band}-${Math.floor(k / 4)}`,
        band,
        era: '1901-1945',
        label,
        x: new Float64Array(1)
      });
      scores.push(separated.includes(band) ? label + 0.5 * rng() : rng());
    }
  return { rows, scores: Float64Array.from(scores) };
}

function scoreWith(over: {
  headline?: number;
  variety?: number;
  giveaways?: MeasureId[];
  separated?: BandIndex[];
}): StrategyScore {
  const { rows, scores } = rowsAndScores(over.separated);
  const giveaways: Giveaway[] = (over.giveaways ?? []).map((measure) => ({
    measure,
    separation: 0.7,
    realMedian: 0,
    simulatedMedian: 1,
    words: measure
  }));
  return {
    strategy: 'test',
    source: 'building-boxes',
    detail: 'flat-3.1m-20m2',
    populationKey: 'synthetic',
    tellingApart: { headline: at(over.headline ?? 0.5), byBand: [0, 1, 2, 3].map(() => at(0.5)) },
    withoutSize: { headline: at(0.5), byBand: [0, 1, 2, 3].map(() => at(0.5)) },
    byEra: { '1901-1945': at(0.5), '1946-1989': at(0.5), '1990-2022': at(0.5) },
    variety: at(over.variety ?? 0.5),
    giveaways,
    sameness: { simulated: 0, real: 0 },
    odd: { flagged: [], of: 0 },
    guards: emptyGuards(),
    unfit: [],
    rows,
    scores
  };
}

describe('the proof checks', () => {
  it("passes check 1 only when the overall score is 0.45 to 0.55 and every band's 98.75% interval holds 0.5", () => {
    expect(checkControl(scoreWith({ headline: 0.5 })).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.45 })).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.55 })).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.449 })).passed).toBe(false);
    expect(checkControl(scoreWith({ headline: 0.551 })).passed).toBe(false);
    // the headline holds, but one band tells every pair apart
    const banded = checkControl(scoreWith({ headline: 0.5, separated: [2] }));
    expect(banded.passed).toBe(false);
    expect(banded.check).toBe(1);
    expect(banded.lines.join('\n')).toMatch(/98\.75%/);
  });

  it('passes check 2 at 0.90 and fails at 0.89', () => {
    expect(checkToday(scoreWith({ headline: 0.9 }))).toMatchObject({ check: 2, passed: true });
    expect(checkToday(scoreWith({ headline: 0.89 }))).toMatchObject({ check: 2, passed: false });
  });

  /** Three shares of each damage, telling apart rising and variety falling unless told. */
  function damaged(over: Partial<Record<DamageId, { variety?: number[]; top?: MeasureId[] }>>) {
    const tops: Record<DamageId, MeasureId[]> = {
      'fill-courts': ['coverage', 'wallPerArea', 'hullFill'],
      'level-roofs': ['wallPerArea', 'roofLevels', 'hullFill'],
      'push-front': ['builtRear', 'wallPerArea', 'hullFill'],
      'other-lot': ['wallPerArea', 'hullFill', 'builtMiddle']
    };
    return Object.fromEntries(
      (Object.keys(tops) as DamageId[]).map((id) => [
        id,
        [0, 1, 2].map((k) =>
          scoreWith({
            headline: 0.55 + 0.1 * k,
            variety: (over[id]?.variety ?? [0.4, 0.3, 0.2])[k],
            giveaways: over[id]?.top ?? tops[id]
          })
        )
      ])
    ) as Record<DamageId, StrategyScore[]>;
  }

  it('passes check 3 when spoiling more is told apart more, with variety falling', () => {
    expect(checkDamage(damaged({}))).toMatchObject({ check: 3, passed: true });
  });

  it('fails check 3 when variety does not fall as more is spoiled', () => {
    const flat = checkDamage(damaged({ 'level-roofs': { variety: [0.3, 0.3, 0.2] } }));
    expect(flat.passed).toBe(false);
    expect(flat.lines.join('\n')).toMatch(/level-roofs/);
  });

  it('fails check 3 when no measure of the kind is among the top three at share 1', () => {
    // a roof measure fourth does not count
    const late = checkDamage(
      damaged({ 'level-roofs': { top: ['wallPerArea', 'hullFill', 'builtMiddle', 'roofLevels'] } })
    );
    expect(late.passed).toBe(false);
  });
});

describe('the real-against-real control', () => {
  it('labels each block wholly real or wholly simulated, every building once', () => {
    const pop = syntheticPopulation();
    const control = realControl(pop);
    expect(control.rows).toHaveLength(300);
    expect(new Set(control.rows.map((r) => r.id)).size).toBe(300);
    for (const row of control.rows)
      expect(row.label).toBe(rngFor('control', row.block)() < 0.5 ? 1 : 0);
    const simulated = control.rows.filter((r) => r.label === 1).length;
    expect(simulated).toBeGreaterThan(90);
    expect(simulated).toBeLessThan(210);
  });
});
