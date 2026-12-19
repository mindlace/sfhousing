import { ERAS, type Population } from '../population/types';
import { blockInterval, type Interval } from './bootstrap';
import type { JudgeRow } from './forest';
import {
  compare,
  HEAVY_TRIANGLES,
  LARGER_BANDS,
  meanOfBands,
  sameGroups,
  type StrategyScore
} from './score';

/** A band resting on fewer pairs than this is marked wide. */
const FEW_PAIRS = 100;
const BAND_NAMES = ['under 500 m²', '500 to 3,000 m²', '3,000 to 10,000 m²', '10,000 m² or more'];

const count = (value: number): string => value.toLocaleString('en-US');
/** A count a score kept before it was counted does not have: '–'. */
const counted = (value: number | undefined): string => (value === undefined ? '–' : count(value));
const two = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '–');
const range = (interval: Interval): string =>
  Number.isFinite(interval.low) ? `${two(interval.low)} to ${two(interval.high)}` : 'no pairs';
const share = (value: number): string =>
  Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '–';
const shareRange = (interval: Interval): string =>
  Number.isFinite(interval.low) ? `${share(interval.low)} to ${share(interval.high)}` : 'no pairs';
const row = (cells: (string | number)[]): string => `| ${cells.join(' | ')} |`;

/** Pairs (real rows) and the city blocks they stand on. */
function support(rows: readonly JudgeRow[], keep: (row: JudgeRow) => boolean) {
  const real = rows.filter((r) => r.label === 0 && keep(r));
  return { pairs: real.length, blocks: new Set(real.map((r) => r.block)).size };
}

function intervalRows(
  scores: StrategyScore[],
  pick: (score: StrategyScore) => { headline: Interval; byBand: Interval[] }
): string[] {
  const lines = [
    row(['Strategy', 'Band', 'Pairs', 'Blocks', 'Score', '95% interval', 'Skipped draws']),
    row(['---', '---', '---:', '---:', '---:', '---', '---:'])
  ];
  for (const score of scores) {
    const { headline, byBand } = pick(score);
    const all = support(score.rows, () => true);
    lines.push(
      row([
        score.strategy,
        'all bands',
        count(all.pairs),
        count(all.blocks),
        two(headline.estimate),
        range(headline),
        headline.skipped
      ])
    );
    byBand.forEach((interval, band) => {
      const { pairs, blocks } = support(score.rows, (r) => r.band === band);
      lines.push(
        row([
          score.strategy,
          BAND_NAMES[band],
          pairs < FEW_PAIRS ? `${count(pairs)} (wide)` : count(pairs),
          count(blocks),
          two(interval.estimate),
          range(interval),
          interval.skipped
        ])
      );
    });
  }
  return lines;
}

/**
 * The score report as markdown: the source and detail level first, then for each strategy (and
 * the real-against-real control, when given) telling apart by band with and without size, by era,
 * variety, sameness and odd buildings, what gives it away, the guards, and every comparison.
 */
