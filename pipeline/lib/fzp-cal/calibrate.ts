/**
 * The pure core of the stage-calibration step (stage-calibration spec §4.3–§4.10): every
 * estimator in a fixed order, assembled into `calibration.json` in T4 key order, validated by
 * `parseCalibration`, with its report, the eight `sc.*` tallies (recorded by the step through
 * `recordQuality`) and the `calibration.*` counts. No I/O: the step reads the files and the panel.
 * The publicly funded housing (finance-data spec 4.4, 4.6-4.8) follows today's market.
 */
import type { OptionTable } from '../../../src/lib/data/option-table';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { TransitNetwork } from '../../../src/lib/data/transit';
import {
  allowedCount,
  capFrom,
  choiceCtxOf,
  choiceFeatures,
  topHomes,
  type ChoiceCtx
} from '../../../src/lib/sim/choice/choose';
import {
  NEUTRAL_COST_PARTS,
  type BonusModel,
  type ChoiceModel,
  type CostParts,
  type OutlookSet
} from '../../../src/lib/sim/choice/types';
import type { CarModel } from '../../../src/lib/sim/cars';
import { featureValue } from '../../../src/lib/data/scenario-codec';
import { CalibrationFormatError, parseCalibration } from '../../../src/lib/timelapse/model';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type {
  AffordableModel,
  Calibration,
  Day,
  FeatureId,
  FundingRecord,
  ProjectHistory,
  Provenance
} from '../../../src/lib/timelapse/types';
import type { SourceDates } from '../../enrichment/funding-dates-schema';
import type { Bound, FundingFile } from '../../enrichment/funding-schema';
import type { MarketFile } from '../../enrichment/market-schema';
import type { RoundsFile } from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../affordable-records/build';
import type { AffordableRaw, BuildCtx } from '../affordable-records/types';
import { parseCtcacCsv } from '../../sources/ctcac';
import { isoOf } from '../../project-records/parse';
import { isoToDay } from '../../project-records/multiphase';
import { overLimitTargets, recordTargets, type RecordTargets } from '../building-records';
import type { RawRow } from '../../project-records/types';
import { cohortSpells, fundedStages, siteChoice } from './affordable';
import {
  AFFORDABLE_MIN_SPELLS,
  admittedLots,
  fitAffordableAndStages,
  fitSiteDraw,
  type AffordableFitReportInput,
  type ConstructionWeightCheck
} from './affordable-fit';
import {
  affordableRule,
  choiceRecords,
  fitChoiceSpread,
  marketRecords,
  atSearchBound,
  affordableRuleMeasurable,
  SPREAD_RANGE,
  type ChoiceSpreadFit
} from './choice-fit';
import { fitBonus } from './bonus';
import { fitCostParts } from './cost-parts';
import { fundingRecord } from './ctcac';
import { baselineFunding, fundingBoundsOf } from './funding';
import { fundingDatesOf } from './funding-dates';
import { fundingRecordFields } from './funding-record';
import {
  FZP_BAND,
  TERM_ORDER,
  backcastGate,
  fitStartResponse,
  type FzpApplication,
  type StartResponseFit
} from './initiation';
import { marketModel } from './market';
import { weightAdvances } from './no-fcd';
import { firstFiledDays, initiationEvents, projectTypes, type PanelSource } from './panel';
import {
  localProgramDiagnostic,
  pathwayForNew,
  ppaShare,
  streamlinedForLocalProgram
} from './pathway-mix';
import { phaseGap } from './phase-gap';
import { purgeCensor, purgeCensorTally } from './purge';
import { compileRounds, ctcacCheck } from './rounds';
import type { AcceptedCase } from './rounds-accepted';
import { buildOutlooks } from './outlooks';
import { calibrationReport, reportExtras } from './report';
import { datasf } from './provenance';
import { revisionModel } from './revision';
import { shippedStep } from './shipped-step';
import { ERA_COST_PROVENANCE, ERA_VALUE_INDEX, eraPrices, eraRatios } from './era-market';
import {
  buildSpells,
  gapImputeTally,
  noFcdTally,
  normalise,
  preRollCount,
  qualifies,
  windowedIds
} from './spells';
import { ajCell, fitTransitions } from './transitions';
import {
  CalibrationError,
  type CalProfile,
  type PermitRow,
  type Spell,
  type Tallies,
  type UnobservedAdvance
} from './types';
import { PLANNING_START } from './window';

