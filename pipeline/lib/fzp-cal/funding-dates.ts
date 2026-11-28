import { parseFundingDatesFile, type SourceDates } from '../../enrichment/funding-dates-schema';
import type { CalOutput } from './calibrate';

export const FUNDING_DATES_PATH = 'pipeline/enrichment/funding-dates.json';

/**
 * F2: each source's arrival date and opening amount. A source with no entry arrives on the
 * dataset date's month and day and has no opening amount. `undefined` gives no entry; anything
 * else is validated.
 */
export function fundingDatesOf(raw: unknown): Record<string, SourceDates> {
  if (raw === undefined) return {};
  return parseFundingDatesFile(raw, FUNDING_DATES_PATH).sources;
}

export function fundingDatesReport(_out: CalOutput): string[] {
  return [];
}

export function fundingDatesProblems(_out: CalOutput): string[] {
  return [];
}
