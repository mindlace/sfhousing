/**
 * Days in the history page's file. A day is the map's integer day (`Day`, days since 1970-01-01
 * UTC); the file writes days as text, and a time the record gives only to the month or the year
 * keeps that form, so the panel can show it as written.
 */
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import type { Day } from '$lib/timelapse/time';

export type { Day } from '$lib/timelapse/time';

/** 'YYYY-MM-DD', a day on the calendar. */
export type DayText = string;

/** A time as the record writes it: exactly one of a day, a month ('YYYY-MM') or a year. */
export interface Recorded {
  day?: DayText;
  month?: string;
  year?: number;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

/** True when `text` is 'YYYY-MM-DD' and that day is on the calendar (no 2019-02-30). */
export function isDayText(text: string): boolean {
  const m = DAY_RE.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const back = utcParts(dayFromUtc(y, mo, d));
  return back.y === y && back.m === mo && back.d === d;
}

/** True when `text` is 'YYYY-MM' with a month from 01 to 12. */
export function isMonthText(text: string): boolean {
  const m = MONTH_RE.exec(text);
  return m !== null && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

/** The map day of a day text; throws on a text that is not a calendar day. */
export function dayOfText(text: DayText): Day {
  if (!isDayText(text)) throw new Error(`not a calendar day: ${text}`);
  const [y, m, d] = text.split('-').map(Number);
  return dayFromUtc(y, m, d);
}

/**
 * The first day a recorded time is known true: a day is itself, a month its last day, a year its
 * 31 December. Throws unless exactly one of day, month and year is given.
 */
export function knownFrom(w: Recorded): Day {
  const given = [w.day, w.month, w.year].filter((v) => v !== undefined).length;
  if (given !== 1) throw new Error('a recorded time gives exactly one of day, month and year');
  if (w.day !== undefined) return dayOfText(w.day);
  if (w.month !== undefined) {
    if (!isMonthText(w.month)) throw new Error(`not a month: ${w.month}`);
    const [y, m] = w.month.split('-').map(Number);
    return dayFromUtc(y, m + 1, 1) - 1;
  }
  if (!Number.isInteger(w.year)) throw new Error(`not a year: ${w.year}`);
  return dayFromUtc(w.year as number, 12, 31);
}

/** The first day a recorded time may fall on: a day is itself, a month its 1st, a year 1 January. */
export function earliestDay(w: Recorded): Day {
  if (w.day !== undefined) return dayOfText(w.day);
  if (w.month !== undefined) return knownFrom(w) - utcParts(knownFrom(w)).d + 1;
  return dayFromUtc(w.year as number, 1, 1);
}
