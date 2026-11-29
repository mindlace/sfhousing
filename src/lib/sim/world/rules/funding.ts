/**
 * Public money in the engine: inflow arrivals (F5), the pipeline statement (spec 4.13) and the
 * finance input check (spec 4.2). Pure.
 */
import type { Day } from '$lib/timelapse/time';
import type {
  Inflow,
  Pool,
  PoolKind,
  Programme,
  ProjectKind,
  Provenance
} from '$lib/timelapse/types';
import {
  CERTAIN_TOLERANCE,
  fundBundle,
  isCertain,
  oddsShift,
  projectDollars,
  uncoveredPerHome,
  type BundleFunding,
  type Prototype
} from '../../finance';
import { isCityTier } from '../../finance/instruments';
import { dayOf } from '../dates';
import type { SimInput } from '../input/types';

/** `keyDay` of a latent that never starts, and the bound every later day compares equal to. */
export const NEVER_KEY_DAY = 268_435_456; // 2^28
const RANK_LIMIT = 524_288; // 2^19
const KEY_DAY_SCALE = 1_048_576; // 2^20

const MS_PER_DAY = 86400000;

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * The days `inflow` arrives, ascending, within `asOf <= day <= horizon`. A yearly inflow arrives
 * on `from` and on the same UTC month and day of each later year (29 February becomes 28 February
 * in a common year), up to `to` inclusive.
 */
export function inflowArrivals(inflow: Inflow, asOf: Day, horizon: Day): Day[] {
  if (inflow.kind === 'once') {
    return inflow.day >= asOf && inflow.day <= horizon ? [inflow.day] : [];
  }
  const last = inflow.to === null ? horizon : Math.min(inflow.to, horizon);
  const start = new Date(inflow.from * MS_PER_DAY);
  const y0 = start.getUTCFullYear();
  const m = start.getUTCMonth() + 1;
  const d = start.getUTCDate();
  const out: Day[] = [];
  for (let y = y0; ; y++) {
    const day = m === 2 && d === 29 && !isLeap(y) ? dayOf(y, 2, 28) : dayOf(y, m, d);
    if (day > last) break;
    if (day >= asOf) out.push(day);
  }
  return out;
}

export const PIPELINE_FUNDED: Provenance = {
  tier: 4,
  label: 'Projects already in the pipeline are taken as funded',
  sources: [],
  method:
    'The simulation’s funding pools pay only for projects that start after the data date. ' +
    'Projects already in the pipeline are assumed to have their funding already, outside the ' +
    'pools, so the pools start with nothing committed: money the City has already committed to ' +
    'them is not subtracted. This overstates what the pools can fund in the first years.'
};

type Finance = NonNullable<SimInput['finance']>;

/** The coverage level: coverage counted up to 1, with `isCertain`'s tolerance (spec, Terms). */
export function coverageLevel(c: number): number {
  return isCertain(c) ? 1 : c;
}

/**
 * The odds shift of a priced bundle, its grant-equivalent capped at the uncovered cost: coverage
 * above 1 shifts as coverage 1, so a fully funded project starts at the ordinary odds at full
 * coverage and more loan beyond it raises them no further (funding award rule, R2's rider).
 * `oddsShift` itself does not cap.
 */
export function cappedShift(
  priced: BundleFunding,
  kind: ProjectKind,
  p: Prototype,
  slope: number
): number {
  return oddsShift(Math.min(priced.grantEquivalent, uncoveredPerHome(kind, p)), kind, p, slope);
}

/** x is below y when `x < y - CERTAIN_TOLERANCE`. */
export function below(x: number, y: number): boolean {
  return x < y - CERTAIN_TOLERANCE;
}

// How a short pool is judged (money-limited P2), by `poolRuleOf`.
export const POOL_DROPS = 0; // City tier, state streams, every added pool: a short one is dropped
export const POOL_WAITS_ON_GRANT = 1; // a baseline bank pool: waits when it holds a set's grant
export const POOL_REQUIRED = 2; // baseline federal: a short one keeps the row waiting

/**
 * How a short pool is judged (P2). A pool is baseline when its id does not start `u-`: every
 * added pool and programme id starts `u-` (`levers/finance.ts`), and an added pool, whatever its
 * kind, takes the City grant test. Only the baseline federal pool is required; a state stream's
 * pool is not (sec-design-state-awards): the award rule takes one stream's award or none
 * (`awardSet`), and a short one is dropped.
 */
