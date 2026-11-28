/**
 * The initiation model (T4a; stage-calibration spec §4.6): bin merging, the ridge-IRLS logit with
 * the measurement-basis nuisance term, the back-cast and its V28 gate, the hold-out, the FZP
 * application's expected filings and extrapolation share, and the fixture fallback. A pure
 * function of the aggregated panel (`aggregatePanel`) and the FZP application.
 */
import type { OptionTable } from '../../../src/lib/data/option-table';
import { choiceCtxOf, type ChoiceCtx } from '../../../src/lib/sim/choice/choose';
import type { ChoiceModel, HeightTimeModel, PriceStep } from '../../../src/lib/sim/choice/types';
import { log } from '../../../src/lib/timelapse/math';
import { initiationHazard } from '../../../src/lib/timelapse/model';
import type {
  FeatureId,
  InitiationModel,
  KeptFall,
  Provenance
} from '../../../src/lib/timelapse/types';
import {
  binColumn,
  compareCells,
  fallStandardError,
  fitLogit,
  linearPredictor,
  logistic,
  type LogitFit
} from './irls';
import {
  PANEL_FEATURES,
  aggregatePanel,
  withChoiceFeatures,
  yearPricesContext,
  type FitCell,
  type InitiationEvents,
  type PanelResult,
  type PanelSource
} from './panel';
import { datasf } from './provenance';
import { sig6 } from './tail';
import { CalibrationError, type CalProfile } from './types';
import type { CalOutput } from './calibrate';

/** Initial bin edges (spec §4.6 "Bins"; tier 4 binning choice). */
export const INITIAL_EDGES: Record<FeatureId, number[]> = {
  potentialRatio: [0, 1, 1.5, 2, 3, 5, 10, 20],
  existingUnits: [0, 1, 2, 3, 5, 10, 20, 50],
  lotAreaM2: [0, 150, 250, 400, 800, 2000, 5000],
  yearBuilt: [0, 1800, 1906, 1930, 1950, 1979, 2000],
  storiesGap: [-100, 0, 1, 2, 3, 5, 10],
  improvementShare: [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85],
  rentControlLikely: [0, 1],
  landUseClass: [0, 1, 2, 3, 4, 5],
  // the retired margin term; kept for the Record type, no longer fitted
  choiceMargin: [-100, 0, 0.001, 0.02, 0.05, 0.1, 0.2, 0.5],
  // location value over the least cost with carrying: 1 is break-even (tier 4 binning choice)
  valueOverCost: [0, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25]
};

/** The design's term order: the §4.6 feature table, the same order as `FitCell.bins`. */
export const TERM_ORDER: FeatureId[] = [
  'potentialRatio',
  'existingUnits',
  'lotAreaM2',
  'yearBuilt',
  'storiesGap',
  'improvementShare',
  'rentControlLikely',
  'landUseClass',
  'valueOverCost'
];

/** The features whose falls are examined, in scan order (start-response §sec-design-pooling). */
export const POOLED_FEATURES: readonly FeatureId[] = [
  'potentialRatio',
  'storiesGap',
  'valueOverCost'
];
/** A fall at most this many standard errors of the difference is pooled (tier 4). */
export const POOL_STANDARD_ERRORS = 2;

/** Two neighbouring bins pooled: `lo` and `hi` are their lower edges, the fall and its error. */
export interface Pooling {
  feature: FeatureId;
  lo: number;
  hi: number;
  fall: number;
  standardError: number;
}

/** Features that never merge: a binary flag and a category index. */
const CATEGORICAL: ReadonlySet<FeatureId> = new Set(['rentControlLikely', 'landUseClass']);

const FIRST_YEAR = 2007;
const LAST_YEAR = 2025;
/** Panel years 2007..2025: the divisor of the historical mean. */
const PANEL_YEARS = LAST_YEAR - FIRST_YEAR + 1;
/** The hold-out fit uses cells through this year and predicts the years after it. */
const HOLD_OUT_LAST_FIT = 2022;
/** V28: predicted within 2% of observed, per basis. */
const BACKCAST_TOL = 0.02;
/** Tier-4 sanity band on FZP expected filings ÷ the historical mean. */
export const FZP_BAND: [number, number] = [0.5, 20];
const FIXTURE_HAZARD = 0.05;
const FIXTURE_LABEL = 'fixture: high hazard so simulated starts appear within the e2e horizon';

/** The FZP application of the published model (Task 16 builds it from T11's `featureValue`). */
export interface FzpApplication {
  features(i: number): Record<FeatureId, number>;
  /** indices of hostable parcels with no in-flight project */
  hostable: number[];
}

export interface InitiationBinReport {
  /** the merged bin's lower edge */
  lo: number;
  exposure: number;
  events: number;
  /** Σ fitted hazard (each cell's own basis) × exposure */
  predicted: number;
  /** published coefficient; null in fixture mode (no fit) */
  coef: number | null;
  /** √V of the bin's coefficient in the shipped fit; null in fixture mode or for a dropped bin */
  standardError: number | null;
}

