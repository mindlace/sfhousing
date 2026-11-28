import type { SourceDates } from '../../enrichment/funding-dates-schema';
import type { CalOutput } from './calibrate';

/**
 * F2: each source's arrival date and opening amount. A source with no entry arrives on the
 * dataset date's month and day and has no opening amount. This stub returns no entry.
 */
export function fundingDatesOf(_raw: unknown): Record<string, SourceDates> {
  return {};
}

export function fundingDatesReport(_out: CalOutput): string[] {
  return [];
}

export function fundingDatesProblems(_out: CalOutput): string[] {
  return [];
}
