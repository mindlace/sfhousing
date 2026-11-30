// The funding preset list (finance-levers spec 2026-11-09 section 4.7, F16). Page code: presets
// shape only a policy. Every number a preset presents as a fact is a named `Sourced` constant in
// `funding-sources.ts`; this module only places them. Presets carry placeholder ids
// `u-<presetId>-1`; `addPreset` assigns real ones. `valueSource` says where a stored value of a
// preset-made item comes from; `pastItems` finds what lies before the simulation starts.
import {
  MARKET_TERMS,
  PROTOTYPES,
  missingTerms,
  resolveTerms,
  uncoveredPerHome
} from '$lib/sim/finance';
import { FINANCE_LIMITS, FIRST_DAY, LAST_DAY } from '$lib/sim/levers/finance';
import type { FinanceLevers } from '$lib/sim/levers/types';
import { inflowArrivals } from '$lib/sim/world/rules/funding';
import { dayOf } from '$lib/sim/world/dates';
import { monthOfDay } from '$lib/sim/world/months';
import type {
  Calibration,
  Day,
  Inflow,
  Instrument,
  Pool,
  Programme,
  Provenance
} from '$lib/timelapse/types';
import { isGiven } from '$lib/game/limits';
import type { Effect, Policy } from '$lib/timeline/policy4';
import { regionalBond } from './funding-renewals';
import { canonicalJson } from './policy';
import {
  ELECTION_DAYS,
  EARLIEST,
  type EarliestStart,
  type Evidence,
  BOND_PRINCIPAL,
  CITY_GRANT_SHARE_PROVENANCE,
  CITY_PER_HOME,
  FEDERAL_SUPPORT_AMOUNT_PROVENANCE,
  FEDERAL_SUPPORT_START_PROVENANCE,
  FEDERAL_SUPPORT_TERM_YEARS,
  GENERAL_FUND_FY25,
  GENERAL_FUND_TERM_YEARS,
  NEXT_FISCAL_START_PROVENANCE,
  PLAYER_START_PROVENANCE,
  POOL_KIND_DEFAULTS,
  earliestStartDay,
  PROP_C_SCHEDULE,
  PUBLIC_BANK_COST_SHARE,
  PUBLIC_BANK_HOUSING,
  REVOLVING_COST_SHARE,
  REVOLVING_FUND_SIZE,
  REVOLVING_RATE,
  STATE_DOUBLE_TERM_YEARS
} from './funding-sources';

/** A preset before its earliest start is placed. */
type Unplaced = Omit<FundingPreset, 'earliest'>;

export interface FundingPreset {
  id: string;
  label: string;
  description: string;
  group: 'city' | 'bank' | 'state' | 'federal';
  /** 'start': every date is counted from the start it is built from. 'fixed': its dates are set in law. */
  dates: 'start' | 'fixed';
  baselineScale: FinanceLevers['baselineScale'];
  pools: Pool[];
  programmes: Programme[];
  provenance: Provenance[];
  available: boolean;
  reason?: string;
  /**
   * Retired: offered by no menu (`offeredPresets`), yet it still resolves by id, so a policy or a
   * game that holds it shows what it is and runs as it reads.
   */
  retired?: true;
  /** What must happen before its first money. */
  earliest: EarliestStart;
}

/** The presets a menu offers: available and not retired. */
export function offeredPresets(list: readonly FundingPreset[]): FundingPreset[] {
  return list.filter((p) => p.available && p.retired !== true);
}

/** The dataset stream the second state housing bond copies (sec-design-state-bond). */
export const STATE_BOND_STREAM = 'state-prop-1-2026';
const STATE_BOND_PREMISE =
  'A second measure of the same size, passed by the voters as Proposition 1 was in 2026, is ' +
  "the policy's premise; its runs start from the policy's first month, one a year.";

const STARTS_AT_ONCE: EarliestStart = {
  after: 'now',
  lagMonths: 0,
  provenance: {
    tier: 4,
    label: 'starts at once (invented)',
    sources: [],
    method: 'No earliest start is known for this preset.'
  }
};

