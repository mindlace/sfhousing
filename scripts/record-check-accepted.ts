// The record-check lines accepted as known misses (building-choice spec, Acceptance;
// docs/dev/building-choice.md, "Known misses"; closing spec, the record check).
// `scripts/record-check.ts` prints a listed line that misses as `accepted` and exits 0 when no
// other line misses; a miss not listed here still exits 1. Each entry is a check's line key,
// exactly as the check prints it, with the ruling's date, its ids where it has them, the dataset it
// was ruled on and the reasons it rests on. Remove an entry once the line passes again. The height
// lines rest on ruling closing-21 and stay only while, on the built dataset, the bucket's share
// over the limit (on lots open to the bonus) passes or is a report line and no bonus start stands
// above its envelope's stories.

export interface AcceptedMiss {
  /** The check's line key (`CheckLine.check`). */
  check: string;
  /** The ruling, ISO day. */
  ruling: string;
  /** The rulings' ids, when they have them. */
  ids?: readonly string[];
  /** The dataset version the ruling was made on. */
  dataset: string;
  /** The reasons the miss rests on, as the rulings name them. */
  reason: string;
}

const BEYOND = 'Beyond the bonus envelope';
const NO_ROOM = 'No room above the limit';
const MARKET = "Today's market";

/** Ruling closing-21, on the preview of dataset 2026-11-28-d7046b5c. */
const closing21 = (check: string, reason: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-28',
  ids: ['closing-21'],
  dataset: '2026-11-28-d7046b5c',
  reason
});

/**
 * Ruling closing-24, on dataset 2026-11-28-3b10f0c5: the ≤ 6 height lines rest on both reasons,
 * the within-limit line missing short there too.
 */
const closing24 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-28',
  ids: ['closing-21', 'closing-24'],
  dataset: '2026-11-28-3b10f0c5',
  reason: `${BEYOND}; ${MARKET}`
});

/**
 * Ruling closing-16, added on dataset 2026-11-28-8c36a64c and confirmed by closing-29: stays while
 * the line misses at the starts' first sizes with no bonus start below the line's median.
 */
const closing16 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-28',
  ids: ['closing-16'],
  dataset: '2026-11-28-8c36a64c',
  reason: MARKET
});

/**
 * Ruling closing-29, on dataset 2026-11-28-8c36a64c: stays only while every non-Type-I start at 8
 * to 12 stories is a Type III start at exactly 8 stories (prototype B is a modified Type III).
 */
const closing29 = (check: string, reason: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-28',
  ids: ['closing-29'],
  dataset: '2026-11-28-8c36a64c',
  reason
});

/**
 * Rulings closing-29 and conductor-11, on dataset 2026-11-28-8c36a64c: a homes-per-project line
 * stays accepted on today's market only while the within-limit line misses short, the line passes
 * with the bucket's within-limit starts at the records' within-limit median and every other start
 * as simulated, the share-over-limit and envelope conditions hold, and the line still misses with
 * the funded starts restored. Room used is a report, not a condition.
 */
const conductor11 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-28',
  ids: ['closing-29', 'conductor-11'],
  dataset: '2026-11-28-8c36a64c',
  reason: MARKET
});

export const ACCEPTED_MISSES: readonly AcceptedMiss[] = [
  closing21('height ÷ limit ≤ 4: mean', `${BEYOND}; ${MARKET}`),
  closing21('height ÷ limit ≤ 4: share ≥ 0.9', MARKET),
  closing24('height ÷ limit ≤ 6: mean'),
  closing24('height ÷ limit ≤ 6: share ≥ 0.9'),
  closing21('height ÷ limit ≤ 8: mean', BEYOND),
  closing21('height ÷ limit above 12: mean', `${BEYOND}; ${NO_ROOM}`),
  closing21('over limit ≤ 4: median stories ÷ limit', BEYOND),
  closing21('over limit ≤ 6: median stories ÷ limit', BEYOND),
  closing29('Type I share 8 to 12 stories', 'Type III at 8 stories'),
  closing16('homes per project ≤ 4 stories'),
  {
    check: 'homes per project ≤ 7 stories',
    ruling: '2026-11-27',
    dataset: '2026-11-27-247eaa0b',
    reason: MARKET
  },
  conductor11('homes per project ≤ 12 stories')
];
