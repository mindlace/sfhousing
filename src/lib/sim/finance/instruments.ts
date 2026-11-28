// Instrument arithmetic: grant-equivalents, coverage, certainty and validation (spec 4.4, 4.5).
// Pure; relative imports only.
import type { Dollars, Instrument, PoolKind, ProjectKind, TermKey } from '../../timelapse/types';
import {
  AFFORDABLE,
  BLA,
  costPerHome,
  deepFreeze,
  uncoveredPerHome,
  type Prototype
} from './prototypes';
import type { Sourced } from './evidence';
import {
  AVERAGE_DRAWN,
  isResolvedTerms,
  resolveTerms,
  type MarketTerms,
  type ResolvedTerms
} from './terms';

export const CERTAIN_TOLERANCE = 1e-9;

/** The most City funding one affordable home takes: the top of MOHCD's tier estimates. */
export const CITY_GAP_CEILING: Sourced<Dollars> = deepFreeze({
  value: 490_000,
  provenance: {
    tier: 1,
    label: "City funding per affordable home, top of MOHCD's tier estimates",
    sources: [BLA],
    method:
      "Exhibit O: MOHCD's tier estimates are $405,000 to $490,000 a home; the top is the ceiling."
  }
});

/**
 * Months of waiting after which an application loses its place in the line and applies again
 * (money-limited spec, sec-design-p4). Tier 2, an inference labelled so.
 */
export const WAIT_EXPIRY_MONTHS: Sourced<number> = deepFreeze({
  value: 24,
  provenance: {
    tier: 2,
    label:
      "Inference: the State's 24 months for an awarded project to secure all its permanent " +
      "financing, read as the time after which a project's place in the line lapses",
    sources: [
      {
        label: 'HCD, Disencumbrance Policy, Administrative Notice 2022-02',
        url: 'https://www.hcd.ca.gov/docs/grants-and-funding/Disencumberance-Policy-Final.pdf'
      }
    ],
    method:
      'Administrative Notice 2022-02: an awarded project has 24 months to secure all its ' +
      'permanent financing; the discretionary 6-month extension left out. The source covers ' +
      "awarded funds; the model reads it for the line's order, as the time after which a " +
      "project's place in the line lapses."
  }
});

/** A project is certain when its coverage reaches 1, to within floating-point noise. */
export function isCertain(coverage: number): boolean {
  return coverage >= 1 - CERTAIN_TOLERANCE;
}

export interface BundleItem {
  instrument: Instrument;
  poolKind: PoolKind;
}

/** The one set of instrument bounds (row F6), inclusive unless written `gt`. */
export const INSTRUMENT_BOUNDS = {
  share: { gt: 0, max: 1 },
  costShare: { gt: 0, max: 1 },
  rate: { min: 0, max: 0.25 },
  requiredReturn: { min: 0.01, max: 0.25 },
  reserve: { min: 0, max: 1 }
} as const;

const B = INSTRUMENT_BOUNDS;

