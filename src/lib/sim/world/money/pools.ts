import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
import type { Statics } from '../statics';
import {
  BACKING_CITY,
  FIN_BUILDING,
  ORIGIN_PIPELINE,
  type LedgerEvent,
  type PoolColumns,
  type StepCtx,
  type StepSink,
  type World,
  type WorldEvent
} from '../types';
import { splitPot } from '../rules/funding';
import { closingOf, heldOf, offeredOf, priceRow } from './price';

/** `World.pools` under the money system: the balance pools and every row's bookings. */
export interface MoneyPools extends PoolColumns {
  n: number;
  /** Balance pool ids, in the frame's order. */
  id: string[];
  received: Float64Array;
  /** Dollars held by commitments not yet spent. */
  committed: Float64Array;
  spentGrant: Float64Array;
  outLoan: Float64Array;
  lostLoan: Float64Array;
  lostGuarantee: Float64Array;
  /** The City's gap commitments made in the run, less what settling has released: their dollars and their rows' homes. */
  gapDollars: number;
  gapHomes: number;
  /** Bookings: one per programme booked to a project row with events still to come, in booking order. */
  mN: number;
  mRow: Int32Array;
  mProg: string[];
  mPool: string[];
  mInstr: Uint8Array;
  mGrant: Float64Array;
  mLent: Float64Array;
  mReserve: Float64Array;
  mGuaranteed: Float64Array;
}

/** One programme's part of a priced row, in project dollars. */
export interface Part {
  /** The programme's index in the frame. */
  programme: number;
  granted: Dollars;
  lent: Dollars;
  reserve: Dollars;
  guaranteed: Dollars;
}

export function moneyOf(world: World): MoneyPools {
  if (!('gapDollars' in world.pools)) {
    throw new Error('moneyOf: the world has no money pools (initPools was not called)');
  }
  return world.pools as MoneyPools;
}

const BOOKING_ROWS = 8;

/**
 * The balance pools of `frame`, and each recorded row's `cityCommitted` held in them; its ledger
 * events go to `out`, dated the dataset date.
 */
export function initPools(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): void {
  const fin = frame.finance;
  const ids: string[] = [];
  if (fin) {
    for (let p = 0; p < fin.pools.length; p++) {
      if (fin.round?.[p] !== 1) ids.push(fin.pools[p].id);
    }
  }
  const n = ids.length;
  const money: MoneyPools = {
    n,
    id: ids,
    received: new Float64Array(n),
    committed: new Float64Array(n),
    spentGrant: new Float64Array(n),
    outLoan: new Float64Array(n),
    lostLoan: new Float64Array(n),
    lostGuarantee: new Float64Array(n),
    gapDollars: 0,
    gapHomes: 0,
    mN: 0,
    mRow: new Int32Array(BOOKING_ROWS),
    mProg: new Array<string>(BOOKING_ROWS).fill(''),
    mPool: new Array<string>(BOOKING_ROWS).fill(''),
    mInstr: new Uint8Array(BOOKING_ROWS),
    mGrant: new Float64Array(BOOKING_ROWS),
    mLent: new Float64Array(BOOKING_ROWS),
    mReserve: new Float64Array(BOOKING_ROWS),
    mGuaranteed: new Float64Array(BOOKING_ROWS)
  };
  world.pools = money;
  holdRecorded(world, statics, frame, out);
}

/**
 * The context `initPools` prices and books with, on the dataset date: `world`, `statics`, `frame`
 * and `out` as given, month 0 and seed 0, `firstDay` and `lastDay` the dataset date. Every other
 * member throws when touched: only the money functions read it, and they read none of those.
 * Private to `initPools`.
 */
function initCtx(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): StepCtx {
  const no = (name: string) => (): never => {
    throw new Error(`initPools: its context has no ${name}`);
  };
  return {
    world,
    statics,
    frame,
    out,
    month: 0,
    seed: 0,
    firstDay: statics.asOf,
    lastDay: statics.asOf,
    get due(): never {
      return no('due')();
    },
    get timeline(): never {
      return no('timeline')();
    },
    startProject: no('startProject'),
    displace: no('displace'),
    startAffordable: no('startAffordable'),
    release: no('release')
  };
}