/**
 * The model month a preset's first money can start: its earliest event at least six months out
 * from `asOf`, plus its lag in calendar months (day kept), held to 1..`windowMonths`. A preset with no listed day far enough
 * out starts in the window's last month.
 */
export function presetStartMonth(preset: FundingPreset, asOf: Day, windowMonths: number): number {
  const day = earliestStartDay(preset.earliest, asOf, ELECTION_DAYS.value);
  if (day === null) return windowMonths;
  return Math.min(windowMonths, Math.max(1, monthOfDay(asOf, day)));
}

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const utcYear = (d: Day): number => new Date(d * 86_400_000).getUTCFullYear();

/** 1 July of the year after `asOf`'s UTC year. Tier 4 default date. */
export const nextFiscal = (asOf: Day): Day => dayOf(utcYear(asOf) + 1, 7, 1);
/** 1 January of the year after `asOf`'s UTC year. Tier 4 default date. */
export const nextCalendar = (asOf: Day): Day => dayOf(utcYear(asOf) + 1, 1, 1);

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** `d` moved `n` years, same month and day; 29 February becomes 28 February in a common year. */
export function yearsAfter(d: Day, n: number): Day {
  const at = new Date(d * 86_400_000);
  const y = at.getUTCFullYear() + n;
  const m = at.getUTCMonth() + 1;
  const day = at.getUTCDate();
  return m === 2 && day === 29 && !isLeap(y) ? dayOf(y, 2, 28) : dayOf(y, m, day);
}

/**
 * The City's grant toward an affordable home: CITY_PER_HOME over the uncovered cost, from the
 * pool's first arrival, with `minHomes` and `tiers` of the baseline's first affordable programme.
 */
export function cityGrant(from: Day, base: Programme): Omit<Programme, 'id' | 'label' | 'pool'> {
  const share = round6(CITY_PER_HOME.value / uncoveredPerHome('affordable', PROTOTYPES[0]));
  return {
    reach: 'affordable',
    instrument: { kind: 'grant', share },
    from,
    to: null,
    minHomes: base.minHomes,
    tiers: base.tiers === null ? null : { ...base.tiers }
  };
}

const firstArrival = (inflows: Inflow[]): Day =>
  Math.min(...inflows.map((f) => (f.kind === 'once' ? f.day : f.from)));

const unavailable = (
  id: string,
  label: string,
  description: string,
  group: FundingPreset['group'],
  reason: string
): Unplaced => ({
  id,
  label,
  description,
  group,
  dates: 'start',
  baselineScale: [],
  pools: [],
  programmes: [],
  provenance: [],
  available: false,
  reason
});

const NO_MODEL = 'This data has no funding model.';
const NO_STATE_BOND = 'This dataset has no state bond to copy';

/**
 * The paying runs of `pool`, in day order: each arrival of its inflows above 0 over its whole
 * life, as dollars.
 */
function payingRuns(pool: Pool): number[] {
  return pool.inflows
    .flatMap((f) => {
      const dollars = f.kind === 'once' ? f.dollars : f.dollarsPerYear;
      return dollars > 0
        ? inflowArrivals(f, FIRST_DAY, LAST_DAY).map((day) => ({ day, dollars }))
        : [];
    })
    .sort((a, b) => a.day - b.day)
    .map((r) => r.dollars);
}

/** `runs` one a year from `from`, consecutive equal runs as one yearly inflow. */
function yearlyRuns(runs: readonly number[], from: Day): Inflow[] {
  const out: Inflow[] = [];
  let k = 0;
  while (k < runs.length) {
    let j = k;
    while (j + 1 < runs.length && runs[j + 1] === runs[k]) j++;
    out.push({
      kind: 'yearly',
      from: yearsAfter(from, k),
      to: yearsAfter(from, j),
      dollarsPerYear: runs[k]
    });
    k = j + 1;
  }
  return out;
}

/**
 * The presets, in display order, against the page's calibration. With `start` given, every
 * 'start' preset's dates count from it.
 */