export function poolRuleOf(pool: Pool): 0 | 1 | 2 {
  if (pool.id.startsWith('u-') || isCityTier(pool.kind) || pool.kind === 'state') return POOL_DROPS;
  if (pool.kind === 'federal') return POOL_REQUIRED;
  return POOL_WAITS_ON_GRANT;
}

/**
 * Whether `pool` is a state stream's pool (sec-design-state-awards): a baseline pool (id not
 * `u-`) of kind `state`. The funding data compiles each stream to a pool of its own, in the order
 * it lists the streams, so the pools' order is the streams' order.
 */
export function isStreamPool(pool: Pool): boolean {
  return pool.kind === 'state' && !pool.id.startsWith('u-');
}

/**
 * The state award pool index of each programme, by programme: an affordable grant programme on
 * a pool of kind `state`, the dataset's stream (`isStreamPool`) or one a policy adds (id `u-`);
 * -1 otherwise (sec-design-state-awards, sec-design-state-bond). Each such programme is a state
 * award of its own, and an application takes at most one, trying them by pool index, then by
 * programme index (`stateAwardBefore`): the dataset's pools and programmes come before every
 * added one, and added ones follow in the policy's order (`buildFinance`, `moneyOrder`), so the
 * dataset's streams are tried in their listed order, then a policy's grants. A market programme
 * is never a state award: only an affordable application takes one.
 */
export function streamPoolsOf(
  pools: readonly Pool[],
  programmes: readonly Programme[]
): Int32Array {
  const at = new Map(pools.map((p, q) => [p.id, q]));
  return Int32Array.from(programmes, (g) => {
    const q = at.get(g.pool);
    return q !== undefined &&
      g.reach === 'affordable' &&
      g.instrument.kind === 'grant' &&
      pools[q].kind === 'state'
      ? q
      : -1;
  });
}

/** Whether state award programme `a` is tried before `b`: by pool index, then programme index. */
function stateAwardBefore(streamPool: Int32Array, a: number, b: number): boolean {
  return streamPool[a] < streamPool[b] || (streamPool[a] === streamPool[b] && a < b);
}

/**
 * The programmes of `items` (indices into `programmes`) left when only the first state award
 * among them is kept (sec-design-state-awards: one programme's award): every other state award
 * programme is left out. The page's preview prices this, an application served with every pool
 * full.
 */
export function firstStreamOnly(streamPool: Int32Array, items: readonly number[]): number[] {
  let first = -1;
  for (const g of items)
    if (streamPool[g] >= 0 && (first < 0 || stateAwardBefore(streamPool, g, first))) first = g;
  return items.filter((g) => streamPool[g] < 0 || g === first);
}

/** Whether a kept set of coverage `coverage` is awarded: full coverage when affordable (P2). */
export function passesAward(kind: ProjectKind, coverage: number): boolean {
  return kind === 'affordable' ? isCertain(coverage) : coverageLevel(coverage) > 0;
}

/**
 * The required grants of `kind` among `programmes`, as indices, ascending: the baseline (not
 * `u-`) grant programmes of that reach on a required pool.
 */
export function requiredGrantsOf(
  pools: readonly Pool[],
  programmes: readonly Programme[],
  kind: ProjectKind
): number[] {
  const rule = new Map(pools.map((p) => [p.id, poolRuleOf(p)]));
  const out: number[] = [];
  programmes.forEach((g, i) => {
    if (
      g.reach === kind &&
      g.instrument.kind === 'grant' &&
      !g.id.startsWith('u-') &&
      rule.get(g.pool) === POOL_REQUIRED
    ) {
      out.push(i);
    }
  });
  return out;
}

/**
 * The share of the uncovered cost the required grants of `kind` whose ids are not in `offered`
 * would pay, held to 1: `fundBundle`'s `requiredAbsentShare`, so the City never stands in for
 * them (P2). Only the baseline federal grant is required, so a state award is never held back. The award rule passes the ids of the set it prices; the page's coverage preview the
 * ids of the programmes offered on a day.
 */
export function requiredAbsentShare(
  pools: readonly Pool[],
  programmes: readonly Programme[],
  offered: ReadonlySet<string>,
  kind: ProjectKind
): number {
  let share = 0;
  for (const i of requiredGrantsOf(pools, programmes, kind)) {
    const g = programmes[i];
    if (!offered.has(g.id) && g.instrument.kind === 'grant') share += g.instrument.share;
  }
  return Math.min(1, share);
}

