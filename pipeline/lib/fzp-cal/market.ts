/**
 * Today's market (market-baseline spec §4.4, §4.6): the recent years' observed starts against the
 * starts the published start model implies for them, the reproduction check, the hold-out
 * diagnostic, the live errors and warnings, and the fixture's invented levels. A pure function of
 * the initiation report's per-year sums, the panel's counted starts and the enrichment file.
 * `marketModel` adds the Controller cross-check, the public-money slope and the build's counts.
 */
import { log } from '../../../src/lib/timelapse/math';
import { binIndex } from '../../../src/lib/timelapse/model';
import {
  type InitiationModel,
  type MarketPersistence,
  type MarketModel,
  type Provenance
} from '../../../src/lib/timelapse/types';
import {
  PROTOTYPES,
  costPerHome,
  prototypeFor,
  uncoveredPerHome,
  type Prototype,
  type PrototypeId
} from '../../../src/lib/sim/finance/prototypes';
import { optionPrototype, type PriceKey } from '../../../src/lib/sim/choice/pricing';
import type { PriceStep } from '../../../src/lib/sim/choice/types';
import { AFFORDABLE_COHORT_SHARE, type StartCohort } from '../affordable-cohort';
import type { MarketFile } from '../../enrichment/market-schema';
import type { InitiationReport, StartResponseFit } from './initiation';
import { logistic } from './irls';
import type { PanelStart } from './panel';
import { datasf } from './provenance';
import { sig6 } from './tail';
import { CalibrationError } from './types';
import type { CalOutput } from './calibrate';

/** F2: the last three panel years. */
export const RECENT_YEARS = 3;
/** F2: the last five panel years (the slope weights). */
export const WEIGHT_YEARS = 5;

/** The reproduction check's tolerance: the back-cast's `BACKCAST_TOL` (tier 4). */
const REPRODUCTION_TOL = 0.02;
/** The tier 4 sanity band on `today.all`. */
const BAND: [number, number] = [log(0.1), log(2)];

/** The cohort threshold as a percentage, for the method text (one source: affordable-cohort.ts). */
const AFFORDABLE_PERCENT = `${+(AFFORDABLE_COHORT_SHARE * 100).toPrecision(12)}%`;

/** The fixture's invented counts (spec §4.4, "Fixture profile"). */
const FIXTURE = { observed: 10, private: 9, implied: 20 } as const;

export interface MarketInput {
  /** `CalProfile.fixtureInitiation` */
  fixture: boolean;
  /** `InitiationReport.impliedPerYear` */
  impliedPerYear: Record<number, number>;
  /**
   * `InitiationReport.backcast.byYear`: the shipped fit's prediction for each year's cells at
   * each cell's own basis. The yearly residuals the persistence is fitted from are read against
   * its sum per year, over the years of `impliedPerYear`; absent, against `impliedPerYear`.
   */
  backcastByYear?: InitiationReport['backcast']['byYear'];
  observedPerYear: Record<number, number>;
  recentCells: { exposure: number; z: number }[];
  holdOut: InitiationReport['holdOut'];
  starts: PanelStart[];
  enrichment: { file: MarketFile; path: string };
  initiationSources: { label: string; url: string }[];
  /** defaults to PROTOTYPES; injectable so the guards of spec §4.4 are testable */
  prototypes?: readonly Prototype[];
  /**
   * The shipped price step's cost ratio above the top anchor (`PriceStep.aboveTopCostRatio`): a
   * typed Type I start above D's stories is priced with it.
   */
  aboveTopCostRatio: number;
  /** The start-response fit (`fitStartResponse`); the slope reads its model's valueOverCost term. */
  startResponse: StartResponseFit;
}

export interface MarketTodayResult {
  today: MarketModel['today'];
  /** one per recent year; [] in fixture */
  rows: {
    year: number;
    observed: number;
    affordable: number;
    private: number;
    implied: number;
    holdOutPredicted: number | null;
  }[];
  /** the recent years' panel starts by cohort (fixture too) */
  cohorts: Record<StartCohort, number>;
  /** X: the published model shifted by today.all over the recent cells; null in fixture */
  reproduction: number | null;
  /** null in fixture */
  holdOut: { predicted: number; logRatio: number } | { error: string } | null;
  warnings: string[];
}

/** The recent years `[L − 2, L]`, L the largest key of `impliedPerYear`, and the first year. */
function panelYears(impliedPerYear: Record<number, number>): {
  first: number;
  years: [number, number];
} {
  const keys = Object.keys(impliedPerYear).map(Number);
  if (keys.length === 0) throw new CalibrationError('market: the initiation report has no years');
  const last = Math.max(...keys);
  return { first: Math.min(...keys), years: [last - RECENT_YEARS + 1, last] };
}

function countCohorts(starts: PanelStart[]): Record<StartCohort, number> {
  const c: Record<StartCohort, number> = { affordable: 0, private: 0, noRecord: 0, unknown: 0 };
  for (const s of starts) c[s.cohort]++;
  return c;
}

