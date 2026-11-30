// Planning and making applications (spec rules 5, 6, 8, 9): which model month a free lot applies
// in, the rows it adds to the funding line, re-making a row under a new frame (rules 17, 18) and
// its leaving the line.
import { NEVER_KEY_DAY, below, coverageLevel, lineKey } from '$lib/sim/world/rules/funding';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { ProjectKind } from '$lib/timelapse/types';
import { lotRow } from '../columns';
import { logitsAt, lotEntity, oddsStepOf } from '../rates';
import { monthOfDay } from '../months';
import type { PolicyTimeline } from '../policy/frame';
import type { Statics } from '../statics';
import { NO_DAY, type StepCtx, type World } from '../types';
import { allowedCount, capFrom, capHomes } from '$lib/sim/choice/choose';
import { bonusEnvelope, priceStepOf as bonusPriceStepOf, takesBonus } from '$lib/sim/choice/bonus';
import type { ZoningView } from '../policy/frame';
import {
  addedStoriesOf,
  bonusArgOf,
  kindClock,
  largestFundedSize,
  ruleOf,
  sizeIn,
  type KindClock,
  type SizeBonus,
  type Spell
} from './clocks';
import { frameMoney, sameMoney, type FrameMoney } from './frame-money';
import {
  KIND_AFFORDABLE,
  KIND_MARKET,
  addLineRow,
  fundOf,
  setSpell,
  spellOf,
  type FundLine
} from './columns';
import { beforeChange, isWaiting, leaveRows, noteAdded } from './line-index';
import { rowPriceTag } from './line-price';
import { sizedPrototype, type PricedPrototype } from '../sized-price';
import { admit } from './roster';

const KINDS: readonly ProjectKind[] = ['market', 'affordable'];
const CODE: Record<ProjectKind, number> = { market: KIND_MARKET, affordable: KIND_AFFORDABLE };

/** One application as it joins the line (rule 6); `month` is the month it joins in. */
export interface Application {
  lot: number;
  kind: number;
  applied: number;
  keyDay: number;
  key: number;
  /** Programme ids joined with ','. */
  bundle: string;
  f: number;
  /** The option's type code, its cost step and the price tag (`FundLine`'s columns). */
  btype: number;
  cstep: number;
  price: string;
  units: number;
  stories: number;
  level: number;
  viewMonth: number;
}

/** The funding line of `world`, or null before the funding columns exist (never creates them). */
function lineOf(world: World): FundLine | null {
  return 'gone' in world.line ? fundOf(world).line : null;
}

/** True when `lot` holds a waiting (not `gone`) application of kind code `kind`. */
function waiting(line: FundLine | null, lot: number, kind: number): boolean {
  return line !== null && isWaiting(line, lot, kind);
}

/** One kind's spell of attempt `k` of free `lot` (free since `r`, unless `line` holds a respell). */
function spellFor(
  line: FundLine | null,
  lot: number,
  kind: number,
  k: number,
  stream: number,
  r: number,
  existing: number
): Spell {
  const own = line === null ? NO_DAY : spellOf(line, lot, kind, k);
  return { lot, k, stream, r: own === NO_DAY ? r : own, existing };
}

/** The attempt of free lot `lot` and each kind's spell start (a respelled one from `spellOf`). */
export function spellsOf(ctx: StepCtx, lot: number): { market: Spell; affordable: Spell } {
  const { world, statics } = ctx;
  const l = world.lots;
  const i = lotRow(l, lot);
  const r = i < 0 ? statics.asOf : l.r[i];
  const k = i < 0 ? 0 : l.k[i];
  const existing = i >= 0 && l.demolished[i] === 1 ? 0 : ctx.frame.view.parcels.existingUnits[lot];
  const stream = streamOf(seedHash(ctx.seed), lotEntity(statics, lot), k);
  const line = lineOf(world);
  return {
    market: spellFor(line, lot, KIND_MARKET, k, stream, r, existing),
    affordable: spellFor(line, lot, KIND_AFFORDABLE, k, stream, r, existing)
  };
}