export interface InitiationTermReport {
  feature: FeatureId;
  categorical: boolean;
  initialEdges: number[];
  /** the merged and pooled (published) edges */
  edges: number[];
  /** initial bin → published bin */
  map: number[];
  bins: InitiationBinReport[];
}

export interface BackcastRow {
  year: number;
  basis: 0 | 1;
  exposure: number;
  observed: number;
  predicted: number;
}

export interface HoldOutReport {
  fitThrough: number;
  rows: { year: number; observed: number; predicted: number }[];
  observed: number;
  predicted: number;
}

export interface InitiationReport {
  mode: 'fit' | 'fixture';
  events: { record: number; permit: number; total: number };
  exposureMonths: number;
  parcelYears: number;
  /** parcel-years left out (no row, or hostable_base false), in total and per roll year */
  parcelYearsExcluded: number;
  parcelYearsExcludedByYear: Record<number, number>;
  eventsOffPanel: number;
  eventsCovered: number;
  minBinEvents: number;
  ridgeLambda: number;
  terms: InitiationTermReport[];
  /** the published intercept */
  intercept: number;
  /** the measurement-basis coefficient (6 significant digits), never shipped; null in fixture mode */
  basis: number | null;
  iterations: number | null;
  /** the shipped fit's unpenalised log-likelihood; null in fixture mode */
  logLik: number | null;
  /** every pooling, in the order made; empty in fixture mode */
  poolings: Pooling[];
  /** the fit at each price lag (`fitStartResponse`); the fixture's lag 0 only */
  lags: LagFit[];
  /** with each cell's own basis: per year and basis (cells with exposure), and per basis */
  backcast: {
    byYear: BackcastRow[];
    byBasis: { basis: 0 | 1; observed: number; predicted: number }[];
  };
  /** null in fixture mode; `error` when the 2007–2022 refit fails (report only) */
  holdOut: HoldOutReport | { error: string } | null;
  /** Σ published hazard (basis 0) × exposure per year, 2007..2025 */
  impliedPerYear: Record<number, number>;
  /**
   * the recent years' merged cells (years L − 2 .. L, L = 2025), both bases, z = the published
   * linear predictor on basis 0 (intercept + Σ coef); fixture: z = the fixed intercept
   */
  recentCells: { exposure: number; z: number }[];
  /**
   * 12 · Σ published hazard over the last panel year's mean monthly at-risk set (its exposure ÷ 12;
   * the panel aggregates do not keep December alone): the annual rate at the end of the pre-FZP era
   */
  impliedSteadyState: number;
  observedPerYear: Record<number, number>;
  /** FZP expected filings per year: 12 · Σ published hazard over the hostable, unoccupied parcels */
  fzpPerYear: number;
  /** fzpPerYear ÷ impliedSteadyState; null when the latter is 0 */
  fzpRatio: number | null;
  hostable: number;
  /** observed events ÷ 19 */
  historicalMean: number;
  /** fzpPerYear ÷ historicalMean; null when the latter is 0 */
  fzpVsHistorical: number | null;
  /** fzpVsHistorical outside FZP_BAND (or undefined) */
  fzpWarning: boolean;
  extrapolation: {
    maxAtRisk: { potentialRatio: number; storiesGap: number };
    parcels: number;
    parcelShare: number;
    filingsShare: number;
  };
  /** per imputed bit 0..6: share of at-risk exposure / of event months with the bit set */
  mask: { exposureShare: number[]; eventShare: number[]; anyExposure: number; anyEvents: number };
  /** every term by its published coefficient range (max − min), descending */
  topEffects: { feature: FeatureId; range: number }[];
}

/**
 * Merges thin bins of a numeric feature (spec §4.6): the highest bin with fewer than `minEvents`
 * events merges into the bin below, repeatedly, until no bin above the bottom one is thin; then a
 * thin bottom bin merges into the bin above, repeatedly. A categorical feature is returned
 * unchanged. Merging bin i into i − 1 drops edge i; merging the bottom bin up drops the edge
 * above it.
 */
export function mergeBins(
  edges: number[],
  eventsPerBin: number[],
  minEvents: number,
  categorical: boolean
): { edges: number[]; map: number[] } {
  if (eventsPerBin.length !== edges.length) {
    throw new CalibrationError('mergeBins: one event count per bin expected');
  }
  if (categorical) return { edges: [...edges], map: edges.map((_, i) => i) };
  // groups[g] = the initial bins it holds, ascending
  const groups = edges.map((_, i) => [i]);
  const ev = [...eventsPerBin];
  for (;;) {
    let g = -1;
    for (let i = groups.length - 1; i >= 1; i--) {
      if (ev[i] < minEvents) {
        g = i;
        break;
      }
    }
    if (g < 0) break;
    groups[g - 1].push(...groups[g]);
    ev[g - 1] += ev[g];
    groups.splice(g, 1);
    ev.splice(g, 1);
  }
  while (groups.length > 1 && ev[0] < minEvents) {
    groups[1].unshift(...groups[0]);
    ev[1] += ev[0];
    groups.shift();
    ev.shift();
  }
  const map = new Array<number>(edges.length);
  groups.forEach((members, g) => members.forEach((i) => (map[i] = g)));
  return { edges: groups.map((members) => edges[members[0]]), map };
}

