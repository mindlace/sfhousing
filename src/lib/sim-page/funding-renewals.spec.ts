import { describe, expect, it } from 'vitest';
import { parsePolicy4 } from '$lib/timeline/parse4';
import {
  baselineFixture,
  FIXTURE_AS_OF,
  fundingOnly,
  withStateBond
} from '$lib/sim/levers/fixtures/finance';
import { buildFinance, parseFinanceLevers } from '$lib/sim/levers/finance';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { dayOf } from '$lib/sim/world/dates';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniFinance } from '$lib/sim/world/fixtures/money-mini';
import { createMoneyTrack } from '$lib/sim/world/policy/money';
import { inForceAt, moneyLeversOf } from '$lib/sim/world/policy/combine';
import { fundPolicy, miniDoc } from '$lib/sim/world/policy/test/fixtures';
import { AHSC, PROP1 } from '$lib/sim/world/money/test/rounds';
import { monthFirstDay, monthOfDay } from '$lib/sim/world/months';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { addedBorrowing } from '$lib/sim/world/score/finance';
import { limitStatements } from '$lib/sim/finance';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration, Inflow, Pool, Programme } from '$lib/timelapse/types';
import type { Policy } from '$lib/timeline/policy4';
import {
  addPreset,
  cityGrant,
  dateMeasure,
  fundingPresets,
  nextFiscal,
  yearsAfter
} from './funding-presets';
import { regionalBond, renewalPresets } from './funding-renewals';
import renewalsSource from './funding-renewals.ts?raw';
import {
  calendarMonthsOn,
  CITY_GRANT_SHARE_PROVENANCE,
  earliestStartDay,
  EARLIEST,
  ELECTION_DAYS,
  NEXT_FISCAL_START_PROVENANCE,
  PLAYER_START_PROVENANCE,
  REGIONAL_BOND_ALLOTMENT,
  REGIONAL_BOND_PRODUCTION,
  REGIONAL_BOND_SERIES
} from './funding-sources';

const asOf = FIXTURE_AS_OF;
const windowEnd = calendarMonthsOn(asOf, WINDOW_MONTHS);
const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

function calWith(): Calibration {
  const bf = withStateBond(baselineFixture(asOf).baselineFunding);
  const added: [string, Pool['kind'], Inflow[], Pool['debt']][] = [
    [
      'city-debt',
      'goBond',
      [
        { kind: 'once', day: asOf, dollars: 95_623_147 },
        { kind: 'once', day: dayOf(2027, 7, 1), dollars: 80_500_000 },
        { kind: 'once', day: dayOf(2028, 7, 1), dollars: 80_500_000 },
        { kind: 'once', day: dayOf(2029, 7, 1), dollars: 80_500_000 },
        { kind: 'once', day: dayOf(2030, 7, 1), dollars: 18_810_000 }
      ],
      { rate: 0.06, termYears: 20 }
    ],
    [
      'city-trust',
      'generalRevenue',
      [{ kind: 'yearly', from: dayOf(2026, 7, 1), to: dayOf(2043, 6, 30), dollarsPerYear: 40e6 }],
      null
    ],
    ['city-old', 'generalRevenue', [{ kind: 'once', day: asOf - 365, dollars: 10e6 }], null],
    [
      'city-far',
      'generalRevenue',
      [{ kind: 'once', day: calendarMonthsOn(asOf, WINDOW_MONTHS + 12), dollars: 5e6 }],
      null
    ]
  ];
  const n = bf.pools.length;
  const pools: Pool[] = added.map(([id, kind, inflows, debt]) => ({
    id,
    kind,
    label: `${id} label`,
    inflows,
    debt,
    leverage: 1
  }));
  const grant = bf.programmes.find((g) => g.pool === 'city-b')!;
  const programmes: Programme[] = pools.map((p) => ({
    ...structuredClone(grant),
    id: `${p.id}-grant`,
    pool: p.id,
    from: asOf
  }));
  const prov = pools.map((p) => ({
    tier: 3 as const,
    label: `${p.id} source`,
    sources: [],
    method: 'fixture'
  }));
  return {
    ...miniCal,
    asOf,
    baselineFunding: {
      ...bf,
      pools: [...bf.pools, ...pools],
      programmes: [...bf.programmes, ...programmes],
      provenance: [...bf.provenance.slice(0, n), ...prov, ...bf.provenance.slice(n)]
    }
  };
}
const cal = calWith();
const presets = renewalPresets(cal);
const byId = (id: string) => presets.find((p) => p.id === id)!;

