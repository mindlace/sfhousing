import type { Measure, When } from '../lib/claim';

export const AGREE_DAYS = 31;
export type Support = 'conflicting' | 'corroborated' | 'single';
export interface Candidate {
  id: string;
  when: When;
  measure: Measure;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
export const yearOf = (when: When): number =>
  'year' in when ? when.year : Number(when.day.slice(0, 4));

function conflict(a: When, b: When): boolean {
  if ('day' in a && 'day' in b) return Math.abs(dayNumber(a.day) - dayNumber(b.day)) > AGREE_DAYS;
  return yearOf(a) !== yearOf(b);
}

/**
 * Identical (measure, when) count once. Conflicting: two days more than 31 days apart, a day and
 * a year of a different year, or two different years. Corroborated: no conflict and two or more
 * ways of measuring. Single: one way of measuring.
 */
export function supportOf(candidates: Candidate[]): Support {
  const seen = new Map<string, Candidate>();
  for (const c of candidates) {
    const key = `${c.measure}|${'day' in c.when ? c.when.day : c.when.year}`;
    if (!seen.has(key)) seen.set(key, c);
  }
  const distinct = [...seen.values()];
  for (let i = 0; i < distinct.length; i++)
    for (let j = i + 1; j < distinct.length; j++)
      if (conflict(distinct[i].when, distinct[j].when)) return 'conflicting';
  return new Set(distinct.map((c) => c.measure)).size >= 2 ? 'corroborated' : 'single';
}
