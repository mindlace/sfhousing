import type { IsoDay, Month, When } from './form';

/** The years replayed. */
export const WINDOW: { from: IsoDay; until: IsoDay } = { from: '2005-01-01', until: '2025-12-31' };

const DAY_MS = 86_400_000;

export function yearOf(when: When): number {
  return Number(when.slice(0, 4));
}

export function isWholeDay(when: When): boolean {
  return when.length === 10;
}

/** The first and last day a `When` may be: the day itself, or the ends of its year. */
export function firstDayOf(when: When): IsoDay {
  return isWholeDay(when) ? when : `${when}-01-01`;
}

export function lastDayOf(when: When): IsoDay {
  return isWholeDay(when) ? when : `${when}-12-31`;
}

/** Whether `a` is the earlier. In one year a whole day beats the bare year, which is no day of it. */
export function isEarlier(a: When, b: When): boolean {
  if (yearOf(a) === yearOf(b) && isWholeDay(a) !== isWholeDay(b)) return isWholeDay(a);
  return a < b;
}

/** Days from `a` to `b`, negative when `b` is the earlier. */
export function daysBetween(a: IsoDay, b: IsoDay): number {
  return (Date.parse(b) - Date.parse(a)) / DAY_MS;
}

/** The same day `months` later, or that month's last day when it is shorter. */
function addMonths(day: IsoDay, months: number): IsoDay {
  const month = monthAt(day.slice(0, 7), months);
  const length = new Date(Date.UTC(yearOf(month), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(Math.min(Number(day.slice(8)), length)).padStart(2, '0')}`;
}

/**
 * Calendar months from `a` to `b`: the whole monthly steps from `a` that do not pass `b`, and the
 * rest as a share of the next step. Negative when `b` is the earlier.
 */
export function monthsBetween(a: IsoDay, b: IsoDay): number {
  if (b < a) return -monthsBetween(b, a);
  let whole = (yearOf(b) - yearOf(a)) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
  if (addMonths(a, whole) > b) whole -= 1;
  const reached = addMonths(a, whole);
  return whole + daysBetween(reached, b) / daysBetween(reached, addMonths(a, whole + 1));
}

const isLeap = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

/** The same day `years` later; 29 February becomes 28 February in a year without it. */
export function shiftYears(when: When, years: number): When {
  const year = yearOf(when) + years;
  const rest = when.slice(4);
  return `${year}${rest === '-02-29' && !isLeap(year) ? '-02-28' : rest}`;
}

/** The month `index` months after `first`. */
export function monthAt(first: Month, index: number): Month {
  const months = yearOf(first) * 12 + Number(first.slice(5, 7)) - 1 + index;
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}`;
}