export interface CalInput {
  asOf: Day;
  histories: ProjectHistory[];
  permits: PermitRow[];
  panel: PanelSource;
  parcels: ScenarioParcels;
  inFlight: InFlightProject[];
  /** scenarios/fzp/options.bin: one row per parcels.bin row (the FZP application's choice). */
  options: OptionTable;
  /** `<derivedDir>`/panel-options.bin: one row per panel key (`scenario_panel.option_row`). */
  panelOptions: OptionTable;
  /** The location value's provenance (locationValueByLot). */
  locationValue: Provenance;
  datasetVersion: string;
  /** the parsed `pipeline/enrichment/market.json` and its path (for error messages) */
  market: { file: MarketFile; path: string };
  /** the parsed `pipeline/enrichment/funding.json` (or the mini fixture's) */
  funding: FundingFile;
  /** the locked `datasf-mohcd-pipeline` rows, as read (finance-data spec 4.1 "Reading") */
  mohcd: RawRow[];
  /** The City list's day (R1 `listDay`, as ISO): the day the MOHCD rows are a snapshot of. */
  mohcdDay: string;
  /** The locked DGS CCCI's yearly means (`readCostIndex`): the choice fit's cost by year. */
  costIndex: Record<number, number>;
  /**
   * The car step's output: the model (written as `cars`, after `baselineFunding`) and the report
   * lines of section 14. Absent, or no lines, means no car data: no `cars` and no section 14.
   */
  cars?: { model: CarModel | null; report: string[]; backcast?: string[] };
  /** K1: the parsed `pipeline/enrichment/cost-parts.json`; absent, the neutral parts. */
  costParts?: unknown;
  /** K2: the parsed `pipeline/enrichment/outlooks.json`; absent, only today-holds. */
  outlooks?: unknown;
  /** B1: the parsed `pipeline/enrichment/bonus-law.json`; absent, no bonus. */
  bonusLaw?: unknown;
  /**
   * B1: the dataset's transit network (`transit.json`); null or absent, an empty near-transit
   * set.
   */
  transit?: TransitNetwork | null;
  /** F2: the parsed `pipeline/enrichment/funding-dates.json`; absent, no dated source. */
  fundingDates?: unknown;
  /** F1: the text of `pipeline/enrichment/ctcac-sf-awards.csv`; absent, no record. */
  ctcacAwards?: string;
  /** R1's raw sources; with `rounds`, the affordable model and the rounds are written. */
  affordableRaw?: AffordableRaw;
  /** The earlier of the two City lists' days (R1 `BuildCtx.listDay`); needed with `affordableRaw`. */
  listDay?: Day;
  /**
   * D1's count of records on a master's phase, from the projects step (`projects.affordable.onPhase`).
   * The records here are built over the final projects file, where no record stands on a master
   * any more, so the records report prints this count where it is given.
   */
  phaseRecords?: number;
  /** R2: the rounds file, the CTCAC transcription text of the same kind and its accepted cases. */
  rounds?: { file: RoundsFile; ctcac: string; accepted: readonly AcceptedCase[] };
}

export type { ConstructionWeightCheck } from './affordable-fit';

/**
 * What the affordable fit read and made, kept for its report sections (22 and 23): the one
 * object the report prints, with the one context the records' builder is given.
 */
export interface AffordableFitOutput extends AffordableFitReportInput {
  buildCtx: BuildCtx;
}