const sumOver = (r: Record<number, number>, [y0, y1]: [number, number]): number => {
  let s = 0;
  for (let y = y0; y <= y1; y++) s += r[y] ?? 0;
  return s;
};

/** Today's levels, the checks, the errors and warnings (spec §4.4); the fixture's fixed levels. */
export function marketToday(x: MarketInput): MarketTodayResult {
  const { first, years } = panelYears(x.impliedPerYear);
  const [y0, y1] = years;
  const span = `${y0}-${y1}`;
  const window: [string, string] = [`${y0}-01-01`, `${y1}-12-31`];
  const recent = x.starts.filter((s) => s.year >= y0 && s.year <= y1);
  const cohorts = countCohorts(recent);

  if (x.fixture) {
    return {
      today: {
        all: sig6(log(FIXTURE.observed / FIXTURE.implied)),
        private: sig6(log(FIXTURE.private / FIXTURE.implied)),
        years,
        observed: { all: FIXTURE.observed, private: FIXTURE.private },
        implied: FIXTURE.implied,
        provenance: {
          tier: 4,
          label: `fixture: today's market in ${span}, invented counts (tier 4)`,
          sources: [datasf('planningProjects')],
          method: `The counts are invented for the fixture build, not measured: ${FIXTURE.observed} observed starts (${FIXTURE.private} private) against ${FIXTURE.implied} implied, chosen to give round factors on the odds (ln 0.5 and ln 0.45).`,
          n: FIXTURE.observed,
          window
        }
      },
      rows: [],
      cohorts,
      reproduction: null,
      holdOut: null,
      warnings: []
    };
  }

  const O = sumOver(x.observedPerYear, years);
  if (O === 0) throw new CalibrationError(`market: no starts in ${span}`);
  if (recent.length !== O) {
    throw new CalibrationError(
      `market: ${recent.length} panel starts in ${span} do not match ${O} initiation events`
    );
  }
  const A = cohorts.affordable;
  const Op = O - A;
  if (Op === 0) throw new CalibrationError(`market: no private starts in ${span}`);
  const I = sig6(sumOver(x.impliedPerYear, years));
  if (!Number.isFinite(I) || I <= 0) {
    throw new CalibrationError(`market: implied starts ${I} in ${span} are not positive`);
  }

  const all = sig6(log(O / I));
  const priv = sig6(log(Op / I));
  let X = 0;
  for (const c of x.recentCells) X += c.exposure * logistic(c.z + all);
  X = sig6(X);

  const warnings: string[] = [];
  if (all < BAND[0] || all > BAND[1]) {
    warnings.push(`market: today.all ${all} is outside [ln 0.1, ln 2]`);
  }
  if (Math.abs(X - O) > REPRODUCTION_TOL * O) {
    warnings.push(
      `market: the shifted published model predicts ${X} starts in ${span} against ${O} observed (more than 2% apart)`
    );
  }

  let holdOut: MarketTodayResult['holdOut'] = null;
  const holdOutByYear = new Map<number, number>();
  if (x.holdOut !== null && 'error' in x.holdOut) {
    holdOut = { error: x.holdOut.error };
  } else if (x.holdOut !== null) {
    const h = x.holdOut;
    for (const row of h.rows) holdOutByYear.set(row.year, row.predicted);
    holdOut =
      h.observed > 0 && h.predicted > 0
        ? { predicted: h.predicted, logRatio: log(h.observed / h.predicted) }
        : { error: `observed ${h.observed} or predicted ${h.predicted} is not positive` };
  }
  if (holdOut !== null && 'error' in holdOut) {
    warnings.push(
      `market: the hold-out refit failed: ${holdOut.error}; the report has no hold-out diagnostic`
    );
  }

  const rows: MarketTodayResult['rows'] = [];
  for (let y = y0; y <= y1; y++) {
    const observed = x.observedPerYear[y] ?? 0;
    const affordable = recent.filter((s) => s.year === y && s.cohort === 'affordable').length;
    rows.push({
      year: y,
      observed,
      affordable,
      private: observed - affordable,
      implied: sig6(x.impliedPerYear[y] ?? 0),
      holdOutPredicted: holdOutByYear.get(y) ?? null
    });
  }

  const provenance: Provenance = {
    tier: 2,
    label: `Today's market: new-project filings in ${span} against the starts the start model, fitted on ${first}-${y1}, implies for those years (tier 2)`,
    sources: x.initiationSources,
    method:
      `O = ${O} new-project filings in ${span} (every initiation event of the panel, both bases); ` +
      `A = ${A} of them are in the affordable cohort, so O_p = O − A = ${Op} private starts. ` +
      `A start is private unless its primary Planning record proposes at least ${AFFORDABLE_PERCENT} affordable homes; ` +
      `${cohorts.noRecord} starts had no Planning record and ${cohorts.unknown} no recorded counts, and count as private. ` +
      `I = ${I} starts implied for those years by the published start model (its basis 0 hazard summed over the years' lot-months). ` +
      `today.all = ln(O ÷ I) = ln(${O} ÷ ${I}) = ${all}; today.private = ln(O_p ÷ I) = ln(${Op} ÷ ${I}) = ${priv}. ` +
      `Reproduction check: the published model shifted by today.all predicts X = ${X} starts for those years against O = ${O}.`,
    n: O,
    window
  };

  return {
    today: { all, private: priv, years, observed: { all: O, private: Op }, implied: I, provenance },
    rows,
    cohorts,
    reproduction: X,
    holdOut,
    warnings
  };
}

