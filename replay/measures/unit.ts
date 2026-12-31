import type { Line } from '../lib/form';

/** A line as the measures make it, with what its figures are in. */
export interface MeasuredLine extends Line {
  /** Left out: a count, a share or a ratio. */
  unit?: 'square feet';
}