/** A merged cell with its roll year. */
interface YearCell {
  year: number;
  cell: FitCell;
}

function compareYearCells(a: YearCell, b: YearCell): number {
  return a.year - b.year || compareCells(a.cell, b.cell);
}

/** Sums `cells` into one cell per (bins, basis), sorted. */
function collapse(cells: YearCell[]): FitCell[] {
  const by = new Map<string, FitCell>();
  for (const { cell } of cells) {
    const key = `${cell.bins.join(',')}|${cell.basis}`;
    const c = by.get(key);
    if (c) {
      c.exposure += cell.exposure;
      c.events += cell.events;
    } else {
      by.set(key, { ...cell, bins: [...cell.bins] });
    }
  }
  return [...by.values()].sort(compareCells);
}

/**
 * Fits the ridge logit, pooling falls the records do not support (start-response
 * §sec-design-pooling): for `POOLED_FEATURES` in order, bins from lowest, a neighbouring pair whose
 * higher bin's coefficient is below the lower's is pooled and refitted when the fall is at most
 * `POOL_STANDARD_ERRORS` standard errors of the difference (or that error is not finite), and the
 * scan restarts; a larger fall is kept and the scan moves on. It ends when a full pass pools
 * nothing; `keptFalls` are that pass's, on the returned bins. `cells`' bins index `edges`;
 * `map[t][i]` is input bin i's pooled bin. Features not in `POOLED_FEATURES` are never touched.
 */
export function fitPooled(
  cells: FitCell[],
  terms: readonly FeatureId[],
  edges: number[][],
  lambda: number
): {
  fit: LogitFit;
  edges: number[][];
  map: number[][];
  keptFalls: KeptFall[];
  poolings: Pooling[];
} {
  if (terms.length !== edges.length) {
    throw new CalibrationError('fitPooled: one edge list per term expected');
  }
  const current = edges.map((e) => [...e]);
  const map = edges.map((e) => e.map((_, i) => i));
  const poolings: Pooling[] = [];
  for (;;) {
    const nBins = current.map((e) => e.length);
    const fit = fitLogit(cellsAt(cells, map), nBins, lambda);
    const kept: KeptFall[] = [];
    let pooled = false;
    scan: for (const feature of POOLED_FEATURES) {
      const t = terms.indexOf(feature);
      if (t < 0) continue;
      for (let i = 0; i + 1 < current[t].length; i++) {
        const fall = fit.coef[t][i] - fit.coef[t][i + 1];
        if (!(fall > 0)) continue;
        const standardError = fallStandardError(fit, nBins, t, i);
        if (!Number.isFinite(standardError) || fall <= POOL_STANDARD_ERRORS * standardError) {
          poolings.push({ feature, lo: current[t][i], hi: current[t][i + 1], fall, standardError });
          current[t].splice(i + 1, 1);
          map[t] = map[t].map((b) => (b > i ? b - 1 : b));
          pooled = true;
          break scan;
        }
        kept.push({ feature, atBin: i, fall, standardError });
      }
    }
    if (!pooled) return { fit, edges: current, map, keptFalls: kept, poolings };
  }
}

/** `cells` with each term's bin through `map`, summed per (bins, basis), sorted. */
function cellsAt(cells: FitCell[], map: number[][]): FitCell[] {
  return collapse(
    cells.map((cell) => ({
      year: 0,
      cell: { ...cell, bins: cell.bins.map((b, t) => map[t][b]) }
    }))
  );
}

/** The raw panel cells summed into published bins (`map[t]`: initial bin → published), per year. */
function yearCellsAt(raw: YearCell[], map: number[][]): YearCell[] {
  const byYear = new Map<string, YearCell>();
  for (const { year, cell } of raw) {
    const bins = cell.bins.map((b, t) => map[t][b]);
    const key = `${year}|${bins.join(',')}|${cell.basis}`;
    const c = byYear.get(key);
    if (c) {
      c.cell.exposure += cell.exposure;
      c.cell.events += cell.events;
    } else {
      byYear.set(key, {
        year,
        cell: { bins, basis: cell.basis, exposure: cell.exposure, events: cell.events }
      });
    }
  }
  return [...byYear.values()].sort(compareYearCells);
}

/** The panel's cells with years, in (year, bins, basis) order. */
function panelCells(panel: PanelResult): YearCell[] {
  const out: YearCell[] = [];
  for (const [key, cell] of panel.cells) {
    const year = Number(key.slice(0, key.indexOf('|')));
    if (!Number.isInteger(year))
      throw new CalibrationError(`panel cell key without a year: ${key}`);
    if (cell.bins.length !== TERM_ORDER.length) {
      throw new CalibrationError(`panel cell has ${cell.bins.length} bins: ${key}`);
    }
    out.push({ year, cell });
  }
  return out.sort(compareYearCells);
}