export function fundingPresets(cal: Calibration, start?: Day): FundingPreset[] {
  const asOf = cal.asOf;
  const bf = cal.baselineFunding;
  const hasModel = cal.market !== undefined && bf !== undefined;
  const fiscal = start ?? nextFiscal(asOf);
  const startProv = start === undefined ? NEXT_FISCAL_START_PROVENANCE : PLAYER_START_PROVENANCE;
  const federalStartProv =
    start === undefined ? FEDERAL_SUPPORT_START_PROVENANCE : PLAYER_START_PROVENANCE;
  const base = bf?.programmes.find((g) => g.reach === 'affordable');
  const statePool = bf?.pools.find((p) => p.kind === 'state');
  const federalPool = bf?.pools.find((p) => p.kind === 'federal');
  const terms = resolveTerms(MARKET_TERMS);
  /**
   * The baseline programmes' `minHomes` and `tiers` provenance: the entry after the pools' own
   * (finance-data F12); the state group's entry, when present, follows it.
   */
  const baseProv = bf?.provenance[bf.pools.length];
  const withBase = (list: Provenance[]): Provenance[] =>
    baseProv === undefined ? list : [...list, baseProv];

  const mk = (
    id: string,
    label: string,
    description: string,
    group: FundingPreset['group'],
    reasonOf: () => string | null,
    build: () => Pick<FundingPreset, 'baselineScale' | 'pools' | 'programmes' | 'provenance'>,
    /** Build the content even though the preset is held back, so certifying it is one flag. */
    keepContent = false
  ): Unplaced => {
    const reason = reasonOf();
    if (reason !== null) {
      const held = unavailable(id, label, description, group, reason);
      return keepContent && base !== undefined ? { ...held, ...build() } : held;
    }
    return { id, label, description, group, dates: 'start', available: true, ...build() };
  };

  const pool = (
    id: string,
    kind: Pool['kind'],
    label: string,
    inflows: Inflow[],
    extra: Partial<Pool> = {}
  ): Pool => ({
    id: `u-${id}-1`,
    kind,
    label,
    inflows,
    debt: null,
    leverage: 1,
    ...extra
  });
  const programme = (
    id: string,
    label: string,
    poolId: string,
    parts: Omit<Programme, 'id' | 'label' | 'pool'>
  ): Programme => ({ id: `u-${id}-1`, label, pool: poolId, ...parts });

  const needsModel = (): string | null => (hasModel ? null : NO_MODEL);
  const needsGrantBase = (): string | null =>
    needsModel() ??
    (base === undefined ? 'This data has no affordable programme to copy shares from.' : null);
  const loanTerms = (inst: Instrument): string | null => {
    const missing = missingTerms(inst, terms);
    return missing.length === 0
      ? null
      : `The market terms this loan is valued against are not sourced: ${missing.join(', ')}`;
  };

  /** A City grant preset: one pool, one cityGrant programme. */
  const grantPreset = (
    id: string,
    label: string,
    description: string,
    poolLabel: string,
    programmeLabel: string,
    kind: Pool['kind'],
    inflows: Inflow[],
    extra: Partial<Pool>,
    provenance: Provenance[],
    reasonOf: () => string | null,
    keepContent = false
  ): Unplaced =>
    mk(
      id,
      label,
      description,
      'city',
      reasonOf,
      () => {
        const p = pool(id, kind, poolLabel, inflows, extra);
        return {
          baselineScale: [],
          pools: [p],
          programmes: [
            programme(id, programmeLabel, p.id, cityGrant(firstArrival(inflows), base!))
          ],
          provenance: withBase([CITY_GRANT_SHARE_PROVENANCE, ...provenance])
        };
      },
      keepContent
    );

  const bank = POOL_KIND_DEFAULTS.bank;
  const loan = (costShare: number, rate: number): Instrument => ({
    kind: 'loan',
    costShare,
    rate,
    requiredReturn: null
  });
  const revolvingLoan = loan(REVOLVING_COST_SHARE.value, REVOLVING_RATE.value);
  const bankLoan = loan(PUBLIC_BANK_COST_SHARE.value, bank.loanRate.value ?? 0);

  const scalePreset = (
    id: string,
    label: string,
    description: string,
    group: 'state' | 'federal',
    kind: Pool['kind'],
    from: Day,
    scale: number,
    /** A later entry: the scale `years` after `from`. */
    then?: { years: number; scale: number }
  ): Unplaced => {
    const target = kind === 'state' ? statePool : federalPool;
    // `state` names the group: every state stream's pool, however many the data has.
    const entryPool = kind === 'state' ? 'state' : (target?.id ?? '');
    return mk(
      id,
      label,
      description,
      group,
      () => needsModel() ?? (target === undefined ? `This data has no ${kind} pool.` : null),
      () => ({
        baselineScale: [
          { pool: entryPool, from, scale },
          ...(then === undefined
            ? []
            : [{ pool: entryPool, from: yearsAfter(from, then.years), scale: then.scale }])
        ],
        pools: [],
        programmes: [],
        provenance: then === undefined ? [] : [STATE_DOUBLE_TERM_YEARS.provenance]
      })
    );
  };

  /** The State's continuing money: the yearly dollars of every state pool's inflow with no end. */
  const stateContinuing = (
    statePool === undefined ? [] : bf!.pools.filter((p) => p.kind === 'state')
  )
    .flatMap((p) => p.inflows)
    .reduce((sum, f) => (f.kind === 'yearly' && f.to === null ? sum + f.dollarsPerYear : sum), 0);
  const goBondDebt = POOL_KIND_DEFAULTS.goBond.debt;

  /**
   * What the second state housing bond copies (sec-design-state-bond): the dataset's
   * STATE_BOND_STREAM pool, its affordable grant, its paying runs and its provenance with the
   * policy's premise; undefined when the dataset has none of them.
   */
  const stateBond = (() => {
    const at = bf?.pools.findIndex((p) => p.id === STATE_BOND_STREAM && p.kind === 'state') ?? -1;
    if (at < 0) return undefined;
    const stream = bf!.pools[at];
    const grant = bf!.programmes.find(
      (g) => g.pool === stream.id && g.reach === 'affordable' && g.instrument.kind === 'grant'
    );
    const runs = payingRuns(stream);
    if (grant === undefined || runs.length === 0) return undefined;
    const own = bf!.provenance[at];
    const provenance: Provenance | undefined =
      own === undefined ? undefined : { ...own, method: `${own.method} ${STATE_BOND_PREMISE}` };
    return { stream, grant, runs, provenance };
  })();

  const list: Unplaced[] = [
    grantPreset(
      'housing-bond',
      'A housing bond',
      "A City bond, repaid with interest over 20 years, toward the City's part of each new affordable home; it needs a two-thirds vote.",
      'Housing bond',
      'Housing bond: grant toward an affordable home',
      'goBond',
      [{ kind: 'once', day: fiscal, dollars: BOND_PRINCIPAL.value }],
      { debt: goBondDebt?.value ? { ...goBondDebt.value } : null },
      [BOND_PRINCIPAL.provenance, ...(goBondDebt?.value ? [goBondDebt.provenance] : []), startProv],
      needsGrantBase
    ),
    grantPreset(
      'general-revenue',
      'General revenue, yearly',
      "More City general-fund money every year for 30 years toward the City's part of each new affordable home.",
      'General revenue for housing',
      'General revenue: grant toward an affordable home',
      'generalRevenue',
      [
        {
          kind: 'yearly',
          from: fiscal,
          to: yearsAfter(fiscal, GENERAL_FUND_TERM_YEARS.value - 1),
          dollarsPerYear: GENERAL_FUND_FY25.value
        }
      ],
      {},
      [GENERAL_FUND_FY25.provenance, GENERAL_FUND_TERM_YEARS.provenance, startProv],
      needsGrantBase
    ),
    grantPreset(
      'htf-2026',
      'Housing Trust Fund increase (Proposition C, 2026)',
      'The Housing Trust Fund increase voters passed in November 2026, rising to $60 million more a year by 2034-35.',
      'Housing Trust Fund increase (Proposition C)',
      'Housing Trust Fund increase: grant toward an affordable home',
      'generalRevenue',
      PROP_C_SCHEDULE.value.map((f) => ({ ...f })),
      {},
      [PROP_C_SCHEDULE.provenance],
      () => 'In current law (Proposition C, 2026)',
      true
    ),
    mk(
      'revolving-fund',
      'A revolving construction-loan fund',
      'A $100 million City fund that lends private builders a tenth of the building cost below the market rate until the building is finished; the loan size is a guess, not from any source.',
      'city',
      () => loanTerms(revolvingLoan) ?? needsModel(),
      () => {
        const p = pool('revolving-fund', 'generalRevenue', 'Revolving construction-loan fund', [
          { kind: 'once', day: fiscal, dollars: REVOLVING_FUND_SIZE.value }
        ]);
        return {
          baselineScale: [],
          pools: [p],
          programmes: [
            programme(
              'revolving-fund',
              'Revolving fund: construction loan to private projects',
              p.id,
              {
                reach: 'market',
                instrument: { ...revolvingLoan },
                from: fiscal,
                to: null,
                minHomes: 0,
                tiers: null
              }
            )
          ],
          provenance: [
            REVOLVING_FUND_SIZE.provenance,
            REVOLVING_RATE.provenance,
            REVOLVING_COST_SHARE.provenance,
            startProv
          ]
        };
      }
    ),
    mk(
      'public-bank',
      'The SF public bank, as planned',
      "The planned public bank's lending to affordable housing over its first five years at its planned rate; the loan size is a guess, not from any source.",
      'bank',
      () => loanTerms(bankLoan) ?? needsGrantBase(),
      () => {
        const p = pool(
          'public-bank',
          'bank',
          'Public bank (housing share)',
          PUBLIC_BANK_HOUSING.value.map((dollars, k): Inflow => ({
            kind: 'once',
            day: yearsAfter(fiscal, k),
            dollars
          })),
          { leverage: bank.leverage?.value ?? 1 }
        );
        const { instrument: _grant, ...shared } = cityGrant(firstArrival(p.inflows), base!);
        return {
          baselineScale: [],
          pools: [p],
          programmes: [
            programme(
              'public-bank',
              'Public bank: construction loan to affordable projects',
              p.id,
              { ...shared, instrument: { ...bankLoan } }
            )
          ],
          provenance: withBase([
            PUBLIC_BANK_HOUSING.provenance,
            ...(bank.leverage?.value !== null && bank.leverage ? [bank.leverage.provenance] : []),
            ...(bank.loanRate.value !== null ? [bank.loanRate.provenance] : []),
            PUBLIC_BANK_COST_SHARE.provenance,
            startProv
          ])
        };
      }
    ),
    unavailable(
      'state-bond-2026',
      'State housing bond (Proposition 1, 2026)',
      'The state housing bond passed in November 2026; to try an amount of your own, add a state source yourself.',
      'state',
      'In current law (Proposition 1, 2026)'
    ),
    mk(
      'state-bond-next',
      'Second state housing bond',
      'A second state bond the size of Proposition 1 (2026).',
      'state',
      () => needsModel() ?? (stateBond === undefined ? NO_STATE_BOND : null),
      () => {
        const { stream, grant, runs, provenance } = stateBond!;
        const p = pool(
          'state-bond-next',
          'state',
          'Second state housing bond',
          yearlyRuns(runs, fiscal),
          {
            leverage: stream.leverage
          }
        );
        return {
          baselineScale: [],
          pools: [p],
          programmes: [
            programme(
              'state-bond-next',
              'Second state housing bond: grant toward an affordable home',
              p.id,
              {
                reach: 'affordable',
                instrument: { ...grant.instrument },
                from: fiscal,
                to: null,
                minHomes: grant.minHomes,
                tiers: grant.tiers === null ? null : { ...grant.tiers }
              }
            )
          ],
          provenance: provenance === undefined ? [] : [provenance]
        };
      }
    ),
    {
      ...scalePreset(
        'state-off',
        'No state money from a date',
        'No state money from a date you choose.',
        'state',
        'state',
        fiscal,
        0
      ),
      retired: true
    },
    {
      ...scalePreset(
        'state-double',
        'State money doubled from a date',
        "Twice today's state money for ten years.",
        'state',
        'state',
        fiscal,
        2,
        { years: STATE_DOUBLE_TERM_YEARS.value, scale: 1 }
      ),
      retired: true
    },
    mk(
      'federal-support',
      'Federal support from a year',
      "A new yearly federal grant for ten years from a year you choose toward the City's part of each affordable home; no law provides it yet, so the amount is your own.",
      'federal',
      () =>
        needsGrantBase() ??
        (statePool === undefined
          ? 'This data has no state pool.'
          : stateContinuing === 0
            ? 'This data has no state money without an end.'
            : null),
      () => {
        const from = start ?? dayOf(Math.max(2028, utcYear(asOf) + 1), 1, 1);
        const p = pool('federal-support', 'federal', 'Federal support', [
          {
            kind: 'yearly',
            from,
            to: yearsAfter(from, FEDERAL_SUPPORT_TERM_YEARS.value - 1),
            dollarsPerYear: stateContinuing
          }
        ]);
        return {
          baselineScale: [],
          pools: [p],
          programmes: [
            programme(
              'federal-support',
              'Federal support: grant toward an affordable home',
              p.id,
              cityGrant(from, base!)
            )
          ],
          provenance: withBase([
            CITY_GRANT_SHARE_PROVENANCE,
            FEDERAL_SUPPORT_AMOUNT_PROVENANCE,
            FEDERAL_SUPPORT_TERM_YEARS.provenance,
            federalStartProv
          ])
        };
      }
    ),
    scalePreset(
      'federal-credits-off',
      'Federal tax credits withdrawn from a date',
      'Federal tax credits withdrawn from a date you choose.',
      'federal',
      'federal',
      start ?? nextCalendar(asOf),
      0
    ),
    regionalBond(cal, start) ??
      unavailable(
        'regional-bond',
        'A regional bond',
        'A Bay Area housing bond.',
        'state',
        'There is no regional measure yet.'
      )
  ];
  // Proposition C's dates are set in law: they ignore `start`.
  return list.map((p) => ({
    ...p,
    ...(p.id === 'htf-2026' ? { dates: 'fixed' as const } : {}),
    earliest: EARLIEST[p.id] ?? STARTS_AT_ONCE
  }));
}

