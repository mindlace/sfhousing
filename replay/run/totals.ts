/**
 * What was authorised and completed over the whole window, for the middle run and for the record.
 * It says nothing of skill: a run can have the right total with every year, size and place wrong.
 */

import { yearOf } from '../lib/days';
import type { CityState, Reading, ReplayedHistory } from '../lib/form';
import { stepItems } from '../measures/pace';
import { quantile } from '../score/crps';
import type { Runs } from '../score/score';

const WHATS = ['buildings', 'homes'] as const;
type Amount = Record<(typeof WHATS)[number], number>;

/** How a project stood on the start's day, and how its row is printed. */
const ORIGINS = [
  ['building', 'of projects with a building under way at the start'],
  ['case', 'of projects with only a Planning case at the start'],
  ['later', 'of projects begun later']
] as const;
export type ByOrigin = Record<(typeof ORIGINS)[number][0], Amount>;

export interface TotalRow {
  what: string;
  /** A part of the row above that is no part. */
  part: boolean;
  /** The middle run's; null when the engine does not say. */
  engine: number | null;
  record: number;
}

/**
 * The buildings with homes authorised in the years, by how their project stood at the start: a
 * project is one under way there when it holds a thing of that one.
 */
export function authorisedByOrigin(
  history: ReplayedHistory,
  start: Pick<CityState, 'underWay'>,
  years: number[]
): ByOrigin {
  const stood = new Map(
    start.underWay.flatMap(({ project, sizes }) =>
      project.things.map((t) => [t.id, sizes.length > 0 ? 'building' : 'case'] as const)
    )
  );
  const within = new Set(years);
  const sums: ByOrigin = {
    building: { buildings: 0, homes: 0 },
    case: { buildings: 0, homes: 0 },
    later: { buildings: 0, homes: 0 }
  };
  for (const { things } of history.projects) {
    const found = new Set(things.map((t) => stood.get(t.id)));
    const sum = sums[found.has('building') ? 'building' : found.has('case') ? 'case' : 'later'];
    for (const { event, amount } of stepItems(things, 'authorised').homes) {
      if (!within.has(yearOf(event.when))) continue;
      sum.buildings += 1;
      sum.homes += amount;
    }
  }
  return sums;
}

const middleOf = (values: number[]): number | null =>
  values.length > 0
    ? quantile(
        values.toSorted((a, b) => a - b),
        0.5
      )
    : null;

/** Each run's sum of the cells; none for a line on which some run lacks a cell. */
function sumsOf(readings: Reading[], { cells }: Runs): number[] {
  const byCell = readings.map((r) => cells.get(`${r.line}|${r.cell}`) ?? [null]);
  if (byCell.some((values) => values.includes(null))) return [];
  return byCell[0].map((_, run) => byCell.reduce((sum, values) => sum + values[run]!, 0));
}

/**
 * Each row takes its own middle run, so the parts need not add up. `engine`: what each run has by
 * origin; null for one that does not go on from the start's projects.
 */
export function windowTotals(o: {
  truth: Reading[];
  runs: Runs;
  record: ByOrigin;
  engine: ByOrigin[] | null;
}): TotalRow[] {
  const whole = (what: (typeof WHATS)[number], step: 'authorised' | 'completed'): TotalRow => {
    const readings = o.truth.filter((r) => r.line === `pace/${what}-${step}`);
    return {
      what: `${what} ${step}`,
      part: false,
      engine: middleOf(sumsOf(readings, o.runs)),
      record: readings.reduce((sum, r) => sum + r.value!, 0)
    };
  };
  const parts = (what: (typeof WHATS)[number]): TotalRow[] =>
    ORIGINS.map(([origin, said]) => ({
      what: said,
      part: true,
      engine: middleOf((o.engine ?? []).map((run) => run[origin][what])),
      record: o.record[origin][what]
    }));
  return [
    ...WHATS.flatMap((what) => [whole(what, 'authorised'), ...parts(what)]),
    ...WHATS.map((what) => whole(what, 'completed'))
  ];
}
