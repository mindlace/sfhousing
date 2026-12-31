/** The office space the City approved a year, and what became of it 5 and 10 years later. */

import { firstDayOf, lastDayOf, shiftYears, WINDOW, yearOf } from '../../lib/days';
import type {
  CannotSay,
  DatedEvent,
  FamilyModule,
  IsoDay,
  OfficeApproval,
  Reading,
  ReplayedHistory,
  When
} from '../../lib/form';
import { firstOutcome } from '../incidence';
import { ranged, reading, watchedUntil, yearlyFlow, yearsOf, type Claim } from '../ranges';
import type { MeasuredLine } from '../unit';
import { YEAR_GROUPS } from './counted';

const APPROVED = 'work/office-approved';
const NEEDS: CannotSay[] = ['floor-area', 'office-approvals'];

type Outcome = 'built' | 'given-back' | 'neither';

const SHARES: {
  id: string;
  says: string;
  counts: (outcome: Outcome, approval: OfficeApproval) => boolean;
}[] = [
  { id: 'built', says: 'built', counts: (outcome) => outcome === 'built' },
  { id: 'given-back', says: 'given back', counts: (outcome) => outcome === 'given-back' },
  {
    id: 'became-homes',
    says: 'given back for homes',
    counts: (outcome, { becameHomes }) => outcome === 'given-back' && becameHomes
  }
];

/** Each group of years after so long, where that is up for all of it in the years replayed. */
const CELLS = YEAR_GROUPS.flatMap(({ cell, from, to }) =>
  [5, 10]
    .filter((years) => lastDayOf(String(to + years)) <= WINDOW.until)
    .map((years) => ({ cell: `${cell} after ${years}`, from, to, years }))
);

/**
 * Which days an approval is read with: a claim, or 'late-in-first-year', the shortest wait with an
 * approval known by its period given in the earlier of its two years, whose group may be another.
 */
type Days = Claim | 'late-in-first-year';

/**
 * The day an approval's time starts. One known only to its year, or by its period, starts on the
 * first day of it; the longest and shortest waits take the first and last day it may be.
 */
function startOf({ when, also }: DatedEvent, days: Days): IsoDay {
  if (days === 'recorded') return firstDayOf(when);
  const claimed = [when, ...also];
  if (days === 'longest') return claimed.map(firstDayOf).sort()[0];
  const last = claimed.map(lastDayOf).sort();
  return days === 'shortest' ? last[last.length - 1] : last[0];
}

/** The day something came of it: of a year alone the last, and the first for the shortest waits. */
function endOf(when: When | null, days: Days): IsoDay | null {
  if (when === null) return null;
  return days === 'recorded' || days === 'longest' ? lastDayOf(when) : firstDayOf(when);
}

/**
 * What had come of an approval by a day. One of several buildings is built when the first is, and
 * for the longest waits only when the last is: an approval has no size for each building.
 */
function outcomeBy(day: IsoDay, approval: OfficeApproval, days: Days): Outcome {
  const { built, builtLast = built, givenBack } = approval;
  const finished = days === 'longest' ? builtLast : built;
  const first = firstOutcome(endOf(finished, days), endOf(givenBack, days));
  if (!first || first.when > day) return 'neither';
  return first.how === 'reached' ? 'built' : 'given-back';
}

/** The shares of the square feet approved, among the approvals watched until their time was up. */
function readShares({ officeApprovals = [], until }: ReplayedHistory, days: Days): Reading[] {
  const cells = CELLS.map(({ cell, from, to, years }) => {
    const settled = officeApprovals.flatMap((approval) => {
      const start = startOf(approval.when, days);
      const day = shiftYears(start, years);
      if (yearOf(start) < from || yearOf(start) > to) return [];
      if (day > watchedUntil(approval, { until })) return [];
      return [{ approval, outcome: outcomeBy(day, approval, days) }];
    });
    return { cell, settled };
  });
  const squareFeet = (settled: { approval: OfficeApproval }[]): number =>
    settled.reduce((sum, { approval }) => sum + approval.netSqft, 0);
  return SHARES.flatMap(({ id, counts }) =>
    cells.map(({ cell, settled }) => {
      const all = squareFeet(settled);
      const own = squareFeet(settled.filter((s) => counts(s.outcome, s.approval)));
      return reading(`work/office-${id}`, cell, all > 0 ? own / all : null, settled.length);
    })
  );
}

const line = (id: string, title: string, yearly: boolean): MeasuredLine => ({
  id,
  family: 'work',
  title,
  yearly,
  manyRecords: !yearly,
  needs: NEEDS
});

const SQUARE_FEET_APPROVED: MeasuredLine = {
  ...line(APPROVED, 'Square feet of offices approved, by year', true),
  unit: 'square feet'
};

export const approvals: FamilyModule = {
  lines: [
    SQUARE_FEET_APPROVED,
    ...SHARES.map(({ id, says }) =>
      line(
        `work/office-${id}`,
        `Share of the square feet of offices approved that was ${says}, by years since`,
        false
      )
    )
  ],
  read(history, context) {
    // One taken back since was still approved in its year.
    const given = (history.officeApprovals ?? []).map((a) => ({
      event: a.when,
      amount: a.netSqft
    }));
    return [
      ...yearlyFlow(APPROVED, yearsOf(context), given),
      ...ranged(readShares(history, 'recorded'), [
        readShares(history, 'longest'),
        readShares(history, 'shortest'),
        readShares(history, 'late-in-first-year')
      ])
    ];
  }
};
