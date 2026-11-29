// Test values for affordable projects and funding rounds. Every number here is a tier 4 test
// value, not data. Browser-safe: no `node:` imports.
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance/terms';
import type { AffordableInFlight } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import type {
  AffordableModel,
  Pool,
  PoolKind,
  Programme,
  Provenance,
  RoundProgramme,
  RoundsModel
} from '$lib/timelapse/types';
import type { SimInput } from '../input/types';
import miniCalibrationJson from './mini-calibration.json';

export const FIXTURE_PROVENANCE: Provenance = {
  tier: 4,
  label: 'Fixture',
  sources: [{ label: 'Fixture', url: 'https://example.org/fixture' }],
  method: 'Hand-written for unit tests.'
};

function prov(): Provenance {
  return structuredClone(FIXTURE_PROVENANCE);
}

/** A table for entitled and permitFiled only, three closing days, no site draw, own 1.5 a year. */
export function miniAffordableModel(): AffordableModel {
  const streamlined = (
    miniCalibrationJson as unknown as {
      transitions: { streamlined: Record<string, AffordableModel['transitions']['entitled']> };
    }
  ).transitions.streamlined;
  const table = (stage: 'entitled' | 'permitFiled') => ({
    ...structuredClone(streamlined[stage]!),
    provenance: prov()
  });
  return {
    transitions: { entitled: table('entitled'), permitFiled: table('permitFiled') },
    closingDays: { days: [120, 180, 240], provenance: prov() },
    predevelopmentPerHome: { dollars: 20_000, provenance: prov() },
    acquisitionPerHome: { dollars: 50_000, provenance: prov() },
    gapPerHome: { dollars: 150_000, provenance: prov() },
    yearsToConstruction: { years: 6, provenance: prov() },
    call: { minHomes: 20, maxHomes: 120, provenance: prov() },
    siteDraw: null,
    own: { perYear: 1.5, homes: [40, 60, 80], provenance: prov() },
    phaseGap: { days: [365, 540, 720], provenance: prov() }
  };
}

function holder(
  pool: string,
  label: string,
  closes: boolean,
  yearly: RoundProgramme['yearly'],
  odds: RoundProgramme['odds'],
  startWithin: RoundProgramme['startWithin']
): RoundProgramme {
  return {
    pool,
    label,
    closes,
    rides: null,
    recorded: [],
    yearly,
    leadDays: 90,
    odds,
    caps: [{ from: 0, dollars: 30_000_000 }],
    startWithin,
    provenance: prov()
  };
}

function rider(
  pool: string,
  label: string,
  how: 'with' | 'behind',
  on: string,
  odds: RoundProgramme['odds']
): RoundProgramme {
  return {
    pool,
    label,
    closes: false,
    rides: { on, how },
    recorded: [],
    yearly: [],
    leadDays: 0,
    odds,
    caps: [],
    startWithin: null,
    provenance: prov()
  };
}

/** Five pools: one closing, two holding a round a year, two riders; two settings. */
export function miniRoundsModel(): RoundsModel {
  return {
    programmes: [
      holder(
        'federal-tax-credits',
        'Federal tax credits',
        true,
        [
          { month: 3, day: 15 },
          { month: 9, day: 15 }
        ],
        { awarded: 3, decided: 4 },
        { days: 222, extension: 90 }
      ),
      holder(
        'state-ahsc',
        'State AHSC',
        false,
        [{ month: 6, day: 1 }],
        { awarded: 1, decided: 2 },
        null
      ),
      holder(
        'state-prop-1-2026',
        'State Prop 1',
        false,
        [{ month: 11, day: 1 }],
        { awarded: 1, decided: 2 },
        null
      ),
      rider('state-tax-credits', 'State tax credits', 'with', 'federal-tax-credits', {
        awarded: 1,
        decided: 4
      }),
      rider(
        'state-mhp-general-fund-2026',
        'State MHP general fund',
        'behind',
        'state-prop-1-2026',
        { awarded: 0, decided: 0 }
      )
    ],
    addedState: 'state-prop-1-2026',
    settings: {
      default: 'today-holds',
      list: [
        {
          id: 'today-holds',
          label: 'Today holds',
          line: 'Every programme awards at today’s odds.',
          multiples: {},
          provenance: prov()
        },
        {
          id: 'crunch-2021',
          label: 'Crunch of 2021',
          line: 'Bond awards fall to a tenth of today’s odds.',
          multiples: { 'federal-tax-credits': 0.1 },
          provenance: prov()
        }
      ]
    }
  };
}

const base: AffordableInFlight = {
  origin: 'call',
  cityBacked: true,
  cityCommitted: 0,
  cityPaid: 0,
  awarded: [],
  bondAward: null,
  lost: 0,
  site: null
};

/** Waiting for money; awarded; a sponsor's own; and one on a multi-phase site. */
export function miniAffordable(): AffordableInFlight[] {
  return [
    { ...base, cityCommitted: 6_000_000, cityPaid: 1_000_000 },
    {
      ...base,
      cityCommitted: 4_000_000,
      cityPaid: 2_000_000,
      awarded: ['federal-tax-credits', 'state-tax-credits'],
      bondAward: 20_000,
      lost: 1
    },
    { ...base, origin: 'own', cityBacked: false },
    {
      ...base,
      origin: 'site',
      cityCommitted: 3_000_000,
      awarded: ['state-ahsc'],
      site: 'Mini Site'
    }
  ];
}

function pool(id: string, kind: PoolKind, asOf: Day, debt: Pool['debt'] = null): Pool {
  return {
    id,
    kind,
    label: id,
    inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: 20_000_000 }],
    debt,
    leverage: 1
  };
}

function grant(poolId: string): Programme {
  return {
    id: `${poolId}-grant`,
    label: poolId,
    pool: poolId,
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.2 },
    from: 0,
    to: null,
    minHomes: 0,
    tiers: { veryLow: 0.3, low: 0.4, moderate: 0.2, aboveModerate: 0.1 }
  };
}

/** The five round pools and two City pools, each with a yearly inflow from `asOf` and one grant. */
export function miniFinance(asOf: Day = 20742): NonNullable<SimInput['finance']> {
  const pools: Pool[] = [
    pool('federal-tax-credits', 'federal', asOf),
    pool('state-ahsc', 'state', asOf),
    pool('state-prop-1-2026', 'state', asOf),
    pool('state-tax-credits', 'state', asOf),
    pool('state-mhp-general-fund-2026', 'state', asOf),
    pool('city-general', 'generalRevenue', asOf),
    pool('city-bond', 'goBond', asOf, { rate: 0.04, termYears: 30 })
  ];
  return {
    pools,
    programmes: pools.map((p) => grant(p.id)),
    off: [],
    slope: 0,
    terms: resolveTerms(MARKET_TERMS),
    rounds: miniRoundsModel(),
    roundSetting: 'today-holds'
  };
}
