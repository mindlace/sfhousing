import { describe, expect, it } from 'vitest';
import type { JudgeRow } from '../judge/forest';
import { sameGroups, type StrategyScore } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import type { BandIndex } from '../population/types';
import { checkPartner, disagreements, fooledShare, pairVerdicts } from './agreement';
import type { Choice, Pair, PicksFile } from './select';

const KEY = 'popkey';

/** A pair of `strategy` with the real building on the left, so 'right' takes the simulated one. */
const pairOf = (id: string, strategy: string): Pair => ({
  id,
  lotId: `lot-${id}`,
  strategy,
  band: 1,
  realSide: 'left',
  realDigest: 'r',
  simulatedDigest: 's'
});

/** Each strategy's choices in order; one pair per choice. */
function picksOf(choices: Record<string, Choice[]>, over: Partial<PicksFile> = {}): PicksFile {
  const pairs: Pair[] = [];
  const picks: PicksFile['picks'] = [];
  for (const [strategy, list] of Object.entries(choices))
    list.forEach((choice, k) => {
      const id = `pair-${pairs.length + 1}`;
      pairs.push(pairOf(id, `${strategy}`));
      picks.push({ pair: id, choice });
      void k;
    });
  return {
    source: 'building-boxes',
    detail: 'flat-3.1m-20m2-tidy',
    run: `${KEY}-abcd1234-0`,
    made: '2026-12-18',
    pairs,
    picks,
    ...over
  };
}

const repeat = (choice: Choice, times: number): Choice[] =>
  Array.from({ length: times }, () => choice);
/** Half simulated, half real: a fooled share of 0.5 whatever the draw. */
const mixed = (): Choice[] => [...repeat('right', 5), ...repeat('left', 5)];

/**
 * Six pairs a band in four bands, one real (label 0) and one simulated (label 1) each, every
 * pair its own block, the same blocks for every strategy. `simulatedHigher` per band: true puts
 * the simulated building's score above the real one's in every pair of the band (telling apart
 * 1), false below (0); `null` ties them (0.5).
 */
function scoreOf(
  strategy: string,
  byBand: Record<BandIndex, boolean | null>,
  over: Partial<StrategyScore> = {}
): StrategyScore {
  const rows: JudgeRow[] = [];
  const scores: number[] = [];
  for (const band of [0, 1, 2, 3] as BandIndex[])
    for (let k = 0; k < 6; k++)
      for (const label of [0, 1] as const) {
        rows.push({
          id: `${band}-${k}-${label}`,
          block: `${band}-${k}`,
          band,
          era: '1901-1945',
          label,
          x: new Float64Array(0)
        });
        const higher = byBand[band];
        scores.push(higher === null ? 0.5 : (label === 1) === higher ? 0.8 : 0.2);
      }
  return {
    strategy,
    source: 'building-boxes',
    detail: 'flat-3.1m-20m2-tidy',
    populationKey: KEY,
    rows,
    scores: Float64Array.from(scores),
    ...over
  } as StrategyScore;
}

const told = { 0: true, 1: true, 2: true, 3: true } as const; // telling apart 1 everywhere
const fooling = { 0: false, 1: false, 2: false, 3: false } as const; // telling apart 0
const tied = { 0: null, 1: null, 2: null, 3: null } as const; // telling apart 0.5

