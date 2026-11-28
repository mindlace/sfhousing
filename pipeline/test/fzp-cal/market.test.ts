// Today's market against the published start model (market-baseline spec §4.4, §4.6).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StartCohort } from '../../lib/affordable-cohort';
import { parseMarketFile } from '../../enrichment/market-schema';
import { logistic } from '../../lib/fzp-cal/irls';
import { fitPooled, type StartResponseFit } from '../../lib/fzp-cal/initiation';
import {
  marketDiagnostics,
  marketModel,
  marketReportExtra,
  marketToday,
  persistenceOf,
  slopeOf,
  yearlyResiduals,
  type MarketInput,
  type MarketReport
} from '../../lib/fzp-cal/market';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { InitiationModel, MarketModel } from '../../../src/lib/timelapse/types';
import { LAND_PER_HOME, PROTOTYPES, type Prototype } from '../../../src/lib/sim/finance/prototypes';
import type { MarketFile } from '../../enrichment/market-schema';
import type { FitCell, PanelStart } from '../../lib/fzp-cal/panel';
import type { BuildingType } from '../../../src/lib/sim/choice/types';
import { datasf } from '../../lib/fzp-cal/provenance';
import { sig6 } from '../../lib/fzp-cal/tail';
import { CalibrationError } from '../../lib/fzp-cal/types';

const MARKET_JSON_PATH = resolve(__dirname, '../../enrichment/market.json');
const marketFile = parseMarketFile(
  JSON.parse(readFileSync(MARKET_JSON_PATH, 'utf8')),
  'market.json'
);

const fixtureCalibration = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json'),
    'utf8'
  )
);

/** The start model's valueOverCost edges (Task 2). */
const VALUE_OVER_COST_EDGES = [0, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25];
const RISING = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];

/** A start model with one term, valueOverCost, at `coef`. */
function modelOf(coef: number[]): InitiationModel {
  return {
    kind: 'logit-monthly',
    intercept: -9,
    terms: [{ feature: 'valueOverCost', bins: VALUE_OVER_COST_EDGES, coef }],
    valueLagMonths: 0,
    keptFalls: [],
    provenance: { tier: 2, label: 'a start model', sources: [], method: 'test' }
  };
}

/** A start-response fit of `model`: its report's valueOverCost bins carry standard error 0.05. */
function fitOf(model: InitiationModel): StartResponseFit {
  const term = model.terms.find((t) => t.feature === 'valueOverCost');
  const bins = (term?.bins ?? []).map((lo, i) => ({
    lo,
    exposure: 100,
    events: 2,
    predicted: 2,
    coef: term!.coef[i],
    standardError: 0.05
  }));
  return {
    model,
    report: { mode: 'fit', terms: [{ feature: 'valueOverCost', bins }] }
  } as unknown as StartResponseFit;
}

/** The calibration output the report hook reads: the market, the start model and its fit. */
function outOf(
  m: { market: MarketModel; report: MarketReport },
  fit: StartResponseFit = fitOf(modelOf(RISING))
): CalOutput {
  return {
    calibration: { market: m.market, initiation: fit.model },
    startResponse: fit
  } as unknown as CalOutput;
}

const RECENT = [2023, 2025] as const;
const logit = (p: number) => Math.log(p / (1 - p));

function start(year: number, cohort: StartCohort = 'private', valueOverCost = 0.95): PanelStart {
  return { year, basis: 0, cohort, homes: 10, stories: 4, type: null, valueOverCost };
}

/** `counts[y]` starts in year y, the first `affordable[y]` of them in the affordable cohort. */
function starts(
  counts: Record<number, number>,
  affordable: Record<number, number> = {}
): PanelStart[] {
  const out: PanelStart[] = [];
  for (const [y, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      out.push(start(Number(y), i < (affordable[Number(y)] ?? 0) ? 'affordable' : 'private'));
    }
  }
  return out;
}

interface Opts {
  hazard?: number;
  exposure?: number;
  observed?: [number, number, number];
  affordable?: [number, number, number];
}

/** A live input: one cell per recent year, the panel starts matching the observed counts. */
function input(o: Opts = {}, over: Partial<MarketInput> = {}): MarketInput {
  const hazard = o.hazard ?? 1e-4;
  const exposure = o.exposure ?? 1e6;
  const observed = o.observed ?? [30, 40, 50];
  const affordable = o.affordable ?? [1, 1, 0];
  const z = logit(hazard);
  const impliedPerYear: Record<number, number> = {};
  const observedPerYear: Record<number, number> = {};
  for (let y = 2007; y <= 2025; y++) {
    impliedPerYear[y] = 100;
    observedPerYear[y] = 7;
  }
  const recentCells: MarketInput['recentCells'] = [];
  const counts: Record<number, number> = { 2021: 7, 2022: 7 };
  const aff: Record<number, number> = { 2022: 3 };
  for (let i = 0; i < 3; i++) {
    const y = RECENT[0] + i;
    recentCells.push({ exposure, z });
    impliedPerYear[y] = exposure * logistic(z);
    observedPerYear[y] = observed[i];
    counts[y] = observed[i];
    aff[y] = affordable[i];
  }
  return {
    fixture: false,
    impliedPerYear,
    observedPerYear,
    recentCells,
    holdOut: {
      fitThrough: 2022,
      rows: [
        { year: 2023, observed: observed[0], predicted: 110 },
        { year: 2024, observed: observed[1], predicted: 120 },
        { year: 2025, observed: observed[2], predicted: 130 }
      ],
      observed: observed[0] + observed[1] + observed[2],
      predicted: 360
    },
    starts: starts(counts, aff),
    aboveTopCostRatio: 1.21,
    enrichment: { file: marketFile, path: 'market.json' },
    initiationSources: [datasf('planningProjects'), datasf('permits')],
    startResponse: fitOf(modelOf(RISING)),
    ...over
  };
}

const implied3 = (x: MarketInput) =>
  sig6(x.impliedPerYear[2023] + x.impliedPerYear[2024] + x.impliedPerYear[2025]);