describe('funding renewals', () => {
  it('one renewal per source that ends inside the window', () => {
    expect(presets.map((p) => p.id)).toEqual([
      'renew-state-prop-1-2026',
      'renew-city-debt',
      'renew-city-trust'
    ]);
  });

  it('a yearly source continues at its last level from a year after its last arrival', () => {
    const p = byId('renew-city-trust');
    const ending = cal.baselineFunding!.pools.findIndex((x) => x.id === 'city-trust');
    expect(p.pools).toEqual([
      expect.objectContaining({ id: 'u-renew-city-trust-1', kind: 'generalRevenue', debt: null })
    ]);
    expect(p.pools[0].inflows).toEqual([
      { kind: 'yearly', from: dayOf(2043, 7, 1), to: windowEnd, dollarsPerYear: 40_000_000 }
    ]);
    expect(p.label).toBe('Renew: city-trust label');
    expect(p.group).toBe('city');
    expect(p.dates).toBe('fixed');
    expect(p.provenance).toEqual([cal.baselineFunding!.provenance[ending]]);
    expect(p.programmes).toHaveLength(1);
    expect(p.programmes[0].id).toBe('u-renew-city-trust-1');
    expect(p.programmes[0].pool).toBe('u-renew-city-trust-1');
    expect(p.programmes[0].from).toBe(dayOf(2043, 7, 1));
    expect(p.programmes[0].to).toBeNull();
  });

  it('a bond renews as another bond of the same total', () => {
    const p = byId('renew-city-debt');
    const inflows = p.pools[0].inflows;
    const days = inflows.map((f) => (f.kind === 'once' ? f.day : -1));
    const dollars = inflows.reduce((s, f) => s + (f.kind === 'once' ? f.dollars : 0), 0);
    expect(dollars).toBe(95_623_147 + 3 * 80_500_000 + 18_810_000);
    const floor = earliestStartDay(EARLIEST['housing-bond'], asOf, ELECTION_DAYS.value);
    expect(days[0]).toBe(Math.max(dayOf(2030, 7, 2), floor ?? 0));
    const gaps = (d: number[]) => d.slice(1).map((x, i) => x - d[i]);
    expect(gaps(days)).toEqual(
      gaps([asOf, dayOf(2027, 7, 1), dayOf(2028, 7, 1), dayOf(2029, 7, 1), dayOf(2030, 7, 1)])
    );
    expect(p.pools[0].debt).toEqual({ rate: 0.06, termYears: 20 });
    expect(p.earliest).toBe(EARLIEST['housing-bond']);
    expect(p.group).toBe('city');
  });

  it('a State round pool continues its recorded yearly inflow a year after its last money', () => {
    const p = byId('renew-state-prop-1-2026');
    expect(p.pools[0].kind).toBe('state');
    expect(p.pools[0].inflows).toEqual([
      { kind: 'yearly', from: dayOf(2033, 7, 1), to: windowEnd, dollarsPerYear: 80_773_858 }
    ]);
    expect(p.group).toBe('state');
  });

  it('each renewal builds', () => {
    const base = baselineFixture(asOf).finance;
    expect(presets.length).toBeGreaterThan(0);
    for (const p of presets) {
      const f = addPreset(fundingOnly(), p);
      expect(parseFinanceLevers(structuredClone(f), 'finance')).toEqual(f);
      expect(() => buildFinance(base, f, asOf)).not.toThrow();
    }
  });

  it('a State pool with a fractional mean gets a whole-dollar renewal that builds', () => {
    const c = calWith();
    const bf = c.baselineFunding!;
    const q = bf.pools.find((p) => p.id === 'state-prop-1-2026')!;
    q.inflows = [
      { kind: 'yearly', from: dayOf(2028, 7, 1), to: dayOf(2032, 7, 1), dollarsPerYear: 100 },
      { kind: 'once', day: dayOf(2033, 7, 1), dollars: 101 }
    ];
    const p = renewalPresets(c).find((x) => x.id === 'renew-state-prop-1-2026')!;
    const f = p.pools[0].inflows[0];
    expect(f.kind === 'yearly' && Number.isInteger(f.dollarsPerYear)).toBe(true);
    const lev = addPreset(fundingOnly(), p);
    expect(parseFinanceLevers(structuredClone(lev), 'finance')).toEqual(lev);
    expect(() => buildFinance(baselineFixture(asOf).finance, lev, asOf)).not.toThrow();
  });

  it('a source whose last arrival is 6 months before the window end gets no renewal', () => {
    const c = calWith();
    const q = c.baselineFunding!.pools.find((p) => p.id === 'city-far')!;
    q.inflows = [{ kind: 'once', day: calendarMonthsOn(windowEnd, -6), dollars: 5e6 }];
    expect(renewalPresets(c).map((x) => x.id)).not.toContain('renew-city-far');
  });

  it('no renewal without baseline funding', () => {
    const bare: Calibration = { ...cal };
    delete bare.baselineFunding;
    expect(renewalPresets(bare)).toEqual([]);
  });
});