export interface MarketReport extends Omit<MarketTodayResult, 'today'> {
  mode: 'fit' | 'fixture';
  /** the weight years `[L − 4, L]` */
  years: [number, number];
  /**
   * One row per prototype A to E, then one per Type I price between or above the anchors (`I<n>`,
   * by stories) that a typed start has
   */
  weights: {
    id: PriceKey;
    rule: string;
    starts: number;
    weight: number;
    uncoveredPerHome: number;
    costPerHome: number;
    uncoveredShare: number;
  }[];
  /**
   * weight-year private starts left out: homes not recorded; stories not recorded where the
   * price needs them (untyped with homes ≥ 25, or Type I)
   */
  unbinned: { homes: number; stories: number };
  /** weight-year private starts priced by their permit's construction type, and by the binning */
  priced: { typed: number; binned: number };
  /** true when the fixture has no binned start and every prototype weighs the same */
  equalWeights: boolean;
  typicalUncoveredShare: number;
  /**
   * Pearson's r of the priced private starts' valueOverCost against the uncovered share of the row
   * each is priced as; NaN under 2 starts or with no spread
   */
  valueOverCostVsShare: { r: number; n: number };
  /** the mean log-odds gain of the priced private starts (`slopeOf` × typicalUncoveredShare) */
  meanGain: number;
  typicalCostOverValue: number;
  /** the lagged index means: recent = the recent years, reference = every panel year */
  means: { costRecent: number; costReference: number; priceRecent: number; priceReference: number };
  counts: Record<string, number>;
}

/**
 * The weights table's rule per prototype: the construction type a typed start is priced by
 * (`optionPrototype`), then the bins of `prototypeFor` (F4) for an untyped one.
 */
const RULES: Record<PrototypeId, string> = {
  A: 'Type V, homes ≥ 25; untyped: homes ≥ 25, stories ≤ 6',
  B: 'Type III; untyped: homes ≥ 25, stories 7 to 10',
  C: "Type I up to C's stories; untyped: homes ≥ 25, stories 11 to 18",
  D: 'untyped: homes ≥ 25, stories above 18',
  E: 'Type V, homes under 25; untyped: homes under 25'
};

/** The anchors of `prototypes` as a price step (value = cost − shortfall); carrying unread. */
function anchorStep(prototypes: readonly Prototype[], aboveTopCostRatio: number): PriceStep {
  const anchors = Object.fromEntries(
    prototypes.map((p) => [
      p.id,
      {
        stories: p.stories,
        homes: p.homes,
        costPerHome: p.costPerHome,
        valuePerHome: p.costPerHome - p.shortfallPerHome
      }
    ])
  ) as PriceStep['anchors'];
  return { anchors, aboveTopCostRatio, carrying: { rate: 0, drawn: 0 } };
}

const MODEL_GAP = 1;

/**
 * The prototype a start is priced as, or why it is left out (spec §4.3). A start whose permit
 * records a modelled construction type is priced by it on `step` (`optionPrototype`, as the
 * engine prices an option: Type V as A or E, Type III as B, Type I as C, D or between); only an
 * untyped one is binned by stories and homes (building-choice spec, "Funded and affordable
 * projects").
 */
function priceStart(
  s: PanelStart,
  step: PriceStep
):
  | { typed: true; p: Prototype & { id: PriceKey } }
  | { typed: false; id: PrototypeId }
  | 'homes'
  | 'stories' {
  if (s.homes === null) return 'homes';
  if (s.type !== null) {
    if (s.type === 'I' && s.stories === null) return 'stories';
    const o = { type: s.type, stories: s.stories ?? 0, homes: s.homes };
    return { typed: true, p: optionPrototype(o, step, step) };
  }
  const b = binStart(s);
  return b === 'homes' || b === 'stories' ? b : { typed: false, id: b };
}

/** The bin of an untyped start, or why it is unbinned (spec §4.3). */
function binStart(s: PanelStart): PrototypeId | 'homes' | 'stories' {
  if (s.homes === null) return 'homes';
  if (s.homes < 25) {
    // Spec §4.3: fewer than 25 homes gives E before stories is read, so a missing stories value
    // does not matter here; prototypeFor needs a finite stories (row F4), so it is given 0.
    return prototypeFor(s.stories ?? 0, s.homes).id;
  }
  if (s.stories === null) return 'stories';
  return prototypeFor(s.stories, s.homes).id;
}