/** Throws unless recorded row `row`'s loaded `name` is a whole number of dollars, 0 or more. */
function wholeLoaded(row: number, name: string, dollars: number): void {
  if (!Number.isInteger(dollars) || dollars < 0) {
    throw new RangeError(
      `initPools: row ${row}'s ${name} ${dollars} is not a whole number of dollars`
    );
  }
}

/** Whether programme `g` is in force on `day`: its own `from` to `to`, both days in. */
function inForce(fin: FinanceFrame, g: number, day: Day): boolean {
  const prog = fin.programmes[g];
  return prog.from <= day && (prog.to === null || day <= prog.to);
}

/** The affordable-reach programmes of frame pool `q` in force on `day`, switched off or not. */
function inForceOf(fin: FinanceFrame, q: number, day: Day): number[] {
  const id = fin.pools[q].id;
  const out: number[] = [];
  for (let g = 0; g < fin.programmes.length; g++) {
    const prog = fin.programmes[g];
    if (prog.pool === id && prog.reach === 'affordable' && inForce(fin, g, day)) out.push(g);
  }
  return out;
}

/** The City tier's balance pools, by frame index. */
function cityTierPools(fin: FinanceFrame): number[] {
  const out: number[] = [];
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1 && isCityTier(fin.pools[q].kind)) out.push(q);
  }
  return out;
}

/**
 * The weights of a recorded commitment (money-core-9): each City-tier balance pool with its grant
 * programmes in force on `day`, switched off or not, and their shares' sum. Market-reach
 * programmes reach no affordable row and are left out. In-run splits use `cityWeights`.
 */
function recordedCityWeights(fin: FinanceFrame, day: Day): CityWeight[] {
  const out: CityWeight[] = [];
  for (const q of cityTierPools(fin)) {
    const progs: number[] = [];
    let weight = 0;
    for (const g of inForceOf(fin, q, day)) {
      const inst = fin.programmes[g].instrument;
      if (inst.kind !== 'grant') continue;
      progs.push(g);
      weight += inst.share;
    }
    if (weight > 0) out.push({ pool: q, weight, progs });
  }
  return out;
}

/**
 * Each recorded affordable row, ascending (rows of origin `ORIGIN_PIPELINE` whose project has
 * `affordable`), money-core-2, -3, -9, -10 and -11:
 * - its loaded `held` and `paid` must be whole dollars (a throw otherwise), and `paid` is added to
 *   `granted` with no booking and no event, even when the frame has no finance; the rest needs
 *   finance;
 * - each pool of its `awarded` must be a round pool of the frame (a throw naming row and pool);
 * - before construction, its loaded `held` is split, uncapped, over the City tier's grant
 *   programmes in force on the dataset date, leaving `held` and the gap counters as they are (a
 *   throw when there are none), then the programmes in force of its awarded pools are booked at
 *   their `priceRow` part over the closing programmes (`closingOf`), those it then holds and
 *   those awarded, the set an application in the run is priced over (money-core-11);
 * - in construction, no booking: its programmes are those in force of its awarded pools and,
 *   City-backed, of the City tier's balance pools.
 * All on the dataset date, whether or not a policy has switched a pool off; a row's ledger events
 * are written in frame programme order.
 */
