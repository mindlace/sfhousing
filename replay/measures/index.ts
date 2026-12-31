import {
  cut,
  type Family,
  type FamilyModule,
  type MeasureContext,
  type Reading,
  type ReplayedHistory
} from '../lib/form';
import { affordable } from './affordable';
import { endings } from './endings';
import { irregularity } from './irregularity';
import { kinds } from './kinds';
import { pace } from './pace';
import { sites } from './sites';
import { size } from './size';
import { time } from './time';
import type { MeasuredLine } from './unit';
import { work } from './work';

export const FAMILIES: Record<Family, FamilyModule> = {
  pace,
  irregularity,
  kinds,
  size,
  time,
  endings,
  sites,
  affordable,
  work
};

const NAMES = Object.keys(FAMILIES) as Family[];

export function allLines(): MeasuredLine[] {
  return NAMES.flatMap((name) => FAMILIES[name].lines);
}

/**
 * Cuts at `context.until`, then reads every family, or those named. A line the history cannot say
 * is left out. The history must cover the context's window: a year it does not cover reads as 0.
 */
export function measure(
  history: ReplayedHistory,
  context: MeasureContext,
  families: readonly Family[] = NAMES
): Reading[] {
  const held = cut(history, context.until);
  const unsaid = new Set(
    allLines()
      .filter((line) => line.needs.some((need) => history.cannotSay.includes(need)))
      .map((line) => line.id)
  );
  return families
    .flatMap((name) => FAMILIES[name].read(held, context))
    .filter((r) => !unsaid.has(r.line));
}
