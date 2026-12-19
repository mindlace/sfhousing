import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pt } from '../geom/frame';
import { STORY_M } from '../geom/massing';
import type { Strategy } from '../strategies/types';
import { syntheticPopulation } from '../test/fixtures';
import { reportMarkdown } from './report';
import { runStrategy } from './run';
import { scoreRun, type StrategyScore } from './score';
import type { Population } from '../population/types';

/** A solid this tall marks the lot whose guard check throws. */
const ODD_TOP_M = 77 * STORY_M;

vi.mock('../geom/clean', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geom/clean')>();
  const throwsOnOdd =
    <A extends unknown[], R>(f: (...args: A) => R) =>
    (...args: A): R => {
      const solids = args[0] as { topM: number }[];
      if (solids.some((s) => s.topM === ODD_TOP_M)) throw new Error('odd solid at 238.7 m');
      return f(...args);
    };
  return { ...actual, checkSolids: throwsOnOdd(actual.checkSolids) };
});

describe('scoreRun on solids its guards cannot read', () => {
  let pop: Population;
  let score: StrategyScore;
  beforeAll(() => {
    pop = syntheticPopulation();
    const odd: Strategy = {
      id: 'odd',
      name: 'odd',
      version: 1,
      run: ({ lot }) => {
        const stories = lot.id === 'L0013' || lot.id === 'L0042' ? 77 : 3;
        // L0020's solid runs 5 m past the lot's front: invalid, but still read
        const ring = lot.id === 'L0020' ? lot.outer.map(([x, y]): Pt => [x, y - 5]) : lot.outer;
        return {
          solids: [{ ring, bottomM: 0, topM: stories * STORY_M, stories }],
          sources: []
        };
      }
    };
    score = scoreRun(pop, runStrategy(pop, odd, 0));
  });

  it('counts the lot as invalid with its message', () => {
    expect(score.guards.invalid).toBe(3);
    expect(score.guards.judgeFailures).toBe(2);
    expect(score.guards.invalidReasons).toEqual({
      'odd solid at 238.7 m': 2,
      'a solid outside the lot': 1
    });
  });

  it('counts the unread ones as told apart for certain', () => {
    expect(score.rows).toHaveLength(2 * 300);
    // the two lots the judge could not read stay, as told apart for certain
    expect(score.rows.filter((r) => r.nothing).map((r) => r.id)).toEqual(['L0013', 'L0042']);
    expect(reportMarkdown([score], pop)).toContain(
      'Invalid lots of odd by reason: odd solid at 238.7 m 2; a solid outside the lot 1.'
    );
  });
});