/** The least positive n with neither `u-<presetId>-<n>` a pool id nor a programme id in `f`. */
export function nextAddedId(f: FinanceLevers, presetId: string): string {
  const used = new Set([...f.pools.map((p) => p.id), ...f.programmes.map((g) => g.id)]);
  let n = 1;
  while (used.has(`u-${presetId}-${n}`)) n++;
  return `u-${presetId}-${n}`;
}

/**
 * Adds a preset's scales, pools and programmes with fresh ids (one `n` shared by its pool and
 * programme), a scale entry replacing one on the same pool and day, and keeps `baselineScale`
 * sorted. Throws `RangeError` past a `FINANCE_LIMITS` bound.
 */
export function addPreset(f: FinanceLevers, p: FundingPreset): FinanceLevers {
  const id = nextAddedId(f, p.id);
  const idOf = new Map(p.pools.map((x) => [x.id, id]));
  const pools = [...f.pools, ...p.pools.map((x) => ({ ...structuredClone(x), id }))];
  const programmes = [
    ...f.programmes,
    ...p.programmes.map((g) => ({ ...structuredClone(g), id, pool: idOf.get(g.pool) ?? g.pool }))
  ];
  const baselineScale = [
    ...f.baselineScale.filter(
      (e) => !p.baselineScale.some((n) => n.pool === e.pool && n.from === e.from)
    ),
    ...p.baselineScale.map((e) => ({ ...e }))
  ].sort((a, b) => (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : a.from - b.from));
  if (pools.length > FINANCE_LIMITS.pools)
    throw new RangeError(`at most ${FINANCE_LIMITS.pools} pools`);
  if (programmes.length > FINANCE_LIMITS.programmes)
    throw new RangeError(`at most ${FINANCE_LIMITS.programmes} programmes`);
  if (baselineScale.length > FINANCE_LIMITS.baselineScale)
    throw new RangeError(`at most ${FINANCE_LIMITS.baselineScale} scale entries`);
  return { ...f, baselineScale, pools, programmes };
}