function holdRecorded(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): void {
  const p = world.projects;
  const recorded: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] !== ORIGIN_PIPELINE || !statics.projects[p.src[row]]?.affordable) continue;
    wholeLoaded(row, 'held', p.held[row]);
    wholeLoaded(row, 'paid', p.paid[row]);
    recorded.push(row);
    // E7: with no condition, finance or none.
    p.granted[row] += p.paid[row];
  }
  const fin = frame.finance;
  if (!fin) return;
  const money = moneyOf(world);
  const day = statics.asOf;
  const made: LedgerEvent[] = [];
  const ctx = initCtx(world, statics, frame, {
    event: out.event,
    ledger: out.ledger ? (e) => made.push(e) : undefined
  });
  const weights = recordedCityWeights(fin, day);
  const closing = closingOf(fin);
  const progIndex = new Map(fin.programmes.map((g, i) => [g.id, i]));
  const poolIndex = new Map(fin.pools.map((d, i) => [d.id, i]));
  const awardedProgs = (row: number, pools: readonly string[]): number[] => {
    const progs: number[] = [];
    for (const id of pools) {
      const q = poolIndex.get(id);
      if (q === undefined) {
        throw new Error(`initPools: row ${row}'s award names pool ${id}, which the frame lacks`);
      }
      if (fin.round?.[q] !== 1) {
        throw new Error(`initPools: row ${row}'s award names pool ${id}, a balance pool`);
      }
      progs.push(...inForceOf(fin, q, day));
    }
    return progs;
  };
  for (const row of recorded) {
    const rec = statics.projects[p.src[row]].affordable!;
    const awarded = awardedProgs(row, rec.awarded);
    if (p.fin[row] >= FIN_BUILDING) {
      const ids = new Set(awarded);
      if (p.backing[row] === BACKING_CITY) {
        for (const q of cityTierPools(fin)) for (const g of inForceOf(fin, q, day)) ids.add(g);
      }
      for (const g of [...ids].sort((a, b) => a - b)) {
        noteProgramme(world, fin, row, fin.programmes[g].id);
      }
      continue;
    }
    const held = p.held[row];
    if (held > 0) {
      if (weights.length === 0) {
        throw new Error(
          `initPools: row ${row} holds ${held} of City money and no City grant programme is in force on the dataset date`
        );
      }
      for (const s of splitCity(money, fin, held, false, weights)!) {
        const q = rowOfPool(money, fin.pools[s.pool].id);
        book(ctx, row, day, s.prog, grantOf(s.dollars), q);
      }
    }
    if (awarded.length > 0) {
      // E3: the set an application in the run is priced over.
      const set = [...new Set([...closing, ...heldOf(ctx, row), ...awarded])].sort((a, b) => a - b);
      const { parts } = priceRow(ctx, row, set);
      const want = new Set(awarded);
      // An awarded pool is a round pool: no balance row, no second booking over the City split.
      for (const part of parts) if (want.has(part.programme)) bookRound(ctx, row, day, part);
    }
    if (out.ledger && made.length > 0) {
      const at = (e: LedgerEvent) => progIndex.get(e.programme ?? '') ?? fin.programmes.length;
      made.sort((a, b) => at(a) - at(b));
      for (const e of made) out.ledger(e);
      made.length = 0;
    }
  }
}

/** The world's row of balance pool `id`; -1 for a round pool (it has none). */
export function rowOfPool(money: MoneyPools, id: string): number {
  return money.id.indexOf(id);
}

/** System 2: the frame's arrivals to balance pools. */
export function arrive(ctx: StepCtx): void {
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const ledger = ctx.out.ledger;
  for (const a of fin.arrivals) {
    if (a.dollars === 0) continue;
    const id = fin.pools[a.pool].id;
    const q = rowOfPool(money, id);
    if (q < 0) continue;
    money.received[q] += a.dollars;
    if (ledger) ledger({ day: a.day, pool: id, programme: null, kind: 'in', dollars: a.dollars });
  }
}

/** The dollars balance pool `pool` (frame index) holds free. */
export function availableOf(ctx: StepCtx, pool: number): Dollars {
  const def = ctx.frame.finance!.pools[pool];
  const money = moneyOf(ctx.world);
  const q = rowOfPool(money, def.id);
  if (q < 0)
    throw new RangeError(`availableOf: pool ${def.id} is a round pool and holds no balance`);
  return freeIn(money, def.leverage, q);
}

/** A City-tier balance pool with its grant programmes and their shares' sum. */
type CityWeight = { pool: number; weight: number; progs: number[] };

/** The City-tier balance pools in the pot, in frame order, each with its grant programmes on offer and their shares' sum. */
export function cityWeights(
  fin: FinanceFrame
): { pool: number; weight: number; progs: number[] }[] {
  const out: { pool: number; weight: number; progs: number[] }[] = [];
  for (let p = 0; p < fin.pools.length; p++) {
    if (fin.round?.[p] === 1 || !isCityTier(fin.pools[p].kind)) continue;
    const progs: number[] = [];
    let weight = 0;
    for (const g of offeredOf(fin, p)) {
      const inst = fin.programmes[g].instrument;
      if (inst.kind !== 'grant') continue;
      progs.push(g);
      weight += inst.share;
    }
    if (weight > 0) out.push({ pool: p, weight, progs });
  }
  return out;
}

/** The dollars the City tier's balance pools hold free together, a pool below 0 counting as 0. */
export function cityPot(ctx: StepCtx): Dollars {
  let pot = 0;
  for (const w of cityWeights(ctx.frame.finance!)) {
    pot += Math.max(0, Math.floor(availableOf(ctx, w.pool)));
  }
  return pot;
}

