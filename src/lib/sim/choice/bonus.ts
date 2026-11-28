// The density bonus in a start's choice (B2): the envelope a bonus gives a lot, whether a start
// takes it, and the choice among the options above the story limit the bonus opens.
import type { OptionTable } from '../../data/option-table';
import type { PrototypeId } from '../finance/prototypes';
import {
  allowedCount,
  capHomes,
  pickOption,
  topHomes,
  type ChoiceCtx,
  type ChoiceRule
} from './choose';
import {
  BUILDING_TYPES,
  stepAt,
  type BonusCohort,
  type BonusModel,
  type Option,
  type PriceStep
} from './types';

/** The options a bonus opens on a lot: up to its bonus story limit, homes capped at `cap`. */
export interface BonusEnvelope {
  /**
   * The bonus story limit: `round(limitStories × (1 + storyRoom))`, with the story room of the
   * prototype the base's option prices as; with `addedStories`, the larger of that and
   * `limitStories + addedStories`. Never above the lot's physical maximum (its last option's
   * stories).
   */
  stories: number;
  /**
   * `round(base × (1 + room))`, with the room of the prototype the base's option prices as; with
   * `addedStories`, the larger of that and the most homes any option above the limit and at or
   * below the envelope's stories holds, so the near-transit rule never allows fewer homes than the
   * ordinary bonus.
   */
  cap: number;
  /** The most homes an in-limit option holds after the cap. */
  base: number;
}

/** Type V buildings under this many homes price as prototype E (pricing.ts's rule). */
const SMALL = 25;

/** E for Type V under 25 homes, A other Type V, B Type III, C Type I up to the C anchor's stories, D above. */
export function roomPrototype(
  o: Pick<Option, 'type' | 'stories' | 'homes'>,
  prices: PriceStep
): PrototypeId {
  if (o.type === 'V') return o.homes < SMALL ? 'E' : 'A';
  if (o.type === 'III') return 'B';
  return o.stories <= prices.anchors.C.stories ? 'C' : 'D';
}

/** The price step cost step `step` of `ctx` resolves: stepAt(ctx.m.prices, ctx.from[step]).value. */
export function priceStepOf(ctx: ChoiceCtx, step: number): PriceStep {
  return stepAt(ctx.m.prices, ctx.from[step]).value;
}

/**
 * The bonus envelope of `lot` under story limit `limitStories` and cap `cap` against `existing`
 * homes, its room and story room those of the prototype the base's option prices as.
 * `addedStories` is the near-transit rule's added stories for an affordable-cohort bonus on a lot
 * in the rule's set, else null: given it, the stories are the larger of the story room's and
 * `limitStories + addedStories`, and the cap is the larger of the ordinary one and the most homes
 * any option above the limit within those stories holds. Null when no in-limit option gains a
 * home over the existing ones, and when no option above the limit and at or below the envelope's
 * stories holds, after the envelope's cap, more homes than the existing ones.
 */
export function bonusEnvelope(
  t: OptionTable,
  lot: number,
  limitStories: number,
  cap: number | null,
  existing: number,
  room: Record<PrototypeId, number>,
  storyRoom: Record<PrototypeId, number>,
  prices: PriceStep,
  addedStories: number | null
): BonusEnvelope | null {
  const from = t.offset[lot];
  const end = t.offset[lot + 1];
  const allowed = allowedCount(t, lot, limitStories);
  const base = topHomes(t, lot, allowed, cap, existing);
  if (base <= existing) return null;
  let j = from;
  while (capHomes(t.homes[j], cap, existing) !== base) j++;
  const own: Pick<Option, 'type' | 'stories' | 'homes'> = {
    type: BUILDING_TYPES[t.type[j]],
    stories: t.stories[j],
    homes: t.homes[j]
  };
  const proto = roomPrototype(own, prices);
  const roomStories = Math.round(limitStories * (1 + storyRoom[proto]));
  const stories = Math.min(
    addedStories === null ? roomStories : Math.max(roomStories, limitStories + addedStories),
    t.stories[end - 1]
  );
  const upTo = from + allowedCount(t, lot, stories);
  let envelopeCap = Math.round(base * (1 + room[proto]));
  if (addedStories !== null) {
    for (let k = from + allowed; k < upTo; k++) envelopeCap = Math.max(envelopeCap, t.homes[k]);
  }
  let opens = false;
  for (let k = from + allowed; k < upTo; k++) {
    if (capHomes(t.homes[k], envelopeCap, existing) > existing) {
      opens = true;
      break;
    }
  }
  if (!opens) return null;
  return { stories, cap: envelopeCap, base };
}

/** Whether a start of `cohort` whose in-limit base is `base` homes takes the bonus on draw `u`. */
export function takesBonus(m: BonusModel, cohort: BonusCohort, base: number, u: number): boolean {
  const { upTo, share } = m.takeUp[cohort];
  let band = upTo.findIndex((edge) => base <= edge);
  if (band < 0) band = upTo.length - 1;
  return u < share[band];
}