export interface FinanceIndex {
  finance: Finance;
  /** pool id to pool index */
  poolOf: Map<string, number>;
  /** programme index to pool index */
  progPool: Int32Array;
  progPoolKind: PoolKind[];
  /** by pool: the `finance.off` spans, sorted by `from`; a null `to` is Infinity */
  offSpans: [Day, Day][][];
  /**
   * `fundBundle` of the programmes `set` (ascending indices) for a project of `kind` priced as
   * `proto`, memoised by kind, prototype (market) or cost multiple (affordable) and set. An
   * affordable set holding programmes of more than one state stream prices only the first
   * stream's (sec-design-state-awards: at most one state award); the others' items are 0. A market
   * prototype is one priced object per (PriceKey, price step) (`optionPrototype`), so the market
   * memo keys on both; affordable pricing reads only `costMultiple ?? 1`, so it keys on that. The
   * share of the required grants absent from `set` is held back from the City
   * (`requiredAbsentShare`, P2); it depends only on kind and set. The result is shared: never
   * mutate it.
   */
  price(kind: ProjectKind, set: readonly number[], proto: Prototype): BundleFunding;
  /** by pool index: `poolRuleOf` */
  poolRule: Uint8Array;
  /** by programme index: 1 when the programme is a grant */
  progGrant: Uint8Array;
  /** Baseline grant programmes of each reach on a required pool, ascending. */
  requiredGrants: Record<ProjectKind, number[]>;
  /** by programme index: its state stream's pool index (`streamPoolsOf`), else -1 */
  streamPool: Int32Array;
  /** by pool index: 1 when it is a state stream's pool */
  isStream: Uint8Array;
  /** by programme index: 1 for a City-tier grant (a grant on a pool `isCityTier`), the one pot of P1 */
  cityGrant: Uint8Array;
}

const indexes = new WeakMap<Finance, FinanceIndex>();

/** Each priced prototype's memo key: its id and a number unique to the object. */
const protoKeys = new WeakMap<Prototype, string>();
let protoCount = 0;
function protoKeyOf(p: Prototype): string {
  let key = protoKeys.get(p);
  if (key === undefined) protoKeys.set(p, (key = `${p.id}#${protoCount++}`));
  return key;
}

/** `r`, priced over `priced` (a subsequence of `set`), with a 0 item for each member left out. */
function spread(
  r: BundleFunding,
  set: readonly number[],
  priced: readonly number[]
): BundleFunding {
  const items: BundleFunding['items'] = [];
  let k = 0;
  for (const g of set) {
    if (k < priced.length && priced[k] === g) items.push(r.items[k++]);
    else items.push({ grantEquivalent: 0, granted: 0, lent: 0, guaranteed: 0, reserve: 0 });
  }
  return { ...r, items };
}

export function financeIndexOf(finance: Finance): FinanceIndex {
  const hit = indexes.get(finance);
  if (hit) return hit;
  const poolOf = new Map<string, number>();
  finance.pools.forEach((p, i) => poolOf.set(p.id, i));
  const progPool = new Int32Array(finance.programmes.length);
  const progPoolKind: PoolKind[] = [];
  finance.programmes.forEach((g, i) => {
    const q = poolOf.get(g.pool)!;
    progPool[i] = q;
    progPoolKind.push(finance.pools[q].kind);
  });
  const offSpans: [Day, Day][][] = finance.pools.map(() => []);
  for (const o of finance.off) {
    offSpans[poolOf.get(o.pool)!].push([o.from, o.to === null ? Infinity : o.to]);
  }
  for (const spans of offSpans) spans.sort((a, b) => a[0] - b[0]);
  const poolRule = Uint8Array.from(finance.pools, poolRuleOf);
  const progGrant = Uint8Array.from(finance.programmes, (g) =>
    g.instrument.kind === 'grant' ? 1 : 0
  );
  const requiredGrants: Record<ProjectKind, number[]> = {
    affordable: requiredGrantsOf(finance.pools, finance.programmes, 'affordable'),
    market: requiredGrantsOf(finance.pools, finance.programmes, 'market')
  };
  const streamPool = streamPoolsOf(finance.pools, finance.programmes);
  const isStream = Uint8Array.from(finance.pools, (p) => (isStreamPool(p) ? 1 : 0));
  const cityGrant = Uint8Array.from(finance.programmes, (g, i) =>
    g.instrument.kind === 'grant' && isCityTier(progPoolKind[i]) ? 1 : 0
  );

  const memo = new Map<string, BundleFunding>();
  const byArray = new WeakMap<readonly number[], Map<string, BundleFunding>>();
  const index: FinanceIndex = {
    finance,
    poolOf,
    progPool,
    progPoolKind,
    offSpans,
    poolRule,
    progGrant,
    requiredGrants,
    streamPool,
    isStream,
    cityGrant,
    price(kind, set, proto) {
      // first by the array itself (the engine passes the same bundle arrays again and again),
      // then by its contents
      const sub = kind === 'market' ? protoKeyOf(proto) : `~affordable*${proto.costMultiple ?? 1}`;
      let byArr = byArray.get(set);
      if (byArr === undefined) {
        byArr = new Map();
        byArray.set(set, byArr);
      }
      const hit = byArr.get(sub);
      if (hit !== undefined) return hit;
      const key = `${kind}|${sub}|${set.join(',')}`;
      let r = memo.get(key);
      if (!r) {
        // One state award at most: only the first stream's programmes are priced.
        const priced = kind === 'affordable' ? firstStreamOnly(streamPool, set) : set;
        r = fundBundle(
          priced.map((g) => ({
            instrument: finance.programmes[g].instrument,
            poolKind: progPoolKind[g]
          })),
          kind,
          proto,
          finance.terms,
          {
            requiredAbsentShare:
              requiredGrants[kind].length === 0
                ? 0
                : requiredAbsentShare(
                    finance.pools,
                    finance.programmes,
                    new Set(set.map((g) => finance.programmes[g].id)),
                    kind
                  )
          }
        );
        if (priced.length !== set.length) r = spread(r, set, priced);
        memo.set(key, r);
      }
      byArr.set(sub, r);
      return r;
    }
  };
  indexes.set(finance, index);
  return index;
}