/** `policy` with its money dated from its first span's start; `policy` itself when nothing moves. */
export function dateMeasure(policy: Policy, cal: Calibration): Policy {
  if (!isGiven(policy) || policy.spans.length === 0) return policy;
  const preset = fundingPresets(cal, policy.spans[0].from).find(
    (p) => p.available && p.id === policy.preset
  );
  if (preset === undefined || preset.dates === 'fixed') return policy;
  const fund = preset.pools.length === 1;
  const scales = preset.pools.length === 0 && preset.baselineScale.length > 0;
  if (fund) {
    if (
      policy.where.tag !== 'fund' ||
      !policy.spans.every((s) => s.what.tag === 'fund' && s.what.pool !== null)
    )
      return policy;
  } else if (
    !scales ||
    policy.where.tag !== 'baseline' ||
    !policy.spans.every((s) => s.what.tag === 'scales')
  )
    return policy;

  // What a measure pays, apart from what the player may rename or move: ids, labels, dates.
  const shape = (e: Effect): string =>
    canonicalJson(
      stripDated(
        e.tag === 'fund'
          ? { pool: e.pool, programmes: e.programmes.map(({ pool: _pool, ...g }) => g) }
          : e
      )
    );
  const want: Effect = fund
    ? { tag: 'fund', pool: preset.pools[0], programmes: preset.programmes }
    : { tag: 'scales', entries: preset.baselineScale };
  if (policy.spans.some((s) => shape(s.what) !== shape(want))) return policy;

  const spans = policy.spans.map((s) => {
    const have = s.what;
    if (have.tag === 'fund' && want.tag === 'fund') {
      const pool = have.pool!;
      return {
        ...s,
        what: {
          tag: 'fund' as const,
          pool: { ...structuredClone(want.pool!), id: pool.id, label: pool.label },
          programmes: want.programmes.map((g, i) => ({
            ...structuredClone(g),
            id: have.programmes[i].id,
            label: have.programmes[i].label,
            pool: pool.id
          }))
        }
      };
    }
    return { ...s, what: structuredClone(want) };
  });
  return canonicalJson(spans) === canonicalJson(policy.spans) ? policy : { ...policy, spans };
}

