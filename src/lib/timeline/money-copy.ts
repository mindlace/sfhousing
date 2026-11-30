// The public-money sentences of the timeline page (rule 38). The `*4` sentences are the page's
// own: the Funding tab's coverage disclosure reads them.

import { formatPercent } from '$lib/scoreboard/format';
import type { CoverageStep } from '$lib/sim-page/funding-view';

/** The short coverage figure; its rest is `COVERAGE_CHANCE_NOTE`, behind it. */
export const coverageShortLine = (step: CoverageStep): string =>
  step.certain
    ? 'Affordable homes: fully funded'
    : `Affordable homes: ${formatPercent(step.coverage)} covered`;
/** Behind the short coverage figure when the cost is not fully covered. */
export const COVERAGE_CHANCE_NOTE = 'They start only by chance.';

/** In the coverage disclosure: what the forecast shows that the coverage line cannot. */
export const COVERAGE_RUN_SENTENCE4 =
  'Whether the money lasts, and how many homes it pays for, is what the forecast shows.';
/** In the coverage disclosure: a source switched off, one that runs short, and one that closes. */
export const COVERAGE_OFF_SHORT_SENTENCE4 =
  'Switching a source off takes it out of every offer, so projects go ahead on the rest, at ' +
  'lower odds. A source that runs short makes projects wait for its next money; once it has ' +
  'had its last money, it closes, as if switched off.';

/** Behind a tap in a fund's read-only terms. */
export const TERMS_HINT = 'End this and add a new one to change terms.';
