// How good the guesses are, by hiding what was read, and the two bars they are held to
// (FRONTS.bars); and the report of the `fronts` command.
import { FRONTS, FRONT_TYPES } from '../../fronts-config.js';
import { trainingType, type House } from './houses.js';
import type { FrontRecord, FrontType } from './record.js';
import { drawTypes } from './rules.js';

/** What a fit of the guess model is held to. They stay with the model (`guess-model.ts`). */
export interface GuessNumbers {
  /** The share of read houses whose likeliest type, with their block hidden, is the one read. */
  heldOutTypePct: number;
  /**
   * Of the read houses, those read as OT left out: each type's share as read, and as the rules draw
   * them with their blocks hidden.
   */
  mix: Record<FrontType, { readPct: number; guessedPct: number }>;
  /** The most a type's two shares differ, in percentage points. */
  worstMixPoints: number;
}

export interface FrontsReport extends GuessNumbers {
  /** Buildings with a record: those read and those guessed. */
  houses: number;
  read: number;
  guessed: number;
  /** Of the houses, those whose street the second try found (`citySides`). */
  secondTry: number;
  /** The day the guess model was fitted; none for one fitted in the run itself. */
  fittedOn?: string;
  /** Buildings with no record, by why. */
  none: Record<'no_side' | 'not_residential' | 'tower', number>;
}

const percent = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.round((10_000 * part) / whole) / 100;

/**
 * @param i.runs every house, in the runs of `runsOf`
 * @param i.heldOut the likelihoods of each read house from a model that saw nothing of its block
 *   (`fitTypes`). A run is drawn for its read houses only: the model of an unread
 *   one has seen its neighbours.
 */
export function guessNumbers(i: {
  runs: House[][];
  heldOut: ReadonlyMap<string, Float64Array>;
}): GuessNumbers {
  const read = i.runs.flat().filter((h) => h.reading);
  const right = read.filter((h) => {
    const p = i.heldOut.get(h.bid)!;
    return ([...FRONT_TYPES, 'OT'] as const)[p.indexOf(Math.max(...p))] === trainingType(h);
  });

  const hidden = i.runs
    .map((run) => run.filter((h) => h.reading).map((h) => ({ ...h, reading: null })))
    .filter((run) => run.length > 0);
  const drawn = drawTypes(hidden, i.heldOut);
  const typed = read.filter((h) => trainingType(h) !== 'OT');
  const shareOf = (type: FrontType, typeOf: (h: House) => string | undefined): number =>
    percent(typed.filter((h) => typeOf(h) === type).length, typed.length);
  const mix = Object.fromEntries(
    FRONT_TYPES.map((type) => [
      type,
      {
        readPct: shareOf(type, trainingType),
        guessedPct: shareOf(type, (h) => drawn.get(h.bid))
      }
    ])
  ) as GuessNumbers['mix'];
  const apart = Object.values(mix).map((m) => Math.abs(m.readPct - m.guessedPct));
  return {
    heldOutTypePct: percent(right.length, read.length),
    mix,
    worstMixPoints: Math.round(100 * Math.max(...apart)) / 100
  };
}

/** @param i.second the buildings the second try gave a side, houses or not */
export function reportOf(i: {
  houses: House[];
  numbers: GuessNumbers;
  fittedOn?: string;
  second: ReadonlySet<string>;
  none: FrontsReport['none'];
}): FrontsReport {
  const read = i.houses.filter((h) => h.reading).length;
  return {
    houses: i.houses.length,
    read,
    guessed: i.houses.length - read,
    secondTry: i.houses.filter((h) => i.second.has(h.bid)).length,
    ...i.numbers,
    ...(i.fittedOn !== undefined && { fittedOn: i.fittedOn }),
    none: i.none
  };
}

/** Which bars the guesses miss, a line each; none when the records can be locked. */
export function barsMissed(r: Pick<GuessNumbers, 'heldOutTypePct' | 'worstMixPoints'>): string[] {
  const { heldOutTypePct, mixPoints } = FRONTS.bars;
  const missed: string[] = [];
  if (r.heldOutTypePct < heldOutTypePct)
    missed.push(
      `${r.heldOutTypePct}% of types guessed right with their block hidden, ` +
        `the bar is ${heldOutTypePct}%`
    );
  if (r.worstMixPoints > mixPoints)
    missed.push(
      `a type's share is ${r.worstMixPoints} points from the readings', the bar is ${mixPoints}`
    );
  return missed;
}

/** The report as text, one line a count, with the records' types by source. */
export function reportLines(r: FrontsReport, records: Iterable<FrontRecord>): string[] {
  const drawn = { read: new Map<FrontType, number>(), guessed: new Map<FrontType, number>() };
  for (const { source, type } of records)
    drawn[source].set(type, (drawn[source].get(type) ?? 0) + 1);
  return [
    `fronts.houses ${r.houses}`,
    `fronts.read ${r.read}`,
    `fronts.guessed ${r.guessed}`,
    `fronts.second_try ${r.secondTry}`,
    ...Object.entries(r.none).map(([why, n]) => `fronts.none.${why} ${n}`),
    ...FRONT_TYPES.map(
      (t) => `fronts.type.${t} read ${drawn.read.get(t) ?? 0}, guessed ${drawn.guessed.get(t) ?? 0}`
    ),
    ...(r.fittedOn === undefined ? [] : [`fronts.model_fitted ${r.fittedOn}`]),
    `fronts.held_out_type_pct ${r.heldOutTypePct}`,
    ...FRONT_TYPES.map(
      (t) => `fronts.mix_pct.${t} read ${r.mix[t].readPct}, guessed ${r.mix[t].guessedPct}`
    ),
    `fronts.worst_mix_points ${r.worstMixPoints}`
  ];
}