/** The booking columns, grown together. */
const BOOKING_COLS = [
  'mRow', 'mProg', 'mPool', 'mInstr', 'mGrant', 'mLent', 'mReserve', 'mGuaranteed'
] as const; // prettier-ignore
type BookingCol = MoneyPools[(typeof BOOKING_COLS)[number]];

/** Makes every booking column hold at least `rows` rows, doubling capacity (`funding/columns.ts` grow). */
function grow(money: MoneyPools, rows: number): void {
  const cols = money as unknown as Record<string, BookingCol>;
  const have = cols[BOOKING_COLS[0]].length;
  if (rows <= have) return;
  const cap = Math.max(rows, have * 2, BOOKING_ROWS);
  for (const name of BOOKING_COLS) {
    const c = cols[name];
    if (Array.isArray(c)) {
      while (c.length < cap) c.push('');
    } else {
      const next = new (c.constructor as new (n: number) => Exclude<BookingCol, string[]>)(cap);
      next.set(c);
      cols[name] = next;
    }
  }
}

/** A booking's `mInstr` for a grant: today's codes (`funding/columns.ts`). */
export const INSTR_GRANT = 0;
/** A booking's `mInstr` for a loan. */
export const INSTR_LOAN = 1;
/** A booking's `mInstr` for a guarantee. */
export const INSTR_GUARANTEE = 2;

/** A booking's four amounts. */
type Amounts = Omit<Part, 'programme'>;

/** The free dollars of the balance pool at world row `q`: today's rule, with no lapse. */
function freeIn(money: MoneyPools, leverage: number, q: number): Dollars {
  return (
    leverage * money.received[q] -
    money.committed[q] -
    money.spentGrant[q] -
    money.outLoan[q] -
    money.lostLoan[q] -
    money.lostGuarantee[q]
  );
}

/** Splits whole `dollars` over `weights` in proportion, the remainder to the largest fractions (`rules/funding.ts` splitWhole). */
function splitWhole(dollars: number, weights: readonly number[]): number[] {
  let sum = 0;
  for (const w of weights) sum += w;
  if (sum === 0) return weights.map(() => 0);
  const out = weights.map((w) => Math.floor((dollars * w) / sum));
  const frac = weights.map((w, k) => (dollars * w) / sum - out[k]);
  let left = dollars - out.reduce((a, b) => a + b, 0);
  while (left > 0) {
    let best = 0;
    for (let k = 1; k < out.length; k++) if (frac[k] > frac[best]) best = k;
    out[best]++;
    frac[best] = -1;
    left--;
  }
  return out;
}

/**
 * `dollars` split over the City tier: by pool in proportion to the shares on offer, a short pool
 * giving what it holds and the rest split again (`splitPot`), then within a pool by its
 * programmes' shares. Only the programmes given dollars, in frame programme order. Null when
 * `capped` and the pot is short; uncapped, the parts by weight. `pools` are the weights split
 * over: those on offer by default, `recordedCityWeights` for a recorded commitment.
 */
function splitCity(
  money: MoneyPools,
  fin: FinanceFrame,
  dollars: Dollars,
  capped: boolean,
  pools: CityWeight[] = cityWeights(fin)
): { prog: number; pool: number; dollars: number }[] | null {
  const parts = splitWhole(
    dollars,
    pools.map((w) => w.weight)
  );
  const caps = pools.map((w) => {
    const def = fin.pools[w.pool];
    return Math.max(0, Math.floor(freeIn(money, def.leverage, rowOfPool(money, def.id))));
  });
  const pay = splitPot(parts, caps) ?? (capped ? null : parts);
  if (!pay) return null;
  const out: { prog: number; pool: number; dollars: number }[] = [];
  pools.forEach((w, k) => {
    const shares = w.progs.map((g) => {
      const inst = fin.programmes[g].instrument;
      return inst.kind === 'grant' ? inst.share : 0;
    });
    splitWhole(pay[k], shares).forEach((d, i) => {
      if (d > 0) out.push({ prog: w.progs[i], pool: w.pool, dollars: d });
    });
  });
  if (capped) {
    // No City grant programme on offer gives an empty split: the pot holds nothing for it.
    let sum = 0;
    for (const o of out) sum += o.dollars;
    if (sum !== dollars) return null;
  }
  return out.sort((a, b) => a.prog - b.prog);
}