function fin(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

/** The first failing message for an instrument, or null when it is valid. */
export function validateInstrument(inst: Instrument): string | null {
  const costMsg = 'A loan or guarantee covers more than 0% and at most 100% of the cost.';
  switch (inst?.kind) {
    case 'grant':
      return fin(inst.share) && inst.share > B.share.gt && inst.share <= B.share.max
        ? null
        : 'A grant pays more than 0% and at most 100% of the uncovered cost.';
    case 'loan':
      if (!(
        fin(inst.costShare) &&
        inst.costShare > B.costShare.gt &&
        inst.costShare <= B.costShare.max
      )) {
        return costMsg;
      }
      if (!(fin(inst.rate) && inst.rate >= B.rate.min && inst.rate <= B.rate.max)) {
        return "A loan's rate is between 0% and 25%.";
      }
      if (
        inst.requiredReturn !== null &&
        !(
          fin(inst.requiredReturn) &&
          inst.requiredReturn >= B.requiredReturn.min &&
          inst.requiredReturn <= B.requiredReturn.max
        )
      ) {
        return 'The return the lent money accepts is between 1% and 25%.';
      }
      return null;
    case 'guarantee':
      if (!(
        fin(inst.costShare) &&
        inst.costShare > B.costShare.gt &&
        inst.costShare <= B.costShare.max
      )) {
        return costMsg;
      }
      if (!(fin(inst.reserve) && inst.reserve >= B.reserve.min && inst.reserve <= B.reserve.max)) {
        return "A guarantee's reserve is between 0% and 100% of the loan.";
      }
      return null;
    default:
      return 'Unknown instrument kind.';
  }
}

/** The market terms the instrument's arithmetic reads, in the order they are checked. */
export function termsNeeded(inst: Instrument): TermKey[] {
  switch (inst.kind) {
    case 'grant':
      return [];
    case 'loan':
      return inst.requiredReturn !== null
        ? ['constructionRate', 'constructionYears', 'requiredReturn']
        : ['constructionRate', 'constructionYears'];
    case 'guarantee':
      return ['constructionYears', 'guaranteeRateCut'];
  }
}

function resolved(terms: MarketTerms | ResolvedTerms): ResolvedTerms {
  return isResolvedTerms(terms) ? terms : resolveTerms(terms);
}

/** The terms `inst` needs whose resolved value is null, in `termsNeeded` order. */
export function missingTerms(inst: Instrument, terms: MarketTerms | ResolvedTerms): TermKey[] {
  const t = resolved(terms);
  return termsNeeded(inst).filter((k) => t[k] === null);
}

/** Throws RangeError for an invalid instrument or a missing term. */
function checkPriceable(inst: Instrument, t: ResolvedTerms): void {
  const msg = validateInstrument(inst);
  if (msg !== null) throw new RangeError(msg);
  const missing = termsNeeded(inst).find((k) => t[k] === null);
  if (missing !== undefined) {
    throw new RangeError(`${inst.kind} needs ${missing}, which is not sourced`);
  }
}

/**
 * Exact (unrounded, loan-capped) grant-equivalent per home. The caller has checked the
 * instrument and the terms.
 */
function exactGrantEquivalent(
  inst: Instrument,
  kind: ProjectKind,
  p: Prototype,
  t: ResolvedTerms
): number {
  const U = uncoveredPerHome(kind, p);
  const C = costPerHome(kind, p);
  switch (inst.kind) {
    case 'grant':
      return inst.share * U;
    case 'loan': {
      const V = kind === 'market' ? C - p.shortfallPerHome : AFFORDABLE.value.ownPerHome;
      const principal = inst.costShare * C;
      const rateT = t.constructionRate as number;
      const years = t.constructionYears as number;
      let value = principal * Math.max(0, rateT - inst.rate) * years * AVERAGE_DRAWN.value;
      const marketReturn = t.requiredReturn;
      if (
        inst.requiredReturn !== null &&
        marketReturn !== null &&
        inst.requiredReturn < marketReturn
      ) {
        value += inst.costShare * V * (marketReturn / inst.requiredReturn - 1);
      }
      return Math.min(value, principal);
    }
    case 'guarantee':
      return (
        inst.costShare *
        C *
        (t.guaranteeRateCut as number) *
        (t.constructionYears as number) *
        AVERAGE_DRAWN.value
      );
  }
}

/** Dollars a grant would have to pay per home to be worth the same to the project. */
export function grantEquivalentPerHome(
  inst: Instrument,
  kind: ProjectKind,
  p: Prototype,
  terms: MarketTerms | ResolvedTerms
): Dollars {
  const t = resolved(terms);
  checkPriceable(inst, t);
  return Math.round(exactGrantEquivalent(inst, kind, p, t));
}

function checkG(g: number): void {
  if (!Number.isFinite(g) || g < 0) {
    throw new RangeError(`grant-equivalent must be a finite number of 0 or more; got ${g}`);
  }
}

/**
 * Share of the uncovered cost a grant-equivalent of `g` covers, unrounded and uncapped; 0 when
 * no public money is needed (nothing uncovered).
 */
export function coverage(g: Dollars, kind: ProjectKind, p: Prototype): number {
  checkG(g);
  const u = uncoveredPerHome(kind, p);
  return u === 0 ? 0 : g / u;
}

/** The log-odds shift of a grant-equivalent of `g`, unrounded and uncapped. */
export function oddsShift(g: Dollars, kind: ProjectKind, p: Prototype, slope: number): number {
  checkG(g);
  return (slope * g) / costPerHome(kind, p);
}

/**
 * `slope * amount / costPerHome`, any finite sign: a saving (positive) raises the odds as
 * `oddsShift` does, a cost (negative) lowers them. Throws for a non-finite amount or slope.
 */
export function signedOddsShift(
  amount: Dollars,
  kind: ProjectKind,
  p: Prototype,
  slope: number
): number {
  if (!Number.isFinite(amount) || !Number.isFinite(slope)) {
    throw new RangeError(
      `signedOddsShift needs a finite amount and slope; got ${amount}, ${slope}`
    );
  }
  return (slope * amount) / costPerHome(kind, p);
}

export interface ItemFunding {
  /** exact dollars per home this item is worth to the project */
  grantEquivalent: number;
  /** exact grant dollars per home this item pays (after the cap) */
  granted: number;
  /** exact loan principal per home */
  lent: number;
  /** exact guaranteed private principal per home */
  guaranteed: number;
  /** exact reserve per home held in the pool */
  reserve: number;
}

export interface BundleFunding {
  items: ItemFunding[];
  grantEquivalent: number;
  coverage: number;
  certain: boolean;
}

/** 0 federal, 1 state, 2 the City (`bank`, `dedicatedTax`, `generalRevenue`, `goBond`, `cop`). */
export function tierOf(poolKind: PoolKind): 0 | 1 | 2 {
  switch (poolKind) {
    case 'federal':
      return 0;
    case 'state':
      return 1;
    case 'bank':
    case 'dedicatedTax':
    case 'generalRevenue':
    case 'goBond':
    case 'cop':
      return 2;
    default:
      throw new RangeError(`Unknown pool kind: ${String(poolKind)}`);
  }
}

/** The City tier: grants on these pools share-fill the residual gap (P1). `bank` is outside it. */
export function isCityTier(poolKind: PoolKind): boolean {
  return (
    poolKind === 'goBond' ||
    poolKind === 'cop' ||
    poolKind === 'generalRevenue' ||
    poolKind === 'dedicatedTax'
  );
}

export interface BundleOptions {
  /** Share of the uncovered cost that required grants absent from the bundle would pay (0 to 1). */
  requiredAbsentShare?: number;
}

/** Pricing groups: 0 federal, 1 state, 2 `bank`, 3 the City tier. */
function groupOf(poolKind: PoolKind): 0 | 1 | 2 | 3 {
  const tier = tierOf(poolKind);
  if (tier < 2) return tier as 0 | 1;
  return isCityTier(poolKind) ? 3 : 2;
}

/**
 * Prices a bundle per home (spec 4.5, row F8; money-limited P1). Loans and guarantees count at
 * full value. Federal, state and then `bank` grants fit in what remains of the uncovered cost or
 * are scaled by one fraction to cover exactly it: federal and state grants after their own loans,
 * bank grants after bank and City loans. The City tier's grants (`goBond`, `cop`,
 * `generalRevenue`, `dedicatedTax`) are then scaled by one factor, up or down, to pay exactly the
 * gap left, less `requiredAbsentShare` of the uncovered cost held for required grants absent
 * from the bundle, never above CITY_GAP_CEILING dollars a home.
 */
export function fundBundle(
  items: readonly BundleItem[],
  kind: ProjectKind,
  p: Prototype,
  terms: MarketTerms | ResolvedTerms,
  opts: BundleOptions = {}
): BundleFunding {
  const t = resolved(terms);
  const groups = items.map((item) => groupOf(item.poolKind));
  for (const item of items) checkPriceable(item.instrument, t);
  const absent = opts.requiredAbsentShare ?? 0;
  if (!Number.isFinite(absent) || absent < 0 || absent > 1) {
    throw new RangeError(`requiredAbsentShare must be between 0 and 1; got ${absent}`);
  }
  if (items.length === 0) return { items: [], grantEquivalent: 0, coverage: 0, certain: false };

  const U = uncoveredPerHome(kind, p);
  const C = costPerHome(kind, p);
  const out: ItemFunding[] = items.map(() => ({
    grantEquivalent: 0,
    granted: 0,
    lent: 0,
    guaranteed: 0,
    reserve: 0
  }));
  // No public money needed (the value covers cost and land): nothing is offered, nothing paid.
  if (U === 0) return { items: out, grantEquivalent: 0, coverage: 0, certain: false };

  // First pass: each group's loan-and-guarantee total L and grant total S, in input order.
  const L = [0, 0, 0, 0];
  const S = [0, 0, 0, 0];
  items.forEach(({ instrument: inst }, i) => {
    const group = groups[i];
    const o = out[i];
    if (inst.kind === 'grant') {
      o.granted = inst.share * U;
      S[group] += o.granted;
      return;
    }
    o.grantEquivalent = exactGrantEquivalent(inst, kind, p, t);
    L[group] += o.grantEquivalent;
    if (inst.kind === 'loan') {
      o.lent = inst.costShare * C;
    } else {
      o.guaranteed = inst.costShare * C;
      o.reserve = inst.reserve * o.guaranteed;
    }
  });

  // Second pass: federal, state, then bank grants fit or scale against what remains.
  let R = U;
  let total = 0;
  const factor = [1, 1, 1, 1];
  const fitOrScale = (group: 0 | 1 | 2) => {
    if (S[group] <= R) {
      total += S[group];
      R -= S[group];
    } else {
      factor[group] = R / S[group];
      total += R;
      R = 0;
    }
  };
  for (const group of [0, 1] as const) {
    total += L[group];
    R = Math.max(0, R - L[group]);
    fitOrScale(group);
  }
  total += L[2] + L[3];
  R = Math.max(0, R - L[2] - L[3]);
  fitOrScale(2);
  // The City tier pays exactly the gap left, never what absent required grants would pay,
  // never above the ceiling.
  if (S[3] > 0) {
    const gap = Math.min(Math.max(0, R - absent * U), CITY_GAP_CEILING.value);
    factor[3] = gap / S[3];
    total += gap;
  }
  items.forEach(({ instrument: inst }, i) => {
    if (inst.kind !== 'grant') return;
    out[i].granted *= factor[groups[i]];
    out[i].grantEquivalent = out[i].granted;
  });

  const cov = total / U;
  return { items: out, grantEquivalent: total, coverage: cov, certain: isCertain(cov) };
}

/** The one place exact per-home amounts become whole project dollars. */
export function projectDollars(perHome: number, homes: number): Dollars {
  return Math.round(perHome * homes);
}
