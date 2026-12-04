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
 * Ruling closing-16, on dataset 2026-12-04-fd00b53d: the share line above 12 stories takes the
 * reason and the standing conditions of the same bucket's mean line (closing-21), and stays only
 * while `height ÷ limit above 12, records within their limit: share ≥ 0.9` does not miss short.
 */
const closing16 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-11-30',
  ids: ['closing-21', 'closing-16'],
  dataset: '2026-12-04-fd00b53d',
  reason: `${BEYOND}; ${NO_ROOM}`
});

/**
 * Ruling closing-27, on dataset 2026-12-04-fd00b53d: `homes per project ≤ 12 stories` rests on two
 * parts. The market rows' 62.5 comes from the building choice, which is older than the
 * funding-rounds package; the City's sites are too few and smaller in the band because of the even
 * site draw. Standing conditions as the height lines' (closing-21): stays only while no bonus start
 * stands above its envelope's stories.
 */
const closing27 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-12-04',
  ids: ['closing-27'],
  dataset: '2026-12-04-fd00b53d',
  reason:
    "The market rows' 62.5 comes from the building choice, which is older than this package; " +
    "the City's sites are too few and smaller in the band because of the even site draw"
});

/**
 * Ruling closing-28, on dataset 2026-12-04-fd00b53d: affordable buildings take their height by the
 * dataset's affordable rule, a land-value draw, not by most homes (rows 518 and 576 stand at 5 of 7
 * stories). Standing conditions of the ≤ 6 median entry (closing-21): stays only while, on lots open
 * to the bonus, the bucket's share over the limit passes or is a report line and no bonus start
 * stands above its envelope's stories.
 */
const closing28 = (check: string): AcceptedMiss => ({
  check,
  ruling: '2026-12-04',
  ids: ['closing-28'],
  dataset: '2026-12-04-fd00b53d',
  reason:
    "Affordable buildings take their height by the dataset's affordable rule, a land-value draw, " +
    'not by most homes; rows 518 and 576 stand at 5 of 7 stories'
});

export const ACCEPTED_MISSES: readonly AcceptedMiss[] = [
  closing21('height ÷ limit ≤ 4: mean', `${BEYOND}; ${MARKET}`),
  closing21('height ÷ limit ≤ 4: share ≥ 0.9', MARKET),
  closing24('height ÷ limit ≤ 6: mean'),
  closing24('height ÷ limit ≤ 6: share ≥ 0.9'),
  closing21('height ÷ limit ≤ 8: mean', BEYOND),
  closing21('height ÷ limit above 12: mean', `${BEYOND}; ${NO_ROOM}`),
  closing16('height ÷ limit above 12: share ≥ 0.9'),
  closing28('over limit ≤ 4: median stories ÷ limit'),
  closing21('over limit ≤ 6: median stories ÷ limit', BEYOND),
  closing27('homes per project ≤ 12 stories'),
  closing29('Type I share 8 to 12 stories', 'Type III at 8 stories')
];
