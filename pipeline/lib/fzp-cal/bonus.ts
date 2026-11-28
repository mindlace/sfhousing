import type { BonusModel } from '../../../src/lib/sim/choice/types';
import type { CalInput, CalOutput } from './calibrate';
import type { ChoiceRecord } from './choice-fit';
import type { CalProfile } from './types';

/** B1: the density bonus. Absent means no start uses a bonus. This stub reads nothing. */
export function fitBonus(
  _raw: unknown,
  _input: CalInput,
  _cal: CalProfile,
  _records: readonly ChoiceRecord[]
): BonusModel | undefined {
  return undefined;
}

export function bonusReport(_out: CalOutput): string[] {
  return [];
}

export function bonusProblems(_out: CalOutput): string[] {
  return [];
}