/** Whether `pool` is switched off on day `d`: the union of its `off` spans, `to` inclusive. */
export function isOff(f: FinanceIndex, pool: number, d: Day): boolean {
  for (const [from, to] of f.offSpans[pool]) {
    if (from > d) return false;
    if (d <= to) return true;
  }
  return false;
}

/** A programme is offered on `d` when it is active and its pool is not off. */
export function isOffered(f: FinanceIndex, prog: number, d: Day): boolean {
  const g = f.finance.programmes[prog];
  return g.from <= d && (g.to === null || d <= g.to) && !isOff(f, f.progPool[prog], d);
}

export interface Award {
  set: number[];
  priced: BundleFunding;
  /** whole dollars asked of each pool, by pool index; a pool asked 0 is absent */
  asks: Map<number, number>;
  /**
   * By position in `set`: the whole dollars a grant gives, a City-tier grant's part of the one pot
   * as the award splits it (`splitPot`). Absent (a hand-made award): `projectDollars(granted, units)`.
   */
  granted?: number[];
}

/**
 * The City tier's one pot (P1): `parts` (whole dollars, by City pool, in proportion to the pools'
 * weights) summing to the pot's ask, each pool holding at most `caps` (whole dollars). A pool
 * holding less than its part pays all it has and the pools that hold more pay what is left by
 * their weights, the step repeated until the pot is paid. The rest of a split is in whole
 * dollars, the remainder to the largest fractions, ties to the earlier pool. Null when the pools
 * together hold less than the pot.
 */
export function splitPot(parts: readonly number[], caps: readonly number[]): number[] | null {
  const n = parts.length;
  let total = 0;
  let held = 0;
  for (let k = 0; k < n; k++) {
    total += parts[k];
    held += caps[k];
  }
  if (held < total) return null;
  const pay: number[] = new Array(n).fill(0);
  const fixed: boolean[] = new Array(n).fill(false);
  let rest = total;
  for (;;) {
    let weight = 0;
    for (let k = 0; k < n; k++) if (!fixed[k]) weight += parts[k];
    if (weight === 0) break;
    let any = false;
    for (let k = 0; k < n; k++) {
      if (fixed[k] || !(caps[k] < (rest * parts[k]) / weight)) continue;
      pay[k] = caps[k];
      fixed[k] = true;
      any = true;
    }
    if (!any) break;
    rest = total;
    for (let k = 0; k < n; k++) if (fixed[k]) rest -= pay[k];
  }
  let weight = 0;
  for (let k = 0; k < n; k++) if (!fixed[k]) weight += parts[k];
  if (weight === 0) return rest === 0 ? pay : null;
  const frac: number[] = new Array(n).fill(-1);
  let paid = 0;
  for (let k = 0; k < n; k++) {
    if (fixed[k]) continue;
    const x = (rest * parts[k]) / weight;
    pay[k] = Math.min(caps[k], Math.floor(x));
    frac[k] = x - pay[k];
    paid += pay[k];
  }
  for (let left = rest - paid; left > 0; left--) {
    let best = -1;
    for (let k = 0; k < n; k++)
      if (frac[k] >= 0 && pay[k] < caps[k] && (best < 0 || frac[k] > frac[best])) best = k;
    if (best < 0) return null;
    pay[best]++;
    frac[best] = -1;
  }
  return pay;
}