describe('marketToday: the levels', () => {
  it('measures observed over implied starts in the last three panel years', () => {
    const x = input();
    const r = marketToday(x);
    const implied = implied3(x);
    expect(r.today.years).toEqual([2023, 2025]);
    expect(r.today.implied).toBe(implied);
    expect(r.today.observed.all).toBe(120);
    expect(r.today.observed.private).toBe(118);
    expect(r.today.all).toBe(sig6(Math.log(120 / implied)));
    expect(r.today.private).toBe(sig6(Math.log(118 / implied)));
  });

  it('removes the affordable-cohort starts from the private count, over the same implied', () => {
    const x = input({ observed: [3, 3, 4], affordable: [1, 0, 1] });
    const r = marketToday(x);
    const implied = implied3(x);
    expect(r.today.observed).toEqual({ all: 10, private: 8 });
    expect(r.today.implied).toBe(implied);
    expect(r.today.private).toBe(sig6(Math.log(8 / implied)));
    expect(r.cohorts).toEqual({ affordable: 2, private: 8, noRecord: 0, unknown: 0 });
  });

  it('emits today in declaration order with a tier 2 provenance that never names the hold-out', () => {
    const r = marketToday(input());
    expect(Object.keys(r.today)).toEqual([
      'all',
      'private',
      'years',
      'observed',
      'implied',
      'provenance'
    ]);
    const p = r.today.provenance;
    expect(p.tier).toBe(2);
    expect(p.label).toBe(
      "Today's market: new-project filings in 2023-2025 against the starts the start model, fitted on 2007-2025, implies for those years (tier 2)"
    );
    expect(p.sources).toEqual([datasf('planningProjects'), datasf('permits')]);
    expect(p.n).toBe(120);
    expect(p.window).toEqual(['2023-01-01', '2025-12-31']);
    expect(p.method).not.toMatch(/hold-out/i);
    expect(p.method).toMatch(/at least 95% affordable homes/);
    expect(p.method).toMatch(/0 starts had no Planning record and 0 no recorded counts/);
  });

  it('counts no-record and unknown starts as private and says how many', () => {
    const x = input();
    const recent = x.starts.filter((s) => s.year === 2024 && s.cohort === 'private');
    recent[0].cohort = 'noRecord';
    recent[1].cohort = 'noRecord';
    recent[2].cohort = 'unknown';
    const r = marketToday(x);
    expect(r.today.observed.private).toBe(118);
    expect(r.cohorts).toEqual({ affordable: 2, private: 115, noRecord: 2, unknown: 1 });
    expect(r.today.provenance.method).toMatch(
      /2 starts had no Planning record and 1 no recorded counts, and count as private/
    );
  });

  it('lists each recent year in the rows', () => {
    const x = input();
    const r = marketToday(x);
    expect(r.rows.map((w) => [w.year, w.observed, w.affordable, w.private])).toEqual([
      [2023, 30, 1, 29],
      [2024, 40, 1, 39],
      [2025, 50, 0, 50]
    ]);
    expect(r.rows[0].implied).toBe(sig6(x.impliedPerYear[2023]));
    expect(r.rows.map((w) => w.holdOutPredicted)).toEqual([110, 120, 130]);
  });
});

describe('marketToday: the reproduction check', () => {
  it('reproduces the observed count closely for small hazards, without a warning', () => {
    const r = marketToday(input());
    expect(Math.abs(r.reproduction! - 120) / 120).toBeLessThan(1e-4);
    expect(r.warnings.some((w) => /more than 2% apart/.test(w))).toBe(false);
    expect(r.today.provenance.method).toContain(`X = ${r.reproduction}`);
  });

  it('warns when the shifted model misses the observed count by more than 2%', () => {
    const r = marketToday(input({ hazard: 0.3, exposure: 1000 }));
    expect(r.warnings.some((w) => /more than 2% apart/.test(w))).toBe(true);
    expect(r.warnings.find((w) => /more than 2% apart/.test(w))).toMatch(
      /^market: the shifted published model predicts [\d.]+ starts in 2023-2025 against 120 observed \(more than 2% apart\)$/
    );
  });
});

describe('marketToday: the hold-out diagnostic', () => {
  it('reports the log ratio of observed to the hold-out prediction', () => {
    const r = marketToday(input());
    expect(r.holdOut).not.toBeNull();
    expect('logRatio' in r.holdOut!).toBe(true);
    const h = r.holdOut as { predicted: number; logRatio: number };
    expect(h.predicted).toBe(360);
    expect(h.logRatio).toBeCloseTo(Math.log(120 / 360), 9);
  });

  it('carries a failed refit as an error with the verbatim warning and the same today', () => {
    const good = marketToday(input());
    const r = marketToday(input({}, { holdOut: { error: 'singular' } }));
    expect(r.holdOut).toEqual({ error: 'singular' });
    expect(r.warnings).toContain(
      'market: the hold-out refit failed: singular; the report has no hold-out diagnostic'
    );
    expect(r.today).toEqual(good.today);
    expect(r.rows.map((w) => w.holdOutPredicted)).toEqual([null, null, null]);
  });
});

describe('marketToday: live errors', () => {
  const fails = (x: MarketInput, message: string) => {
    expect(() => marketToday(x)).toThrow(CalibrationError);
    expect(() => marketToday(x)).toThrow(message);
  };

  it('fails with no starts', () => {
    fails(input({ observed: [0, 0, 0], affordable: [0, 0, 0] }), 'market: no starts in 2023-2025');
  });

  it('fails when every start is in the affordable cohort', () => {
    fails(
      input({ observed: [2, 1, 1], affordable: [2, 1, 1] }),
      'market: no private starts in 2023-2025'
    );
  });

  it('fails when the implied starts are not positive', () => {
    const x = input();
    x.impliedPerYear[2023] = 0;
    x.impliedPerYear[2024] = 0;
    x.impliedPerYear[2025] = 0;
    fails(x, 'market: implied starts 0 in 2023-2025 are not positive');
  });

  it('fails when the panel starts do not match the initiation events', () => {
    const x = input();
    x.starts.push(start(2024));
    fails(x, 'market: 121 panel starts in 2023-2025 do not match 120 initiation events');
  });

  it('is a CalibrationError with exactly the message', () => {
    try {
      marketToday(input({ observed: [0, 0, 0], affordable: [0, 0, 0] }));
    } catch (e) {
      expect(e).toBeInstanceOf(CalibrationError);
      expect((e as Error).message).toBe('market: no starts in 2023-2025');
      return;
    }
    expect.unreachable('marketToday did not throw');
  });
});

