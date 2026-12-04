/** A locked list's date (R1): the day DataSF says it last changed, else the day it was fetched. */
import type { Day } from '../../../src/lib/timelapse/types';
import { BuildError } from '../build-error';
import type { LockEntry } from '../lock';

const DAY_MS = 86_400_000;

/**
 * An HTTP date (as DataSF's X-SODA2-Truth-Last-Modified prints it), an ISO date, or an ISO time
 * with its zone: never a form Date.parse would read in local time.
 */
const DATE_FORMS = [
  /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/
];

function utcDay(s: string): Day | null {
  if (!DATE_FORMS.some((re) => re.test(s))) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) : null;
}

/** A locked list's date: the day its lock entry says it was last changed, else the day it was retrieved. */
export function listDay(entry: LockEntry): Day {
  const day = utcDay(entry.upstreamVersion.trim()) ?? utcDay(entry.retrievedAt.trim());
  if (day === null) {
    throw new BuildError(
      `lock entry ${entry.id}: neither upstreamVersion '${entry.upstreamVersion}' nor ` +
        `retrievedAt '${entry.retrievedAt}' reads as a date`
    );
  }
  return day;
}