/** Splits whole `dollars` over `weights` in proportion, the remainder to the largest fractions. */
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

/** True when `avail(q)` is less than `ask`. */
function isShort(avail: (pool: number) => number, q: number, ask: number): boolean {
  return avail(q) < ask;
}

/** What the programmes `set` ask of each pool for a project of `units` homes (spec 4.6). */
export function asksOf(
  f: FinanceIndex,
  kind: ProjectKind,
  set: readonly number[],
  proto: Prototype,
  units: number
): Map<number, number> {
  const priced = f.price(kind, set, proto);
  const asks = new Map<number, number>();
  set.forEach((g, i) => {
    const q = f.progPool[g];
    const it = priced.items[i];
    const dollars =
      projectDollars(it.granted, units) +
      projectDollars(it.lent, units) +
      projectDollars(it.reserve, units);
    if (dollars > 0) asks.set(q, (asks.get(q) ?? 0) + dollars);
  });
  return asks;
}

/** `potOf`'s reading of a set on the pools as they stand. */
interface Pot {
  /** The pools short, null when none is. */
  short: Set<number> | null;
  /** By pool: whole dollars of the set's programmes but its City-tier grants. */
  other: Map<number, number>;
  /** By pool: whole dollars of its City-tier grants at their parts (the price's split by weight). */
  part: Map<number, number>;
  /** By position in the set: whole dollars asked (granted + lent + reserve). */
  dollars: number[];
  /** The City pools of the set, in order of first appearance, and what each can pay of the pot. */
  cityPools: number[];
  caps: number[];
}

/**
 * The set's asks on the pools as `avail` gives them (P1, P2): a pool outside the City tier is
 * short when it holds less than it is asked. The City tier is one pot: it covers its grants' ask
 * when its pools together hold it, each pool able to pay what it holds beyond its other asks,
 * rounded down to whole dollars. A City pool is short when the pot is, or when it holds less than
 * its other asks; none is short for holding less than its part.
 */
function potOf(
  f: FinanceIndex,
  kind: ProjectKind,
  set: readonly number[],
  proto: Prototype,
  units: number,
  avail: (pool: number) => number
): Pot {
  const priced = f.price(kind, set, proto);
  const other = new Map<number, number>();
  const part = new Map<number, number>();
  const dollars: number[] = new Array(set.length);
  set.forEach((g, i) => {
    const q = f.progPool[g];
    const it = priced.items[i];
    const d =
      projectDollars(it.granted, units) +
      projectDollars(it.lent, units) +
      projectDollars(it.reserve, units);
    dollars[i] = d;
    if (d <= 0) return;
    const m = f.cityGrant[g] === 1 ? part : other;
    m.set(q, (m.get(q) ?? 0) + d);
  });
  const cityPools: number[] = [];
  const caps: number[] = [];
  let pot = 0;
  let held = 0;
  for (const [q, d] of part) {
    cityPools.push(q);
    const cap = Math.max(0, Math.floor(avail(q) - (other.get(q) ?? 0)));
    caps.push(cap);
    pot += d;
    held += cap;
  }
  const potShort = held < pot;
  let short: Set<number> | null = null;
  for (const [q, d] of other) if (isShort(avail, q, d)) (short ??= new Set()).add(q);
  if (potShort) for (const q of cityPools) (short ??= new Set()).add(q);
  return { short, other, part, dollars, cityPools, caps };
}

/**
 * Rounds of leaving out every programme of every short pool (`potOf`: outside the City tier a
 * pool is short when `avail(pool) < ask`; the City tier is one pot), until none is short or the
 * set is empty. `rounds` counts the rounds that removed pools. Pools are never added back. A
 * round whose short pools include a required pool, or a pool that waits on a grant holding a
 * grant of the set, stops there with `waits` (P2): the set is the one that round priced.
 */
export function leaveOut(
  bundle: readonly number[],
  kind: ProjectKind,
  proto: Prototype,
  units: number,
  avail: (pool: number) => number,
  f: FinanceIndex
): { set: number[]; rounds: number; waits: boolean } {
  // `bundle` itself while nothing is left out (never mutated; the price memo knows the array)
  let set = bundle as number[];
  let rounds = 0;
  while (set.length > 0) {
    const short = potOf(f, kind, set, proto, units, avail).short;
    if (!short) break;
    for (const q of short) {
      const rule = f.poolRule[q];
      if (rule === POOL_DROPS) continue;
      if (rule === POOL_REQUIRED || set.some((g) => f.progPool[g] === q && f.progGrant[g] === 1)) {
        return { set, rounds, waits: true };
      }
    }
    const gone = short;
    set = set.filter((g) => !gone.has(f.progPool[g]));
    rounds++;
  }
  return { set, rounds, waits: false };
}