describe('marketToday: the sanity band', () => {
  const BAND = /^market: today\.all -?[\d.]+ is outside \[ln 0\.1, ln 2\]$/;

  it('warns when today.all is far below the band', () => {
    const r = marketToday(input({ observed: [1, 0, 0], affordable: [0, 0, 0] }));
    expect(r.warnings.some((w) => BAND.test(w))).toBe(true);
  });

  it('does not warn when observed is about implied', () => {
    const r = marketToday(input({ observed: [100, 100, 100], affordable: [0, 0, 0] }));
    expect(r.warnings.some((w) => BAND.test(w))).toBe(false);
    expect(r.warnings).toEqual([]);
  });
});

describe('marketToday: the fixture profile', () => {
  it('ships the invented fixture levels at tier 4 with no checks', () => {
    const r = marketToday(input({}, { fixture: true, holdOut: null }));
    expect(r.today).toEqual({
      all: -0.693147,
      private: -0.798508,
      years: [2023, 2025],
      observed: { all: 10, private: 9 },
      implied: 20,
      provenance: r.today.provenance
    });
    expect(Object.keys(r.today)).toEqual([
      'all',
      'private',
      'years',
      'observed',
      'implied',
      'provenance'
    ]);
    expect(r.today.provenance.tier).toBe(4);
    expect(r.today.provenance.label).toMatch(/^fixture:/);
    expect(r.today.provenance.sources).toEqual([datasf('planningProjects')]);
    expect(r.today.provenance.method).toMatch(/invented/);
    expect(r.reproduction).toBeNull();
    expect(r.holdOut).toBeNull();
    expect(r.rows).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.cohorts).toEqual({ affordable: 2, private: 118, noRecord: 0, unknown: 0 });
  });

  it('does not throw on a fixture input with no starts', () => {
    const r = marketToday(
      input({ observed: [0, 0, 0], affordable: [0, 0, 0] }, { fixture: true, starts: [] })
    );
    expect(r.today.observed).toEqual({ all: 10, private: 9 });
    expect(r.cohorts).toEqual({ affordable: 0, private: 0, noRecord: 0, unknown: 0 });
  });

  it('takes the years from the last panel year', () => {
    const x = input({}, { fixture: true, holdOut: null });
    x.impliedPerYear[2026] = 5;
    expect(marketToday(x).today.years).toEqual([2024, 2026]);
  });
});

function at(
  year: number,
  stories: number | null,
  homes: number | null,
  cohort: StartCohort = 'private',
  type: BuildingType | null = null,
  valueOverCost = 0.95
): PanelStart {
  return { year, basis: 0, cohort, homes, stories, type, valueOverCost };
}

/** The weights input: every recent start hand-placed, one start before the weight years. */
function weightInput(over: Partial<MarketInput> = {}): MarketInput {
  const list = [
    at(2020, 5, 45),
    at(2023, 5, 45),
    at(2023, 8, 130, 'noRecord'),
    at(2024, 8, 130, 'unknown'),
    at(2024, null, 13),
    at(2025, 7, null),
    at(2025, null, 40),
    at(2025, 10, 100, 'affordable')
  ];
  return input({ observed: [2, 2, 3] }, { starts: list, ...over });
}

const share = (p: Prototype) => (p.shortfallPerHome + 65_000) / p.costPerHome;

describe('marketModel: the Controller cross-check', () => {
  it('reads the committed market.json to the spec values', () => {
    const { market, report } = marketModel(input());
    expect(market.crossCheck.logOdds).toBe(-1.28933);
    expect(report.means.costRecent).toBeCloseTo(115.266667, 5);
    expect(report.means.costReference).toBeCloseTo(101.747368, 5);
    expect(report.means.priceRecent).toBe(89.5);
    expect(report.means.priceReference).toBeCloseTo(85.878947, 5);
    expect(market.slope.crossChecks.costCoefficient).toBe(11.4345);
  });

  it('labels the cross-check tier 3 with the Controller source', () => {
    const p = marketModel(input()).market.crossCheck.provenance;
    expect(p.tier).toBe(3);
    expect(p.label).toBe(
      "The Controller's development model on its cost and price indices (tier 3, a cross-check; not used)"
    );
    expect(p.sources).toEqual([{ label: marketFile.source.label, url: marketFile.source.url }]);
    expect(p.method).toContain('chart-read, approximate');
    expect(p.method).toContain(
      "the Controller's model is annual, on a lot producing housing; ours is monthly, on a project's first filing; the two shifts are comparable only as odds ratios"
    );
    expect(p.method).toContain('2021-2023');
    expect(p.method).toContain('2005-2023');
  });

  it('fails when the price periods are not the panel years minus lagYears', () => {
    const file: MarketFile = structuredClone(marketFile);
    file.priceIndex.means[0].to = 2019;
    file.priceIndex.means[1].from = 2020;
    const x = input({}, { enrichment: { file, path: 'market.json' } });
    expect(() => marketModel(x)).toThrow(CalibrationError);
    expect(() => marketModel(x)).toThrow(
      'market: market.json: price periods 2005-2019, 2020-2023 do not match the panel years minus lagYears (2005-2020, 2021-2023)'
    );
  });
});

