import { describe, expect, it } from 'vitest';
import { rngFor } from '../lib/rng';
import { MEASURES } from '../measures';
import type { BandIndex, Population } from '../population/types';
import type { Interval } from './bootstrap';
import type { JudgeRow } from './forest';
import { reportMarkdown } from './report';
import { compare, emptyGuards, type StrategyScore } from './score';

const pop = {
  key: 'report-spec',
  source: 'building-boxes',
  detail: 'flat-3.1m-20m2',
  buildings: [],
  counts: {}
} as unknown as Population;

/** Pairs on 400 blocks, two a block; band 3 holds only 60 pairs. */
const rows: JudgeRow[] = [];
for (let k = 0; k < 800; k++) {
  const band = (k < 60 ? 3 : k % 3) as BandIndex;
  for (const label of [0, 1] as const)
    rows.push({
      id: `R${k}`,
      block: `B${k >> 1}`,
      band,
      era: '1990-2022',
      label,
      x: new Float64Array(1)
    });
}

const point = (estimate: number): Interval => ({
  estimate,
  low: estimate - 0.05,
  high: estimate + 0.05,
  skipped: 0
});

/** A score whose simulated rows score `lift` above a real row's on average. */
function fakeScore(strategy: string, lift: number, key: string): StrategyScore {
  const rng = rngFor('report-spec', key);
  const scores = Float64Array.from(rows, (row) => rng() + row.label * lift);
  const bands = [point(0.6), point(0.6), point(0.6), { ...point(0.6), skipped: 3 }];
  return {
    strategy,
    source: 'building-boxes',
    detail: 'flat-3.1m-20m2',
    populationKey: 'report-spec',
    tellingApart: { headline: point(0.6), byBand: bands },
    withoutSize: { headline: point(0.55), byBand: bands },
    byEra: { '1901-1945': point(0.6), '1946-1989': point(0.6), '1990-2022': point(0.6) },
    variety: point(0.4),
    giveaways: [
      {
        measure: 'coverage',
        separation: 0.8,
        realMedian: 0.73,
        simulatedMedian: 0.8,
        words: 'covers 80% of the lot; real ones: covers 73% of the lot'
      }
    ],
    sameness: {
      simulated: { estimate: 0.02, low: 0.012, high: 0.031, skipped: 0 },
      real: { estimate: 0.01, low: 0.004, high: 0.016, skipped: 0 }
    },
    odd: { flagged: ['R7'], of: 800 },
    guards: { ...emptyGuards(), lots: 800, realModern: 800 },
    unfit: [],
    groups: [0, 1, 2, 3, 4],
    rows,
    scores
  };
}

