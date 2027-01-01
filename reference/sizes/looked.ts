/**
 * What each source gave of one size, and why it gave the size or did not: told by the code that
 * makes the sizes, as it makes them. `sizes show` prints it and works none of it out.
 */
import type { RollRun, SizeSource } from './form';
import type { Said, Told } from './job-work';

export type LookedAt =
  | 'planning'
  | 'words'
  | 'roll'
  | 'shape'
  | 'footprint'
  | 'cleared-lots'
  | 'stories'
  | 'roll-change'
  | 'whole-building';

export type Why =
  | 'used'
  /** It gives a size, and another source goes before it. */
  | 'after'
  // Planning, and words
  | 'no-case'
  | 'no-floor-before'
  | 'no-floor-after'
  | 'no-floor-of-it'
  | 'buildings-missing'
  | 'not-shared'
  | 'far-from-standing'
  | 'no-homes-column'
  | 'no-hotel-column'
  | 'several-works'
  | 'floor-stays'
  | 'over-its-lots'
  | 'columns-set-aside'
  | 'no-change-told'
  | 'none-stated'
  | 'uses-alone'
  | 'leaves-use-out'
  // what is read off the lots
  | 'outside-band'
  | 'cost-far'
  | 'not-its-own'
  | 'no-roll'
  | 'no-roll-before'
  | 'newer-on-roll'
  | 'not-finished'
  | 'no-shape'
  | 'shape-instead'
  | 'no-footprint-stories'
  | 'volume-too-low'
  | 'lot-shared'
  | 'part-of-cleared'
  // a job
  | 'counted-with-building'
  | 'adds-no-floor'
  | 'may-add-floor'
  | 'no-stories'
  | 'newer-building'
  | 'no-footprint'
  | 'job-not-finished'
  | 'no-growth'
  | 'cost-too-low'
  | 'told-as-moved'
  | 'told-as-added'
  | 'same-rooms'
  | 'keeps-use'
  | 'changes-no-use'
  | 'figure-gives-it'
  | 'part-alone'
  | 'use-stays'
  | 'other-work-moves-it'
  | 'other-use-there'
  | 'same-change-twice'
  | 'no-building-size';

export interface Looked {
  source: LookedAt;
  /** What it gives; null for nothing. */
  gives:
    | { squareFeet: number }
    | { byUse: Partial<Record<string, number>> }
    | { runs: RollRun[] }
    | { told: Told }
    | { said: Said }
    | null;
  why: Why;
  /** With `after`: the source that goes before it. */
  after?: SizeSource;
}
