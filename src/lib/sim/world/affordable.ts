// The buildings of an affordable project: the size draw both engines share (moved out of the
// funded clocks) and the building an affordable project puts on a free lot.
import type { ScenarioParcels } from '$lib/data/scenario-codec';
import {
  allowedCount,
  capFrom,
  capHomes,
  choiceRow,
  optionHomes,
  pickOption,
  type ChoiceCtx,
  type ChoiceRule
} from '$lib/sim/choice/choose';
import { bonusEnvelope, pickBonus, priceStepOf } from '$lib/sim/choice/bonus';
import type { BonusCohort, BonusModel } from '$lib/sim/choice/types';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { ProjectKind } from '$lib/timelapse/types';
import { lotRow } from './columns';
import { priceTag, sizedPrototype, type PricedPrototype } from './funding/line-price';
import { bonusOpenOn, nearTransitOn } from './pipeline';
import type { PolicyFrame, ZoningView } from './policy/frame';
import { lotEntity } from './rates';
import type { Statics } from './statics';
import { LOT_FREE, type StepCtx } from './types';

/** A lot's size as one of its options, priced at the cost step it was drawn at. */
export interface Size {
  f: number;
  units: number;
  stories: number;
  btype: number;
  cstep: number;
  proto: PricedPrototype;
  /** The market row's price tag (`priceTag`); a row's own is `rowPriceTag`'s. */
  price: string;
}

/**
 * Sizes per (choice context, parcels view, cost step, global option, bonus taken) against the
 * view's own existing homes, shared. The choice context comes first: two contexts over one parcels
 * object price one option on their own steps.
 */
const sizeMemo = new WeakMap<ChoiceCtx, WeakMap<ScenarioParcels, Map<number, Size>>>();

/**
 * The bonus argument of a size draw (B2): the attempt's `P.BONUS` draw `u`, the start's cohort, the
 * bonus model in force, whether the lot may take the bonus and whether it is in the model's
 * near-transit set.
 */
export interface SizeBonus {
  u: number;
  cohort: BonusCohort;
  model: BonusModel | undefined;
  open: boolean;
  nearTransit: boolean;
}

/** The rule's added stories for an affordable bonus on a lot in the set, else null. */
export function addedStoriesOf(bonus: SizeBonus): number | null {
  return bonus.cohort === 'affordable' && bonus.nearTransit
    ? bonus.model!.nearTransit!.addedStories
    : null;
}

/**
 * The bonus argument of a size drawn in `frame` on `lot`, on draw `u` for a start of `cohort`:
 * `model` the frame's calibration's bonus; `open` false with no model and on a lot the Local
 * Program rule bars in that frame (`bonusOpenOn`), else true; `nearTransit` whether the model has
 * a near-transit rule whose set holds the lot (`nearTransitOn`).
 */
export function bonusArgOf(
  frame: PolicyFrame,
  statics: Statics,
  lot: number,
  u: number,
  cohort: BonusCohort
): SizeBonus {
  const model = frame.calibration.bonus;
  const open = model !== undefined && bonusOpenOn(frame, lot, model, statics.localProgram);
  const nearTransit =
    model !== undefined && model.nearTransit !== null && nearTransitOn(model, lot);
  return { u, cohort, model, open, nearTransit };
}

/** The choice row of one size draw (one at a time). */
let cum = new Float32Array(64);

/**
 * The size the attempt's SIZE draw gives in `view` against `existing` at cost step `step` (the
 * frame's `choiceStep`; absent, the step in force at the dataset date), as `startRow` draws it:
 * the option the choice row of `rule` picks among those the view's envelope and cap allow
 * ('market' the draw, 'most-homes' the first option with the most homes, `uS` unread). Null when
 * no option gains a home. Then, with a bonus model and the lot open, the bonus (`pickBonus` on
 * `bonus.u` for `bonus.cohort`, the same `uS` and `rule`): a pick replaces the size by its option
 * above the limit and at or below the envelope's stories, its homes after the envelope's cap; an
 * affordable start on a lot in the near-transit set takes the near-transit envelope
 * (`addedStoriesOf`).
 * Priced by its option's type, stories and homes on that cost step's price step
 * (`optionPrototype`).
 */