const periodText = (p: [number, number][]): string => p.map(([a, b]) => `${a}-${b}`).join(', ');

function mean(values: Record<string, number>, [y0, y1]: [number, number], path: string): number {
  let s = 0;
  for (let y = y0; y <= y1; y++) {
    const v = values[String(y)];
    if (v === undefined) throw new CalibrationError(`market: ${path}: no cost index for ${y}`);
    s += v;
  }
  return s / (y1 - y0 + 1);
}

/** The Controller cross-check's lagged means (spec §4.4), after checking the price periods. */
function controllerMeans(
  file: MarketFile,
  path: string,
  first: number,
  [y0, y1]: [number, number]
): MarketReport['means'] {
  const lag = file.lagYears.value;
  const [m0, m1] = file.priceIndex.means;
  const expected: [number, number][] = [
    [first - lag, y0 - 1 - lag],
    [y0 - lag, y1 - lag]
  ];
  const got: [number, number][] = [
    [m0.from, m0.to],
    [m1.from, m1.to]
  ];
  if (got.some(([a, b], i) => a !== expected[i][0] || b !== expected[i][1])) {
    throw new CalibrationError(
      `market: ${path}: price periods ${periodText(got)} do not match the panel years minus lagYears (${periodText(expected)})`
    );
  }
  const n0 = m0.to - m0.from + 1;
  const n1 = m1.to - m1.from + 1;
  return {
    costRecent: mean(file.costIndex.values, [y0 - lag, y1 - lag], path),
    costReference: mean(file.costIndex.values, [first - lag, y1 - lag], path),
    priceRecent: m1.mean,
    priceReference: (n0 * m0.mean + n1 * m1.mean) / (n0 + n1)
  };
}

function dedupeByUrl(sources: { label: string; url: string }[]): { label: string; url: string }[] {
  const seen = new Set<string>();
  return sources.filter((s) => !seen.has(s.url) && seen.add(s.url) !== undefined);
}

/** The mean log-odds gain from each valueOverCost bin to that of valueOverCost ÷ (1 − share). */
function meanGainOf(
  model: InitiationModel,
  valueOverCost: readonly number[],
  share: number
): number {
  const term = model.terms.find((t) => t.feature === 'valueOverCost');
  if (!term || valueOverCost.length === 0) return 0;
  let sum = 0;
  for (const v of valueOverCost) {
    sum += term.coef[binIndex(term.bins, v / (1 - share))] - term.coef[binIndex(term.bins, v)];
  }
  return sum / valueOverCost.length;
}

/**
 * Each start's log-odds gain from its valueOverCost bin to the bin of valueOverCost ÷ (1 − share),
 * averaged and divided by the share; 0 for every start when the model has no valueOverCost term.
 */
export function slopeOf(
  model: InitiationModel,
  valueOverCost: readonly number[],
  share: number
): number {
  return meanGainOf(model, valueOverCost, share) / share;
}

/** Pearson's r of `xs` against `ys`; NaN under 2 points or with no spread. */
function pearson(xs: readonly number[], ys: readonly number[]): { r: number; n: number } {
  const n = xs.length;
  if (n < 2) return { r: NaN, n };
  const mx = xs.reduce((a, v) => a + v, 0) / n;
  const my = ys.reduce((a, v) => a + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) * (xs[i] - mx);
    syy += (ys[i] - my) * (ys[i] - my);
  }
  return { r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN, n };
}

/** The figures behind a market's slope, for the report (spec §sec-design-slope). */
export interface MarketDiagnostics {
  /**
   * Pearson's r of the priced private starts' valueOverCost against the slope's cost share of the
   * row each is priced as; NaN under 2 starts or with no spread
   */
  correlation: number;
  /** the mean log-odds gain of the priced private starts */
  meanGain: number;
  typicalUncoveredShare: number;
  /** the priced private starts of the weight years the slope averages */
  pricedStarts: number;
}

/** The figures recorded for each model `marketModel` returned. */
const DIAGNOSTICS = new WeakMap<MarketModel, MarketDiagnostics>();

/** The figures the fit recorded for this model object (a WeakMap lookup), else undefined. */
export function marketDiagnostics(model: MarketModel): MarketDiagnostics | undefined {
  return DIAGNOSTICS.get(model);
}

/**
 * The implied starts per year, each of the year's cells at its own basis: the back-cast rows'
 * predictions summed per year over the years of `impliedPerYear` (spec §sec-design-residual).
 */
export function ownBasisPerYear(
  impliedPerYear: Record<number, number>,
  backcastByYear: InitiationReport['backcast']['byYear']
): Record<number, number> {
  const out: Record<number, number> = {};
  for (const y of Object.keys(impliedPerYear)) out[Number(y)] = 0;
  for (const row of backcastByYear) {
    if (row.year in out) out[row.year] += row.predicted;
  }
  return out;
}

/** The fewest year pairs a persistence is fitted from. */
export const PERSISTENCE_MIN_PAIRS = 5;