describe('marketModel: the weights and the slope', () => {
  it('weights the binned private starts of the weight years by prototype', () => {
    const { market, report } = marketModel(weightInput());
    expect(report.years).toEqual([2021, 2025]);
    expect(report.weights.map((w) => [w.id, w.starts, w.weight])).toEqual([
      ['A', 1, 0.25],
      ['B', 2, 0.5],
      ['C', 0, 0],
      ['D', 0, 0],
      ['E', 1, 0.25]
    ]);
    expect(report.weights.map((w) => w.rule)).toEqual([
      'Type V, homes ≥ 25; untyped: homes ≥ 25, stories ≤ 6',
      'Type III; untyped: homes ≥ 25, stories 7 to 10',
      "Type I up to C's stories; untyped: homes ≥ 25, stories 11 to 18",
      'untyped: homes ≥ 25, stories above 18',
      'Type V, homes under 25; untyped: homes under 25'
    ]);
    expect(report.priced).toEqual({ typed: 0, binned: 4 });
    expect(report.weights[1]).toMatchObject({
      uncoveredPerHome: 217_000,
      costPerHome: 736_700,
      uncoveredShare: 217_000 / 736_700
    });
    expect(report.unbinned).toEqual({ homes: 1, stories: 1 });
    expect(report.equalWeights).toBe(false);
    const E = PROTOTYPES[4];
    expect(report.typicalUncoveredShare).toBeCloseTo(
      0.25 * (242000 / 729700) +
        0.5 * (217000 / 736700) +
        0.25 * ((E.shortfallPerHome + LAND_PER_HOME.value) / E.costPerHome),
      12
    );
    expect(market.slope.perCostShare).toBe(
      sig6(slopeOf(modelOf(RISING), [0.95, 0.95, 0.95, 0.95], report.typicalUncoveredShare))
    );
    expect(market.persistence.provenance.tier).toBe(2);
    expect(market.slope.crossChecks.fromResidual).toBe(
      sig6(-market.today.private / report.typicalUncoveredShare)
    );
    const [A, B] = PROTOTYPES;
    const value = (p: Prototype) => p.costPerHome / (p.costPerHome - p.shortfallPerHome);
    expect(report.typicalCostOverValue).toBeCloseTo(
      0.25 * value(A) + 0.5 * value(B) + 0.25 * value(E),
      12
    );
    expect(market.slope.crossChecks.priceCoefficient).toBe(
      sig6(0.0143 * 89.5 * report.typicalCostOverValue)
    );
    expect(share(A)).toBeCloseTo(242000 / 729700, 12);
  });

  it('prices a start by its permit construction type, binning only untyped ones', () => {
    // Weight years 2021-2025. Typed: Type I at 5 stories is C (the binning says A), Type I at 18
    // stories is between C and D, Type III at 4 stories is B (the binning says A), Type V of 10
    // homes is E. Untyped: 8 stories, 130 homes, binned B.
    const list = [
      at(2023, 5, 45, 'private', 'I'),
      at(2024, 18, 200, 'private', 'I'),
      at(2024, 4, 30, 'private', 'III'),
      at(2025, 3, 10, 'private', 'V'),
      at(2025, 8, 130)
    ];
    const { market, report } = marketModel(input({ observed: [1, 2, 2] }, { starts: list }));
    expect(report.priced).toEqual({ typed: 4, binned: 1 });
    expect(report.weights.map((w) => [w.id, w.starts, w.weight])).toEqual([
      ['A', 0, 0],
      ['B', 2, 0.4],
      ['C', 1, 0.2],
      ['D', 0, 0],
      ['E', 1, 0.2],
      ['I18', 1, 0.2]
    ]);
    const i18 = report.weights[5];
    expect(i18.costPerHome).toBeCloseTo(857_700 + (5 / 11) * 61_000, 6);
    expect(i18.rule).toBe('Type I, 18 stories (between C and D)');
    const [, B, C, , E] = PROTOTYPES;
    const u = (p: Prototype) => (p.shortfallPerHome + 65_000) / p.costPerHome;
    expect(report.typicalUncoveredShare).toBeCloseTo(
      0.4 * u(B) + 0.2 * u(C) + 0.2 * u(E) + 0.2 * i18.uncoveredShare,
      12
    );
    expect(market.slope.perCostShare).toBe(
      sig6(slopeOf(modelOf(RISING), Array(5).fill(0.95), report.typicalUncoveredShare))
    );
    expect(report.counts['calibration.market.typedStarts']).toBe(4);
    expect(report.counts['calibration.market.binnedStarts']).toBe(1);
    expect(market.slope.provenance.method).toContain(
      "4 priced by their permit's construction type"
    );
    // a Type I start with no stories is left out (its price needs them)
    const noStories = marketModel(
      input(
        { observed: [1, 2, 2] },
        { starts: [...list.slice(0, 4), at(2025, null, 40, 'private', 'I')] }
      )
    ).report;
    expect(noStories.unbinned).toEqual({ homes: 0, stories: 1 });
  });

  it('labels the slope tier 2 with counts, sources and the window', () => {
    const p = marketModel(weightInput()).market.slope.provenance;
    expect(p.tier).toBe(2);
    expect(p.label).toBe(
      "Odds shift for public money: the start model's valueOverCost term over 4 priced private starts of 2021-2025 (tier 2)"
    );
    expect(p.n).toBe(4);
    expect(p.window).toEqual(['2021-01-01', '2025-12-31']);
    const urls = p.sources.map((s) => s.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const s of [
      datasf('planningProjects'),
      datasf('permits'),
      ...PROTOTYPES[0].provenance.sources
    ]) {
      expect(urls).toContain(s.url);
    }
    expect(p.method).toContain('typicalUncoveredShare');
    expect(p.method).toMatch(/1 start.* homes not recorded/);
    const c = marketModel(weightInput()).market.slope.crossChecks.provenance;
    expect(c.tier).toBe(3);
    expect(c.sources).toEqual([{ label: marketFile.source.label, url: marketFile.source.url }]);
    expect(c.method).toContain('costCoefficient');
    expect(c.method).toContain('priceCoefficient');
  });

  it('fails live when no private start of the weight years has a prototype', () => {
    const x = input(
      { observed: [1, 0, 1] },
      { starts: [at(2023, null, null), at(2025, null, 30)] }
    );
    expect(() => marketModel(x)).toThrow(CalibrationError);
    expect(() => marketModel(x)).toThrow('market: no private start in 2021-2025 has a prototype');
  });

  it('falls back to equal weights in the fixture when no start is binned', () => {
    const { market, report } = marketModel(input({}, { fixture: true, holdOut: null, starts: [] }));
    expect(report.equalWeights).toBe(true);
    expect(report.weights.map((w) => w.weight)).toEqual([0.2, 0.2, 0.2, 0.2, 0.2]);
    expect(market.slope.perCostShare).toBe(
      sig6(-market.today.private / report.typicalUncoveredShare)
    );
  });

  it('guards a prototype with no positive value per home', () => {
    const prototypes = PROTOTYPES.map((p) =>
      p.id === 'A' ? { ...p, shortfallPerHome: p.costPerHome } : p
    );
    const x = weightInput({ prototypes });
    expect(() => marketModel(x)).toThrow(CalibrationError);
    expect(() => marketModel(x)).toThrow('market: prototype A has no positive value per home');
  });

  it('guards a typicalUncoveredShare that is not positive', () => {
    const prototypes = PROTOTYPES.map((p) => ({ ...p, shortfallPerHome: -65_000 }));
    const x = weightInput({ prototypes });
    expect(() => marketModel(x)).toThrow(CalibrationError);
    expect(() => marketModel(x)).toThrow('market: typicalUncoveredShare 0 is not positive');
  });
});

