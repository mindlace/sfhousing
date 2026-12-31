/** The office space the City approved a year, and what became of it 5 and 10 years later. */

import { firstDayOf, lastDayOf, shiftYears, WINDOW, yearOf } from '../../lib/days';
import type {
  CannotSay,
  DatedEvent,
  FamilyModule,
  IsoDay,
  Line,
  OfficeApproval,
  Reading,
  ReplayedHistory,
  When
} from '../../lib/form';
import { firstOutcome } from '../incidence';
import { ranged, reading, yearlyFlow, yearsOf, type Claim } from '../ranges';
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
 * The day an approval's time starts. One known only to its year, or by its period, starts on the
 * first day of it; the longest and shortest waits take the first and last day it may be.
 */
function startOf({ when, also }: DatedEvent, claim: Claim): IsoDay {
  if (claim === 'recorded') return firstDayOf(when);
  const days = [when, ...also];
  return claim === 'longest'
    ? days.map(firstDayOf).sort()[0]
    : days.map(lastDayOf).sort()[days.length - 1];
}

/** The day something came of it: of a year alone the last, and the first for the shortest wait. */
function endOf(when: When | null, claim: Claim): IsoDay | null {
  if (when === null) return null;
  return claim === 'shortest' ? firstDayOf(when) : lastDayOf(when);
}

/** What had come of an approval by a day. */
function outcomeBy(day: IsoDay, { built, givenBack }: OfficeApproval, claim: Claim): Outcome {
  const first = firstOutcome(endOf(built, claim), endOf(givenBack, claim));
  if (!first || first.when > day) return 'neither';
  return first.how === 'reached' ? 'built' : 'given-back';
}

/** The shares of the square feet approved, among the approvals whose time is up. */
function readShares({ officeApprovals = [], until }: ReplayedHistory, claim: Claim): Reading[] {
  const cells = CELLS.map(({ cell, from, to, years }) => {
    const settled = officeApprovals.flatMap((approval) => {
      const start = startOf(approval.when, claim);
      const day = shiftYears(start, years);
      if (yearOf(start) < from || yearOf(start) > to || day > until) return [];
      return [{ approval, outcome: outcomeBy(day, approval, claim) }];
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

const line = (id: string, title: string, yearly: boolean): Line => ({
  id,
  family: 'work',
  title,
  yearly,
  manyRecords: !yearly,
  needs: NEEDS
});

export const approvals: FamilyModule = {
  lines: [
    line(APPROVED, 'Square feet of offices approved, by year', true),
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
        readShares(history, 'shortest')
      ])
    ];
  }
};