/** log(observed ÷ implied) per year with observed > 0 and implied > 0. */
export function yearlyResiduals(
  observed: Record<number, number>,
  implied: Record<number, number>
): Record<number, number> {
  const out: Record<number, number> = {};
  for (const [y, imp] of Object.entries(implied)) {
    const obs = observed[Number(y)];
    if (obs > 0 && imp > 0) out[Number(y)] = log(obs / imp);
  }
  return out;
}

/**
 * The slope through the origin of each year's residual on the year before's, held to 0 to 1.
 * Fewer than PERSISTENCE_MIN_PAIRS pairs, or every earlier residual 0, is held at 1 (tier 4).
 */
export function persistenceOf(
  residuals: Record<number, number>,
  sources: { label: string; url: string }[]
): MarketPersistence {
  const pairs: [number, number][] = [];
  for (const [y, r] of Object.entries(residuals)) {
    const before = residuals[Number(y) - 1];
    if (before !== undefined) pairs.push([before, r]);
  }
  const n = pairs.length;
  const sxx = pairs.reduce((a, [p]) => a + p * p, 0);
  if (n < PERSISTENCE_MIN_PAIRS || !(sxx > 0)) {
    return {
      yearly: 1,
      standardError: 0,
      years: n,
      provenance: {
        tier: 4,
        label: 'held: too few years (invented)',
        sources: [],
        method: `Today's residual is held for the whole window: ${n} year pair${n === 1 ? '' : 's'} of residuals with a nonzero earlier year, ${PERSISTENCE_MIN_PAIRS} needed to fit a persistence.`
      }
    };
  }
  const slope = pairs.reduce((a, [p, r]) => a + p * r, 0) / sxx;
  const rss = pairs.reduce((a, [p, r]) => a + (r - slope * p) * (r - slope * p), 0);
  const yearly = Math.min(1, Math.max(0, slope));
  return {
    yearly: sig6(yearly),
    standardError: sig6(Math.sqrt(rss / (n - 1) / sxx)),
    years: n,
    provenance: {
      tier: 2,
      label: `Yearly persistence of the market's residual: ${n} year pairs (tier 2)`,
      sources,
      method: `Each year's residual is log(observed starts ÷ starts the shipped start model implies, each of the year's cells at its own basis, as the back-cast by year sums them), so a year counted from permits carries its fitted basis offset in its implied starts. yearly is the least-squares slope through the origin of each year's residual on the year before's, held to 0 to 1 (fitted slope ${sig6(slope)}), over ${n} consecutive-year pairs; standardError is that slope's, √((Σ(r − slope × r_before)² ÷ (n − 1)) ÷ Σ r_before²).`,
      n
    }
  };
}