describe('renewal labels', () => {
  const long = (n: number, tag: string) => (tag + ' x'.repeat(n)).slice(0, n);

  it('are at most 80 characters and the policy they make parses', () => {
    const c = calWith();
    const bf = c.baselineFunding!;
    const q = bf.pools.find((p) => p.id === 'state-prop-1-2026')!;
    q.label = long(78, 'Pool');
    for (const g of bf.programmes.filter((x) => x.pool === q.id)) g.label = long(109, 'Prog');
    const p = renewalPresets(c).find((x) => x.id === 'renew-state-prop-1-2026')!;
    const labels = [p.label, ...p.pools.map((x) => x.label), ...p.programmes.map((x) => x.label)];
    for (const l of labels) expect(l.length).toBeLessThanOrEqual(80);
    expect(p.label.endsWith('\u2026')).toBe(true);
    expect(p.programmes[0].label).toHaveLength(80);
    const f = addPreset(fundingOnly(), p);
    const added = f.pools[f.pools.length - 1];
    const pol = fundPolicy(
      'renew',
      added.id,
      added,
      f.programmes.filter((g) => g.pool === added.id)
    );
    pol.label = p.label;
    const doc = miniDoc(pol);
    expect(() => parsePolicy4(structuredClone(doc), { asOf })).not.toThrow();
  });

  it('keeps "Renew: " and the source label whole when it fits', () => {
    const c = calWith();
    c.baselineFunding!.pools.find((p) => p.id === 'city-trust')!.label = long(73, 'Fits');
    const p = renewalPresets(c).find((x) => x.id === 'renew-city-trust')!;
    expect(p.label).toBe(`Renew: ${long(73, 'Fits')}`);
    expect(p.label).toHaveLength(80);
  });
});

describe('a bond renewal with no election left', () => {
  it('gets none', () => {
    const saved = [...ELECTION_DAYS.value];
    try {
      ELECTION_DAYS.value.length = 0;
      expect(renewalPresets(calWith()).map((p) => p.id)).not.toContain('renew-city-debt');
    } finally {
      ELECTION_DAYS.value.splice(0, 0, ...saved);
    }
  });
});

