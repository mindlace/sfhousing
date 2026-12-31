/** The days of a thing of the history, as the questions of the sizes pair things by them. */
import { yearOf } from '../lib/store';
import type { HistoryEvent } from '../history/kinds';
import type { ThingSummary } from '../history/summary';

/** Its first day, of one event or of any; a year where no day is given. */
export function dayOf({ events }: ThingSummary, event?: HistoryEvent): string | null {
  const days = events.flatMap(({ values, when }) =>
    when && (event === undefined || values.event === event)
      ? ['day' in when ? when.day : String(when.year)]
      : []
  );
  return days.sort()[0] ?? null;
}

/** When it was filed; else its first day, else the year its number begins with. */
export function filedOn(s: ThingSummary, event: HistoryEvent): string | null {
  const year = yearOf(s.thing.about.id);
  return dayOf(s, event) ?? dayOf(s) ?? (year === 'other' ? null : year);
}