/** `calibration.market` and the report's section 11 inputs (spec §4.4, §4.6). */
export function marketModel(x: MarketInput): { market: MarketModel; report: MarketReport } {
  const { today, ...rest } = marketToday(x);
  const fixture = x.fixture;
  const { file, path } = x.enrichment;
  const { first } = panelYears(x.impliedPerYear);
  const [y0, y1] = today.years;
  const L = y1;
  const years: [number, number] = [L - WEIGHT_YEARS + 1, L];
  const weightSpan = `${years[0]}-${years[1]}`;
  const ref = `${first}-${y1}`;

  // The Controller cross-check.
  const means = controllerMeans(file, path, first, today.years);
  const bc = file.coefficients.cost.value;
  const bp = file.coefficients.price.value;
  const logOdds = sig6(
    bc * (means.costRecent - means.costReference) + bp * (means.priceRecent - means.priceReference)
  );
  const lag = file.lagYears.value;
  const controller = [{ label: file.source.label, url: file.source.url }];
  const [m0, m1] = file.priceIndex.means;
  const n0 = m0.to - m0.from + 1;
  const n1 = m1.to - m1.from + 1;
  const crossCheckMethod =
    `logOdds = β_c × (C̄_H − C̄_R) + β_p × (P̄_H − P̄_R), with β_c = ${bc} (${file.coefficients.cost.variable}) and β_p = ${bp} (${file.coefficients.price.variable}), ${file.coefficients.cost.locator}. ` +
    `The indices are lagged ${lag} years, as the Controller's model uses them (${file.lagYears.locator}): ` +
    `H is index years ${y0 - lag}-${y1 - lag} (panel years ${y0}-${y1}) and R index years ${first - lag}-${y1 - lag} (panel years ${ref}). ` +
    `C̄_H = ${sig6(means.costRecent)} and C̄_R = ${sig6(means.costReference)}, means of the cost index (${file.costIndex.locator}); ` +
    `P̄_H = ${sig6(means.priceRecent)}, the ${m1.from}-${m1.to} mean, and P̄_R = (${n0} × ${m0.mean} + ${n1} × ${m1.mean}) ÷ ${n0 + n1} = ${sig6(means.priceReference)}, the year-weighted mean of the two period means (${file.priceIndex.locator}). ` +
    `logOdds = ${bc} × (${sig6(means.costRecent)} − ${sig6(means.costReference)}) + ${bp} × (${sig6(means.priceRecent)} − ${sig6(means.priceReference)}) = ${logOdds}. ` +
    `The index values are chart-read, approximate. ` +
    `Reported, never applied: the Controller's model is annual, on a lot producing housing; ours is monthly, on a project's first filing; the two shifts are comparable only as odds ratios.`;
  const crossCheck: MarketModel['crossCheck'] = {
    logOdds,
    provenance: fixture
      ? {
          tier: 4,
          label:
            "fixture: the Controller's development model on its cost and price indices (tier 4 in the fixture build, a cross-check; not used)",
          sources: controller,
          method: crossCheckMethod
        }
      : {
          tier: 3,
          label:
            "The Controller's development model on its cost and price indices (tier 3, a cross-check; not used)",
          sources: controller,
          method: crossCheckMethod
        }
  };

  // The weights.
  const prototypes = [...(x.prototypes ?? PROTOTYPES)].sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const p of prototypes) {
    if (p.costPerHome <= p.shortfallPerHome) {
      throw new CalibrationError(`market: prototype ${p.id} has no positive value per home`);
    }
  }
  const step = anchorStep(prototypes, x.aboveTopCostRatio);
  // Rows: A to E (their own prototypes), then each Type I price a typed start has, by stories.
  const rows = new Map<PriceKey, { p: Prototype; rule: string; starts: number }>(
    prototypes.map((p) => [p.id, { p, rule: RULES[p.id], starts: 0 }])
  );
  const unbinned = { homes: 0, stories: 0 };
  const priced = { typed: 0, binned: 0 };
  // each priced start's valueOverCost and the row it is priced as
  const pricedStarts: { valueOverCost: number; id: PriceKey }[] = [];
  for (const s of x.starts) {
    if (s.year < years[0] || s.year > years[1] || s.cohort === 'affordable') continue;
    const b = priceStart(s, step);
    if (b === 'homes' || b === 'stories') {
      unbinned[b]++;
      continue;
    }
    const id = b.typed ? b.p.id : b.id;
    let row = rows.get(id);
    if (row === undefined && b.typed) {
      const ss = b.p.stories;
      const rule =
        ss > step.anchors.D.stories
          ? `Type I, ${ss} stories (above D: D's cost × ${x.aboveTopCostRatio}, D's value)`
          : `Type I, ${ss} stories (between C and D)`;
      rows.set(id, (row = { p: b.p, rule, starts: 0 }));
    }
    row!.starts++;
    priced[b.typed ? 'typed' : 'binned']++;
    pricedStarts.push({ valueOverCost: s.valueOverCost, id });
  }
  const nBinned = priced.typed + priced.binned;
  if (nBinned === 0 && !fixture) {
    throw new CalibrationError(`market: no private start in ${weightSpan} has a prototype`);
  }
  const equalWeights = nBinned === 0;
  const stories = (id: string) => (id.startsWith('I') ? Number(id.slice(1)) : 0);
  const ordered = [...rows.entries()].sort(([a], [b]) => {
    const ia = a.startsWith('I');
    const ib = b.startsWith('I');
    if (ia !== ib) return ia ? 1 : -1;
    return ia ? stories(a) - stories(b) : a < b ? -1 : 1;
  });
  const weights: MarketReport['weights'] = ordered.map(([id, r]) => {
    const u = uncoveredPerHome('market', r.p);
    const c = costPerHome('market', r.p);
    return {
      id,
      rule: r.rule,
      starts: r.starts,
      weight: equalWeights ? 1 / prototypes.length : r.starts / nBinned,
      uncoveredPerHome: u,
      costPerHome: c,
      uncoveredShare: u / c
    };
  });
  let typicalUncoveredShare = 0;
  let typicalCostOverValue = 0;
  ordered.forEach(([, r], i) => {
    const p = r.p;
    typicalUncoveredShare += weights[i].weight * weights[i].uncoveredShare;
    typicalCostOverValue +=
      (weights[i].weight * p.costPerHome) / (p.costPerHome - p.shortfallPerHome);
  });
  if (!(typicalUncoveredShare > 0)) {
    throw new CalibrationError(
      `market: typicalUncoveredShare ${typicalUncoveredShare} is not positive`
    );
  }
  if (typicalUncoveredShare >= 1) {
    throw new CalibrationError(
      `market: typicalUncoveredShare ${typicalUncoveredShare} is 1 or more`
    );
  }
  const shareOf = new Map(weights.map((w) => [w.id, w.uncoveredShare]));
  const startValues = pricedStarts.map((p) => p.valueOverCost);
  const valueOverCostVsShare = pearson(
    startValues,
    pricedStarts.map((p) => shareOf.get(p.id)!)
  );

  // The slope and its cross-checks.
  const meanGain = meanGainOf(x.startResponse.model, startValues, typicalUncoveredShare);
  const fromResidual = sig6(-today.private / typicalUncoveredShare);
  const perCostShare = fixture ? fromResidual : sig6(meanGain / typicalUncoveredShare);
  const costCoefficient = sig6(-bc * means.costRecent);
  const priceCoefficient = sig6(bp * means.priceRecent * typicalCostOverValue);
  const weightWindow: [string, string] = [`${years[0]}-01-01`, `${years[1]}-12-31`];
  const slopeSources = dedupeByUrl([
    ...x.initiationSources,
    ...prototypes.flatMap((p) => p.provenance.sources)
  ]);
  const weightText = weights
    .map(
      (w) =>
        `${w.id} (${w.rule}) ${w.starts} starts, weight ${sig6(w.weight)}, uncovered ${w.uncoveredPerHome} ÷ cost ${w.costPerHome} = ${sig6(w.uncoveredShare)}`
    )
    .join('; ');
  const slopeMethod =
    (fixture
      ? `perCostShare = −today.private ÷ typicalUncoveredShare: closing a typical private project's whole uncovered cost (shortfall plus land) returns its odds to the ${ref} average. `
      : `perCostShare = mean gain ÷ typicalUncoveredShare, read from the shipped start model's valueOverCost term: over the ${nBinned} priced private starts of ${weightSpan}, each start's gain is the model's log-odds with its valueOverCost × 1 ÷ (1 − s) less its log-odds as it is (the term's coefficient at the bin of valueOverCost ÷ (1 − s) less that at its own bin), s = typicalUncoveredShare: a grant closing share s of a typical private project's cost. `) +
    (equalWeights
      ? `The fixture panel has no binned private start in ${weightSpan}, so every prototype weighs ${sig6(1 / prototypes.length)} (tier 4). `
      : `Weights are the shares of the ${nBinned} priced private starts of ${weightSpan} (affordable-cohort starts left out) in each prototype: ${priced.typed} priced by their permit's construction type (Type V as A, or E under 25 homes; Type III as B; Type I as C, D or between them) and ${priced.binned} with no recorded type binned by stories and homes. `) +
    `Per prototype: ${weightText}. ` +
    `Left out: ${unbinned.homes} start${unbinned.homes === 1 ? '' : 's'} with homes not recorded and ${unbinned.stories} with stories not recorded where the price needs them (untyped of 25 homes or more, or Type I). ` +
    `typicalUncoveredShare = Σ w_p × uncoveredPerHome ÷ costPerHome = ${sig6(typicalUncoveredShare)}; ` +
    (fixture
      ? `perCostShare = −(${today.private}) ÷ ${sig6(typicalUncoveredShare)} = ${perCostShare}.`
      : `mean gain ${sig6(meanGain)} over the ${nBinned} priced private starts; perCostShare = ${sig6(meanGain)} ÷ ${sig6(typicalUncoveredShare)} = ${perCostShare}.`);
  const crossChecksMethod =
    `The same quantity, a log-odds shift per 100% of construction cost, from each of the Controller's coefficients; reported, never applied. ` +
    `costCoefficient = −β_c × C̄_H = ${-bc} × ${sig6(means.costRecent)} = ${costCoefficient}: a grant paying share s of construction cost is read as a proportional cut of s in the cost index, s × C̄_H index points. ` +
    `priceCoefficient = β_p × P̄_H × typicalCostOverValue = ${bp} × ${sig6(means.priceRecent)} × ${sig6(typicalCostOverValue)} = ${priceCoefficient}: a grant of g a home is read as a price rise of g on a building worth costPerHome − shortfallPerHome a home (residual land value = value − cost), with typicalCostOverValue = Σ w_p × costPerHome ÷ (costPerHome − shortfallPerHome) over the slope's weights. ` +
    `The index means are chart-read, approximate. ` +
    `fromResidual = −today.private ÷ typicalUncoveredShare = −(${today.private}) ÷ ${sig6(typicalUncoveredShare)} = ${fromResidual}: closing a typical private project's whole uncovered cost (shortfall plus land) returns its odds to the ${ref} average.`;
  const persistence: MarketModel['persistence'] = fixture
    ? {
        yearly: 1,
        standardError: 0,
        years: 0,
        provenance: {
          tier: 4,
          label: "fixture: today's market held (the fixture's)",
          sources: [],
          method: "The fixture's invented market: today's residual is held for the whole window."
        }
      }
    : persistenceOf(
        yearlyResiduals(
          x.observedPerYear,
          x.backcastByYear ? ownBasisPerYear(x.impliedPerYear, x.backcastByYear) : x.impliedPerYear
        ),
        x.initiationSources
      );
  const slope: MarketModel['slope'] = {
    perCostShare,
    provenance: fixture
      ? {
          tier: 4,
          label:
            "fixture: odds shift for public money, from the fixture's invented private level (tier 4)",
          sources: slopeSources,
          method: slopeMethod,
          n: nBinned,
          window: weightWindow
        }
      : {
          tier: 2,
          label: `Odds shift for public money: the start model's valueOverCost term over ${nBinned} priced private starts of ${weightSpan} (tier 2)`,
          sources: slopeSources,
          method: slopeMethod,
          n: nBinned,
          window: weightWindow
        },
    crossChecks: {
      costCoefficient,
      priceCoefficient,
      fromResidual,
      provenance: fixture
        ? {
            tier: 4,
            label:
              "fixture: the public-money slope from the Controller's cost and price coefficients (tier 4 in the fixture build, cross-checks; not used)",
            sources: controller,
            method: crossChecksMethod
          }
        : {
            tier: 3,
            label:
              "The public-money slope from the Controller's cost and price coefficients (tier 3, cross-checks; not used)",
            sources: controller,
            method: crossChecksMethod
          }
    }
  };

  const warnings = [...rest.warnings];
  if (!fixture && Math.abs(today.all - logOdds) > MODEL_GAP) {
    warnings.push(
      `market: today.all ${today.all} differs from the Controller cross-check ${logOdds} by more than 1`
    );
  }

  const c = rest.cohorts;
  const recent = c.affordable + c.private + c.noRecord + c.unknown;
  const counts: Record<string, number> = {
    'calibration.market.recentStarts': recent,
    'calibration.market.recentPrivate': recent - c.affordable,
    'calibration.market.recentAffordable': c.affordable,
    'calibration.market.recentNoRecord': c.noRecord,
    'calibration.market.recentUnknown': c.unknown,
    'calibration.market.weightStarts': nBinned,
    'calibration.market.typedStarts': priced.typed,
    'calibration.market.binnedStarts': priced.binned,
    'calibration.market.unbinnedHomes': unbinned.homes,
    'calibration.market.unbinnedStories': unbinned.stories
  };

  const market: MarketModel = { today, crossCheck, persistence, slope };
  DIAGNOSTICS.set(market, {
    correlation: valueOverCostVsShare.r,
    meanGain,
    typicalUncoveredShare,
    pricedStarts: valueOverCostVsShare.n
  });
  return {
    market,
    report: {
      ...rest,
      warnings,
      mode: fixture ? 'fixture' : 'fit',
      years,
      weights,
      unbinned,
      priced,
      equalWeights,
      typicalUncoveredShare,
      valueOverCostVsShare,
      meanGain,
      typicalCostOverValue,
      means,
      counts
    }
  };
}