describe('a renewed State round pool in the engine', () => {
  const ENDING = 'state-prop-1-2026';
  const RUN = 30_000_000;
  const fiveRuns: Inflow[] = [2028, 2029, 2030, 2031, 2032].map((y) => ({
    kind: 'yearly',
    from: dayOf(y, 7, 1),
    to: dayOf(y, 7, 1),
    dollarsPerYear: RUN
  }));
  const fin = () => {
    const f = structuredClone(miniFinance(asOf));
    f.pools.find((p) => p.id === ENDING)!.inflows = fiveRuns;
    f.pools.find((p) => p.id === 'state-mhp-general-fund-2026')!.inflows = [];
    // a pool the engine does not know as a renewal would fund state-ahsc's programme instead
    f.rounds!.addedState = 'state-ahsc';
    return f;
  };
  const MONTHS = monthOfDay(asOf, dayOf(2036, 12, 1));
  const rounds = (doc: ReturnType<typeof miniDoc>, pool: number = PROP1) => {
    const t = createMoneyTrack(doc, { asOf, finance: fin() });
    const out = [];
    for (let k = 1; k <= MONTHS; k++) {
      const r = t.month(k, moneyLeversOf(inForceAt(doc, monthFirstDay(asOf, k))));
      expect(r).not.toBeNull();
      out.push(...r!.frame.rounds!);
    }
    return out.filter((x) => x.pool === pool && x.day > dayOf(2033, 7, 1));
  };

  it("a renewed State round pool holds rounds on the ending programme's calendar", () => {
    const p = renewalPresets(cal).find((x) => x.id === `renew-${ENDING}`)!;
    const none = { ...fundingOnly(), baselineScale: [], pools: [], programmes: [] };
    const once1 = addPreset(none, p);
    const twice = addPreset(once1, p);
    expect(twice.pools.map((x) => x.id)).toEqual([`u-renew-${ENDING}-1`, `u-renew-${ENDING}-2`]);
    const policy = (f: typeof twice, k: number) =>
      fundPolicy(`renew-${k}`, f.pools[k].id, f.pools[k], [f.programmes[k]]);
    const expected = [2033, 2034, 2035, 2036].map((y) => dayOf(y, 11, 1));
    const index = fin().pools.length;
    for (const k of [0, 1]) {
      const held = rounds(miniDoc(policy(twice, k)));
      expect(held.map((x) => x.day)).toEqual(expected);
      expect(held.every((x) => x.pays === index)).toBe(true);
      expect(rounds(miniDoc(policy(twice, k)), AHSC).filter((x) => x.pays === index)).toEqual([]);
    }
    expect(rounds(miniDoc())).toEqual([]);
  });
});

