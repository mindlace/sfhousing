import { isEarlier, isWholeDay, yearOf } from '../lib/days';
import { endingOf, finishedOf, type DatedEvent, type Thing, type When } from '../lib/form';

/** One thing's wait for an event: how long it was, and what closed it. */
export interface Spell {
  months: number;
  how: 'reached' | 'ended' | 'unfinished';
}

/**
 * What closed a wait first: the event waited for, or an ending. On one day the event counts. When
 * one is a bare year and the other a day in that year their order is not known: `how` is
 * 'unknown' and `when` the year.
 */
export function firstOutcome(
  reached: When | null,
  ended: When | null
): { when: When; how: 'reached' | 'ended' | 'unknown' } | null {
  if (reached !== null && ended !== null && yearOf(reached) === yearOf(ended)) {
    if (isWholeDay(reached) !== isWholeDay(ended))
      return { when: String(yearOf(reached)), how: 'unknown' };
  }
  if (ended !== null && (reached === null || isEarlier(ended, reached)))
    return { when: ended, how: 'ended' };
  return reached === null ? null : { when: reached, how: 'reached' };
}

/**
 * A building's ending when nothing finished it first: a permit ended after the building was up is
 * no failure. Null too where the order cannot be told.
 */
export function failureOf(thing: Thing): DatedEvent | null {
  const ended = endingOf(thing);
  if (!ended) return null;
  const outcome = firstOutcome(finishedOf(thing)?.when ?? null, ended.when);
  return outcome?.how === 'ended' ? ended : null;
}

/**
 * The share that reached the event by each month, where 'ended' never will and 'unfinished' leaves
 * the count. Null past the longest spell while some are still waiting: nothing was watched so far.
 */
export function shareReached(spells: Spell[], at: number[]): (number | null)[] {
  if (spells.length === 0) return at.map(() => null);
  const sorted = [...spells].sort((a, b) => a.months - b.months);
  const steps: { months: number; share: number }[] = [];
  let share = 0;
  let waiting = 1;
  for (let i = 0; i < sorted.length;) {
    const { months } = sorted[i];
    const watched = sorted.length - i;
    let reached = 0;
    let ended = 0;
    for (; i < sorted.length && sorted[i].months === months; i++) {
      if (sorted[i].how === 'reached') reached += 1;
      if (sorted[i].how === 'ended') ended += 1;
    }
    share += waiting * (reached / watched);
    waiting *= 1 - (reached + ended) / watched;
    steps.push({ months, share });
  }
  const longest = sorted[sorted.length - 1].months;
  return at.map((month) =>
    month > longest && waiting > 0 ? null : (steps.findLast((s) => s.months <= month)?.share ?? 0)
  );
}