export function sizeIn(
  view: ZoningView,
  step: number | undefined,
  lot: number,
  existing: number,
  uS: number,
  rule: ChoiceRule,
  bonus: SizeBonus
): Size | null {
  const parcels = view.parcels;
  const choice = view.pre.choice;
  const t = choice.t;
  const limit = parcels.envelopeStories[lot];
  const allowed = allowedCount(t, lot, limit);
  const cap = capFrom(parcels.fzpCap[lot]);
  const cstep = step ?? view.pre.choiceStep;
  if (cum.length < allowed) cum = new Float32Array(allowed);
  if (!choiceRow(choice, cstep, lot, allowed, cap, existing, rule, cum)) return null;
  let f = pickOption(cum, allowed, uS);
  if (f < 0) return null;
  const m = bonus.model;
  const pick =
    m !== undefined && bonus.open
      ? pickBonus(
          choice,
          cstep,
          lot,
          limit,
          cap,
          existing,
          m,
          bonus.cohort,
          rule,
          uS,
          bonus.u,
          addedStoriesOf(bonus),
          f
        )
      : null;
  if (pick !== null) f = pick.f;
  const j = t.offset[lot] + f;
  const key = (cstep * t.offset[t.count] + j) * 2 + (pick !== null ? 1 : 0);
  const own = existing === parcels.existingUnits[lot];
  let memo: Map<number, Size> | undefined;
  if (own) {
    let byParcels = sizeMemo.get(choice);
    if (byParcels === undefined) sizeMemo.set(choice, (byParcels = new WeakMap()));
    memo = byParcels.get(parcels);
    if (memo === undefined) byParcels.set(parcels, (memo = new Map()));
  }
  const units = pick !== null ? pick.units : optionHomes(t, j, cap, existing);
  let sz = memo?.get(key);
  // A bonus size's homes follow its cohort's room: one key may hold another cohort's, then
  // this one is made apart.
  if (sz !== undefined && sz.units !== units) {
    sz = undefined;
    memo = undefined;
  }
  if (sz === undefined) {
    const stories = t.stories[j];
    const btype = t.type[j];
    const proto = sizedPrototype(choice, btype, stories, units, cstep);
    sz = { f, units, stories, btype, cstep, proto, price: priceTag(choice, proto, cstep) };
    memo?.set(key, sz);
  }
  return sz;
}

/**
 * The choice rule a kind's latent sizes by: market the developer's draw; affordable the choice
 * model's `affordableRule` (100% affordable projects maximise homes when it is 'most-homes').
 */
export function ruleOf(view: ZoningView, kind: ProjectKind): ChoiceRule {
  return kind === 'affordable' && view.pre.choice.m.affordableRule === 'most-homes'
    ? 'most-homes'
    : 'market';
}

/** A building of an affordable project on a lot: an option, its homes and its stories. */
export interface AffordableBuilding {
  f: number;
  units: number;
  stories: number;
}

/**
 * The building an affordable project puts on `lot` under the month's view, on the lot's own
 * draws at the month's cost step, as `startRow` draws it; null when the lot is not free or no
 * option gains a home.
 */
export function affordableBuilding(ctx: StepCtx, lot: number): AffordableBuilding | null {
  const l = ctx.world.lots;
  const row = lotRow(l, lot);
  if (row >= 0 && l.state[row] !== LOT_FREE) return null;
  const k = row >= 0 ? l.k[row] : 0;
  const stream = streamOf(seedHash(ctx.seed), lotEntity(ctx.statics, lot), k);
  const frame = ctx.frame;
  const view = frame.view;
  const existing = row >= 0 && l.demolished[row] === 1 ? 0 : view.parcels.existingUnits[lot];
  const size = sizeIn(
    view,
    frame.choiceStep,
    lot,
    existing,
    drawOn(stream, P.SIZE, 0),
    ruleOf(view, 'affordable'),
    bonusArgOf(frame, ctx.statics, lot, drawOn(stream, P.BONUS, 0), 'affordable')
  );
  return size === null ? null : { f: size.f, units: size.units, stories: size.stories };
}

/**
 * The option of the most homes, at most `homes`, an affordable project may build on free `lot`;
 * null when none gains a home. The in-limit options and, where the bonus model opens the lot, the
 * options above the limit up to the affordable envelope's stories (homes after its cap). The
 * lowest index wins a tie.
 */
export function affordableUpTo(
  ctx: StepCtx,
  lot: number,
  homes: number
): AffordableBuilding | null {
  const l = ctx.world.lots;
  const row = lotRow(l, lot);
  if (row >= 0 && l.state[row] !== LOT_FREE) return null;
  const frame = ctx.frame;
  const view = frame.view;
  const parcels = view.parcels;
  const choice = view.pre.choice;
  const t = choice.t;
  const off = t.offset[lot];
  const limit = parcels.envelopeStories[lot];
  const cap = capFrom(parcels.fzpCap[lot]);
  const existing = row >= 0 && l.demolished[row] === 1 ? 0 : parcels.existingUnits[lot];
  const allowed = allowedCount(t, lot, limit);
  let best = -1;
  let most = existing;
  for (let k = 0; k < allowed; k++) {
    const h = optionHomes(t, off + k, cap, existing);
    if (h > most && h <= homes) {
      best = k;
      most = h;
    }
  }
  const m = frame.calibration.bonus;
  if (m !== undefined && bonusOpenOn(frame, lot, m, ctx.statics.localProgram)) {
    const step = frame.choiceStep ?? view.pre.choiceStep;
    const env = bonusEnvelope(
      t,
      lot,
      limit,
      cap,
      existing,
      m.room.affordable,
      m.storyRoom,
      priceStepOf(choice, step),
      addedStoriesOf(bonusArgOf(frame, ctx.statics, lot, 0, 'affordable'))
    );
    if (env !== null) {
      const upTo = allowedCount(t, lot, env.stories);
      for (let k = allowed; k < upTo; k++) {
        const h = capHomes(t.homes[off + k], env.cap, existing);
        if (h > most && h <= homes) {
          best = k;
          most = h;
        }
      }
    }
  }
  return best < 0 ? null : { f: best, units: most, stories: t.stories[off + best] };
}