/** The state award options of an affordable bundle (`streamOptionsOf`). */
interface StreamOptions {
  /** The state award programmes among the bundle's, in the order they are tried. */
  progs: number[];
  /** By `progs` entry: that programme's pool. */
  pools: number[];
  /** By `progs` entry: the bundle without the other state award programmes. */
  sets: number[][];
  /** The bundle without any state award programme. */
  none: number[];
}

/** Each finance index's stream options of a bundle array (bundles never mutate); null: none. */
const streamOptions = new WeakMap<FinanceIndex, WeakMap<readonly number[], StreamOptions | null>>();

/**
 * The state award options of affordable `bundle`: one per state award programme in it (each is
 * an award of its own, F1), tried by pool index, then programme index; null when it holds none.
 */
function streamOptionsOf(f: FinanceIndex, bundle: readonly number[]): StreamOptions | null {
  let byBundle = streamOptions.get(f);
  if (byBundle === undefined) streamOptions.set(f, (byBundle = new WeakMap()));
  const hit = byBundle.get(bundle);
  if (hit !== undefined) return hit;
  const sp = f.streamPool;
  const progs: number[] = [];
  for (const g of bundle) if (sp[g] >= 0 && !progs.includes(g)) progs.push(g);
  progs.sort((a, b) => sp[a] - sp[b] || a - b);
  let out: StreamOptions | null = null;
  if (progs.length > 0) {
    // Stable arrays: the price memo and `subsetOf` key on the array itself.
    const keep = (only: number): number[] => {
      let mask = 0;
      bundle.forEach((g, i) => {
        if (sp[g] < 0 || g === only) mask |= 1 << i;
      });
      return bundle.length <= 30
        ? subsetOf(bundle, mask)
        : bundle.filter((g) => sp[g] < 0 || g === only);
    };
    out = { progs, pools: progs.map((g) => sp[g]), sets: progs.map(keep), none: keep(-1) };
  }
  byBundle.set(bundle, out);
  return out;
}

/** Whole dollars `set` asks of pool `q` (as `asksOf` sums them), allocating nothing. */
function poolAsk(
  f: FinanceIndex,
  kind: ProjectKind,
  set: readonly number[],
  proto: Prototype,
  units: number,
  q: number
): number {
  const priced = f.price(kind, set, proto);
  let ask = 0;
  for (let j = 0; j < set.length; j++) {
    if (f.progPool[set[j]] !== q) continue;
    const it = priced.items[j];
    const dollars =
      projectDollars(it.granted, units) +
      projectDollars(it.lent, units) +
      projectDollars(it.reserve, units);
    if (dollars > 0) ask += dollars;
  }
  return ask;
}

/**
 * The state award of an application (sec-design-state-awards): at most one programme's, whole:
 * the first state award programme, by pool index then programme index (the dataset's streams in
 * listed order, then a policy's grants), whose pool can pay its award for all the homes. The set
 * is `bundle` without the other state award programmes, or without any when no pool can pay
 * (the City tier's gap is then larger by it). `pool` is the award's pool, -1 for none. A market
 * bundle, or one with no state award programme, is `bundle` itself.
 */
export function chooseStream(
  bundle: readonly number[],
  kind: ProjectKind,
  proto: Prototype,
  units: number,
  avail: (pool: number) => number,
  f: FinanceIndex
): { set: readonly number[]; pool: number } {
  if (kind !== 'affordable') return { set: bundle, pool: -1 };
  const o = streamOptionsOf(f, bundle);
  if (o === null) return { set: bundle, pool: -1 };
  for (let k = 0; k < o.progs.length; k++) {
    const q = o.pools[k];
    if (!isShort(avail, q, poolAsk(f, kind, o.sets[k], proto, units, q)))
      return { set: o.sets[k], pool: q };
  }
  return { set: o.none, pool: -1 };
}

/** Every pool full: what an application asks when every pool holds all it asks. */
export const FULL_MONEY = (): number => Infinity;

/**
 * True when the award rule could pass for an application whatever the pools held
 * (sec-design-city-last): false for one the City ceiling caps, or one whose required federal
 * programme is not offered. Such an application is passed over and never ends the City's
 * commitments. Monotone in `units` for an affordable bundle of one price.
 */