describe('marketModel: the slope from the start model', () => {
  it('is positive on a model whose valueOverCost coefficients rise', () => {
    const m = marketModel(weightInput({ startResponse: fitOf(modelOf(RISING)) }));
    expect(m.market.slope.perCostShare).toBeGreaterThan(0);
  });

  it('is 0 on flat coefficients, builds, and prints the report line', () => {
    const flat = fitOf(modelOf(Array(8).fill(0.2)));
    const m = marketModel(weightInput({ startResponse: flat }));
    expect(m.market.slope.perCostShare).toBe(0);
    const lines = marketReportExtra(outOf(m, flat));
    const line = lines.filter((l) => l.includes('perCostShare 0'));
    expect(line).toHaveLength(1);
    expect(line[0]).toBe(
      `Slope perCostShare 0 (0 or less), shipped as fitted: valueOverCost bins [${VALUE_OVER_COST_EDGES.join(', ')}], coefficients [${Array(8).fill(0.2).join(', ')}], standard errors [${Array(8).fill(0.05).join(', ')}]; the Controller's cost coefficient ${m.market.slope.crossChecks.costCoefficient}.`
    );
    expect(() => parseCalibration({ ...fixtureCalibration, market: m.market })).not.toThrow();
  });

  it('is never negative on a panel whose valueOverCost bins fall before pooling', () => {
    // events per bin over equal exposure: falls of about one, three and six standard errors
    const events = [100, 200, 185, 260, 210, 420, 260, 500];
    const cells: FitCell[] = events.map((e, b) => ({
      bins: [b],
      basis: 0,
      exposure: 20_000,
      events: e
    }));
    const pooled = fitPooled(cells, ['valueOverCost'], [VALUE_OVER_COST_EDGES], 1);
    expect(pooled.poolings.length).toBeGreaterThanOrEqual(3);
    expect(pooled.poolings.some((p) => p.fall / p.standardError >= 5)).toBe(true);
    const model: InitiationModel = {
      ...modelOf([]),
      terms: [{ feature: 'valueOverCost', bins: pooled.edges[0], coef: pooled.fit.coef[0] }]
    };
    for (let i = 1; i < model.terms[0].coef.length; i++) {
      expect(model.terms[0].coef[i]).toBeGreaterThanOrEqual(model.terms[0].coef[i - 1]);
    }
    const m = marketModel(weightInput({ startResponse: fitOf(model) }));
    expect(m.market.slope.perCostShare).toBeGreaterThanOrEqual(0);
    const grid = Array.from({ length: 60 }, (_, i) => 0.3 + i * 0.025);
    expect(slopeOf(model, grid, 0.3)).toBeGreaterThanOrEqual(0);
    for (const v of grid) expect(slopeOf(model, [v], 0.3)).toBeGreaterThanOrEqual(0);
  });

  it('a start with no gaining option gains nothing', () => {
    expect(slopeOf(modelOf(RISING), [0, 0, 0], 0.3)).toBe(0);
  });

  it('is the mean log-odds gain over the share', () => {
    // 0.95 sits in the 0.9 bin (0.4); 0.95 ÷ 0.7 in the 1.25 bin (0.7): a gain of 0.3
    expect(slopeOf(modelOf(RISING), [0.95], 0.3)).toBeCloseTo(1, 12);
    // 1.2 ÷ 0.7 stays in the 1.25 bin... from 1.1 (0.6): 0.1; with the first, a mean of 0.2
    expect(slopeOf(modelOf(RISING), [0.95, 1.2], 0.3)).toBeCloseTo(0.2 / 0.3, 12);
    expect(slopeOf(modelOf(RISING), [], 0.3)).toBe(0);
  });

  it('is 0 for every start when the model has no valueOverCost term', () => {
    const none = { ...modelOf(RISING), terms: [] };
    expect(slopeOf(none, [0.5, 0.95], 0.3)).toBe(0);
    expect(marketModel(weightInput({ startResponse: fitOf(none) })).market.slope.perCostShare).toBe(
      0
    );
  });

  it("fromResidual is minus today's private level over the typical share", () => {
    const m = marketModel(weightInput());
    expect(m.market.slope.crossChecks.fromResidual).toBe(
      sig6(-m.market.today.private / m.report.typicalUncoveredShare)
    );
    expect(m.market.slope.crossChecks.provenance.method).toContain('fromResidual');
  });

  it('states s, the start count, the mean gain and the formula in its method', () => {
    const m = marketModel(weightInput());
    const s = m.report.typicalUncoveredShare;
    expect(m.report.meanGain).toBeCloseTo(0.3, 12);
    const method = m.market.slope.provenance.method;
    expect(method).toContain(
      `typicalUncoveredShare = Σ w_p × uncoveredPerHome ÷ costPerHome = ${sig6(s)}`
    );
    expect(method).toContain('4 priced private starts');
    expect(method).toContain(`mean gain ${sig6(m.report.meanGain)}`);
    expect(method).toContain(
      `perCostShare = ${sig6(m.report.meanGain)} ÷ ${sig6(s)} = ${m.market.slope.perCostShare}`
    );
  });

  it('the Controller cross-checks keep their values', () => {
    const { market, report } = marketModel(weightInput());
    const bc = marketFile.coefficients.cost.value;
    const bp = marketFile.coefficients.price.value;
    expect(market.slope.crossChecks.costCoefficient).toBe(sig6(-bc * report.means.costRecent));
    expect(market.slope.crossChecks.priceCoefficient).toBe(
      sig6(bp * report.means.priceRecent * report.typicalCostOverValue)
    );
  });

  it('fails on a typical uncovered share of 1 or more', () => {
    const allUncovered = PROTOTYPES.map((p) => ({ ...p, shortfallPerHome: p.costPerHome - 1 }));
    const x = weightInput({ prototypes: allUncovered });
    expect(() => marketModel(x)).toThrow(CalibrationError);
    expect(() => marketModel(x)).toThrow(/^market: typicalUncoveredShare [\d.]+ is 1 or more$/);
  });

  it("the fixture's slope is minus today's private level over the typical share, tier 4", () => {
    const f = marketModel(input({}, { fixture: true, holdOut: null }));
    const expected = sig6(-f.market.today.private / f.report.typicalUncoveredShare);
    expect(f.market.slope.perCostShare).toBe(expected);
    expect(f.market.slope.crossChecks.fromResidual).toBe(expected);
    expect(f.market.slope.provenance.tier).toBe(4);
    expect(f.market.slope.provenance.label).toMatch(/^fixture/);
  });

  it('the correlation of valueOverCost with the cost share runs over the priced starts', () => {
    // A (5 stories, 45 homes), E (13 homes), B (8 stories, 130 homes) twice; the start of 2020,
    // the unbinned ones and the affordable one are left out
    const list = [
      at(2020, 5, 45, 'private', null, 3),
      at(2023, 5, 45, 'private', null, 0.8),
      at(2023, 8, 130, 'noRecord', null, 1.1),
      at(2024, 8, 130, 'unknown', null, 1.2),
      at(2024, null, 13, 'private', null, 0.7),
      at(2025, 7, null, 'private', null, 3),
      at(2025, null, 40, 'private', null, 3),
      at(2025, 10, 100, 'affordable', null, 3)
    ];
    const { report } = marketModel(input({ observed: [2, 2, 3] }, { starts: list }));
    const y = (id: string) => report.weights.find((w) => w.id === id)!.uncoveredShare;
    const xs = [0.8, 1.1, 1.2, 0.7];
    const ys = [y('A'), y('B'), y('B'), y('E')];
    const mx = xs.reduce((a, v) => a + v, 0) / 4;
    const my = ys.reduce((a, v) => a + v, 0) / 4;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < 4; i++) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) ** 2;
      syy += (ys[i] - my) ** 2;
    }
    expect(report.valueOverCostVsShare.n).toBe(4);
    expect(report.valueOverCostVsShare.r).toBeCloseTo(sxy / Math.sqrt(sxx * syy), 10);
  });

  it('the correlation is NaN with no spread', () => {
    const { report } = marketModel(weightInput());
    expect(report.valueOverCostVsShare.n).toBe(4);
    expect(report.valueOverCostVsShare.r).toBeNaN();
  });

  it('marketReportExtra prints the correlation and the persistence', () => {
    const m = marketModel(weightInput());
    const lines = marketReportExtra(outOf(m));
    const r = lines.filter((l) => l.includes('valueOverCost') && l.includes('r = '));
    expect(r).toHaveLength(1);
    expect(r[0]).toContain(String(m.market.slope.perCostShare));
    const p = m.market.persistence;
    expect(lines).toContain(
      `Persistence ${p.yearly}, standard error ${p.standardError}, ${p.years} year pairs: ${p.provenance.label}`
    );
    expect(lines.some((l) => l.includes('(0 or less)'))).toBe(false);
    const held = marketModel(input({}, { fixture: true, holdOut: null }));
    expect(
      marketReportExtra(outOf(held)).some((l) => l.includes('held') || l.includes('fixture'))
    ).toBe(true);
  });

  it('marketDiagnostics returns the figures recorded for the model object marketModel returned', () => {
    const m = marketModel(weightInput());
    expect(marketDiagnostics(m.market)).toEqual({
      correlation: m.report.valueOverCostVsShare.r,
      meanGain: m.report.meanGain,
      typicalUncoveredShare: m.report.typicalUncoveredShare,
      pricedStarts: m.report.valueOverCostVsShare.n
    });
    expect(marketDiagnostics(JSON.parse(JSON.stringify(m.market)))).toBeUndefined();
    expect(marketDiagnostics({ ...m.market })).toBeUndefined();
  });

  it('marketReportExtra reads the figures recorded for the model, with no report', () => {
    const m = marketModel(weightInput());
    const d = marketDiagnostics(m.market)!;
    const lines = marketReportExtra(outOf(m));
    expect(lines[0]).toBe(
      `The slope ${m.market.slope.perCostShare}, read from the valueOverCost term (mean gain ${sig6(d.meanGain)} over typical uncovered share ${sig6(d.typicalUncoveredShare)}); correlation of valueOverCost with the slope's cost share over ${d.pricedStarts} priced private starts: r = not finite.`
    );
  });

  it('marketReportExtra prints the model alone and says the correlation is not available', () => {
    const m = marketModel(weightInput());
    const parsed: MarketModel = JSON.parse(JSON.stringify(m.market));
    const lines = marketReportExtra(outOf({ market: parsed, report: m.report }));
    const s = parsed.slope;
    const p = parsed.persistence;
    expect(lines).toEqual([
      `The slope ${s.perCostShare}: ${s.provenance.label}. Cross-checks: costCoefficient ${s.crossChecks.costCoefficient}, priceCoefficient ${s.crossChecks.priceCoefficient}, fromResidual ${s.crossChecks.fromResidual}.`,
      "The correlation of valueOverCost with the slope's cost share is not available: no figures were recorded for this model.",
      `Persistence ${p.yearly}, standard error ${p.standardError}, ${p.years} year pairs: ${p.provenance.label}`
    ]);
  });

  it('marketReportExtra keeps the 0-or-less line for a model with no recorded figures', () => {
    const flat = fitOf(modelOf(Array(8).fill(0.2)));
    const m = marketModel(weightInput({ startResponse: flat }));
    const parsed: MarketModel = JSON.parse(JSON.stringify(m.market));
    const lines = marketReportExtra(outOf({ market: parsed, report: m.report }, flat));
    expect(lines.filter((l) => l.includes('(0 or less)'))).toHaveLength(1);
  });

  it('marketReportExtra prints nothing without the market', () => {
    expect(marketReportExtra({ calibration: {} } as unknown as CalOutput)).toEqual([]);
  });
});