/**
 * Test seams: `skip` false turns off the per-lot part of `fundableAny` (the offer check stays);
 * `early` false builds the lot's spells before the eligibility check; `memo` false turns off the
 * eligibility memo for lots with no row (`rowlessBits`).
 */
export const ELIGIBILITY = { skip: true, early: true, memo: true };

/**
 * Whether any frame `kindClock` reads for `lot`'s spell free since `r`, through `ctx.month`, could
 * give it a non-empty bundle of `kind`: the frame of the spell's first month and each change after
 * it through the month (the segments `kindClock` walks). A frame can when it has money offering a
 * programme of `kind`, the lot has a chance in its view (`logit` not -Infinity) and the lot's
 * largest size in that view meets the least `minHomes` offered (`segOn` gives an empty bundle
 * otherwise; as today's `eligibleOf`, but per frame and on offered
 * programmes). When none can, every lot-month's bundle is empty and the clock has no day (rule 5);
 * callers read only the day, so skipping the clock is exact. Per lot, O(levels) per frame: no
 * whole-city pass.
 */
export function fundableAny(ctx: StepCtx, r: number, kind: ProjectKind, lot: number): boolean {
  const { timeline, month } = ctx;
  const first = Math.min(monthOfDay(ctx.statics.asOf, r + 1), month);
  if (canFund(timeline, ctx.statics, first, kind, lot)) return true;
  for (const c of fundingChanges(timeline)) {
    if (c <= first) continue;
    if (c > month) break;
    if (canFund(timeline, ctx.statics, c, kind, lot)) return true;
  }
  return false;
}

const fundingChangesMemo = new WeakMap<
  PolicyTimeline,
  { array: number[]; months: number[]; out: number[] }
>();