export function everAwardable(
  bundle: readonly number[],
  kind: ProjectKind,
  proto: Prototype,
  units: number,
  f: FinanceIndex
): boolean {
  return awardPasses(bundle, kind, proto, units, FULL_MONEY, f);
}

/**
 * The award rule (spec 4.6, amended 2026-11-25, R1; money-limited P2): take the state award
 * `chooseStream` gives (one stream's or none), leave out short pools that may be dropped, wait on
 * a short required pool or a short bank pool holding a grant of the set, then award what is left
 * iff it is not empty and `passesAward`: an affordable set at full coverage, a market set at a
 * level above 0. Null means it waits.
 */
export function awardSet(
  bundle: readonly number[],
  kind: ProjectKind,
  proto: Prototype,
  units: number,
  avail: (pool: number) => number,
  f: FinanceIndex
): Award | null {
  const chosen = chooseStream(bundle, kind, proto, units, avail, f).set;
  const { set, waits } = leaveOut(chosen, kind, proto, units, avail, f);
  if (waits || set.length === 0) return null;
  const priced = f.price(kind, set, proto);
  if (!passesAward(kind, priced.coverage)) return null;
  return { set, priced, ...potSplit(f, kind, set, proto, units, avail) };
}

/**
 * The asks and grants of kept `set`, none of its pools short (P1): each pool's asks as `asksOf`
 * sums them, but the City tier's, which is one pot split among its pools by `splitPot` on what
 * they hold now; a City pool's part goes to its City grants in proportion to their parts.
 */
function potSplit(
  f: FinanceIndex,
  kind: ProjectKind,
  set: readonly number[],
  proto: Prototype,
  units: number,
  avail: (pool: number) => number
): { asks: Map<number, number>; granted: number[] } {
  const pot = potOf(f, kind, set, proto, units, avail);
  const priced = f.price(kind, set, proto);
  const granted = set.map((_, i) => projectDollars(priced.items[i].granted, units));
  const pays = new Map<number, number>();
  if (pot.cityPools.length > 0) {
    const pay = splitPot(
      pot.cityPools.map((q) => pot.part.get(q)!),
      pot.caps
    );
    if (pay === null) throw new Error('awardSet: the City tier is short of a kept set');
    pot.cityPools.forEach((q, k) => {
      pays.set(q, pay[k]);
      const at: number[] = [];
      set.forEach((g, i) => {
        if (f.cityGrant[g] === 1 && f.progPool[g] === q && pot.dollars[i] > 0) at.push(i);
      });
      const split = splitWhole(
        pay[k],
        at.map((i) => pot.dollars[i])
      );
      at.forEach((i, j) => (granted[i] = split[j]));
    });
  }
  // A City grant priced at 0 grants 0; one whose pool pays nothing of the pot grants 0 too.
  set.forEach((g, i) => {
    if (f.cityGrant[g] === 1 && !(pot.dollars[i] > 0)) granted[i] = 0;
  });
  const asks = new Map<number, number>();
  set.forEach((g) => {
    const q = f.progPool[g];
    if (asks.has(q)) return;
    const d = (pot.other.get(q) ?? 0) + (pays.get(q) ?? 0);
    if (d > 0) asks.set(q, d);
  });
  return { asks, granted };
}

/**
 * `awardPasses` scratch, by pool: the summed ask outside the City tier, the summed City-tier ask,
 * a short pool's mark and a pool met mark (0 between calls).
 */
let passAsk = new Float64Array(16);
let passTier = new Float64Array(16);
let passShort = new Uint8Array(16);
let passSeen = new Uint8Array(16);
/** The kept subsets of a bundle array, by the bit mask of kept positions (bundles never mutate). */
const subsets = new WeakMap<readonly number[], Map<number, number[]>>();

/** The members of `bundle` at the positions set in `mask`; one array per (bundle, mask). */
function subsetOf(bundle: readonly number[], mask: number): number[] {
  let byMask = subsets.get(bundle);
  if (byMask === undefined) {
    byMask = new Map();
    subsets.set(bundle, byMask);
  }
  let set = byMask.get(mask);
  if (set === undefined) {
    set = bundle.filter((_, i) => (mask & (1 << i)) !== 0);
    byMask.set(mask, set);
  }
  return set;
}