describe('marketModel: the hold-out never reaches market', () => {
  it('gives the same market for a different hold-out prediction or a failed refit', () => {
    const good = input();
    const other = input();
    other.holdOut = {
      ...(good.holdOut as Exclude<MarketInput['holdOut'], null | { error: string }>),
      predicted: 999
    };
    const failed = input({}, { holdOut: { error: 'singular' } });
    const a = marketModel(good).market;
    for (const x of [other, failed]) {
      const b = marketModel(x).market;
      expect(b).toEqual(a);
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    }
  });
});

describe('marketModel: the cross-check gap warning', () => {
  const GAP =
    /^market: today\.all -?[\d.]+ differs from the Controller cross-check -1\.28933 by more than 1$/;

  it('warns when today.all is far from the cross-check, after the today warnings', () => {
    const { report } = marketModel(input({ observed: [100, 100, 100], affordable: [0, 0, 0] }));
    expect(report.warnings.some((w) => GAP.test(w))).toBe(true);
    expect(GAP.test(report.warnings.at(-1)!)).toBe(true);
  });

  it('does not warn near the design level', () => {
    const { market, report } = marketModel(
      input({ observed: [52, 53, 53], affordable: [0, 0, 0] })
    );
    expect(market.today.all).toBeCloseTo(-0.64, 1);
    expect(report.warnings.some((w) => GAP.test(w))).toBe(false);
  });

  it('does not warn in the fixture', () => {
    const { report } = marketModel(input({}, { fixture: true, holdOut: null }));
    expect(report.warnings).toEqual([]);
  });
});