describe('compare and the report', () => {
  it('says too close to call when the difference interval holds zero', () => {
    const close = compare(fakeScore('first', 0.2, 'a'), fakeScore('twin', 0.2, 'b'));
    expect(close.difference.low).toBeLessThan(0);
    expect(close.difference.high).toBeGreaterThan(0);
    expect(close.verdict).toBe('too close to call');
  });

  it('puts the one told apart more often behind, in either order', () => {
    const first = fakeScore('first', 0.2, 'a');
    const far = fakeScore('far', 0.9, 'c');
    expect(compare(far, first).verdict).toBe('second ahead');
    expect(compare(first, far).verdict).toBe('first ahead');
  });

  it('reports two strategies too close to call', () => {
    const scores = [fakeScore('first', 0.2, 'a'), fakeScore('twin', 0.2, 'b')];
    const report = reportMarkdown(scores, pop);
    expect(report).toContain('| first | twin | ');
    expect(report).toContain('too close to call');
  });

  it('names the source and detail first and shows blocks, skipped draws and wide bands', () => {
    const report = reportMarkdown([fakeScore('first', 0.2, 'a')], pop);
    const lines = report.split('\n').filter((line) => line.trim());
    expect(lines[1]).toBe(
      'Source `building-boxes`, detail `flat-3.1m-20m2`, population `report-spec`.'
    );
    // band 3: 60 pairs on 30 blocks, marked wide, 3 draws skipped
    expect(report).toMatch(
      /\| first \| 10,000 m² or more \| 60 \(wide\) \| 30 \| 0\.60 \| 0\.55 to 0\.65 \| 3 \|/
    );
    // band 0: pairs 60..799 with k % 3 = 0
    const bandZero = Array.from({ length: 740 }, (_, i) => i + 60).filter((k) => k % 3 === 0);
    const blocks = new Set(bandZero.map((k) => k >> 1)).size;
    expect(report).toContain(`| first | under 500 m² | ${bandZero.length} | ${blocks} | 0.60 |`);
    expect(report).toContain('covers 80% of the lot; real ones: covers 73% of the lot');
  });

  it('gives sameness nearby its 95% interval on each side', () => {
    const report = reportMarkdown([fakeScore('first', 0.2, 'a')], pop);
    expect(report).toContain(
      '| Strategy | Variety | 95% interval | Sameness, simulated | 95% interval | ' +
        'Sameness, real | 95% interval | Odd |'
    );
    expect(report).toContain(
      '| first | 0.40 | 0.35 to 0.45 | 2.0% | 1.2% to 3.1% | 1.0% | 0.4% to 1.6% | 1 of 800 |'
    );
  });

  it('compares over the three larger bands beside all bands', () => {
    const shaped = (strategy: string, flipSmallest: boolean): StrategyScore => ({
      ...fakeScore(strategy, 0, strategy),
      scores: Float64Array.from(rows, (row) =>
        flipSmallest && row.band === 0 ? 1 - row.label : row.label
      )
    });
    const perfect = shaped('perfect', false);
    const flawed = shaped('flawed', true);
    const report = reportMarkdown([perfect, flawed], pop);
    const [allBands, larger] = report.split('## Comparisons over the bands from 500 m²');
    // all four bands: 1.00 less the mean of 1, 1, 1 and 0
    expect(allBands).toContain('| perfect | flawed | 0.25 | 0.25 to 0.25 | second ahead |');
    // the smallest band left out, they are the same
    expect(larger).toContain('| perfect | flawed | 0.00 | 0.00 to 0.00 | too close to call |');
    expect(larger).toContain('| perfect | 1.00 | 1.00 to 1.00 |');
    expect(larger).toContain('| flawed | 1.00 | 1.00 to 1.00 |');
    expect(larger).toContain('partner');
  });

  it('shows the control beside the strategies', () => {
    const report = reportMarkdown(
      [fakeScore('first', 0.2, 'a')],
      pop,
      fakeScore('real against real', 0, 'd')
    );
    expect(report).toContain('| real against real | all bands |');
  });

  it('refuses scores of another population, source or detail', () => {
    const first = fakeScore('first', 0.2, 'a');
    expect(() => compare(first, { ...first, populationKey: 'another' })).toThrow(/population/);
    expect(() => reportMarkdown([{ ...first, populationKey: 'another' }], pop)).toThrow(
      /population/
    );
    expect(() => reportMarkdown([{ ...first, detail: 'flat-6.2m-40m2' }], pop)).toThrow(/detail/);
    expect(() =>
      reportMarkdown([first], pop, { ...first, source: 'meshes' as unknown as typeof first.source })
    ).toThrow(/source/);
  });
});

describe('the giveaways in words', () => {
  const words = (id: string) => MEASURES.find((m) => m.id === id)!.words;

  it('says one story and one roof level, and n of each', () => {
    expect(words('heightOverNeighbours')(1)).toBe('1 story taller than its neighbours');
    expect(words('heightOverNeighbours')(-0.96)).toBe('1 story shorter than its neighbours');
    expect(words('heightOverNeighbours')(0.3)).toBe('0.3 stories taller than its neighbours');
    expect(words('heightOverNeighbours')(2)).toBe('2 stories taller than its neighbours');
    expect(words('topStories')(1.2)).toBe('rises to 1 story');
    expect(words('topStories')(4)).toBe('rises to 4 stories');
    expect(words('baseHeight')(1)).toBe('stands on a base of 1 story');
    expect(words('baseHeight')(2)).toBe('stands on a base of 2 stories');
    expect(words('roofLevels')(1)).toBe('has 1 roof level');
    expect(words('roofLevels')(3)).toBe('has 3 roof levels');
  });
});