const finiteOr = (v: number | null | undefined): string =>
  v === null || v === undefined || !Number.isFinite(v) ? 'not finite' : String(v);

/**
 * The market's lines for the report: the slope read from the valueOverCost term and that term's
 * correlation with the slope's cost share (the figures `marketModel` recorded for this model), the
 * persistence, and one line when the slope is 0 or less. A model with no recorded figures (one
 * parsed from JSON) gives its slope, cross-checks and persistence, and says the correlation is not
 * available. Nothing without the market.
 */
export function marketReportExtra(out: CalOutput): string[] {
  const market = out.calibration?.market;
  if (!market) return [];
  const { slope, persistence } = market;
  const d = marketDiagnostics(market);
  const fixture = slope.provenance.label.startsWith('fixture');
  const persistenceLine = `Persistence ${persistence.yearly}, standard error ${persistence.standardError}, ${persistence.years} year pairs: ${persistence.provenance.label}`;
  const x = slope.crossChecks;
  const lines = d
    ? [
        `The slope ${slope.perCostShare}, ${fixture ? "the fixture's" : 'read from the valueOverCost term'} (mean gain ${sig6(d.meanGain)} over typical uncovered share ${sig6(d.typicalUncoveredShare)}); correlation of valueOverCost with the slope's cost share over ${d.pricedStarts} priced private starts: r = ${Number.isFinite(d.correlation) ? sig6(d.correlation) : 'not finite'}.`,
        persistenceLine
      ]
    : [
        `The slope ${slope.perCostShare}: ${slope.provenance.label}. Cross-checks: costCoefficient ${x.costCoefficient}, priceCoefficient ${x.priceCoefficient}, fromResidual ${x.fromResidual}.`,
        "The correlation of valueOverCost with the slope's cost share is not available: no figures were recorded for this model.",
        persistenceLine
      ];
  if (slope.perCostShare <= 0) {
    const term = out.calibration.initiation?.terms.find((t) => t.feature === 'valueOverCost');
    const bins = out.startResponse?.report.terms.find((t) => t.feature === 'valueOverCost')?.bins;
    const errors = (bins ?? []).map((b) => finiteOr(b.standardError));
    lines.push(
      `Slope perCostShare ${slope.perCostShare} (0 or less), shipped as fitted: valueOverCost bins [${(term?.bins ?? []).join(', ')}], coefficients [${(term?.coef ?? []).join(', ')}], standard errors [${errors.join(', ')}]; the Controller's cost coefficient ${x.costCoefficient}.`
    );
  }
  return lines;
}