/**
 * Exactly `awardSet(...) !== null` (no short pool keeps it waiting, the kept set is not empty and
 * it `passesAward`), without building the award: the serving probe of the grouped line's
 * bisection. Each round sums a pool's ask over the set in the order `asksOf` does (so the sums are
 * the same doubles), and the left-out sets are memoised by the bundle array and the kept
 * positions, so a call allocates nothing once its sets are known.
 */
export function awardPasses(
  whole: readonly number[],
  kind: ProjectKind,
  proto: Prototype,
  units: number,
  avail: (pool: number) => number,
  f: FinanceIndex
): boolean {
  // The state award first, as `awardSet` takes it; its sets are stable arrays.
  const bundle = chooseStream(whole, kind, proto, units, avail, f).set;
  const n = bundle.length;
  // the kept positions are a 31-bit mask
  if (n > 30) return awardSet(whole, kind, proto, units, avail, f) !== null;
  if (n === 0) return false;
  const P = f.finance.pools.length;
  if (passAsk.length < P) {
    passAsk = new Float64Array(P);
    passTier = new Float64Array(P);
    passShort = new Uint8Array(P);
    passSeen = new Uint8Array(P);
  }
  const cityGrant = f.cityGrant;
  let mask = (1 << n) - 1;
  let set = bundle;
  for (;;) {
    const priced = f.price(kind, set, proto);
    // sum each pool's positive asks, in set order, the City tier's apart
    let tiered = false;
    for (let j = 0; j < set.length; j++) {
      const g = set[j];
      const q = f.progPool[g];
      const it = priced.items[j];
      const dollars =
        projectDollars(it.granted, units) +
        projectDollars(it.lent, units) +
        projectDollars(it.reserve, units);
      if (dollars <= 0) continue;
      if (cityGrant[g] === 1) {
        passTier[q] += dollars;
        tiered = true;
      } else passAsk[q] += dollars;
    }
    // the City tier is one pot: short when its pools together hold less than it (`potOf`)
    let potShort = false;
    if (tiered) {
      let pot = 0;
      let held = 0;
      for (let j = 0; j < set.length; j++) {
        const q = f.progPool[set[j]];
        if (passSeen[q] === 1 || passTier[q] === 0) continue;
        passSeen[q] = 1;
        pot += passTier[q];
        held += Math.max(0, Math.floor(avail(q) - passAsk[q]));
      }
      for (let j = 0; j < set.length; j++) passSeen[f.progPool[set[j]]] = 0;
      potShort = held < pot;
    }
    // mark the short pools (a pool asked nothing is never short), clearing the sums
    let anyShort = false;
    for (let j = 0; j < set.length; j++) {
      const q = f.progPool[set[j]];
      const other = passAsk[q];
      const tier = passTier[q];
      if (other === 0 && tier === 0) continue;
      passAsk[q] = 0;
      passTier[q] = 0;
      if ((tier > 0 && potShort) || (other > 0 && isShort(avail, q, other))) {
        passShort[q] = 1;
        anyShort = true;
      }
    }
    if (!anyShort) break;
    // a short required pool, or a short pool waiting on a grant of the set, keeps the row waiting
    let waits = false;
    for (let j = 0; j < set.length; j++) {
      const q = f.progPool[set[j]];
      if (passShort[q] === 0) continue;
      const rule = f.poolRule[q];
      if (rule === POOL_REQUIRED || (rule === POOL_WAITS_ON_GRANT && f.progGrant[set[j]] === 1)) {
        waits = true;
        break;
      }
    }
    if (waits) {
      for (let i = 0; i < n; i++) passShort[f.progPool[bundle[i]]] = 0;
      return false;
    }
    // leave out every programme of a short pool, then clear the marks
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0 && passShort[f.progPool[bundle[i]]] === 1) mask &= ~(1 << i);
    }
    for (let i = 0; i < n; i++) passShort[f.progPool[bundle[i]]] = 0;
    if (mask === 0) return false;
    set = subsetOf(bundle, mask);
  }
  // the kept set, whole or partial, is awarded when it passes for its kind
  return passesAward(kind, f.price(kind, set, proto).coverage);
}

/**
 * The line key after `applied` (spec 4.4, rule (d)): `keyDay` (days after 2^28 equal), then the
 * parcel rank, then `market` before `affordable`. Exact in a double: below 2^49.
 */
export function lineKey(keyDay: Day, rank: number, kind: ProjectKind): number {
  if (rank >= RANK_LIMIT) throw new RangeError(`lineKey: rank ${rank} is not below 2^19`);
  const bit = kind === 'affordable' ? 1 : 0;
  return Math.min(keyDay, NEVER_KEY_DAY) * KEY_DAY_SCALE + rank * 2 + bit;
}