const DATED_KEYS = new Set(['id', 'label', 'day', 'from', 'to']);

/** `v` with every id, label and date key removed, at any depth. */
function stripDated(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripDated);
  if (typeof v === 'object' && v !== null)
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !DATED_KEYS.has(k))
        .map(([k, x]) => [k, stripDated(x)])
    );
  return v;
}

type InflowKey = 'day' | 'from' | 'to' | 'dollars' | 'dollarsPerYear';
export type PoolField =
  'debt.rate' | 'debt.termYears' | 'leverage' | `inflows[${number}].${InflowKey}`;
export type ProgrammeField =
  | 'instrument.share'
  | 'instrument.costShare'
  | 'instrument.rate'
  | 'instrument.requiredReturn'
  | 'from'
  | 'to'
  | 'minHomes'
  | 'tiers';

const INFLOW_PATH = /^inflows\[(\d+)\]\.(\w+)$/;

/** The value at a field path of a pool or programme; undefined where the item has no such path. */
function valueAt(item: Pool | Programme, field: string): unknown {
  const inflow = INFLOW_PATH.exec(field);
  if (inflow) {
    if (!('inflows' in item)) return undefined;
    return (item.inflows[Number(inflow[1])] as unknown as Record<string, unknown> | undefined)?.[
      inflow[2]
    ];
  }
  const o = item as unknown as Record<string, unknown>;
  if (field.startsWith('debt.')) {
    return 'inflows' in item
      ? (item.debt as Record<string, unknown> | null)?.[field.slice(5)]
      : undefined;
  }
  if (field.startsWith('instrument.')) {
    return 'instrument' in item
      ? (item.instrument as unknown as Record<string, unknown>)[field.slice(11)]
      : undefined;
  }
  if (field === 'leverage') return 'inflows' in item ? item.leverage : undefined;
  if (['from', 'to', 'minHomes', 'tiers'].includes(field))
    return 'instrument' in item ? o[field] : undefined;
  return undefined;
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k]);
};