describe('the partner against the judge', () => {
  it('reads a score with no groups as all five', () => {
    const old = { strategy: 's', source: 'building-boxes', detail: 'd', populationKey: 'p' };
    const base = { ...old, rows: [], scores: new Float64Array(0) } as never;
    expect(sameGroups([base, { ...(base as object), groups: [0, 1, 2, 3, 4] } as never])).toEqual([
      0, 1, 2, 3, 4
    ]);
  });

  it("counts can't tell as half fooled", () => {
    // the real building is on the left: 'right' took the simulated one (1), 'left' the real (0)
    const picks = picksOf({
      refit: ['right', 'left', 'cant-tell', 'cant-tell'],
      parts: ['left', 'left']
    });
    const refit = fooledShare(picks, 'refit');
    expect(refit.estimate).toBe(0.5); // (1 + 0 + 0.5 + 0.5) / 4
    expect(refit.low).toBeGreaterThanOrEqual(0);
    expect(refit.high).toBeLessThanOrEqual(1);
    expect(refit.low).toBeLessThanOrEqual(0.5);
    expect(refit.high).toBeGreaterThanOrEqual(0.5);
    // only that strategy's pairs: parts picked the real side twice
    expect(fooledShare(picks, 'parts')).toMatchObject({ estimate: 0, low: 0, high: 0 });
    // the simulated building on the other side counts the same way
    const flipped = picksOf({ refit: ['left'] });
    flipped.pairs[0].realSide = 'right';
    expect(fooledShare(flipped, 'refit').estimate).toBe(1);
  });

  it('finds no disagreement when either interval holds zero', () => {
    const separated = [scoreOf('a', told), scoreOf('b', fooling)];
    // the judge separates them, the partner's fooled shares are both 0.5: the partner's holds zero
    const evenPartner = picksOf({ a: mixed(), b: mixed() });
    const [even] = pairVerdicts(evenPartner, separated);
    expect(even.partnerAdvantage.low).toBeLessThan(0);
    expect(even.partnerAdvantage.high).toBeGreaterThan(0);
    expect(even.verdict).toBe('too close to call');
    expect(disagreements(evenPartner, separated)).toEqual([]);
    // the partner separates them, the judge ties them: the judge's holds zero
    const tiedJudge = [scoreOf('a', tied), scoreOf('b', tied)];
    const splitPartner = picksOf({ a: repeat('left', 10), b: repeat('right', 10) });
    const [split] = pairVerdicts(splitPartner, tiedJudge);
    expect(split.judgeAdvantage).toMatchObject({ estimate: 0, low: 0, high: 0 });
    expect(split.verdict).toBe('too close to call');
    expect(disagreements(splitPartner, tiedJudge)).toEqual([]);
  });

  it('finds a disagreement only when both leave out zero the other way round', () => {
    // the judge: b tells apart 0, a 1, so b is ahead by 1
    const scores = [scoreOf('a', told), scoreOf('b', fooling)];
    // the partner took a's building for real never and b's never too... a is fooled every time
    const against = picksOf({ a: repeat('right', 10), b: repeat('left', 10) });
    const [found] = disagreements(against, scores);
    expect(found).toMatchObject({ ahead: 'b', behind: 'a' });
    expect(found.judgeDifference).toMatchObject({ estimate: 1, low: 1, high: 1 });
    expect(found.partnerDifference).toMatchObject({ estimate: -1, low: -1, high: -1 });
    expect(pairVerdicts(against, scores)[0].verdict).toBe('DISAGREE');
    // the partner is fooled by b every time: the two agree, so none is found
    const along = picksOf({ a: repeat('left', 10), b: repeat('right', 10) });
    expect(disagreements(along, scores)).toEqual([]);
    expect(pairVerdicts(along, scores)[0].verdict).toBe('agree');
  });

  it('scores the judge on the three larger bands only', () => {
    // band 0 reverses both strategies' scores: over all four bands they tie at 0.5, over bands
    // 1 to 3 a tells apart at 1 and b at 0
    const a = scoreOf('a', { 0: false, 1: true, 2: true, 3: true });
    const b = scoreOf('b', { 0: true, 1: false, 2: false, 3: false });
    const picks = picksOf({ a: repeat('right', 10), b: repeat('left', 10) });
    expect(disagreements(picks, [a, b])).toHaveLength(1);
    const result = checkPartner(picks, [a, b]);
    expect(result.passed).toBe(false);
    expect(result.lines.find((l) => l.startsWith('a '))).toContain('judge 1.00');
    expect(result.lines.find((l) => l.startsWith('b '))).toContain('judge 0.00');
    expect(result.lines.find((l) => l.startsWith('a and b'))).toContain('DISAGREE');
  });

  it('passes when no pair of strategies disagrees and prints a line for each', () => {
    const scores = [scoreOf('a', told), scoreOf('b', fooling), scoreOf('c', tied)];
    const picks = picksOf({ a: mixed(), b: mixed(), c: mixed() });
    const result = checkPartner(picks, scores);
    expect(result.check).toBe(4);
    expect(result.passed).toBe(true);
    expect(result.lines).toHaveLength(3 + 3);
    expect(result.lines[0]).toContain('fooled 0.50');
    expect(result.lines[3]).toContain('too close to call');
  });

  it('refuses picks made on another source or detail', () => {
    const scores = [scoreOf('a', told), scoreOf('b', fooling)];
    const choices = { a: mixed(), b: mixed() };
    expect(() => checkPartner(picksOf(choices, { source: 'osm' as never }), scores)).toThrow(
      CannotRun
    );
    expect(() => checkPartner(picksOf(choices, { detail: 'flat-1m' }), scores)).toThrow(CannotRun);
    expect(() => checkPartner(picksOf(choices, { run: 'other-abcd1234-0' }), scores)).toThrow(
      CannotRun
    );
    expect(() => checkPartner(picksOf(choices), scores)).not.toThrow();
  });
});