const share = (a: number, b: number): number => (b > 0 ? a / b : 0);
const pct = (x: number): string => `${(100 * x).toFixed(2)}%`;
/** A number in shipped provenance: 6 significant digits, non-finite "none" (never Infinity/NaN). */
const fin = (x: number | null): string =>
  x !== null && Number.isFinite(x) ? String(Number(x.toPrecision(6))) : 'none';

/** Linear predictor of a merged bin tuple under the published model (basis 0). */
function publishedLogit(model: InitiationModel, bins: number[]): number {
  let z = model.intercept;
  for (let t = 0; t < model.terms.length; t++) z += model.terms[t].coef[bins[t]];
  return z;
}

/** Hazard of a merged bin tuple under the published model (basis 0). */
function publishedHazard(model: InitiationModel, bins: number[]): number {
  return logistic(publishedLogit(model, bins));
}

/** What the fitted provenance's `method` names besides the panel (spec §4.10). */
export interface InitiationContext {
  /** `calibration.method.permitOnlyPre2015` (§4.4 step 4) */
  permitOnlyPre2015: { fired: number; of: number };
}

/**
 * Fits the initiation model (spec §4.6) or, with `cal.fixtureInitiation`, returns the fixed
 * fixture model; either way the report is computed from the panel. Live: fewer than
 * `initMinEvents` panel events is a `CalibrationError`; with `cal.backcastGate`, so is a detection
 * basis with no exposure or no events (V28 needs both).
 */
