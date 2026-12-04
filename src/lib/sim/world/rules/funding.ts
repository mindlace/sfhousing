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
import { fundBundle, type BundleFunding, type Prototype } from '../../finance';
import { isCityTier } from '../../finance/instruments';
import { dayOf } from '../dates';
import type { SimInput } from '../input/types';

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

/**
 * How the pipeline loads (money-page U1): tier 0, from the City's pipeline list (its lock entry's
 * URL) and MOHCD's reports under Administrative Code 109.3 (the transcription's latest report).
 */
export const PIPELINE_RECORDED: Provenance = {
  tier: 0,
  label: 'Projects already in the pipeline load as recorded',
  sources: [
    { label: 'DataSF MOHCD Affordable Housing Pipeline', url: 'https://data.sf.gov/d/aaxw-2cb8' },
    {
      label: "MOHCD's reports to the Board of Supervisors (Administrative Code 109.3)",
      url: 'https://api.sf.gov/documents/61647/2026_Q1Q2_BOS_Pipeline_Report.pdf'
    }
  ],
  method:
    "Each new 100% affordable project on the City's list loads at its recorded stage. City " +
    "money committed to it and not yet spent is held in the City's sources from the first " +
    'day, and its State awards load as recorded. Money it took before the data date is on ' +
    'its card and in no total.'
};

type Finance = NonNullable<SimInput['finance']>;

// How a short pool is judged (money-limited P2), by `poolRuleOf`.
const POOL_DROPS = 0; // City tier, state streams, every added pool: a short one is dropped
const POOL_WAITS_ON_GRANT = 1; // a baseline bank pool: waits when it holds a set's grant
const POOL_REQUIRED = 2; // baseline federal: a short one keeps the row waiting

/**
 * How a short pool is judged (P2). A pool is baseline when its id does not start `u-`: every
 * added pool and programme id starts `u-` (`levers/finance.ts`), and an added pool, whatever its
 * kind, takes the City grant test. Only the baseline federal pool is required; a state stream's
 * pool is not (sec-design-state-awards): the award rule takes one stream's award or none, and
 * a short one is dropped.
 */
function poolRuleOf(pool: Pool): 0 | 1 | 2 {
  if (pool.id.startsWith('u-') || isCityTier(pool.kind) || pool.kind === 'state') return POOL_DROPS;
  if (pool.kind === 'federal') return POOL_REQUIRED;
  return POOL_WAITS_ON_GRANT;
}

/**
 * Whether `pool` is a state stream's pool (sec-design-state-awards): a baseline pool (id not
 * `u-`) of kind `state`. The funding data compiles each stream to a pool of its own, in the order
 * it lists the streams, so the pools' order is the streams' order.
 */
function isStreamPool(pool: Pool): boolean {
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

/**
 * The required grants of `kind` among `programmes`, as indices, ascending: the baseline (not
 * `u-`) grant programmes of that reach on a required pool.
 */
function requiredGrantsOf(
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