/** The booking of (`row`, programme id `prog`); -1 when none. */
function bookingOf(money: MoneyPools, row: number, prog: string): number {
  for (let k = 0; k < money.mN; k++) if (money.mRow[k] === row && money.mProg[k] === prog) return k;
  return -1;
}

/** Books `amounts` of programme `prog` (pool `pool`) to `row`, merging into its existing booking. */
function addBooking(
  money: MoneyPools,
  row: number,
  prog: string,
  pool: string,
  instr: number,
  amounts: Amounts
): void {
  let k = bookingOf(money, row, prog);
  if (k < 0) {
    grow(money, money.mN + 1);
    k = money.mN++;
    money.mRow[k] = row;
    money.mProg[k] = prog;
    money.mPool[k] = pool;
    money.mInstr[k] = instr;
    money.mGrant[k] = 0;
    money.mLent[k] = 0;
    money.mReserve[k] = 0;
    money.mGuaranteed[k] = 0;
  }
  money.mGrant[k] += amounts.granted;
  money.mLent[k] += amounts.lent;
  money.mReserve[k] += amounts.reserve;
  money.mGuaranteed[k] += amounts.guaranteed;
}

/** Removes booking `k`, keeping the others in booking order. */
function dropBooking(money: MoneyPools, k: number): void {
  const cols = money as unknown as Record<string, BookingCol>;
  for (const name of BOOKING_COLS) {
    const c = cols[name];
    if (Array.isArray(c)) {
      for (let i = k; i < money.mN - 1; i++) c[i] = c[i + 1];
    } else c.copyWithin(k, k + 1, money.mN);
  }
  money.mN--;
  money.mProg[money.mN] = '';
  money.mPool[money.mN] = '';
}

/** The bookings of `row`, in booking order. */
function bookingsOf(money: MoneyPools, row: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < money.mN; k++) if (money.mRow[k] === row) out.push(k);
  return out;
}

/** Frame programme index of each id; an id the frame no longer has sorts after, in its old order. */
function inFrameOrder(fin: FinanceFrame, ids: string[]): string[] {
  const at = (id: string) => {
    const g = fin.programmes.findIndex((p) => p.id === id);
    return g < 0 ? fin.programmes.length : g;
  };
  return ids
    .map((id, i) => ({ id, i, g: at(id) }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((x) => x.id);
}

/** Adds programme `id` to `row`'s programmes, kept in frame programme order. */
function noteProgramme(world: World, fin: FinanceFrame, row: number, id: string): void {
  const p = world.projects;
  const ids = p.programmes[row] ? p.programmes[row].split(',') : [];
  if (ids.includes(id)) return;
  ids.push(id);
  p.programmes[row] = inFrameOrder(fin, ids).join(',');
}

/** The instrument code of a programme. */
function instrOf(fin: FinanceFrame, g: number): number {
  const kind = fin.programmes[g].instrument.kind;
  return kind === 'grant' ? INSTR_GRANT : kind === 'loan' ? INSTR_LOAN : INSTR_GUARANTEE;
}

/** The dollars a booking commits: its grant, its loan or its guarantee's reserve (`funding/pools.ts`). */
function commitOf(instr: number, a: Amounts): Dollars {
  return instr === INSTR_GRANT ? a.granted : instr === INSTR_LOAN ? a.lent : a.reserve;
}

/** Throws unless `dollars` is a whole number of dollars, 0 or more. */
function whole(name: string, dollars: Dollars): void {
  if (!Number.isInteger(dollars) || dollars < 0) {
    throw new RangeError(`${name}: ${dollars} is not a whole number of dollars`);
  }
}

/**
 * Books one programme's part to `row`: the booking, the row's programmes, granted, lent and
 * guaranteed, and, at balance pool row `q` (-1 for none), the committed dollars, with a commit
 * ledger event. Nothing for a part of 0 dollars.
 */
function book(ctx: StepCtx, row: number, day: Day, g: number, a: Amounts, q: number): void {
  if (a.granted === 0 && a.lent === 0 && a.reserve === 0 && a.guaranteed === 0) return;
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const prog = fin.programmes[g];
  const instr = instrOf(fin, g);
  addBooking(money, row, prog.id, prog.pool, instr, a);
  const p = ctx.world.projects;
  p.granted[row] += a.granted;
  p.lent[row] += a.lent;
  p.guaranteed[row] += a.guaranteed;
  noteProgramme(ctx.world, fin, row, prog.id);
  const commit = commitOf(instr, a);
  if (commit === 0) return;
  if (q >= 0) money.committed[q] += commit;
  ctx.out.ledger?.({ day, pool: prog.pool, programme: prog.id, kind: 'commit', dollars: commit });
}

const grantOf = (dollars: number): Amounts => ({
  granted: dollars,
  lent: 0,
  reserve: 0,
  guaranteed: 0
});

/** Holds `dollars` of the City tier for `row`. Throws when the pot is short. */
export function commitCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): void {
  whole('commitCity', dollars);
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const split = splitCity(money, fin, dollars, true);
  if (!split) throw new Error(`commitCity: the City pot holds less than ${dollars} for row ${row}`);
  for (const s of split) {
    const q = rowOfPool(money, fin.pools[s.pool].id);
    book(ctx, row, day, s.prog, grantOf(s.dollars), q);
  }
  const p = ctx.world.projects;
  p.held[row] += dollars;
  money.gapDollars += dollars + p.paid[row];
  money.gapHomes += p.units[row];
}

/** Pays `dollars` from the City tier to `row` as a grant spent on `day`. False, and nothing paid, when the pot is short. */
export function payCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): boolean {
  whole('payCity', dollars);
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const split = splitCity(money, fin, dollars, true);
  if (!split) return false;
  const ledger = ctx.out.ledger;
  for (const s of split) {
    const prog = fin.programmes[s.prog];
    const q = rowOfPool(money, prog.pool);
    money.committed[q] += s.dollars;
    ledger?.({ day, pool: prog.pool, programme: prog.id, kind: 'commit', dollars: s.dollars });
    money.committed[q] -= s.dollars;
    money.spentGrant[q] += s.dollars;
    ledger?.({ day, pool: prog.pool, programme: prog.id, kind: 'spend', dollars: s.dollars });
  }
  const p = ctx.world.projects;
  p.paid[row] += dollars;
  p.granted[row] += dollars;
  return true;
}