export interface CalOutput {
  calibration: Calibration;
  /** `calibration.json`: `JSON.stringify` with no whitespace */
  json: string;
  /** `calibration-report.md` */
  reportMd: string;
  /** the eight `sc.*` rules' counts, for `recordQuality` */
  tallies: Tallies;
  /** `calibration.*` report counts only (the step adds `calibration.bytes`) */
  counts: Record<string, number>;
  warnings: string[];
  /** V28 as measured (mode-agnostic; the step decides whether it gates) */
  backcast: { ok: boolean; detail: string };
  /** The record check's targets (building-records.ts), written by the step beside the report. */
  targets: RecordTargets;
  /** K1: what fitCostParts returned, written as `choice.parts`. */
  costParts: CostParts;
  /** K2: what buildOutlooks returned, written as `outlooks`. */
  outlooks: OutlookSet;
  /** B1: what fitBonus returned, written as `bonus` when defined. */
  bonus: BonusModel | undefined;
  /**
   * F1: what fundingRecord returned, with K1's fields merged in when the affordable records are
   * read; written as `baselineFunding.check.record` when defined.
   */
  fundingRecord: FundingRecord | undefined;
  /** F2: what fundingDatesOf returned, passed to baselineFunding. */
  fundingDates: Record<string, SourceDates>;
  /** Each live source's bound as the funding data gives it, by source id (fundingBoundsOf). */
  fundingBounds: Record<string, Bound>;
  /** The start response fit (fitStartResponse), the one call from the panel to the start model. */
  startResponse: StartResponseFit;
  /**
   * The name of the profile calibrate ran with: 'live' on a live build, 'fixture' on the fixture
   * build and the pipeline's mini build. A problems hook whose rule holds only live reads it.
   */
  profile: CalProfile['name'];
  /** C1, C2: the affordable fit's inputs and checks; absent without the records and the rounds. */
  affordableFit?: AffordableFitOutput;
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

const sig = (x: number): string => String(Number(x.toPrecision(4)));

const NULL_CAP = 0xffff;

/**
 * The FZP application of the initiation model: T11's FZP-variant features, with potentialRatio,
 * storiesGap and choiceMargin from the choice among the row's options allowed at its envelope
 * (building-choice spec, "Start odds refit"), and the hostable parcels that no in-flight project
 * occupies (spec §4.6). The cap is parcels.bin's `fzpCap` (none on Local Program parcels, the
 * cap on the build's snapshot day elsewhere).
 */
export function fzpApplication(
  parcels: ScenarioParcels,
  inFlight: readonly InFlightProject[],
  choice: ChoiceCtx
): FzpApplication {
  if (choice.t.count !== parcels.count) {
    throw new CalibrationError(
      `options.bin has ${choice.t.count} rows, parcels.bin ${parcels.count}`
    );
  }
  const occupied = new Set<string>();
  for (const p of inFlight) for (const id of p.parcelIds) occupied.add(id);
  const hostable: number[] = [];
  for (let i = 0; i < parcels.count; i++) {
    if (parcels.hostable[i] === 1 && !occupied.has(parcels.id[i])) hostable.push(i);
  }
  return {
    features(i) {
      const f = {} as Record<FeatureId, number>;
      const cap = parcels.fzpCap[i] === NULL_CAP ? null : parcels.fzpCap[i];
      const n = allowedCount(choice.t, i, parcels.envelopeStories[i]);
      const c = choiceFeatures(
        choice,
        0,
        i,
        n,
        cap,
        parcels.existingUnits[i],
        parcels.existingStories[i]
      );
      for (const id of TERM_ORDER) {
        f[id] =
          id === 'potentialRatio' || id === 'storiesGap' || id === 'choiceMargin'
            ? c[id]
            : featureValue(parcels, i, id, c);
      }
      return f;
    },
    hostable
  };
}

/**
 * The homes of a lot's affordable building under current law, as the engine admits a call's lot
 * (world/affordable.ts): the most homes after the FZP cap among the options within its stories
 * limit (`topHomes`); 0 with none.
 */
export function largestHomes(
  t: OptionTable,
  lot: number,
  stories: number,
  cap: number | null,
  existing: number
): number {
  return topHomes(t, lot, allowedCount(t, lot, stories), cap, existing);
}

/**
 * The build warning for a spread fit that sits at a search bound (the shipped value is then the
 * invented bound), or null.
 */
export function choiceSpreadWarning(spread: ChoiceSpreadFit, cal: CalProfile): string | null {
  if (spread.n < cal.sizeMinN || !atSearchBound(spread)) return null;
  return (
    `choice: choiceSpread ${g(spread.choiceSpread)} sits at the search bound of [${SPREAD_RANGE.join(', ')}] ` +
    `over ${spread.n} records: the records do not identify it; shipped as tier 4 (invented)`
  );
}

/** The spread a fit with too few records takes (tier 4, invented). */
export const FALLBACK_CHOICE_SPREAD = 1;

const g = (x: number): string => (Number.isFinite(x) ? String(Number(x.toPrecision(6))) : 'none');

/**
 * `calibration.choice`: the shipped price step from `asOf`, the fitted (or, under SIZE_MIN_N
 * records, the invented) spread and the affordable rule, each with its provenance.
 */
export function choiceModelOf(
  step: ReturnType<typeof shippedStep>,
  spread: ChoiceSpreadFit,
  aff: ReturnType<typeof affordableRule>,
  cohort: RecordTargets['cohort'],
  locationValue: Provenance,
  cal: CalProfile,
  asOf: Day,
  o: { affordableLeftOut?: number; parts?: CostParts } = {}
): ChoiceModel {
  const window: [string, string] = [PLANNING_START, isoOf(asOf)];
  const sources = [
    datasf('planningProjects'),
    datasf('permits'),
    ...ERA_VALUE_INDEX.provenance.sources,
    ...ERA_COST_PROVENANCE.sources
  ];
  const fitted = spread.n >= cal.sizeMinN && Number.isFinite(spread.choiceSpread);
  const bound = fitted && atSearchBound(spread);
  const records =
    `${spread.n} histories first recorded ${window[0]} to ${window[1]} with proposed and base ` +
    `stories at filing of at least 1 on a panel row; ${spread.excludedOver} over their limit ` +
    `left out (sizeOverEnvelope), ${spread.noOption} with no option gaining a home left out, ` +
    `${o.affordableLeftOut ?? 0} in the affordable cohort left out (they choose by rule A)`;
  const method =
    `maximum likelihood of each record's built stories under the market choice among its ` +
    `lot's options allowed at its base stories at filing (choose.ts choiceRow), each record ` +
    `priced at the market of the year it was first recorded: the shipped step's value per home ` +
    `times the FHFA San Francisco County house price index and its cost per home times the ` +
    `DGS California Construction Cost Index, each relative to ${isoOf(asOf).slice(0, 4)} (an ` +
    `index held at its last year past it; era-market.ts); golden-section on ln choiceSpread in ` +
    `[${SPREAD_RANGE.join(', ')}]; ${records}; ` +
    `log-likelihood ${g(spread.logLik)}; ` +
    "locationValue is today's for every record (the panel options carry no past value), " +
    "an index against each roll year's median, so it assumes neighbourhoods kept their rank";
  const choiceSpread: Provenance = bound
    ? {
        tier: 4,
        label: 'Choice spread: invented (fit at search bound)',
        sources,
        method:
          `the likelihood is highest at the search bound ${g(spread.choiceSpread)}, an invented ` +
          `limit, so the records do not identify the spread and the bound is shipped; ${method}`,
        n: spread.n,
        window
      }
    : fitted
      ? {
          tier: 2,
          label: `SF Planning & permit records ${window[0].slice(0, 4)}–${window[1].slice(0, 4)}: choice spread (tier 2)`,
          sources,
          method,
          n: spread.n,
          window
        }
      : {
          tier: 4,
          label: 'Choice spread: invented, too few records to fit',
          sources,
          method: `invented value ${FALLBACK_CHOICE_SPREAD}: only ${spread.n} records (fewer than SIZE_MIN_N = ${cal.sizeMinN}); ${records}`,
          n: spread.n,
          window
        };
  const known = affordableRuleMeasurable(aff);
  const affordable: Provenance = known
    ? {
        tier: 2,
        label: `Affordable projects' choice rule from the records: ${aff.rule} (tier 2)`,
        sources,
        method:
          `built height ÷ limit, affordable mean ${g(cohort.affordable.mean)} (n = ` +
          `${cohort.affordable.n}) minus private mean ${g(cohort.private.mean)} (n = ` +
          `${cohort.private.n}) = ${g(aff.diff)}, SE of the difference ${g(aff.se)}; ` +
          `'most-homes' (rule A) exactly when the difference exceeds 2 SE, else 'market' ` +
          '(owner decision, spec)',
        n: cohort.affordable.n + cohort.private.n
      }
    : {
        tier: 4,
        label: "Affordable projects' choice rule: market, invented default without cohort records",
        sources,
        method: `no cohort difference measurable (diff ${g(aff.diff)}, SE ${g(aff.se)}): the market rule`
      };
  return {
    prices: [{ from: asOf, value: step.prices }],
    parts: o.parts ?? NEUTRAL_COST_PARTS,
    choiceSpread: fitted ? spread.choiceSpread : FALLBACK_CHOICE_SPREAD,
    affordableRule: aff.rule,
    provenance: {
      anchors: step.provenance.anchors,
      aboveTopCostRatio: step.aboveTop.provenance,
      carrying: step.provenance.carrying,
      choiceSpread,
      affordableRule: affordable,
      locationValue
    }
  };
}

/** The report-only construction check (ConstructionWeightCheck) over the cohort's spells. */
export function constructionWeightCheck(
  cohort: Spell[],
  unobserved: UnobservedAdvance[],
  asOf: Day,
  cal: CalProfile
): ConstructionWeightCheck {
  const own = cohort.filter((s) => s.stage === 'construction' && s.pathway === 'streamlined');
  // A no-FCD completion has no construction spell: its history is in the cohort by its other spells.
  const ids = new Set(cohort.map((s) => s.projectId));
  const cohortUnobserved = unobserved.filter(
    (u) => u.pathway === 'streamlined' && ids.has(u.projectId)
  );
  // The cohort's spells are not cut at a window start, so every completion counts.
  const weighting = weightAdvances(
    own,
    cohortUnobserved,
    'construction',
    Number.NEGATIVE_INFINITY,
    asOf,
    cal
  );
  const fits = own.length >= AFFORDABLE_MIN_SPELLS;
  return {
    spells: own.length,
    weighting,
    unweighted: fits ? ajCell(own, cal) : null,
    weighted: fits ? ajCell(weighting.spells, cal) : null
  };
}

/** Runs every estimator (spec §4.4–§4.10) and assembles the outputs. Deterministic. */
export async function calibrate(input: CalInput, cal: CalProfile): Promise<CalOutput> {
  const { asOf, permits, parcels } = input;
  if ((input.affordableRaw === undefined) !== (input.rounds === undefined)) {
    throw new CalibrationError(
      "calibrate: the affordable records' sources and the rounds file come together or not at all"
    );
  }
  const q = input.histories.filter(qualifies).sort(byId);

  // §4.4 steps 1–4, step 6, spells.
  const n = normalise(q, asOf);
  const p = purgeCensor(n.norm, cal);
  const { spells, unobserved } = buildSpells(p.norm, asOf);
  const purgeWindowed = purgeCensorTally(windowedIds(spells, unobserved), p);

  // §4.5 transition cells.
  const fit = fitTransitions(spells, unobserved, asOf, cal, {
    purge: { windows: p.windows, windowed: purgeWindowed },
    permitOnlyPre2015: n.method.permitOnlyPre2015,
    gapImpute: { ids: n.imputed }
  });

  // The developer's choice (building-choice spec): the shipped step, the spread fitted on the
  // records, the affordable rule from the cohort check. The panel's start features come from it.
  const firstFiled = firstFiledDays(permits);
  const lotArea = (id: string): number => {
    const i = parcels.index.get(id);
    return i === undefined ? 0 : parcels.lotAreaM2[i];
  };
  const step = shippedStep({ histories: input.histories, permits, asOf, cal });
  // The affordable rule comes first: under 'most-homes' affordable records leave the market fit.
  const targets = recordTargets(input.histories, permits, parcels, asOf);
  const aff = affordableRule(targets.cohort);
  const recs = await choiceRecords(p.norm, input.panel, input.panelOptions, lotArea, asOf);
  // B1: the bonus and its record targets read every record, before the market fit drops those over
  // their limit. The object fitBonus returns is the one written, never a copy.
  const bonus = fitBonus(input.bonusLaw, input, cal, recs.records);
  targets.overLimit = overLimitTargets(recs.records, asOf);
  const market = marketRecords(recs.records, aff.rule);
  // Each record at its own year's market (era-market.ts): the shipped step scaled by value and
  // cost indices relative to asOf's year. The shipped simulation keeps the one shipped step.
  const shipYear = Number(isoOf(asOf).slice(0, 4));
  const spread = fitChoiceSpread(
    market.records,
    step.prices,
    step.heightTime.steps[0].value,
    step.heightTime.upTo,
    (year) => eraPrices(step.prices, eraRatios(year, shipYear, input.costIndex))
  );
  // K1: the cost parts, written under choice.parts; K2: the outlooks over them.
  const parts = fitCostParts(input.costParts);
  const choice = choiceModelOf(step, spread, aff, targets.cohort, input.locationValue, cal, asOf, {
    affordableLeftOut: market.affordable,
    parts
  });
  const heightTime = step.heightTime;
  const outlooks = buildOutlooks(input.outlooks, { asOf, parts, fixture: cal.name === 'fixture' });

  // §4.6 initiation: the panel's choice features through the shipped start model, in one call.
  // The FZP application reads options.bin's rows, so its context is rebuilt over `input.options`
  // with the same models.
  const ev = initiationEvents(p.norm, firstFiled, lotArea, projectTypes(permits));
  const start = await fitStartResponse({
    panel: input.panel,
    panelOptions: input.panelOptions,
    choice,
    heightTime,
    events: ev,
    fzp: (c) => fzpApplication(parcels, input.inFlight, choiceCtxOf(input.options, c.m, c.ht)),
    pricesOfYear: (y) => eraPrices(step.prices, eraRatios(y, shipYear, input.costIndex)),
    shipYear,
    cal,
    context: { permitOnlyPre2015: n.method.permitOnlyPre2015 }
  });
  const { panel, filled } = start;
  const init = { model: start.model, report: start.report };
  // Today's market (market-baseline spec §4.6), from the initiation report and the panel starts.
  const r = init.report;
  const mk = marketModel({
    fixture: cal.fixtureInitiation,
    impliedPerYear: r.impliedPerYear,
    backcastByYear: r.backcast.byYear,
    observedPerYear: r.observedPerYear,
    recentCells: r.recentCells,
    holdOut: r.holdOut,
    starts: panel.starts,
    aboveTopCostRatio: step.prices.aboveTopCostRatio,
    enrichment: input.market,
    initiationSources: init.model.provenance.sources,
    startResponse: start
  });

  // §4.7, §4.7a, §4.8, §4.9.
  const forNew = pathwayForNew(p.norm, input.inFlight, asOf, cal);
  // Publicly funded housing (finance-data spec 4.4, 4.6-4.8). The stage table reads the spells
  // the transition tables are fitted on, joined on the history id (`Spell.projectId`).
  // F2: each source's arrival date and opening amount; F1: the federal-backed homes record.
  const fundingDates = fundingDatesOf(input.fundingDates);
  const bf = baselineFunding(input.funding, input.mohcd, asOf, cal, fundingDates, input.mohcdDay);
  const record = fundingRecord(input);
  if (record !== undefined) bf.baselineFunding.check.record = record;
  const sites = await siteChoice(filled, init.model, p.norm, lotArea);
  const stages = fundedStages(p.norm, spells, asOf);
  const ppa = ppaShare(p.norm, asOf);
  const lpDiag = localProgramDiagnostic(p.norm, asOf);
  // The provenance window is [PLANNING_START, asOf]: count the spells that end inside it.
  const planningStart = isoToDay(PLANNING_START);
  const streamlinedSpells = spells.filter(
    (s) => s.pathway === 'streamlined' && s.e + s.x >= planningStart
  ).length;
  const localProgram = streamlinedForLocalProgram(streamlinedSpells, asOf, lpDiag);
  const rev = revisionModel(p.norm, asOf, cal);
  const gaps = phaseGap(permits, asOf, cal);

  // C1, C2 and K1: the affordable records, the rounds and the fit over them, with one builder
  // context and one cohort of spells; the funding record gains K1's fields in a new object.
  let affordableFit: AffordableFitOutput | undefined;
  let affordable: AffordableModel | undefined;
  let fundingRec = record;
  if (input.affordableRaw !== undefined && input.rounds !== undefined) {
    const fixture = cal.name === 'fixture';
    if (input.listDay === undefined) {
      throw new Error("calibrate: the affordable records' sources come with the City lists' day");
    }
    const buildCtx: BuildCtx = { asOf, listDay: input.listDay, fixture };
    const built = buildAffordableRecords(input.affordableRaw, buildCtx);
    // The fit, the site draw and the funding record's fields read new construction only: every
    // other record is set aside here, once, and counted in the fit's report section. The records'
    // own section prints the builder's report, over every record.
    const records = built.records.filter((r) => r.newConstruction);
    const setAsideRecords = built.records.filter((r) => !r.newConstruction);
    const setAside = {
      records: setAsideRecords.length,
      homes: setAsideRecords.reduce((n, r) => n + r.homes, 0)
    };
    const { file, ctcac, accepted } = input.rounds;
    const awards = parseCtcacCsv(ctcac);
    const roundsModel = compileRounds(
      file,
      bf.baselineFunding.pools,
      awards,
      { asOf, fixture },
      accepted
    );
    const cohort = cohortSpells(p.norm, spells, asOf);
    const fitted = fitAffordableAndStages(records, cohort, file, { asOf, fixture });
    // The site draw: the lots a call admits, through the FZP application the start fit reads.
    const fzp = fzpApplication(
      parcels,
      input.inFlight,
      choiceCtxOf(input.options, choice, heightTime)
    );
    const draw = admittedLots({
      ids: parcels.id,
      index: (id) => parcels.index.get(id),
      hostable: (i) => parcels.hostable[i] === 1,
      free: fzp.hostable,
      features: (i) => fzp.features(i),
      largestHomes: (i) =>
        largestHomes(
          input.options,
          i,
          parcels.envelopeStories[i],
          capFrom(parcels.fzpCap[i]),
          parcels.existingUnits[i]
        ),
      records,
      call: fitted.model.call
    });
    affordable = {
      ...fitted.model,
      siteDraw: fitSiteDraw(draw.lots, init.model.terms, { asOf, fixture, records })
    };
    const fields =
      record === undefined
        ? undefined
        : fundingRecordFields(records, file, input.funding, { asOf, fixture });
    if (record !== undefined && fields !== undefined) {
      fundingRec = {
        ...record,
        ...fields,
        provenance: [...record.provenance, ...fields.provenance]
      };
      bf.baselineFunding.check.record = fundingRec;
    }
    affordableFit = {
      buildCtx,
      records,
      setAside,
      recordsReport:
        input.phaseRecords === undefined
          ? built.report
          : { ...built.report, phaseRecords: input.phaseRecords },
      spells: cohort,
      file,
      rounds: roundsModel,
      // compileRounds runs the same check and stops on a mismatch; this keeps its lists to print.
      ctcac: ctcacCheck(file, awards, accepted),
      model: affordable,
      stages: fitted.stages,
      construction: constructionWeightCheck(cohort, unobserved, asOf, cal),
      record: fields,
      ctx: { asOf, fixture },
      siteDrawLots: draw.counts
    };
  }

  const calibration: Calibration = {
    schema: 1,
    asOf,
    transitions: fit.transitions,
    initiation: init.model,
    pathwayForNew: forNew,
    ppaShare: ppa,
    revision: rev.revision,
    streamlinedForLocalProgram: localProgram,
    phaseGap: gaps.phaseGap,
    market: mk.market,
    baselineFunding: bf.baselineFunding,
    ...(input.cars?.model ? { cars: input.cars.model } : {}),
    choice,
    heightTime,
    outlooks,
    ...(bonus !== undefined ? { bonus } : {}),
    ...(affordable !== undefined && affordableFit !== undefined
      ? { affordable, rounds: affordableFit.rounds }
      : {})
  };
  const json = JSON.stringify(calibration);
  try {
    parseCalibration(JSON.parse(json));
  } catch (e) {
    if (e instanceof CalibrationFormatError) {
      throw new CalibrationError(`calibration.json does not parse: ${e.message}`);
    }
    throw e;
  }

  const tallies: Tallies = {
    'sc.stages.gap-impute': gapImputeTally(n.imputed, spells, unobserved),
    'sc.stages.no-fcd-duration': noFcdTally(p.norm, spells, unobserved),
    'sc.stages.running-max': n.tallies['sc.stages.running-max'],
    'sc.exit.last-stage': n.tallies['sc.exit.last-stage'],
    'sc.exit.purge-censor': purgeWindowed,
    'sc.revision.ratio-clamp': rev.clamp,
    'sc.revision.carried-excluded': rev.carried,
    'sc.funding.ami-undeclared': bf.tally
  };

  const counts: Record<string, number> = {
    'calibration.histories': input.histories.length,
    'calibration.qualifying': q.length,
    'calibration.pathwayNull': q.filter((h) => h.pathway === null).length,
    'calibration.window.preRoll': preRollCount(p.norm),
    'calibration.method.permitOnlyPre2015': n.method.permitOnlyPre2015.fired,
    'calibration.method.ppaPooled': fit.ppaPooled,
    'calibration.method.sizeOverEnvelope': spread.excludedOver,
    'calibration.choice.records': spread.n,
    'calibration.choice.excludedOver': spread.excludedOver,
    'calibration.choice.noOption': spread.noOption,
    'calibration.choice.noPanelRow': recs.noPanelRow,
    'calibration.choice.affordableLeftOut': market.affordable,
    'calibration.choice.mostHomes': choice.affordableRule === 'most-homes' ? 1 : 0,
    'calibration.rung3': fit.rung3,
    'calibration.noFcd.flaggedPooled': fit.noFcdFlaggedPooled,
    'calibration.panel.parcelYears': panel.parcelYears,
    'calibration.panel.parcelYearsExcluded': panel.parcelYearsExcluded,
    'calibration.panel.exposureMonths': panel.exposureMonths,
    'calibration.panel.events': panel.events.record + panel.events.permit,
    'calibration.panel.eventsOffPanel': panel.eventsOffPanel,
    'calibration.panel.eventsCovered': panel.eventsCovered,
    'calibration.panel.noParcel': ev.noParcel,
    'calibration.panel.noStart': ev.noStart,
    'calibration.panel.noPermit': ev.noPermit,
    'calibration.panel.outOfRange': ev.outOfRange,
    'calibration.purge.windows': p.windows.length,
    'calibration.funding.mohcdRows': bf.report.mix.used,
    'calibration.funding.impliedHomesPerYear': bf.report.check.impliedHomesPerYear,
    'calibration.funding.observedHomesPerYear': bf.report.check.observedHomesPerYear,
    'calibration.siteChoice.affordableOnPanel': sites.affordable.onPanel,
    'calibration.siteChoice.privateOnPanel': sites.private.onPanel
  };
  for (const [k, v] of Object.entries(fit.spellsCount)) counts[k] = v;
  for (const [k, v] of Object.entries(mk.report.counts)) counts[k] = v;

  const warnings = [...fit.warnings];
  if (r.fzpWarning) {
    const ratio = r.fzpVsHistorical === null ? 'none' : sig(r.fzpVsHistorical);
    warnings.push(
      `initiation: FZP expected filings ${sig(r.fzpPerYear)} per year vs historical mean ${sig(r.historicalMean)} (ratio ${ratio}) outside the [${FZP_BAND[0]}, ${FZP_BAND[1]}] band`
    );
  }
  warnings.push(...mk.report.warnings);
  const spreadWarning = choiceSpreadWarning(spread, cal);
  if (spreadWarning) warnings.push(spreadWarning);
  warnings.push(...bf.warnings);
  const backcast = backcastGate(r);

  const out: CalOutput = {
    calibration,
    json,
    reportMd: '',
    tallies,
    counts,
    warnings,
    backcast,
    targets,
    costParts: parts,
    outlooks,
    bonus,
    fundingRecord: fundingRec,
    fundingDates,
    fundingBounds: fundingBoundsOf(input.funding),
    startResponse: start,
    profile: cal.name,
    ...(affordableFit !== undefined ? { affordableFit } : {})
  };
  out.reportMd = calibrationReport({
    datasetVersion: input.datasetVersion,
    cal,
    calibration,
    counts,
    tallies,
    norm: p.norm,
    spells,
    permits,
    perStage: n.perStage,
    purge: { tally: p.tally, windows: p.windows, exits: p.exits },
    permitOnlyPre2015: n.method.permitOnlyPre2015,
    sizeOverEnvelope: {
      fired: spread.excludedOver,
      of: spread.n + spread.excludedOver + spread.noOption
    },
    choice: {
      spread,
      measured: recs.measured,
      noPanelRow: recs.noPanelRow,
      affordableLeftOut: market.affordable,
      affordable: { ...aff, cohort: targets.cohort },
      filedToIssued: step.filedToIssued,
      aboveTopN: step.aboveTop.n
    },
    fit,
    initiation: r,
    panel,
    events: ev,
    backcast,
    lpDiag,
    phaseGap: { rung: gaps.rung, groups: gaps.groups },
    market: mk.report,
    affordable: {
      stages,
      funding: bf.report,
      siteChoice: sites
    },
    cars: input.cars?.report ?? [],
    carsBackcast: input.cars?.backcast ?? [],
    warnings,
    extra: reportExtras(out),
    ...(affordableFit !== undefined ? { affordableFit } : {})
  });
  return out;
}
