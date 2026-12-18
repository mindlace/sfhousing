import { blockInterval, differenceInterval, type Interval } from '../judge/bootstrap';
import type { JudgeRow } from '../judge/forest';
import { compare, LARGER_BANDS, meanOfBands, type StrategyScore } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import type { CheckResult } from '../proof/checks';
import type { PicksFile } from './select';

/** What one pair says of its strategy: 1 the simulated side taken for real, half can't tell. */
function fooledOf(picks: PicksFile, strategy: string): number[] {
  const choiceOf = new Map(picks.picks.map((p) => [p.pair, p.choice]));
  return picks.pairs.flatMap((pair) => {
    if (pair.strategy !== strategy) return [];
    const choice = choiceOf.get(pair.id);
    if (choice === undefined) return [];
    if (choice === 'cant-tell') return [0.5];
    return [choice === pair.realSide ? 0 : 1];
  });
}

/** Each pair as a row of its own block, so the judge's own bootstrap resamples pairs. */
const pairRows = (values: number[]): JudgeRow[] =>
  values.map((_, k) => ({
    id: `pair-${k}`,
    block: `pair-${String(k).padStart(4, '0')}`,
    band: 1,
    era: '1901-1945',
    label: 0,
    x: new Float64Array(0)
  }));

const meanOf =
  (values: number[]) =>
  (idx: number[]): number | null =>
    idx.length ? idx.reduce((sum, i) => sum + values[i], 0) / idx.length : null;

/**
 * The share of a strategy's pairs the partner took its building for real, can't tell as half,
 * with the judge's 95% interval from resampling the pairs.
 */
export function fooledShare(picks: PicksFile, strategy: string): Interval {
  const values = fooledOf(picks, strategy);
  if (values.length === 0) throw new CannotRun(`the picks hold no pair of ${strategy}`);
  return blockInterval(pairRows(values), meanOf(values));
}

export interface PairVerdict {
  first: string;
  second: string;
  /** The second's telling apart less the first's, over bands 1 to 3: above zero puts the first ahead. */
  judgeAdvantage: Interval;
  /** The first's fooled share less the second's, each strategy's pairs resampled alone. */
  partnerAdvantage: Interval;
  verdict: 'agree' | 'too close to call' | 'DISAGREE';
}

export interface Disagreement {
  /** The strategy the judge puts ahead. */
  ahead: string;
  behind: string;
  /** Ahead's advantage to the judge: positive. */
  judgeDifference: Interval;
  /** Ahead's fooled share less behind's: negative, the partner puts behind ahead. */
  partnerDifference: Interval;
}

const direction = (i: Interval): -1 | 0 | 1 => (i.low > 0 ? 1 : i.high < 0 ? -1 : 0);

/** Every pair of the strategies scored, in order, the judge's and the partner's difference. */
export function pairVerdicts(picks: PicksFile, scores: StrategyScore[]): PairVerdict[] {
  const verdicts: PairVerdict[] = [];
  for (const [at, first] of scores.entries())
    for (const second of scores.slice(at + 1)) {
      // `compare` is the first's telling apart less the second's: a lower score is better
      const judgeAdvantage = compare(second, first, LARGER_BANDS).difference;
      const a = fooledOf(picks, first.strategy);
      const b = fooledOf(picks, second.strategy);
      const partnerAdvantage = differenceInterval(pairRows(a), pairRows(b), meanOf(a), meanOf(b), {
        independent: true
      });
      const judge = direction(judgeAdvantage);
      const partner = direction(partnerAdvantage);
      verdicts.push({
        first: first.strategy,
        second: second.strategy,
        judgeAdvantage,
        partnerAdvantage,
        verdict:
          judge !== 0 && partner !== 0
            ? judge === partner
              ? 'agree'
              : 'DISAGREE'
            : 'too close to call'
      });
    }
  return verdicts;
}

/** The pairs of strategies whose differences both leave out zero, in opposite directions. */
export function disagreements(picks: PicksFile, scores: StrategyScore[]): Disagreement[] {
  return pairVerdicts(picks, scores)
    .filter((v) => v.verdict === 'DISAGREE')
    .map((v) => {
      const firstAhead = direction(v.judgeAdvantage) === 1;
      const flip = (i: Interval): Interval => ({
        ...i,
        estimate: -i.estimate,
        low: -i.high,
        high: -i.low
      });
      return {
        ahead: firstAhead ? v.first : v.second,
        behind: firstAhead ? v.second : v.first,
        judgeDifference: firstAhead ? v.judgeAdvantage : flip(v.judgeAdvantage),
        partnerDifference: firstAhead ? v.partnerAdvantage : flip(v.partnerAdvantage)
      };
    });
}

const two = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '–');
const range = (i: Interval): string => `${two(i.low)} to ${two(i.high)}`;
const given = (i: Interval): string => `${two(i.estimate)} (${range(i)})`;

/** The picks must come from the runs scored: same source, detail and population and run. */
function refuseOther(picks: PicksFile, scores: StrategyScore[]): void {
  for (const score of scores) {
    if (picks.source !== score.source)
      throw new CannotRun(
        `the picks were made on source ${picks.source}, the scores on ${score.source}`
      );
    if (picks.detail !== score.detail)
      throw new CannotRun(
        `the picks were made at detail ${picks.detail}, the scores at ${score.detail}`
      );
    if (!picks.run.startsWith(`${score.populationKey}-`))
      throw new CannotRun(
        `the picks were made on run ${picks.run}, not on population ${score.populationKey}`
      );
  }
}

/**
 * Check 4: the partner's picks against the judge. One line a strategy (fooled share, the judge's
 * telling apart over bands 1 to 3, both with intervals), one a pair of strategies (both
 * advantages and whether they agree). Passes when no pair of strategies is a disagreement.
 */
export function checkPartner(picks: PicksFile, scores: StrategyScore[]): CheckResult {
  refuseOther(picks, scores);
  const lines = scores.map((score) => {
    const fooled = fooledShare(picks, score.strategy);
    const judge = blockInterval(score.rows, meanOfBands(score.rows, score.scores, LARGER_BANDS));
    const pairs = fooledOf(picks, score.strategy).length;
    return (
      `${score.strategy} fooled ${given(fooled)} of ${pairs} pairs; ` +
      `judge ${given(judge)} over the three larger bands`
    );
  });
  const verdicts = pairVerdicts(picks, scores);
  for (const v of verdicts)
    lines.push(
      `${v.first} and ${v.second}: partner's difference ${given(v.partnerAdvantage)}, ` +
        `judge's ${given(v.judgeAdvantage)} (above 0 puts ${v.first} ahead): ${v.verdict}`
    );
  return { check: 4, passed: verdicts.every((v) => v.verdict !== 'DISAGREE'), lines };
}