export function fitInitiation(
  panel: PanelResult,
  cal: CalProfile,
  fzp: FzpApplication,
  ctx: InitiationContext
): { model: InitiationModel; report: InitiationReport } {
  for (let t = 0; t < TERM_ORDER.length; t++) {
    if (TERM_ORDER[t] !== PANEL_FEATURES[t]) {
      throw new CalibrationError('TERM_ORDER differs from the panel feature order');
    }
  }
  const total = panel.events.record + panel.events.permit;
  const fixture = cal.fixtureInitiation;
  if (!fixture && cal.initMinEvents !== null && total < cal.initMinEvents) {
    throw new CalibrationError(
      `initiation: ${total} panel events, fewer than INIT_MIN_EVENTS = ${cal.initMinEvents}`
    );
  }

  // 1. Raw-bin event totals over all years and bases, then the merged bins.
  const raw = panelCells(panel);
  const merges = TERM_ORDER.map((f, t) => {
    const ev = INITIAL_EDGES[f].map(() => 0);
    for (const { cell } of raw) {
      const b = cell.bins[t];
      if (!Number.isInteger(b) || b < 0 || b >= ev.length) {
        throw new CalibrationError(`panel bin ${b} out of range for ${f}`);
      }
      ev[b] += cell.events;
    }
    return mergeBins(INITIAL_EDGES[f], ev, cal.minBinEvents, CATEGORICAL.has(f));
  });

  // 2. Raw cells into merged cells, per year.
  let cells = yearCellsAt(
    raw,
    merges.map((m) => m.map)
  );
  if (cal.backcastGate) {
    const exposure = [0, 0];
    const events = [0, 0];
    for (const { cell } of cells) {
      exposure[cell.basis] += cell.exposure;
      events[cell.basis] += cell.events;
    }
    if (!(exposure[0] > 0 && exposure[1] > 0 && events[0] > 0 && events[1] > 0)) {
      throw new CalibrationError('initiation: one detection basis has no data');
    }
  }

  // 3. The fit (live) or the fixed model (fixture). Live, the falls the records do not support
  // are pooled; `bins` are then the published bins (initial → merged → pooled).
  let fit: LogitFit | null = null;
  let bins: { edges: number[]; map: number[] }[] = merges;
  let poolings: Pooling[] = [];
  let model: InitiationModel;
  if (fixture) {
    model = {
      kind: 'logit-monthly',
      intercept: sig6(log(FIXTURE_HAZARD / (1 - FIXTURE_HAZARD))),
      terms: [],
      valueLagMonths: 0,
      keptFalls: [],
      provenance: {
        tier: 4,
        label: FIXTURE_LABEL,
        sources: [datasf('planningProjects')],
        method: `fixture build (FIXTURE_CAL): a fixed monthly hazard of ${FIXTURE_HAZARD} for every hostable parcel, intercept = logit(${FIXTURE_HAZARD}), no terms; not fitted (tier 4, made up)`
      }
    };
  } else {
    const pooled = fitPooled(
      collapse(cells),
      TERM_ORDER,
      merges.map((m) => m.edges),
      cal.ridgeLambda
    );
    const f = pooled.fit;
    fit = f;
    poolings = pooled.poolings;
    bins = merges.map((m, t) => ({
      edges: pooled.edges[t],
      map: m.map.map((b) => pooled.map[t][b])
    }));
    if (poolings.length > 0)
      cells = yearCellsAt(
        raw,
        bins.map((b) => b.map)
      );
    model = {
      kind: 'logit-monthly',
      intercept: sig6(f.intercept),
      terms: TERM_ORDER.map((feature, t) => ({
        feature,
        bins: [...bins[t].edges],
        coef: f.coef[t].map(sig6)
      })),
      valueLagMonths: 0,
      keptFalls: pooled.keptFalls.map((k) => ({
        feature: k.feature,
        atBin: k.atBin,
        fall: sig6(k.fall),
        standardError: sig6(k.standardError)
      })),
      // set below from the report (basis coefficient, extrapolation share)
      provenance: { tier: 2, label: '', sources: [], method: '' }
    };
  }
  const nBins = bins.map((b) => b.edges.length);

  // A merged cell's hazard: published (basis 0), and fitted (the fit with the cell's own basis;
  // the fixed model in fixture mode).
  const pub = (c: FitCell): number => publishedHazard(model, c.bins);
  const fitted = (c: FitCell): number =>
    fit ? logistic(linearPredictor(fit, c.bins, c.basis)) : pub(c);

  // 4. Back-cast, per-bin observed/predicted and implied per-year totals.
  const binRep = bins.map((m) => m.edges.map(() => ({ exposure: 0, events: 0, predicted: 0 })));
  const byBasis = [
    { basis: 0 as const, observed: 0, predicted: 0 },
    { basis: 1 as const, observed: 0, predicted: 0 }
  ];
  const yearRows = new Map<string, BackcastRow>();
  const impliedPerYear: Record<number, number> = {};
  const observedPerYear: Record<number, number> = {};
  const recentCells: InitiationReport['recentCells'] = [];
  for (let y = FIRST_YEAR; y <= LAST_YEAR; y++) {
    impliedPerYear[y] = 0;
    observedPerYear[y] = 0;
  }
  for (const { year, cell } of cells) {
    const pred = cell.exposure * fitted(cell);
    for (let t = 0; t < TERM_ORDER.length; t++) {
      const b = binRep[t][cell.bins[t]];
      b.exposure += cell.exposure;
      b.events += cell.events;
      b.predicted += pred;
    }
    byBasis[cell.basis].observed += cell.events;
    byBasis[cell.basis].predicted += pred;
    const rk = `${year}|${cell.basis}`;
    let row = yearRows.get(rk);
    if (!row) {
      row = { year, basis: cell.basis, exposure: 0, observed: 0, predicted: 0 };
      yearRows.set(rk, row);
    }
    row.exposure += cell.exposure;
    row.observed += cell.events;
    row.predicted += pred;
    if (year in impliedPerYear) {
      impliedPerYear[year] += cell.exposure * pub(cell);
      observedPerYear[year] += cell.events;
    }
    if (year >= LAST_YEAR - 2 && year <= LAST_YEAR) {
      recentCells.push({ exposure: cell.exposure, z: publishedLogit(model, cell.bins) });
    }
  }
  const backcastRows = [...yearRows.values()].sort((a, b) => a.year - b.year || a.basis - b.basis);
  const lastYear = panel.years.length > 0 ? Math.max(...panel.years) : null;
  const impliedSteadyState =
    lastYear !== null && lastYear in impliedPerYear ? impliedPerYear[lastYear] : 0;

  // 5. Hold-out: refit on 2007–2022 on the published bins, predict 2023–2025 (report only).
  let holdOut: InitiationReport['holdOut'] = null;
  if (!fixture) {
    try {
      const hf = fitLogit(
        collapse(cells.filter((c) => c.year <= HOLD_OUT_LAST_FIT)),
        nBins,
        cal.ridgeLambda
      );
      const rows: HoldOutReport['rows'] = [];
      for (let y = HOLD_OUT_LAST_FIT + 1; y <= LAST_YEAR; y++) {
        rows.push({ year: y, observed: 0, predicted: 0 });
      }
      for (const { year, cell } of cells) {
        if (year <= HOLD_OUT_LAST_FIT || year > LAST_YEAR) continue;
        const r = rows[year - HOLD_OUT_LAST_FIT - 1];
        r.observed += cell.events;
        r.predicted += cell.exposure * logistic(linearPredictor(hf, cell.bins, cell.basis));
      }
      let observed = 0;
      let predicted = 0;
      for (const r of rows) {
        observed += r.observed;
        predicted += r.predicted;
      }
      holdOut = { fitThrough: HOLD_OUT_LAST_FIT, rows, observed, predicted };
    } catch (e) {
      if (!(e instanceof CalibrationError)) throw e;
      holdOut = { error: e.message };
    }
  }

  // 6. The FZP application: expected filings and the extrapolation share.
  const hostable = [...fzp.hostable].sort((a, b) => a - b);
  let fzpSum = 0;
  let beyondSum = 0;
  let beyond = 0;
  const max = panel.maxAtRisk;
  for (const i of hostable) {
    const f = fzp.features(i);
    const h = initiationHazard(model, f);
    fzpSum += h;
    if (f.potentialRatio > max.potentialRatio || f.storiesGap > max.storiesGap) {
      beyond++;
      beyondSum += h;
    }
  }
  const fzpPerYear = 12 * fzpSum;
  const historicalMean = total / PANEL_YEARS;
  const fzpVsHistorical = historicalMean > 0 ? fzpPerYear / historicalMean : null;
  const extrapolation = {
    maxAtRisk: { potentialRatio: max.potentialRatio, storiesGap: max.storiesGap },
    parcels: beyond,
    parcelShare: share(beyond, hostable.length),
    filingsShare: share(beyondSum, fzpSum)
  };

  // 7. Report assembly.
  const terms: InitiationTermReport[] = TERM_ORDER.map((feature, t) => ({
    feature,
    categorical: CATEGORICAL.has(feature),
    initialEdges: [...INITIAL_EDGES[feature]],
    edges: [...bins[t].edges],
    map: [...bins[t].map],
    bins: bins[t].edges.map((lo, b) => ({
      lo,
      ...binRep[t][b],
      coef: fixture ? null : model.terms[t].coef[b],
      standardError: fit ? binStandardError(fit, nBins, t, b) : null
    }))
  }));
  const topEffects = model.terms
    .map((term) => ({
      feature: term.feature,
      range: Math.max(...term.coef) - Math.min(...term.coef)
    }))
    .sort((a, b) => b.range - a.range);
  const basis = fit ? sig6(fit.basis) : null;
  const report: InitiationReport = {
    mode: fixture ? 'fixture' : 'fit',
    events: { record: panel.events.record, permit: panel.events.permit, total },
    exposureMonths: panel.exposureMonths,
    parcelYears: panel.parcelYears,
    parcelYearsExcluded: panel.parcelYearsExcluded,
    parcelYearsExcludedByYear: { ...panel.parcelYearsExcludedByYear },
    eventsOffPanel: panel.eventsOffPanel,
    eventsCovered: panel.eventsCovered,
    minBinEvents: cal.minBinEvents,
    ridgeLambda: cal.ridgeLambda,
    terms,
    intercept: model.intercept,
    basis,
    iterations: fit ? fit.iterations : null,
    logLik: fit ? fit.logLik : null,
    poolings,
    lags: [],
    backcast: { byYear: backcastRows, byBasis },
    holdOut,
    impliedPerYear,
    recentCells,
    impliedSteadyState,
    observedPerYear,
    fzpPerYear,
    fzpRatio: impliedSteadyState > 0 ? fzpPerYear / impliedSteadyState : null,
    hostable: hostable.length,
    historicalMean,
    fzpVsHistorical,
    fzpWarning:
      fzpVsHistorical === null || fzpVsHistorical < FZP_BAND[0] || fzpVsHistorical > FZP_BAND[1],
    extrapolation,
    mask: {
      exposureShare: panel.mask.exposure.map((x) => share(x, panel.exposureMonths)),
      eventShare: panel.mask.events.map((x) => share(x, total)),
      anyExposure: share(panel.mask.anyExposure, panel.exposureMonths),
      anyEvents: share(panel.mask.anyEvents, total)
    },
    topEffects
  };
  if (fit) model.provenance = fittedProvenance(report, total, cal, ctx, model.keptFalls.length);
  return { model, report };
}