const evidenceProv = (e: Evidence<unknown> | null): Provenance | null =>
  e !== null && 'provenance' in e ? e.provenance : null;

/** The provenance the field table of spec section 4.7 gives a preset's field, or null. */
function tableSource(
  presetId: string,
  preset: FundingPreset,
  item: Pool | Programme,
  field: string
): Provenance | null {
  const isPool = 'inflows' in item;
  const inflow = INFLOW_PATH.exec(field);
  const key = inflow?.[2];
  const cityGrantPreset = preset.programmes.some(
    (g) => g.instrument.kind === 'grant' && g.reach === 'affordable'
  );
  if (!isPool) {
    if (field === 'instrument.share' && cityGrantPreset) return CITY_GRANT_SHARE_PROVENANCE;
    if (
      (field === 'minHomes' || field === 'tiers') &&
      (cityGrantPreset || presetId === 'public-bank')
    )
      return preset.provenance.at(-1) ?? null;
    if (field === 'instrument.rate' && presetId === 'public-bank')
      return evidenceProv(POOL_KIND_DEFAULTS.bank.loanRate);
    return null;
  }
  switch (presetId) {
    case 'housing-bond':
      if (field === 'inflows[0].dollars') return BOND_PRINCIPAL.provenance;
      if (field === 'debt.rate' || field === 'debt.termYears')
        return evidenceProv(POOL_KIND_DEFAULTS.goBond.debt);
      return null;
    case 'general-revenue':
      return field === 'inflows[0].dollarsPerYear' ? GENERAL_FUND_FY25.provenance : null;
    case 'htf-2026':
      return inflow ? PROP_C_SCHEDULE.provenance : null;
    case 'revolving-fund':
      return field === 'inflows[0].dollars' ? REVOLVING_FUND_SIZE.provenance : null;
    case 'public-bank':
      if (inflow && key === 'dollars') return PUBLIC_BANK_HOUSING.provenance;
      if (field === 'leverage') return evidenceProv(POOL_KIND_DEFAULTS.bank.leverage);
      return null;
    default:
      return null;
  }
}