/** True when `a` and `b` hold the same months. */
function sameMonths(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The changes `canFund` can see: those whose frame has another view, or other money (`sameMoney`),
 * than the month before. A change that moves neither (a parking-only change, `world/cars`) gives
 * every lot the answer of the frame before it, so `fundableAny` and the rowless memo's key skip it
 * exactly. Memoised per timeline while its changes stay the same.
 */
function fundingChanges(timeline: PolicyTimeline): number[] {
  const all = timeline.changes();
  const hit = fundingChangesMemo.get(timeline);
  // A timeline may hand out a new array each call: then the months are compared.
  if (hit !== undefined && (hit.array === all || sameMonths(hit.months, all))) {
    hit.array = all;
    return hit.out;
  }
  const out: number[] = [];
  for (const c of all) {
    if (c <= 1) continue;
    const g = timeline.frameAt(c);
    const before = timeline.frameAt(c - 1);
    if (g.view !== before.view || !sameMoney(g, before, timeline)) out.push(c);
  }
  fundingChangesMemo.set(timeline, { array: all, months: [...all], out });
  return out;
}

/**
 * `fundableAny`'s test on the frame of model month `m`. It has no attempt and no stream: the bonus
 * argument is the frame's with draw 0, which takes the bonus wherever a band's share is above 0,
 * so `largestFundedSize` is the largest size any draw could give and reads no draw.
 */
function canFund(
  timeline: PolicyTimeline,
  statics: Statics,
  m: number,
  kind: ProjectKind,
  lot: number
): boolean {
  const g = timeline.frameAt(m);
  if (g.finance === null) return false;
  const fm = frameMoney(timeline, g);
  if (fm.offered[kind].length === 0) return false;
  if (!ELIGIBILITY.skip) return true;
  if (logitsAt(g.view, oddsStepOf(g))[lot] === -Infinity) return false;
  return largestFundedSize(g.view, lot, bonusArgOf(g, statics, lot, 0, kind)) >= fm.least[kind];
}

// ---- The eligibility memo for lots with no row ----
//
// For a free lot with no lot row (free since the dataset date on attempt 0), `fundableAny(ctx,
// asOf, kind, lot)` reads only the timeline, the month and the lot's static data: the frame of
// month `first = min(monthOfDay(asOf, asOf + 1), month)` and of each change `c` with
// `first < c <= month` (their view's chance and yields, their money's offers and least
// `minHomes`). It reads no draw, no seed and nothing of the world, so its answer is the same for
// every world of the timeline: it is memoised outside the world, in a `WeakMap` keyed on the
// `PolicyTimeline` object, then on `(asOf, lot count, first, last)`, `last` being the latest change
// in `(first, month]` (or `first`): those fix the frames read. One `Uint8Array` per key, a byte
// per lot, filled lazily (0 = not yet asked). Nothing invalidates it within a timeline's lifetime:
// a timeline's frames up to its ready month never change, so neither does an answer; a new
// timeline object gets a new memo, and an old one's memo goes with it. It is not in the world, so
// a kept copy (`structuredClone(world)`) never carries it.
//
// Only lots with no row read it. A lot with a row has its own free day and attempt (`r`, `k`), may
// be demolished (its existing homes differ) and is planned through the path below unchanged. A
// rowless lot whose kind was respelled (`spellOf`, after a lapse) has a later spell start `r'`: the
// frames `fundableAny` reads from `r'` are a subset of those it reads from `asOf` (the frame of its
// first month is the frame of `first` or of a change in `(first, month]`), so "not fundable from
// `asOf`" implies "not fundable from `r'`", and the memo is read only that way for it; "fundable
// from `asOf`" is checked again from `r'`.

/** Memo bits: asked, then fundable from the dataset date for the market / affordable kind. */
const ASKED = 1;
const FUNDABLE_MARKET = 2;
const FUNDABLE_AFFORDABLE = 4;
const FUNDABLE = FUNDABLE_MARKET | FUNDABLE_AFFORDABLE;

interface RowlessMemo {
  /** One table per `asOf|lots|first|last`, a byte per lot. */
  tables: Map<string, Uint8Array>;
  /** The table of the last month asked (a planning pass or a step asks one month many times). */
  month: number;
  asOf: number;
  lots: number;
  table: Uint8Array | null;
}

const rowlessMemo = new WeakMap<PolicyTimeline, RowlessMemo>();

/** The memo table of `ctx.month` on `ctx.timeline`. */
function rowlessTable(ctx: StepCtx): Uint8Array {
  const { timeline, month } = ctx;
  const asOf = ctx.statics.asOf;
  const lots = ctx.statics.parcelId.length;
  let memo = rowlessMemo.get(timeline);
  if (memo === undefined) {
    memo = { tables: new Map(), month: 0, asOf: 0, lots: 0, table: null };
    rowlessMemo.set(timeline, memo);
  }
  if (memo.table !== null && memo.month === month && memo.asOf === asOf && memo.lots === lots)
    return memo.table;
  const first = Math.min(monthOfDay(asOf, asOf + 1), month);
  let last = first;
  for (const c of fundingChanges(timeline)) {
    if (c <= first) continue;
    if (c > month) break;
    last = c;
  }
  const key = `${asOf}|${lots}|${first}|${last}`;
  let table = memo.tables.get(key);
  if (table === undefined) {
    table = new Uint8Array(lots);
    memo.tables.set(key, table);
  }
  memo.month = month;
  memo.asOf = asOf;
  memo.lots = lots;
  memo.table = table;
  return table;
}

/**
 * `fundableAny(ctx, asOf, kind, lot)` of both kinds as memo bits (`ASKED` set; 2 market, 4
 * affordable), memoised. Only for a lot with no row.
 */
export function rowlessBits(ctx: StepCtx, lot: number): number {
  const table = rowlessTable(ctx);
  let bits = table[lot];
  if (bits === 0) {
    const asOf = ctx.statics.asOf;
    bits = ASKED;
    if (fundableAny(ctx, asOf, 'market', lot)) bits |= FUNDABLE_MARKET;
    if (fundableAny(ctx, asOf, 'affordable', lot)) bits |= FUNDABLE_AFFORDABLE;
    table[lot] = bits;
  }
  return bits;
}

/** The memo's tables for `timeline` and their bytes (a byte per lot per table). */
export function rowlessMemoSize(timeline: PolicyTimeline): { tables: number; bytes: number } {
  const memo = rowlessMemo.get(timeline);
  let bytes = 0;
  if (memo !== undefined) for (const t of memo.tables.values()) bytes += t.byteLength;
  return { tables: memo === undefined ? 0 : memo.tables.size, bytes };
}

/**
 * Whether `kind` of free `lot` (attempt `k`, row free since `r0`) needs a clock: not waiting and
 * fundable from its spell start (`fundableAny`). `bits` is the rowless memo's answer (0 when the
 * lot has a row or the memo is off).
 */
function needsClock(
  ctx: StepCtx,
  line: FundLine | null,
  lot: number,
  kind: ProjectKind,
  r0: number,
  k: number,
  bits: number
): boolean {
  const code = CODE[kind];
  if (waiting(line, lot, code)) return false;
  const bit = kind === 'market' ? FUNDABLE_MARKET : FUNDABLE_AFFORDABLE;
  if (bits !== 0 && (bits & bit) === 0) return false;
  const own = line === null ? NO_DAY : spellOf(line, lot, code, k);
  if (own === NO_DAY && bits !== 0) return true;
  return fundableAny(ctx, own === NO_DAY ? r0 : own, kind, lot);
}

/**
 * Each kind's clock read through `ctx.month`, null for a kind already waiting or one no frame it
 * reads can fund (`fundableAny`: its clock would have no day): callers read only a clock's day.
 */
function clocksOf(ctx: StepCtx, lot: number, line: FundLine | null): readonly (KindClock | null)[] {
  if (!ELIGIBILITY.early) {
    const spells = spellsOf(ctx, lot);
    const sh = seedHash(ctx.seed);
    const out: (KindClock | null)[] = [null, null];
    for (let j = 0; j < KINDS.length; j++) {
      const kind = KINDS[j];
      if (waiting(line, lot, CODE[kind]) || !fundableAny(ctx, spells[kind].r, kind, lot)) continue;
      out[j] = kindClock(ctx.statics, ctx.timeline, ctx.month, sh, spells[kind], kind);
    }
    return out;
  }
  // Eligibility first, on each kind's spell start alone (the `r` `spellsOf` gives, without the
  // stream): a lot no frame can fund for either kind costs no spells and no stream. A lot with no
  // row reads the memo first.
  const l = ctx.world.lots;
  const i = lotRow(l, lot);
  const bits = i < 0 && ELIGIBILITY.memo && ELIGIBILITY.skip ? rowlessBits(ctx, lot) : 0;
  if (bits !== 0 && (bits & FUNDABLE) === 0) return NO_CLOCKS;
  const r0 = i < 0 ? ctx.statics.asOf : l.r[i];
  const k = i < 0 ? 0 : l.k[i];
  const market = needsClock(ctx, line, lot, 'market', r0, k, bits);
  const affordable = needsClock(ctx, line, lot, 'affordable', r0, k, bits);
  if (!market && !affordable) return NO_CLOCKS;
  const spells = spellsOf(ctx, lot);
  const sh = seedHash(ctx.seed);
  return [
    market ? kindClock(ctx.statics, ctx.timeline, ctx.month, sh, spells.market, 'market') : null,
    affordable
      ? kindClock(ctx.statics, ctx.timeline, ctx.month, sh, spells.affordable, 'affordable')
      : null
  ];
}

const NO_CLOCKS: readonly (KindClock | null)[] = [null, null];

/**
 * Rule 5: the model month of the earliest application day of a kind not already waiting, or 0.
 * A kind whose spell is spent (its pass fell in a lot-month with nothing on offer) has no day. A
 * day in a model month whose `apply` has already run (`line.appliedThrough`) is lost, and is
 * passed over so it never hides the other kind; reading that from the world (not from `ctx.month`)
 * gives every path (carried due list, replan, `planDue` rebuild) the same answer. Pure: reads the
 * world, never writes it.
 */
export function planLotMonth(ctx: StepCtx, lot: number): number {
  const line = lineOf(ctx.world);
  const through = line === null ? 0 : line.appliedThrough;
  let best = 0;
  for (const c of clocksOf(ctx, lot, line)) {
    if (c === null || c.day === null || c.month <= through) continue;
    if (best === 0 || c.month < best) best = c.month;
  }
  return best;
}

/**
 * Rule 9: appends `apps`, applied in model month `month`, after every row already on the line, in
 * key order (key day, then parcel rank, then market before affordable).
 */
export function joinLine(line: FundLine, month: number, apps: Application[]): void {
  const sorted = [...apps].sort((a, b) => a.key - b.key);
  const before = beforeChange(line);
  const from = line.n;
  for (const a of sorted) {
    const i = addLineRow(line);
    line.lot[i] = a.lot;
    line.kind[i] = a.kind;
    line.month[i] = month;
    line.applied[i] = a.applied;
    // The column is Int32: a later reference day is stored as NEVER_KEY_DAY (the key caps it too).
    line.keyDay[i] = Math.min(a.keyDay, NEVER_KEY_DAY);
    line.key[i] = a.key;
    line.bundle[i] = a.bundle;
    line.f[i] = a.f;
    line.btype[i] = a.btype;
    line.cstep[i] = a.cstep;
    line.price[i] = a.price;
    line.units[i] = a.units;
    line.stories[i] = a.stories;
    line.level[i] = a.level;
    line.viewMonth[i] = a.viewMonth;
  }
  noteAdded(line, before, from, line.n);
}

/** The application of clock `c` (its day set) on `lot`, size and bundle from `c`'s frame. */
function appOf(ctx: StepCtx, lot: number, c: KindClock): Application {
  const ids = ctx.timeline.frameAt(c.viewMonth).finance!.programmes;
  return {
    lot,
    kind: CODE[c.kind],
    applied: c.day!,
    keyDay: c.keyDay,
    key: lineKey(c.keyDay, ctx.statics.rank[lot], c.kind),
    bundle: c.bundle.map((g) => ids[g].id).join(','),
    f: c.f,
    btype: c.btype,
    cstep: c.cstep,
    price: c.price,
    units: c.units,
    stories: c.stories,
    level: c.level,
    viewMonth: c.viewMonth
  };
}

/**
 * System 4: each kind whose day falls in `ctx.month` and is not waiting joins the line, unless the
 * roster turns it away (`admit`), when its kind starts a new spell from the next month's first
 * day; the month's new rows are appended in key order after every waiting row (rule 9). Each
 * records (rule 6) the lot, the kind, the day, the key day and key, the bundle's programme ids,
 * the size, the level and the month whose view gave the size. Records `ctx.month` as `line.appliedThrough`.
 *
 * An application whose lot-month began under an earlier frame (its day falls after this month's
 * change) carries that frame's size and bundle: it is re-made under this month's frame as a
 * waiting one is by `policyChanged` (rule 17), or lapses (rule 18). As after a lapse in
 * `policyChanged`, a lapsed kind's new spell (from the month's first day) is read at once: when
 * its day falls in this month it joins with the month's other new rows, in key order. That
 * spell's lot-month 1 runs on this month's frame, so it cannot lapse again (asserted).
 */
export function applyLots(ctx: StepCtx, lots: Int32Array): void {
  const { line } = fundOf(ctx.world);
  const apps: Application[] = [];
  for (const lot of lots) {
    for (const c of clocksOf(ctx, lot, line)) {
      if (c === null || c.day === null || c.month !== ctx.month) continue;
      const app = appOf(ctx, lot, c);
      if (!stale(ctx, c.viewMonth)) {
        apps.push(app);
        continue;
      }
      const spell = spellsOf(ctx, lot)[c.kind];
      const re = remade(
        ctx,
        frameMoney(ctx.timeline, ctx.frame),
        lot,
        c.kind,
        spell,
        app.level,
        app
      );
      if (re !== null) {
        apps.push({ ...app, ...re, viewMonth: ctx.month });
        continue;
      }
      setSpell(line, lot, app.kind, spell.k, ctx.firstDay - 1);
      const again = spellsOf(ctx, lot)[c.kind];
      const sh = seedHash(ctx.seed);
      const c2 = kindClock(ctx.statics, ctx.timeline, ctx.month, sh, again, c.kind);
      if (c2.day === null || c2.month !== ctx.month) continue;
      if (stale(ctx, c2.viewMonth))
        throw new Error(`applyLots: lot ${lot}'s spell from this month reads another frame`);
      apps.push(appOf(ctx, lot, c2));
    }
  }
  // The roster (sec-design-p4): one turned away is not lost. Its kind starts a new spell on the
  // next month's first day, on the same draws: no day of it falls in this month, so none is lost
  // to this month's applications having been made (`appliedThrough`). It holds no place meanwhile.
  const joined = admit(ctx, frameMoney(ctx.timeline, ctx.frame), line, apps);
  if (joined.length < apps.length) {
    const kept = new Set(joined);
    for (const a of apps) {
      if (kept.has(a)) continue;
      const kind: ProjectKind = a.kind === KIND_AFFORDABLE ? 'affordable' : 'market';
      setSpell(line, a.lot, a.kind, spellsOf(ctx, a.lot)[kind].k, ctx.lastDay);
    }
  }
  joinLine(line, ctx.month, joined);
  line.appliedThrough = ctx.month;
}

/** True when the frame of model month `m` differs from `ctx.frame` in view or money identity. */
function stale(ctx: StepCtx, m: number): boolean {
  const g = ctx.timeline.frameAt(m);
  if (g === ctx.frame) return false;
  return g.view !== ctx.frame.view || !sameMoney(g, ctx.frame, ctx.timeline);
}

/** What `remake` gives an application under `ctx.frame`. */
interface Remade {
  /** Programme ids joined with ','. */
  bundle: string;
  f: number;
  btype: number;
  cstep: number;
  price: string;
  units: number;
  stories: number;
  level: number;
}

/** An application's building: its option, type, stories, homes, cost step and price tag. */
type Building = Pick<Remade, 'f' | 'btype' | 'cstep' | 'price' | 'units' | 'stories'>;

/**
 * Whether the lot's options in `view` still hold `b` against `existing` homes (sec-design-p4): its
 * option `f` is the lot's option of its type and stories, and it is one the view allows with the
 * same homes after the cap, gaining a home. In limit: at or below the view's envelope, its homes
 * after the view's cap. Above it: within the bonus envelope the view opens the lot on the
 * attempt's bonus draw (`bonus`, as `sizeIn` takes it, at the row's own cost step), its homes
 * after the envelope's cap.
 */
export function holdsBuilding(
  view: ZoningView,
  lot: number,
  existing: number,
  b: Building,
  bonus: SizeBonus
): boolean {
  const choice = view.pre.choice;
  const t = choice.t;
  const n = t.offset[lot + 1] - t.offset[lot];
  if (b.f < 0 || b.f >= n || b.units <= existing) return false;
  const j = t.offset[lot] + b.f;
  if (t.type[j] !== b.btype || t.stories[j] !== b.stories) return false;
  const p = view.parcels;
  const limit = p.envelopeStories[lot];
  const cap = capFrom(p.fzpCap[lot]);
  if (b.f < allowedCount(t, lot, limit)) return capHomes(t.homes[j], cap, existing) === b.units;
  const m = bonus.model;
  if (m === undefined || !bonus.open) return false;
  const envelope = bonusEnvelope(
    t,
    lot,
    limit,
    cap,
    existing,
    m.room[bonus.cohort],
    m.storyRoom,
    bonusPriceStepOf(choice, b.cstep),
    addedStoriesOf(bonus)
  );
  if (envelope === null || !takesBonus(m, bonus.cohort, envelope.base, bonus.u)) return false;
  if (b.f >= allowedCount(t, lot, envelope.stories)) return false;
  return capHomes(t.homes[j], envelope.cap, existing) === b.units;
}

/**
 * Rule 17's `remake` of an application of `kind` on free `lot`, at coverage level `level`, on the
 * attempt `spell`, whose building is `was` (sec-design-p4): the application keeps its building
 * while the lot's options in `ctx.frame`'s view hold it against the lot's existing homes now
 * (`holdsBuilding`), priced at the cost step it was drawn at; else the size the attempt's SIZE
 * draw gives in the view, at the frame's cost step. Then the bundle of its kind that size meets.
 * Null (a lapse) when there is no size or no chance in the view, the bundle is empty, or its level
 * is below `level`.
 */
function remade(
  ctx: StepCtx,
  fm: FrameMoney,
  lot: number,
  kind: ProjectKind,
  spell: Spell,
  level: number,
  was: Building
): Remade | null {
  const view = ctx.frame.view;
  if (logitsAt(view, oddsStepOf(ctx.frame))[lot] === -Infinity) return null;
  const bonus = bonusArgOf(ctx.frame, ctx.statics, lot, drawOn(spell.stream, P.BONUS, 0), kind);
  let size: Building & { proto: PricedPrototype };
  if (holdsBuilding(view, lot, spell.existing, was, bonus)) {
    const proto = sizedPrototype(view.pre.choice, was.btype, was.stories, was.units, was.cstep);
    size = { ...was, proto };
  } else {
    const uS = drawOn(spell.stream, P.SIZE, 0);
    const rule = ruleOf(view, kind);
    const drawn = sizeIn(view, ctx.frame.choiceStep, lot, spell.existing, uS, rule, bonus);
    if (drawn === null) return null;
    size = { ...drawn, price: rowPriceTag(kind, drawn.proto, drawn.price) };
  }
  const bundle = fm.bundleOf(kind, size.units);
  if (bundle.length === 0) return null;
  const now = coverageLevel(fm.index.price(kind, bundle, size.proto).coverage);
  if (below(now, level)) return null;
  const programmes = fm.fin.programmes;
  return {
    bundle: bundle.map((g) => programmes[g].id).join(','),
    f: size.f,
    btype: size.btype,
    cstep: size.cstep,
    price: size.price,
    units: size.units,
    stories: size.stories,
    level: now
  };
}

/**
 * Re-makes waiting line row `i` of a free lot under `ctx.frame` (rule 17, `remade`). A lapse marks
 * the row `gone` and records the kind's new spell from the month's first day (rule 18). A re-make
 * keeps its place whatever the cap and the size rule say of it, and its building while the view
 * holds it (sec-design-p4). Otherwise the row takes the bundle's ids, the size (its own, or one
 * drawn again), the level and `viewMonth = ctx.month`, keeping its place, `month`, `applied`,
 * `keyDay` and `key`. Writes columns directly: the caller bumps
 * `line.version`. True when it lapsed.
 */
export function remakeRow(ctx: StepCtx, fm: FrameMoney, line: FundLine, i: number): boolean {
  const lot = line.lot[i];
  const kind: ProjectKind = line.kind[i] === KIND_AFFORDABLE ? 'affordable' : 'market';
  const spell = spellsOf(ctx, lot)[kind];
  const re = remade(ctx, fm, lot, kind, spell, line.level[i], {
    f: line.f[i],
    btype: line.btype[i],
    cstep: line.cstep[i],
    price: line.price[i],
    units: line.units[i],
    stories: line.stories[i]
  });
  if (re === null) {
    line.gone[i] = 1;
    setSpell(line, lot, line.kind[i], spell.k, ctx.firstDay - 1);
    return true;
  }
  line.bundle[i] = re.bundle;
  line.f[i] = re.f;
  line.btype[i] = re.btype;
  line.cstep[i] = re.cstep;
  line.price[i] = re.price;
  line.units[i] = re.units;
  line.stories[i] = re.stories;
  line.level[i] = re.level;
  line.viewMonth[i] = ctx.month;
  return false;
}

/** Rule 8: marks both of the lot's waiting applications `gone` (through the line's index). */
export function leaveLine(line: FundLine, lot: number): void {
  leaveRows(line, lot);
}