// Scratch for one row: each option's residual land value (NaN when it gains nothing).
let rlv = new Float64Array(64);

/**
 * Cumulative probabilities of all the lot's options into out[0..n), n its option count: the options
 * at or below limitStories 0; those above it and at or below env.stories by `rule` with homes after
 * env.cap; those above env.stories add nothing (1, as the tail). Only options holding more homes
 * than `over` (default `existing`) count. False, row 0, when none above the limit and within
 * env.stories holds more than `over`.
 */
export function bonusRow(
  ctx: ChoiceCtx,
  step: number,
  lot: number,
  limitStories: number,
  env: BonusEnvelope,
  existing: number,
  rule: ChoiceRule,
  out: Float32Array,
  over = existing
): boolean {
  const t = ctx.t;
  const from = t.offset[lot];
  const n = t.offset[lot + 1] - from;
  const allowed = allowedCount(t, lot, limitStories);
  const upTo = allowedCount(t, lot, env.stories);
  out.fill(0, 0, n);
  if (rule === 'most-homes') {
    let best = -1;
    let most = over;
    for (let k = allowed; k < upTo; k++) {
      const h = capHomes(t.homes[from + k], env.cap, existing);
      if (h > most) {
        best = k;
        most = h;
      }
    }
    if (best < 0) return false;
    for (let k = best; k < n; k++) out[k] = 1;
    return true;
  }
  if (rlv.length < n) rlv = new Float64Array(n);
  const s = ctx.step(step);
  const value = Math.max(t.locationValue[lot], s.breakEvenValue[lot]);
  let last = -1;
  for (let k = allowed; k < upTo; k++) {
    const j = from + k;
    const h = capHomes(t.homes[j], env.cap, existing);
    if (h <= over) {
      rlv[k] = NaN;
      continue;
    }
    rlv[k] = h * (value * s.price[3 * j + 1] - s.price[3 * j] - s.price[3 * j + 2]);
    last = k;
  }
  if (last < 0) return false;
  const scale = ctx.m.choiceSpread * s.meanOptionHomes[lot] * s.meanOptionCost[lot];
  let top = -Infinity;
  for (let k = allowed; k < upTo; k++) if (rlv[k] > top) top = rlv[k];
  let sum = 0;
  for (let k = allowed; k < upTo; k++) {
    rlv[k] = Number.isNaN(rlv[k]) ? 0 : Math.exp((rlv[k] - top) / scale);
    sum += rlv[k];
  }
  let acc = 0;
  for (let k = allowed; k < last; k++) {
    acc += rlv[k];
    out[k] = acc / sum;
  }
  out.fill(1, last, n);
  return true;
}

export interface BonusPick {
  /** The option's index in the lot's row. */
  f: number;
  units: number;
  stories: number;
  envelope: BonusEnvelope;
}

let row = new Float32Array(64);

/**
 * The envelope (given `addedStories`, the near-transit one), the take-up test on uBonus, then
 * bonusRow picked by uSize; null at any no. A near-transit pick is taken only for more homes: its
 * candidates hold more than `within`, the in-limit option the same uSize draw picks (its index in
 * the lot's row, homes after `cap`), so with none it is null and the start is that in-limit size.
 */
export function pickBonus(
  ctx: ChoiceCtx,
  step: number,
  lot: number,
  limitStories: number,
  cap: number | null,
  existing: number,
  m: BonusModel,
  cohort: BonusCohort,
  rule: ChoiceRule,
  uSize: number,
  uBonus: number,
  addedStories: number | null = null,
  within = -1
): BonusPick | null {
  const t = ctx.t;
  const envelope = bonusEnvelope(
    t,
    lot,
    limitStories,
    cap,
    existing,
    m.room[cohort],
    m.storyRoom,
    priceStepOf(ctx, step),
    addedStories
  );
  if (!envelope || !takesBonus(m, cohort, envelope.base, uBonus)) return null;
  const n = t.offset[lot + 1] - t.offset[lot];
  if (row.length < n) row = new Float32Array(n);
  let over = existing;
  if (addedStories !== null) {
    if (within < 0)
      throw new Error(`pickBonus: lot ${lot}'s near-transit pick has no in-limit size`);
    over = Math.max(existing, capHomes(t.homes[t.offset[lot] + within], cap, existing));
  }
  if (!bonusRow(ctx, step, lot, limitStories, envelope, existing, rule, row, over)) return null;
  const f = pickOption(row, n, uSize);
  if (f < 0) return null;
  const j = t.offset[lot] + f;
  return {
    f,
    units: capHomes(t.homes[j], envelope.cap, existing),
    stories: t.stories[j],
    envelope
  };
}