/** Returns `dollars` of `row`'s held City money to the pools they were held in. Throws above its `held`. */
export function releaseCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): void {
  whole('releaseCity', dollars);
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const p = ctx.world.projects;
  if (dollars > p.held[row]) {
    throw new Error(`releaseCity: ${dollars} is above row ${row}'s held ${p.held[row]}`);
  }
  if (dollars === 0) return;
  const kindOf = new Map(fin.pools.map((d) => [d.id, d.kind]));
  const city = bookingsOf(money, row).filter((k) => {
    const kind = kindOf.get(money.mPool[k]);
    return money.mInstr[k] === INSTR_GRANT && kind !== undefined && isCityTier(kind);
  });
  const order = inFrameOrder(
    fin,
    city.map((k) => money.mProg[k])
  );
  city.sort((a, b) => order.indexOf(money.mProg[a]) - order.indexOf(money.mProg[b]));
  const grants = city.map((k) => money.mGrant[k]);
  if (grants.reduce((a, b) => a + b, 0) < dollars) {
    throw new Error(`releaseCity: row ${row}'s City bookings hold less than ${dollars}`);
  }
  const cuts = splitWhole(dollars, grants);
  const ledger = ctx.out.ledger;
  const drop: number[] = [];
  city.forEach((k, i) => {
    const cut = cuts[i];
    if (cut === 0) return;
    money.mGrant[k] -= cut;
    money.committed[rowOfPool(money, money.mPool[k])] -= cut;
    ledger?.({
      day,
      pool: money.mPool[k],
      programme: money.mProg[k],
      kind: 'release',
      dollars: cut
    });
    if (
      money.mGrant[k] === 0 &&
      money.mLent[k] === 0 &&
      money.mReserve[k] === 0 &&
      money.mGuaranteed[k] === 0
    ) {
      drop.push(k);
    }
  });
  for (const k of drop.sort((a, b) => b - a)) dropBooking(money, k);
  p.held[row] -= dollars;
  money.gapDollars -= dollars;
  p.granted[row] -= dollars;
}