describe('the regional bond', () => {
  // The calibration the renewals use, with the market a funding model needs.
  const bondCal: Calibration = { ...cal, market: miniMarket() };
  const DOLLARS = [
    183_393_600, 183_393_600, 171_167_360, 171_167_360, 171_167_360, 171_167_360, 171_167_360
  ];
  const daysOf = (inflows: Inflow[]) => inflows.map((f) => (f.kind === 'once' ? f.day : -1));
  const base = () => bondCal.baselineFunding!.programmes.find((g) => g.reach === 'affordable')!;

  it('regional-bond builds a valid policy', () => {
    const p = regionalBond(bondCal)!;
    expect(p).not.toBeNull();
    const listed = fundingPresets(bondCal).find((x) => x.id === 'regional-bond')!;
    expect(listed.available).toBe(true);
    expect(listed).toEqual(p);
    expect(p).toMatchObject({ label: 'Regional housing bond', group: 'city', dates: 'start' });
    expect(p.description).toBe(
      "A Bay Area bond the size of the 2024 measure; San Francisco's least part for new homes."
    );
    expect(p.earliest).toBe(EARLIEST['regional-bond']);
    expect(p.baselineScale).toEqual([]);
    expect(p.pools).toHaveLength(1);
    const pool = p.pools[0];
    expect(pool).toMatchObject({ kind: 'generalRevenue', debt: null, leverage: 1 });
    const first = nextFiscal(bondCal.asOf);
    expect(pool.inflows).toEqual(
      DOLLARS.map((dollars, k) => ({ kind: 'once', day: yearsAfter(first, 2 * k), dollars }))
    );
    expect(DOLLARS.reduce((a, b) => a + b, 0)).toBe(1_222_624_000);
    expect(p.programmes).toEqual([
      {
        ...cityGrant(first, base()),
        id: p.programmes[0].id,
        label: p.programmes[0].label,
        pool: pool.id
      }
    ]);
    expect(p.programmes[0].minHomes).toBe(base().minHomes);
    expect(p.programmes[0].tiers).toEqual(base().tiers);
    const f = addPreset(fundingOnly(), p);
    expect(parseFinanceLevers(structuredClone(f), 'finance')).toEqual(f);
    expect(() => buildFinance(baselineFixture(asOf).finance, f, asOf)).not.toThrow();
  });

  it('every date moves with a later start, and dateMeasure re-dates its policy', () => {
    const s = dayOf(2031, 3, 1);
    const later = regionalBond(bondCal, s)!;
    const want = DOLLARS.map((_, k) => yearsAfter(s, 2 * k));
    expect(daysOf(later.pools[0].inflows)).toEqual(want);
    expect(later.programmes[0].from).toBe(s);

    const p = regionalBond(bondCal)!;
    const pool = p.pools[0];
    const policy: Policy = {
      id: 'm1',
      label: p.label,
      preset: 'regional-bond',
      on: true,
      where: { tag: 'fund', pool: pool.id },
      spans: [
        {
          from: s,
          to: null,
          what: {
            tag: 'fund',
            pool: structuredClone(pool),
            programmes: structuredClone(p.programmes)
          }
        }
      ]
    };
    const dated = dateMeasure(policy, bondCal);
    const what = dated.spans[0].what;
    expect(what.tag).toBe('fund');
    if (what.tag !== 'fund') return;
    expect(daysOf(what.pool!.inflows)).toEqual(want);
    expect(what.programmes[0].from).toBe(s);
  });

  it('no regional bond without an affordable programme', () => {
    const bf = bondCal.baselineFunding!;
    const noAffordable: Calibration = {
      ...bondCal,
      baselineFunding: { ...bf, programmes: bf.programmes.filter((g) => g.reach !== 'affordable') }
    };
    const { market: _m, ...noMarket } = bondCal;
    const { baselineFunding: _b, ...noFunding } = bondCal;
    for (const c of [noAffordable, noMarket as Calibration, noFunding as Calibration]) {
      expect(regionalBond(c)).toBeNull();
      expect(regionalBond(c, dayOf(2031, 3, 1))).toBeNull();
      const list = fundingPresets(c);
      const bonds = list.filter((p) => p.id === 'regional-bond');
      expect(bonds).toHaveLength(1);
      expect(bonds[0].available).toBe(false);
      const ids = list.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("the City's debt service does not count it", () => {
    const p = regionalBond(bondCal)!;
    expect(p.pools[0].debt).toBeNull();
    // The limit statements on City debt read `addedBorrowing` (score/statics.ts).
    const fin = baselineFixture(asOf).finance!;
    const bond = fundingPresets(bondCal).find((x) => x.id === 'housing-bond')!;
    const without = addPreset(fundingOnly(), bond);
    const withIt = addPreset(without, p);
    const borrowing = (f: typeof without) =>
      addedBorrowing(buildFinance(fin, f, asOf)!, fin.pools, asOf, windowEnd);
    expect(borrowing(without).length).toBeGreaterThan(0);
    expect(borrowing(withIt)).toEqual(borrowing(without));
    expect(limitStatements(borrowing(withIt))).toEqual(limitStatements(borrowing(without)));
  });

  it('its provenance carries each source', () => {
    const bf = bondCal.baselineFunding!;
    const baseProv = bf.provenance[bf.pools.length];
    const own = [
      CITY_GRANT_SHARE_PROVENANCE,
      REGIONAL_BOND_ALLOTMENT.provenance,
      REGIONAL_BOND_PRODUCTION.provenance,
      REGIONAL_BOND_SERIES.provenance
    ];
    expect(regionalBond(bondCal)!.provenance).toEqual([
      ...own,
      NEXT_FISCAL_START_PROVENANCE,
      baseProv
    ]);
    expect(regionalBond(bondCal, dayOf(2031, 3, 1))!.provenance).toEqual([
      ...own,
      PLAYER_START_PROVENANCE,
      baseProv
    ]);
    const series = REGIONAL_BOND_SERIES.provenance.method;
    expect(series).toMatch(/tier 1/);
    expect(series).toMatch(/tier 2/);
    expect(series).toMatch(/tier 4/);
    expect(REGIONAL_BOND_ALLOTMENT.provenance.method).toMatch(/14 August 2024/);
  });
});

describe('the module graph', () => {
  it('funding-renewals.ts takes only types from funding-presets.ts', () => {
    // A value import would close a run-time cycle (presets imports renewals), which deadlocks a
    // spec that mocks funding-presets with a factory awaiting the original.
    const statements = renewalsSource.match(/^import[^;]*;/gms) ?? [];
    const fromPresets = statements.filter((x) => /from '\.\/funding-presets'/.test(x));
    expect(fromPresets.length).toBeGreaterThan(0);
    for (const x of fromPresets) expect(x).toMatch(/^import type \{/);
    expect(renewalsSource).not.toMatch(/import\(\s*'\.\/funding-presets'\s*\)/);
  });
});