describe('marketModel: shapes, tiers and counts', () => {
  it('emits market and slope keys in declaration order with the live tiers', () => {
    const { market, report } = marketModel(input());
    expect(report.mode).toBe('fit');
    expect(Object.keys(market)).toEqual(['today', 'crossCheck', 'persistence', 'slope']);
    expect(Object.keys(market.slope)).toEqual(['perCostShare', 'provenance', 'crossChecks']);
    expect(Object.keys(market.slope.crossChecks)).toEqual([
      'costCoefficient',
      'priceCoefficient',
      'fromResidual',
      'provenance'
    ]);
    expect(market.today.provenance.tier).toBe(2);
    expect(market.crossCheck.provenance.tier).toBe(3);
    expect(market.slope.provenance.tier).toBe(2);
    expect(market.slope.crossChecks.provenance.tier).toBe(3);
    for (const p of [market.today.provenance, market.slope.provenance]) {
      expect(p.n).toBeTypeOf('number');
      expect(p.window).toHaveLength(2);
    }
  });

  it('labels every fixture provenance tier 4 and fixture:, with the live cross-check value', () => {
    const { market, report } = marketModel(input({}, { fixture: true, holdOut: null }));
    expect(report.mode).toBe('fixture');
    expect(market.crossCheck.logOdds).toBe(-1.28933);
    for (const p of [
      market.today.provenance,
      market.crossCheck.provenance,
      market.slope.provenance,
      market.slope.crossChecks.provenance
    ]) {
      expect(p.tier).toBe(4);
      expect(p.label).toMatch(/^fixture:/);
    }
    expect(market.slope.perCostShare).toBe(
      sig6(-market.today.private / report.typicalUncoveredShare)
    );
  });

  it('counts the panel starts', () => {
    expect(marketModel(weightInput()).report.counts).toEqual({
      'calibration.market.recentStarts': 7,
      'calibration.market.recentPrivate': 6,
      'calibration.market.recentAffordable': 1,
      'calibration.market.recentNoRecord': 1,
      'calibration.market.recentUnknown': 1,
      'calibration.market.weightStarts': 4,
      'calibration.market.typedStarts': 0,
      'calibration.market.binnedStarts': 4,
      'calibration.market.unbinnedHomes': 1,
      'calibration.market.unbinnedStories': 1
    });
  });

  it('counts the panel starts in the fixture too', () => {
    const counts = marketModel(weightInput({ fixture: true, holdOut: null })).report.counts;
    expect(counts['calibration.market.recentStarts']).toBe(7);
    expect(counts['calibration.market.weightStarts']).toBe(4);
  });
});