export function reportMarkdown(
  scores: StrategyScore[],
  pop: Population,
  control?: StrategyScore
): string {
  const all = control ? [...scores, control] : scores;
  for (const score of all) {
    if (score.populationKey !== pop.key)
      throw new Error(`${score.strategy} was scored on population ${score.populationKey}`);
    if (score.source !== pop.source)
      throw new Error(`${score.strategy} was scored on source ${score.source}`);
    if (score.detail !== pop.detail)
      throw new Error(`${score.strategy} was scored at detail ${score.detail}`);
  }
  const groups = sameGroups(all);
  const whole = groups.length === 5;
  const lines: string[] = [
    whole
      ? '# Massing judge report'
      : `# Massing judge report, ${groups.length === 1 ? 'group' : 'groups'} ${groups.join(', ')}`,
    '',
    `Source \`${pop.source}\`, detail \`${pop.detail}\`, population \`${pop.key}\`.`,
    '',
    'Telling apart is how often the judge tells a simulated building from the real one on the ' +
      'same lot: 0.50 is a coin toss, 1.00 always; lower is better. The headline is the plain ' +
      'mean of the four bands. Intervals are 95%, from resampling city blocks; a band on fewer ' +
      `than ${FEW_PAIRS} pairs is marked wide.`,
    '',
    '## Telling apart',
    '',
    ...intervalRows(all, (s) => s.tellingApart),
    '',
    '## Without size (floor area, height and density left out)',
    '',
    ...intervalRows(all, (s) => s.withoutSize),
    '',
    '## By era',
    '',
    row(['Strategy', 'Era', 'Pairs', 'Blocks', 'Score', '95% interval', 'Skipped draws']),
    row(['---', '---', '---:', '---:', '---:', '---', '---:'])
  ];
  for (const score of all)
    for (const era of ERAS) {
      const interval = score.byEra[era];
      const { pairs, blocks } = support(score.rows, (r) => r.era === era);
      lines.push(
        row([
          score.strategy,
          era.replace('-', ' to '),
          count(pairs),
          count(blocks),
          two(interval.estimate),
          range(interval),
          interval.skipped
        ])
      );
    }
  lines.push(
    '',
    '## Variety, sameness nearby and odd buildings',
    '',
    'Variety: the share of real buildings with a simulated one (of another block) no farther than ' +
      'their nearest real one. Sameness: the share of pairs within 200 m that are near copies. Odd: ' +
      'simulated buildings farther from every real one than 99% of real ones are from their own ' +
      'nearest.',
    '',
    row([
      'Strategy',
      'Variety',
      '95% interval',
      'Sameness, simulated',
      '95% interval',
      'Sameness, real',
      '95% interval',
      'Odd'
    ]),
    row(['---', '---:', '---', '---:', '---', '---:', '---', '---:'])
  );
  for (const score of all)
    lines.push(
      row([
        score.strategy,
        two(score.variety.estimate),
        range(score.variety),
        share(score.sameness.simulated.estimate),
        shareRange(score.sameness.simulated),
        share(score.sameness.real.estimate),
        shareRange(score.sameness.real),
        `${count(score.odd.flagged.length)} of ${count(score.odd.of)}`
      ])
    );
  lines.push('', '## What gives it away', '');
  for (const score of all) {
    lines.push(`**${score.strategy}**`, '');
    for (const g of score.giveaways) lines.push(`- ${g.words} (${two(g.separation)})`);
    lines.push('');
  }
  lines.push(
    '## Guards',
    '',
    'Real counts are the hidden real buildings of the lots that gave a building, under the same ' +
      'test. A lot that gave nothing, or whose solids the judge could not read, counts as told ' +
      'apart for certain.',
    '',
    row([
      'Strategy',
      'Lots',
      'Gave nothing',
      'Errors',
      'Invalid',
      'Unreadable',
      'Foreign sources',
      'Floor per home outside',
      'Real',
      'Near copies',
      'Real',
      'Neighbour copies',
      'Real',
      'Over 8 solids',
      'Over 128 corners',
      'Staircases',
      'Real',
      "One-height ground per home over the band's real maximum",
      'Real',
      'Median ms',
      'Slowest ms'
    ]),
    row(['---', ...Array.from({ length: 20 }, () => '---:')])
  );
  for (const score of scores) {
    const g = score.guards;
    lines.push(
      row([
        score.strategy,
        count(g.lots),
        count(g.nothing),
        count(g.errors),
        count(g.invalid),
        count(g.judgeFailures),
        count(g.foreignSources),
        count(g.floorPerHomeOutside),
        `${count(g.realFloorPerHomeOutside)} of ${count(g.realModern)}`,
        count(g.nearCopies),
        count(g.realNearCopies),
        count(g.neighbourCopies),
        count(g.realNeighbourCopies),
        count(g.overSolids),
        count(g.overCorners),
        count(g.staircases),
        count(g.realStaircases),
        counted(g.oneHeightOver),
        counted(g.realOneHeightOver),
        g.medianMs.toFixed(1),
        g.slowestMs.toFixed(1)
      ])
    );
  }
  lines.push('');
  for (const score of scores) {
    const reasons = Object.entries(score.guards.invalidReasons).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    );
    if (reasons.length)
      lines.push(
        `Invalid lots of ${score.strategy} by reason: ` +
          reasons.map(([reason, n]) => `${reason} ${count(n)}`).join('; ') +
          '.',
        ''
      );
  }
  for (const score of scores) {
    const t = score.guards.triangles;
    if (t)
      lines.push(
        `Triangles of ${score.strategy}: median ${count(t.median)}, most ${count(t.max)}, ` +
          `${count(t.heavy)} over ${count(HEAVY_TRIANGLES)}, ${count(t.open)} open.`,
        ''
      );
  }
  const unfit = scores.filter((s) => s.unfit.length);
  if (unfit.length)
    for (const score of unfit)
      lines.push(`**${score.strategy} is unfit:** ${score.unfit.join('; ')}.`);
  else lines.push('No strategy is unfit.');

  const pairs: [StrategyScore, StrategyScore][] = [];
  for (let a = 0; a < scores.length; a++)
    for (let b = a + 1; b < scores.length; b++) pairs.push([scores[a], scores[b]]);
  if (control) for (const score of scores) pairs.push([score, control]);
  if (pairs.length) {
    lines.push(
      '',
      '## Comparisons',
      '',
      'The first less the second in telling apart, over the same block draws. Two differ only ' +
        'when the interval leaves out zero.',
      '',
      row(['First', 'Second', 'Difference', '95% interval', 'Verdict']),
      row(['---', '---', '---:', '---', '---'])
    );
    for (const [first, second] of pairs) {
      const { difference, verdict } = compare(first, second);
      lines.push(
        row([first.strategy, second.strategy, two(difference.estimate), range(difference), verdict])
      );
    }
    lines.push(
      '',
      '## Comparisons over the bands from 500 m² up',
      '',
      'The same comparisons over the three larger bands (500 to 3,000, 3,000 to 10,000 and ' +
        "10,000 m² or more); the partner's blind pairs come from these bands. Each mean is " +
        'the plain mean of the three bands.',
      '',
      row(['Strategy', 'Mean of the three bands', '95% interval']),
      row(['---', '---:', '---'])
    );
    for (const score of all) {
      const stat = meanOfBands(score.rows, score.scores, LARGER_BANDS);
      const mean =
        stat(score.rows.map((_, i) => i)) === null ? null : blockInterval(score.rows, stat);
      lines.push(
        row([score.strategy, mean ? two(mean.estimate) : '–', mean ? range(mean) : 'no pairs'])
      );
    }
    lines.push(
      '',
      row(['First', 'Second', 'Difference', '95% interval', 'Verdict']),
      row(['---', '---', '---:', '---', '---'])
    );
    for (const [first, second] of pairs) {
      const { difference, verdict } = compare(first, second, LARGER_BANDS);
      lines.push(
        row([first.strategy, second.strategy, two(difference.estimate), range(difference), verdict])
      );
    }
  }
  return lines.join('\n') + '\n';
}
