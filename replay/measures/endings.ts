import { firstDayOf, isWholeDay, lastDayOf, shiftYears, yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  finishedOf,
  hasHomes,
  type CannotSay,
  type EventName,
  type FamilyModule,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { firstOutcome } from './incidence';
import { claimedEnd, claimedStart, ranged, reading, watchedUntil, type Claim } from './ranges';
import type { Whose } from './time';

const STARTS: { id: string; event: EventName; says: string; needs: CannotSay[] }[] = [
  {
    id: 'filed',
    event: 'permit-filed',
    says: 'filed for a permit',
    needs: ['event:permit-filed']
  },
  { id: 'authorised', event: 'authorised', says: 'authorised', needs: [] }
];
const HOWS = [
  { id: 'finished', says: 'finished' },
  { id: 'ended', says: 'ended' },
  { id: 'open', says: 'still open' }
] as const;
type How = (typeof HOWS)[number]['id'];

/** The first year of each group of start years, and the years one holds. */
const GROUPS = [2005, 2010, 2015, 2020];
const GROUP_YEARS = 5;
const HORIZONS = [1, 2, 5, 10];

const groupName = (first: number): string => `${first} to ${first + GROUP_YEARS - 1}`;

/** Where a building stood so many years after its start, by the claim read. */
function standing(
  thing: Thing,
  start: EventName,
  watched: string,
  claim: Claim
): { group: number; after: (How | null)[] } | null {
  const from = eventOf(thing, start);
  if (!from || !isWholeDay(from.when)) return null;
  const group = GROUPS.findIndex((first) => {
    const year = yearOf(from.when);
    return year >= first && year < first + GROUP_YEARS;
  });
  if (group < 0) return null;

  const finished = finishedOf(thing);
  const ended = endingOf(thing);
  const own = firstOutcome(finished?.when ?? null, ended?.when ?? null);
  if (own && lastDayOf(own.when) < from.when) return null;

  const began = claimedStart(from, claim);
  const outcome = firstOutcome(
    finished && claimedEnd(finished, claim),
    ended && claimedEnd(ended, claim)
  );
  const after = HORIZONS.map((years): How | null => {
    const horizon = shiftYears(began, years);
    if (horizon > watched) return null;
    if (!outcome || firstDayOf(outcome.when) > horizon) return 'open';
    if (lastDayOf(outcome.when) > horizon || outcome.how === 'unknown') return null;
    return outcome.how === 'reached' ? 'finished' : 'ended';
  });
  return { group, after };
}

function readStart(
  whose: Whose,
  history: ReplayedHistory,
  start: (typeof STARTS)[number],
  claim: Claim
) {
  const counts = GROUPS.map(() => HORIZONS.map(() => ({ finished: 0, ended: 0, open: 0 })));
  for (const project of history.projects)
    for (const thing of project.things) {
      if (thing.kind !== 'building' || !whose.counts(thing)) continue;
      const stood = standing(thing, start.event, watchedUntil(thing, history), claim);
      stood?.after.forEach((how, i) => {
        if (how) counts[stood.group][i][how] += 1;
      });
    }
  return HOWS.flatMap(({ id }) =>
    GROUPS.flatMap((first, g) =>
      HORIZONS.map((years, h) => {
        const cell = counts[g][h];
        const n = cell.finished + cell.ended + cell.open;
        return reading(
          `${whose.prefix}${start.id}-${id}`,
          `${groupName(first)} after ${years}`,
          n > 0 ? cell[id] / n : null,
          n
        );
      })
    )
  );
}

/** What became of these buildings, 1 to 10 years after their start. */
export function endingsFamily(whose: Whose): FamilyModule {
  return {
    lines: STARTS.flatMap((start) =>
      HOWS.map(({ id, says }) => ({
        id: `${whose.prefix}${start.id}-${id}`,
        family: whose.family,
        title: `Share of ${whose.of} ${start.says} that were ${says}, by years since`,
        yearly: false,
        manyRecords: true,
        needs: [...whose.needs, ...start.needs, 'building-lives']
      }))
    ),
    read(history) {
      return STARTS.flatMap((start) => {
        const read = (claim: Claim) => readStart(whose, history, start, claim);
        return ranged(read('recorded'), [read('longest'), read('shortest')]);
      });
    }
  };
}

/** What became of buildings with homes, 1 to 10 years after their start. */
export const endings: FamilyModule = endingsFamily({
  prefix: 'endings/',
  family: 'endings',
  of: 'buildings',
  counts: hasHomes,
  needs: []
});