describe('persistenceOf', () => {
  const src = [{ label: 'a source', url: 'https://example.org/a' }];
  const series = (f: (k: number) => number, n = 10): Record<number, number> =>
    Object.fromEntries(Array.from({ length: n }, (_, k) => [2010 + k, f(k)]));
  it('a series that halves each year gives 0.5', () => {
    expect(
      persistenceOf(
        series((k) => 2 ** -k),
        src
      ).yearly
    ).toBeCloseTo(0.5, 6);
  });
  it('a constant series gives 1', () => {
    expect(
      persistenceOf(
        series(() => -0.4),
        src
      ).yearly
    ).toBe(1);
  });
  it('a series that alternates in sign gives 0', () => {
    expect(
      persistenceOf(
        series((k) => (k % 2 ? -0.3 : 0.3)),
        src
      ).yearly
    ).toBe(0);
  });
  it('four year pairs give 1 at tier 4', () => {
    const p = persistenceOf(
      series((k) => 2 ** -k, 5),
      src
    );
    expect(p).toMatchObject({ yearly: 1, standardError: 0, years: 4 });
    expect(p.provenance).toMatchObject({ tier: 4, label: 'held: too few years (invented)' });
  });
  it('every earlier residual 0 gives 1 at tier 4', () => {
    const p = persistenceOf(
      series(() => 0),
      src
    );
    expect(p).toMatchObject({ yearly: 1, standardError: 0 });
    expect(p.provenance.tier).toBe(4);
  });
  it('a fitted persistence is tier 2 and states its pairs', () => {
    const p = persistenceOf(
      series((k) => 2 ** -k),
      src
    );
    expect(p.provenance.tier).toBe(2);
    expect(p.provenance.n).toBe(9);
    expect(p.provenance.sources).toEqual(src);
    expect(p.years).toBe(9);
  });
  it('holds the slope to 1 but reports the standard error of the unheld one', () => {
    const p = persistenceOf(
      series((k) => 1.5 ** k),
      src
    );
    expect(p.yearly).toBe(1);
    expect(p.standardError).toBeGreaterThanOrEqual(0);
  });
  it('pairs only consecutive years across a gap', () => {
    const gap = Object.fromEntries(
      Object.entries(series((k) => 2 ** -k, 11)).filter(([y]) => y !== '2015')
    );
    const p = persistenceOf(gap, src);
    expect(p.years).toBe(8);
    expect(p.yearly).toBeCloseTo(0.5, 6);
  });
  it('computes the standard error of the slope', () => {
    // r = [1, 1, 3, 1, 1, 3]: pairs (1,1) (1,3) (3,1) (1,1) (1,3)
    const r = { 2010: 1, 2011: 1, 2012: 3, 2013: 1, 2014: 1, 2015: 3 };
    const sxx = 1 + 1 + 9 + 1 + 1;
    const slope = (1 + 3 + 3 + 1 + 3) / sxx;
    const rss = [1, 3, 1, 1, 3].reduce((a, y, i) => a + (y - slope * [1, 1, 3, 1, 1][i]) ** 2, 0);
    const p = persistenceOf(r, src);
    expect(p.standardError).toBeCloseTo(Math.sqrt(rss / 4 / sxx), 5);
    expect(p.yearly).toBeCloseTo(slope, 5);
  });
});

describe('yearlyResiduals', () => {
  it('leaves out a year with no observed start', () => {
    expect(yearlyResiduals({ 2010: 0, 2011: 4 }, { 2010: 2, 2011: 2 })).toEqual({
      2011: Math.log(2)
    });
  });
  it('leaves out a year with no implied start', () => {
    expect(yearlyResiduals({ 2010: 3, 2011: 4 }, { 2011: 2 })).toEqual({
      2011: Math.log(2)
    });
  });
});

describe('marketModel: persistence', () => {
  it('ships the fitted persistence over the panel years', () => {
    const { market } = marketModel(input());
    expect(market.persistence.years).toBeGreaterThan(0);
    expect(market.persistence.provenance.tier).toBe(2);
  });
  it("ships the fixture's 1", () => {
    const { market } = marketModel(input({}, { fixture: true, holdOut: null }));
    expect(market.persistence).toMatchObject({ yearly: 1, standardError: 0, years: 0 });
    expect(market.persistence.provenance).toMatchObject({
      tier: 4,
      label: "fixture: today's market held (the fixture's)"
    });
  });
  it('leaves today to its present rule', () => {
    const x = input();
    expect(marketModel(x).market.today).toEqual(marketToday(x).today);
  });

  it("reads each year's residual at its cells' own basis, so a permit basis offset is not market", () => {
    // 2007-2014 are counted from permits: the back-cast's basis 1 rows carry a constant offset in
    // their implied starts; the published (basis 0) implied starts do not
    const basisOffset = 0.8;
    const x = input();
    const market: Record<number, number> = {};
    const backcastByYear: NonNullable<MarketInput['backcastByYear']> = [];
    for (let y = 2007; y <= 2025; y++) {
      const permitYear = y <= 2014;
      const published = x.impliedPerYear[y];
      // half the year's implied starts on each basis; the permit half carries the offset
      const own = permitYear ? published / 2 + (published / 2) * Math.exp(basisOffset) : published;
      if (y < 2023) {
        market[y] = 0.4 * 0.7 ** (y - 2007) * (y % 3 === 0 ? 1.1 : 1);
        x.observedPerYear[y] = own * Math.exp(market[y]);
      } else {
        market[y] = Math.log(x.observedPerYear[y] / own);
      }
      backcastByYear.push({
        year: y,
        basis: 0,
        exposure: 1,
        observed: x.observedPerYear[y] / 2,
        predicted: published / 2
      });
      if (permitYear) {
        backcastByYear.push({
          year: y,
          basis: 1,
          exposure: 1,
          observed: x.observedPerYear[y] / 2,
          predicted: (published / 2) * Math.exp(basisOffset)
        });
      } else {
        backcastByYear[backcastByYear.length - 1].predicted = published;
      }
    }
    const { market: m } = marketModel({ ...x, backcastByYear });
    const expected = persistenceOf(market, x.initiationSources);
    expect(m.persistence.yearly).toBeCloseTo(expected.yearly, 5);
    expect(m.persistence.standardError).toBeCloseTo(expected.standardError, 5);
    expect(m.persistence.years).toBe(18);
    // read at basis 0, the permit years' residuals carry the offset and the persistence moves
    const published = persistenceOf(
      yearlyResiduals(x.observedPerYear, x.impliedPerYear),
      x.initiationSources
    );
    expect(Math.abs(published.yearly - expected.yearly)).toBeGreaterThan(0.01);
    // today keeps its present rule
    expect(m.today).toEqual(marketToday(x).today);
  });
});
