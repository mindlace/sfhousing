// The density bonus in a start's choice (B2): the envelope a bonus gives a lot and whether a start
// takes it. The bodies belong to the bonus unit; until then nothing calls them and they throw.
import type { OptionTable } from '../../data/option-table';
import type { PrototypeId } from '../finance/prototypes';
import type { BonusCohort, BonusModel, PriceStep } from './types';

/** The options a bonus opens on a lot: up to its physical stories, homes capped at `cap`. */
export interface BonusEnvelope {
  /** The lot's physical maximum stories. */
  stories: number;
  /** `round(base × (1 + room))`, with the room of the prototype the base's option prices as. */
  cap: number;
  /** The most homes an in-limit option holds after the cap. */
  base: number;
}

/**
 * The bonus envelope of `lot` under story limit `limitStories` and cap `cap` against `existing`
 * homes. Null when no in-limit option gains a home over the existing ones, and when no option
 * above the limit holds more homes than the existing ones.
 */
export function bonusEnvelope(
  _t: OptionTable,
  _lot: number,
  _limitStories: number,
  _cap: number | null,
  _existing: number,
  _room: Record<PrototypeId, number>,
  _prices: PriceStep
): BonusEnvelope | null {
  throw new Error('not implemented: bonusEnvelope');
}

/** Whether a start of `cohort` whose in-limit base is `base` homes takes the bonus on draw `u`. */
export function takesBonus(
  _m: BonusModel,
  _cohort: BonusCohort,
  _base: number,
  _u: number
): boolean {
  throw new Error('not implemented: takesBonus');
}