/** √V of term `t`'s bin `b` in `fit`; null when the column was dropped. */
function binStandardError(fit: LogitFit, nBins: number[], t: number, b: number): number | null {
  const c = binColumn(nBins, t, b);
  const se = Math.sqrt(fit.covariance[c][c]);
  return Number.isFinite(se) ? se : null;
}

/** The fitted model's provenance (spec §4.6, §4.10): tier 2 over 2007–2025. */
function fittedProvenance(
  r: InitiationReport,
  n: number,
  cal: CalProfile,
  ctx: InitiationContext,
  keptFalls: number
): Provenance {
  const x = r.extrapolation;
  const prEdges = r.terms.find((t) => t.feature === 'potentialRatio')?.edges ?? [0];
  const prBottom = prEdges.length > 1 ? `[${prEdges[0]}, ${prEdges[1]})` : `[${prEdges[0]}, ∞)`;
  const ratio0 = `potentialRatio 0 (the density-capped base envelope yields no units) is a value, not missing: it takes the bottom potentialRatio bin ${prBottom} and that bin's fitted hazard; `;
  const pre2015 = `; permit-only histories before 2015 count as pathway unknown: n = ${ctx.permitOnlyPre2015.fired} of ${ctx.permitOnlyPre2015.of} (calibration.method.permitOnlyPre2015); the initiation event does not depend on the pathway`;
  return {
    tier: 2,
    label:
      'New-project filing hazard: SF Planning records (2015 on) and new-construction permit filings (2007–2014) on the assessor-roll parcel panel (tier 2)',
    sources: [
      datasf('planningProjects'),
      datasf('planningRecords'),
      datasf('permits'),
      datasf('assessorRoll')
    ],
    method:
      `discrete-time hazard: binomial logit on hostable parcel-months 2007-01 to 2025-12 (one trial per parcel-month), ridge IRLS with RIDGE_LAMBDA = ${cal.ridgeLambda} (tier 4) on the bin coefficients, bins merged to at least MIN_BIN_EVENTS = ${cal.minBinEvents} (tier 4) events (binning tier 4); ` +
      `a fall between neighbouring ${POOLED_FEATURES.join(', ')} bins at most POOL_STANDARD_ERRORS = ${POOL_STANDARD_ERRORS} (tier 4) standard errors of the difference, or with no finite standard error, is pooled and refitted, a larger one kept: ${r.poolings.length} falls pooled, ${keptFalls} kept; ` +
      `events ${r.events.record} by first Planning record (2015 on, tier 0 dates) and ${r.events.permit} by first permit filing (before 2015); ` +
      `pre-2015 events detected by first new-construction permit filing (tier 2 proxy); a measurement-definition term (permit-filing proxy vs first Planning record) is fitted and not shipped, so the published level is set by 2015+ first-record events: it is the average market of the panel years. Today's market is a separate shift, \`calibration.market.today\`, which the simulation adds to every lot's log-odds; basis coefficient = ${fin(r.basis)}; ` +
      'the event is a tier 2 proxy for project initiation (it misses projects that died before filing and dates the rest later); the panel base heights are the tier-3 pre-FZP heights proxy; ' +
      ratio0 +
      `FZP values above the top bin edge take the top bin (clamp): ${pct(x.parcelShare)} of hostable parcels and ${pct(x.filingsShare)} of FZP expected filings have potentialRatio or storiesGap above the panel's at-risk maximum (${fin(x.maxAtRisk.potentialRatio)}, ${fin(x.maxAtRisk.storiesGap)}), tier 2, applied beyond historical support (top-bin clamp)${pre2015}`,
    n,
    window: ['2007-01-01', '2025-12-31']
  };
}