/**
 * Where a stored value of a preset-made pool or programme comes from: the field's provenance when
 * the id is `u-<presetId>-<n>` for a preset in `presets`, the spec's field table gives it a source
 * and the value still equals what the preset builds now; else `'custom'`.
 */
export function valueSource(
  item: Pool | Programme,
  field: PoolField | ProgrammeField,
  presets: FundingPreset[]
): Provenance | 'custom' {
  const preset = presets.find((p) => {
    const prefix = `u-${p.id}-`;
    return item.id.startsWith(prefix) && /^\d+$/.test(item.id.slice(prefix.length));
  });
  if (preset === undefined) return 'custom';
  const built = ('inflows' in item ? preset.pools : preset.programmes)[0];
  if (built === undefined) return 'custom';
  if (preset.id === 'general-revenue' && field === 'inflows[0].to') {
    // The end is the term's while it stays that many years after the stored start.
    const first = 'inflows' in item ? item.inflows[0] : undefined;
    return first?.kind === 'yearly' &&
      first.to === yearsAfter(first.from, GENERAL_FUND_TERM_YEARS.value - 1)
      ? GENERAL_FUND_TERM_YEARS.provenance
      : 'custom';
  }
  const source = tableSource(preset.id, preset, item, field);
  if (source === null) return 'custom';
  const stored = valueAt(item, field);
  const now = valueAt(built, field);
  return now !== undefined && sameValue(stored, now) ? source : 'custom';
}

/**
 * What lies before the simulation starts (spec 4.6): pools none of whose inflows arrive on or
 * after `asOf`, programmes whose `to` is before it, and inflows with no arrival on or after it,
 * each list in document order.
 */
export function pastItems(
  f: FinanceLevers,
  asOf: Day
): { pools: string[]; programmes: string[]; inflows: { pool: string; index: number }[] } {
  const past = (x: Inflow): boolean => inflowArrivals(x, asOf, LAST_DAY).length === 0;
  return {
    pools: f.pools.filter((p) => p.inflows.every(past)).map((p) => p.id),
    programmes: f.programmes.filter((g) => g.to !== null && g.to < asOf).map((g) => g.id),
    inflows: f.pools.flatMap((p) =>
      p.inflows.flatMap((x, index) => (past(x) ? [{ pool: p.id, index }] : []))
    )
  };
}