/** Books a balance pool's programme outside the City tier to `row`. Throws when its pool is short. */
export function bookPart(ctx: StepCtx, row: number, day: Day, part: Part): void {
  const fin = ctx.frame.finance!;
  const prog = fin.programmes[part.programme];
  const p = fin.pools.findIndex((d) => d.id === prog.pool);
  if (p < 0) throw new Error(`bookPart: programme ${prog.id} names no pool of the frame`);
  if (fin.round?.[p] === 1) throw new Error(`bookPart: ${prog.id} is a round pool's programme`);
  if (isCityTier(fin.pools[p].kind)) {
    throw new Error(`bookPart: ${prog.id} is the City tier's (commitCity books it)`);
  }
  if (part.granted === 0 && part.lent === 0 && part.reserve === 0 && part.guaranteed === 0) return;
  const commit = commitOf(instrOf(fin, part.programme), part);
  if (commit > 0 && commit > availableOf(ctx, p)) {
    throw new Error(`bookPart: pool ${prog.pool} holds less than ${commit} for ${prog.id}`);
  }
  book(ctx, row, day, part.programme, part, rowOfPool(moneyOf(ctx.world), prog.pool));
}

/** Books a round programme's award to `row`. */
export function bookRound(ctx: StepCtx, row: number, day: Day, part: Part): void {
  const fin = ctx.frame.finance!;
  const prog = fin.programmes[part.programme];
  const p = fin.pools.findIndex((d) => d.id === prog.pool);
  if (p < 0 || fin.round?.[p] !== 1) {
    throw new Error(`bookRound: ${prog.id} is not a round pool's programme`);
  }
  book(ctx, row, day, part.programme, part, -1);
}

/** The kinds of ledger event a stage event writes, and their order within one call (`funding/pools.ts`). */
type Later = 'spend' | 'repay' | 'release';
const ORDER: Record<Later, number> = { spend: 0, repay: 1, release: 3 };

/** One money event of a stage event, before it is written. */
interface Made {
  order: number;
  prog: number;
  pool: string;
  programme: string;
  kind: Later;
  dollars: number;
}

/**
 * The money an affordable row's stage event moves: at construction its grants spent and its loans
 * lent, its held to 0; at completion its loans repaid, its guarantees' reserves released and its
 * bookings dropped. A round pool's booking writes its events and moves no balance.
 */
export function moneyOnEvent(ctx: StepCtx, e: WorldEvent): void {
  const atConstruction = e.kind === 'enter' && e.stage === 'construction';
  const atCompletion = e.kind === 'end' && e.how === 'complete';
  if (!atConstruction && !atCompletion) return;
  const money = moneyOf(ctx.world);
  const ks = bookingsOf(money, e.row);
  if (ks.length === 0) return;
  const fin = ctx.frame.finance;
  const progIndex = new Map(fin ? fin.programmes.map((g, i) => [g.id, i]) : []);
  const made: Made[] = [];
  const make = (k: number, kind: Later, dollars: number): void => {
    if (dollars === 0) return;
    const q = rowOfPool(money, money.mPool[k]);
    if (q >= 0) {
      const instr = money.mInstr[k];
      if (kind === 'spend') {
        money.committed[q] -= dollars;
        if (instr === INSTR_GRANT) money.spentGrant[q] += dollars;
        else money.outLoan[q] += dollars;
      } else if (kind === 'repay') money.outLoan[q] -= dollars;
      else money.committed[q] -= dollars;
    }
    made.push({
      order: ORDER[kind],
      prog: progIndex.get(money.mProg[k]) ?? -1,
      pool: money.mPool[k],
      programme: money.mProg[k],
      kind,
      dollars
    });
  };
  for (const k of ks) {
    const instr = money.mInstr[k];
    if (atConstruction) {
      if (instr === INSTR_GRANT) make(k, 'spend', money.mGrant[k]);
      else if (instr === INSTR_LOAN) make(k, 'spend', money.mLent[k]);
    } else if (instr === INSTR_LOAN) make(k, 'repay', money.mLent[k]);
    else if (instr === INSTR_GUARANTEE) make(k, 'release', money.mReserve[k]);
  }
  if (atConstruction) ctx.world.projects.held[e.row] = 0;
  else for (let i = ks.length - 1; i >= 0; i--) dropBooking(money, ks[i]);
  const ledger = ctx.out.ledger;
  if (!ledger) return;
  made.sort((x, y) => x.order - y.order || x.prog - y.prog);
  for (const x of made) {
    ledger({ day: e.day, pool: x.pool, programme: x.programme, kind: x.kind, dollars: x.dollars });
  }
}