/** V28: per detection basis, |predicted − observed| ≤ 2% of observed. */
export function backcastGate(r: InitiationReport): { ok: boolean; detail: string } {
  const parts: string[] = [];
  let ok = true;
  for (const b of r.backcast.byBasis) {
    const name = b.basis === 1 ? 'permit' : 'record';
    const pass = Math.abs(b.predicted - b.observed) <= BACKCAST_TOL * b.observed;
    if (!pass) ok = false;
    parts.push(
      `${name}: predicted ${b.predicted.toFixed(2)} vs observed ${b.observed} (${pass ? 'ok' : 'outside 2%'})`
    );
  }
  return { ok, detail: parts.join('; ') };
}

/** What `fitStartResponse` reads: the panel, its options and the choice, and the start fit's. */
export interface StartResponseInput {
  panel: PanelSource;
  panelOptions: OptionTable;
  choice: ChoiceModel;
  heightTime: HeightTimeModel;
  events: InitiationEvents;
  /** The FZP application under the choice context's models. */
  fzp(ctx: ChoiceCtx): FzpApplication;
  /** The shipped price step scaled to a year's value and cost. */
  pricesOfYear(year: number): PriceStep;
  shipYear: number;
  cal: CalProfile;
  context: InitiationContext;
}

/**
 * The shipped start model and its report, the aggregated panel, and `filled` and `ctx`: the panel
 * with the shipped fit's choice features and the choice context they were computed on.
 */
export interface StartResponseFit {
  model: InitiationModel;
  report: InitiationReport;
  panel: PanelResult;
  filled: PanelSource;
  ctx: ChoiceCtx;
}

/** The price lags the start model is fitted at, in months (start-response §sec-design-fit). */
export const VALUE_LAGS = [0, 12, 24] as const;
export type ValueLag = (typeof VALUE_LAGS)[number];
/** Log-likelihoods within this of the best are a tie, which the shorter lag takes (tier 4). */
export const LAG_TIE = 0.5;

/** One lag's fit, as the report lists it. */
export interface LagFit {
  lag: ValueLag;
  /** the fit's unpenalised log-likelihood of the panel's cells; null when its fit failed */
  logLik: number | null;
  /** why the fit could not be made */
  error?: string;
  /** that fit's valueOverCost bins with exposure, events, coefficient and standard error */
  valueOverCost: InitiationBinReport[];
  shipped: boolean;
}

/** The lag with the highest log-likelihood; the shorter on a tie within LAG_TIE. */
export function chooseLag(fits: { lag: ValueLag; logLik: number }[]): ValueLag {
  const best = Math.max(...fits.map((f) => f.logLik));
  return fits.filter((f) => f.logLik >= best - LAG_TIE).sort((a, b) => a.lag - b.lag)[0].lag;
}

const valueOverCostBins = (report: InitiationReport): InitiationBinReport[] =>
  report.terms.find((t) => t.feature === 'valueOverCost')?.bins ?? [];

/**
 * Everything from the panel's choice features to the shipped start model; the calibration step
 * calls it once. One choice context holds each year's prices, from the panel's first year less 2
 * to its last; for each lag in VALUE_LAGS (the fixture: 0 only) a roll year's features are at the
 * prices `lag` months before, then the panel is aggregated and fitted (merged, pooled). The fit
 * with the highest log-likelihood ships (`chooseLag`). A fit at 12 or 24 months that cannot be
 * made is left out with its reason; one at 0 months fails the build. The FZP application is the
 * run time's at the dataset date: `x.fzp` gets the shipped prices' context, which no lag moves.
 */
export async function fitStartResponse(x: StartResponseInput): Promise<StartResponseFit> {
  const shippedCtx = choiceCtxOf(x.panelOptions, x.choice, x.heightTime);
  const fzp = x.fzp(shippedCtx);
  const years: number[] = [];
  if (x.panel.years.length > 0) {
    const first = Math.min(...x.panel.years);
    const last = Math.max(...x.panel.years);
    for (let y = first - 2; y <= last; y++) years.push(y);
  }
  const { ctx, stepOfYear } = yearPricesContext(
    x.panelOptions,
    x.choice,
    x.heightTime,
    x.pricesOfYear,
    x.shipYear,
    years
  );
  const lags: readonly ValueLag[] = x.cal.fixtureInitiation ? [0] : VALUE_LAGS;
  type Made = Omit<StartResponseFit, 'ctx'>;
  const made = new Map<ValueLag, Made>();
  const errors = new Map<ValueLag, string>();
  for (const lag of lags) {
    try {
      const filled = withChoiceFeatures(x.panel, ctx, (y) => stepOfYear(y - lag / 12));
      const panel = await aggregatePanel(filled, x.events, INITIAL_EDGES);
      const { model, report } = fitInitiation(panel, x.cal, fzp, x.context);
      made.set(lag, { model, report, panel, filled });
    } catch (e) {
      if (lag === 0 || !(e instanceof CalibrationError)) throw e;
      errors.set(lag, e.message);
    }
  }

  const shippedLag = x.cal.fixtureInitiation
    ? 0
    : chooseLag([...made].map(([lag, m]) => ({ lag, logLik: m.report.logLik! })));
  const shipped = made.get(shippedLag)!;
  const lagFits: LagFit[] = lags.map((lag) => {
    const m = made.get(lag);
    return m
      ? {
          lag,
          logLik: m.report.logLik,
          valueOverCost: valueOverCostBins(m.report),
          shipped: lag === shippedLag
        }
      : { lag, logLik: null, error: errors.get(lag), valueOverCost: [], shipped: false };
  });
  const report: InitiationReport = { ...shipped.report, lags: lagFits };
  let model = shipped.model;
  if (!x.cal.fixtureInitiation) {
    const named = lagFits
      .map((l) => `${l.lag} months ${l.logLik === null ? 'not fitted' : String(sig6(l.logLik))}`)
      .join(', ');
    model = {
      ...model,
      valueLagMonths: shippedLag,
      provenance: {
        ...model.provenance,
        method:
          model.provenance.method +
          `; valueOverCost is at the prices ${shippedLag} months before each roll year: of the fits at price lags of ${named} (log-likelihood of the panel's cells), the highest ships, the shorter lag on a tie within LAG_TIE = ${LAG_TIE} (tier 4)`
      }
    };
  }
  return { model, report, panel: shipped.panel, filled: shipped.filled, ctx };
}

const finiteOr = (v: number | null): string =>
  v === null || !Number.isFinite(v) ? 'not finite' : String(v);

/**
 * The start model's lines for the report's initiation section: each lag's log-likelihood (or why
 * it was not fitted), its valueOverCost bins, which fit shipped, every pooling and every kept fall
 * of the shipped fit. Nothing for the fixture, whose start model is fixed.
 */
export function initiationReportExtra(out: CalOutput): string[] {
  const fit = (out as CalOutput & { startResponse?: StartResponseFit }).startResponse;
  if (!fit || fit.report.mode === 'fixture') return [];
  const lines: string[] = [];
  for (const l of fit.report.lags) {
    lines.push(
      l.logLik === null
        ? `Price lag ${l.lag} months: not fitted (${l.error ?? 'no fit'})`
        : `Price lag ${l.lag} months: log-likelihood ${l.logLik}${l.shipped ? ', shipped' : ''}`
    );
    for (const b of l.valueOverCost) {
      lines.push(
        `- valueOverCost from ${b.lo}: exposure ${b.exposure}, events ${b.events}, coefficient ${finiteOr(b.coef)}, standard error ${finiteOr(b.standardError)}`
      );
    }
  }
  for (const p of fit.report.poolings) {
    lines.push(
      `Pooled ${p.feature} bins from ${p.lo} and ${p.hi}: fall ${p.fall}, standard error ${finiteOr(p.standardError)}`
    );
  }
  for (const k of fit.model.keptFalls) {
    lines.push(
      `Kept fall ${k.feature} at bin ${k.atBin}: fall ${k.fall}, standard error ${k.standardError}`
    );
  }
  return lines;
}

/** What the calibration check names about a start model: any retired choiceMargin term. */
export function startModelProblems(model: InitiationModel): string[] {
  return model.terms.some((t) => t.feature === 'choiceMargin')
    ? ['initiation: the start model has a choiceMargin term']
    : [];
}

export function initiationProblems(out: CalOutput): string[] {
  return startModelProblems(out.calibration.initiation);
}
