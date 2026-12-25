// The start-response seam (contracts spec, row S1): the calibration through `fitStartResponse`
// equals what it was, on the fixture input and on a synthetic live input whose panel carries
// choice inputs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { OptionTable } from '../../../src/lib/data/option-table';
import { optionTableOf } from '../../../src/lib/data/option-table';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import {
  PATHWAYS,
  pathwayStages,
  type Day,
  type Pathway,
  type ProjectHistory,
  type Stage
} from '../../../src/lib/timelapse/types';
import { calibrate, type CalInput, type CalOutput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import { eraPrices } from '../../lib/fzp-cal/era-market';
import {
  LAG_TIE,
  VALUE_LAGS,
  chooseLag,
  fitStartResponse,
  initiationReportExtra,
  startModelProblems,
  type StartResponseFit,
  type StartResponseInput
} from '../../lib/fzp-cal/initiation';
import {
  PANEL_FEATURES,
  withChoiceFeatures,
  yearPricesContext,
  type PanelSource,
  type PanelYearRow
} from '../../lib/fzp-cal/panel';
import { synthRespondingStartPanel, type SynthStartPanel } from './start-response-synth';
import type { CalProfile, PermitRow } from '../../lib/fzp-cal/types';
import { parseMarketFile } from '../../enrichment/market-schema';
import { parseFundingFile } from '../../enrichment/funding-schema';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { CCCI_CSV } from '../fixtures/mini/ccci-raw';
import { annualCostIndex } from '../../sources/dgs';
import { isoToDay } from '../../project-records/multiphase';
import { readParcelsBin } from '../../steps/scenario';
import { readOptionsBin } from '../../steps/options';

const d = isoToDay;
const AS_OF = d('2026-06-30');
const marketFile = parseMarketFile(
  JSON.parse(readFileSync(join(import.meta.dirname, '../../enrichment/market.json'), 'utf8')),
  'market.json'
);
const FUNDING_JSON_PATH = join(import.meta.dirname, '../fixtures/mini/enrichment/funding.json');
const fundingFile = parseFundingFile(
  JSON.parse(readFileSync(FUNDING_JSON_PATH, 'utf8')),
  FUNDING_JSON_PATH
);
const FIXTURE_DIR = join(import.meta.dirname, '../../../e2e/fixtures/data/fixture-0/scenarios/fzp');
const LOCATION_VALUE = { tier: 2 as const, label: 'test location value', sources: [], method: 'm' };

/** A live profile on the small input: the start model is fitted, not the fixture's fixed one. */
const LIVE_TEST_CAL: CalProfile = { ...FIXTURE_CAL, name: 'live', fixtureInitiation: false };

/**
 * sha256 of calibrate()'s json without `outlooks` and of its reportMd on each input, taken before
 * the seam landed. The json digest leaves out `outlooks` (added by the calibration step's wiring,
 * checked apart). Re-taken when the pools' provenance gained the arrival sentence; when
 * valueOverCost replaced choiceMargin as the fitted term; when unsupported falls were pooled (the
 * 13-event live input pools 8 falls); when the start model was fitted at price lags of 0, 12 and
 * 24 months (the live input's three fits tie within 0.5, so lag 0 ships); when calibration.market
 * began carrying the fitted persistence; and re-taken on the merged tree; re-taken on the merged
 * tree after contracts and outlooks (the report digest only: the outlooks unit's relabelled
 * today-holds adds 58 bytes to the json, and the report prints its byte count); re-taken for
 * the market diagnostics and own-basis residuals; re-taken when the report gained section 19,
 * Building over the limit (the report digest only: this input has no bonus law, so the section
 * says no bonus model was written); re-taken when state money became a group of streams, each
 * its own pool, programme and provenance entry, with the group's entry last; re-taken when the City's roster record was compiled to baselineFunding.roster; re-taken when the pools gained holdYears (their lapse keeps up to holdYears less 1 arrivals); re-taken when the funding compile stopped writing lapse, holdYears and roster; re-taken when the mini funding gained the two riding State streams; re-taken when the calibration stopped writing affordableRoutes; re-taken when the report stopped naming its dataset (the report digest only).
 */
const WAS: Record<string, { json: string; report: string }> = {
  FIXTURE_DIGEST: {
    json: 'a0b1bc391b59e9e67e0ecb9dbc399c1b85f4f253fd5adcb738c05349f0fae79e',
    report: '76496ac593adc89619fdbee57a49838fd1b1e0e8ce921439fc2a3c99b18312a6'
  },
  LIVE_DIGEST: {
    json: 'ea9bad1fbc3e3d956230a0be4aad1835fab05d8e0d55f6c4a953a9229458a1f9',
    report: 'aded7e09e526c51739ab1d90d635316b9513c2279c8dd1c82fcc40494dba69f6'
  }
};

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

// The synthetic histories and permits of calibrate.test.ts; `stride` days between filings (the
// live input spreads them to 2025 so the recent years have starts).
function synthetic(parcelIds: string[], stride = 97): ProjectHistory[] {
  const out: ProjectHistory[] = [];
  for (let i = 0; i < 18; i++) {
    const pathway: Pathway = PATHWAYS[i % 3];
    const stages = pathwayStages(pathway).filter((s) => s !== 'preApplication' || i % 4 === 0);
    const reach = 1 + (i % stages.length);
    const start = d('2016-01-01') + stride * i;
    const entered: Partial<Record<Stage, Day>> = {};
    let day = start;
    for (let k = 0; k < reach; k++) {
      entered[stages[k]] = day;
      day += 120 + 31 * ((i + k) % 5);
    }
    const last = stages[reach - 1];
    let end: ProjectHistory['end'];
    if (last === 'complete') end = { kind: 'complete', day: entered.complete! };
    else if (i % 5 === 1) end = { kind: 'exit', stage: last, reason: 'withdrawn', day };
    else end = { kind: 'open', lastObserved: Math.min(day, AS_OF) };
    const first = pathway === 'permitOnly' ? 'permitFiled' : 'filed';
    out.push({
      id: `PRJ:H${String(i).padStart(2, '0')}`,
      pathway,
      parcelIds: [parcelIds[i % parcelIds.length]],
      entered,
      end,
      unitsAt: {
        [first]: 10 + i,
        ...(entered.complete !== undefined ? { complete: 10 + i + (i % 2) } : {})
      },
      existingUnits: i % 3,
      storiesProposed: 4 + (i % 3),
      baseStoriesAtFiling: 4,
      sources: [],
      quality: []
    });
  }
  return out;
}

function permitRows(hs: ProjectHistory[]): PermitRow[] {
  return hs
    .filter((h) => h.entered.permitFiled !== undefined)
    .map((h, k) => ({
      permit_number: `2016${String(k).padStart(8, '0')}`,
      project_id: h.id,
      prj_record_id: null,
      dva_record_id: null,
      prx_case_no: null,
      da: null,
      parcel_ids: [...h.parcelIds],
      proposed_units: 10 + k,
      site_permit: true,
      status: 'issued',
      live: true,
      superseded: false,
      filed_day: h.entered.permitFiled!,
      issued_day: h.entered.permitIssued ?? null,
      construction_day: h.entered.construction ?? null,
      complete_day: h.entered.complete === undefined ? null : h.entered.complete + 20,
      status_day: null,
      proposed_stories: null,
      valuation: null,
      construction_type: null
    }));
}

/** calibrate.test.ts's fake panel; with `options`, every row carries choice inputs into it. */
function fakePanel(ids: string[], options?: OptionTable): PanelSource {
  const sorted = [...ids].sort();
  return {
    // the live panel spans the synthetic histories' filings, so the fit has events
    years: options
      ? [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]
      : [2023, 2024, 2025],
    async read(y) {
      return sorted.map((mapblklot, k): PanelYearRow => ({
        mapblklot,
        hostableBase: k % 4 !== 3,
        imputed: k === 0 ? 1 : 0,
        features: Object.fromEntries(
          PANEL_FEATURES.map((f) => [f, f === 'landUseClass' ? k % 2 : (k + y) % 7])
        ) as PanelYearRow['features'],
        ...(options
          ? {
              choice: {
                optionRow: k % options.count,
                baseStories: 3 + (k % 4),
                baseCap: k % 3 === 0 ? null : 4 + k,
                existingUnits: k % 3,
                existingStories: 1 + (k % 2)
              }
            }
          : {})
      }));
    }
  };
}

let parcels: ScenarioParcels;
let options: OptionTable;

beforeAll(() => {
  parcels = readParcelsBin(join(FIXTURE_DIR, 'parcels.bin'));
  options = readOptionsBin(join(FIXTURE_DIR, 'options.bin'));
});

function inputFor(cal: CalProfile): CalInput {
  const live = !cal.fixtureInitiation;
  const histories = live
    ? synthetic(parcels.id.slice(0, 18), 200)
    : synthetic(parcels.id.slice(0, 6));
  const inFlight = [
    { id: 'PRJ:H01', pathway: 'streamlined', stage: 'filed', parcelIds: [parcels.id[0]] }
  ] as unknown as InFlightProject[];
  return {
    asOf: AS_OF,
    histories,
    permits: permitRows(histories),
    panel: live ? fakePanel(parcels.id.slice(0, 24), options) : fakePanel(parcels.id.slice(0, 8)),
    parcels,
    inFlight,
    options,
    panelOptions: live ? options : optionTableOf('test-0', []),
    locationValue: LOCATION_VALUE,
    mode: 'live',
    market: { file: marketFile, path: 'market.json' },
    funding: fundingFile,
    mohcd: MOHCD_RAW,
    // the day the pinned hashes below were taken on; the fit does not read it
    mohcdDay: '2023-09-30',
    costIndex: annualCostIndex(CCCI_CSV)
  };
}

describe.each([
  ['fixture', FIXTURE_CAL, 'FIXTURE_DIGEST'],
  ['synthetic live', LIVE_TEST_CAL, 'LIVE_DIGEST']
])('the calibration through fitStartResponse, %s', (_, cal, key) => {
  it('equals what it was', async () => {
    const out = await calibrate(inputFor(cal), cal);
    const { outlooks, ...older } = out.calibration;
    expect(sha256(JSON.stringify(older))).toBe(WAS[key].json);
    expect(out.json).toBe(JSON.stringify({ ...older, outlooks }));
    expect(outlooks?.default).toBe('today-holds');
    expect(sha256(out.reportMd)).toBe(WAS[key].report);
    expect(out.calibration.initiation.valueLagMonths).toBe(0);
    expect(out.calibration.initiation.keptFalls).toEqual([]);
  });
});

describe('fitStartResponse', () => {
  it('is exported from initiation.ts', () => {
    expect(typeof fitStartResponse).toBe('function');
  });
});

/** The live profile with no event floor and no basis gate: the synthetic panel is small. */
const LIVE_LIKE: CalProfile = { ...LIVE_CAL, initMinEvents: null, backcastGate: false };
const SYNTH_SHIP_YEAR = 2025;

function inputOf(s: SynthStartPanel, cal: CalProfile): StartResponseInput {
  return {
    panel: s.panel,
    panelOptions: s.panelOptions,
    choice: s.choice,
    heightTime: s.heightTime,
    events: s.events,
    fzp: () => ({ features: () => ({}) as never, hostable: [] }),
    pricesOfYear: s.pricesOfYear,
    shipYear: SYNTH_SHIP_YEAR,
    cal,
    context: { permitOnlyPre2015: { fired: 0, of: 0 } }
  };
}

describe('chooseLag', () => {
  it('ships the highest log-likelihood', () => {
    expect(VALUE_LAGS).toEqual([0, 12, 24]);
    expect(LAG_TIE).toBe(0.5);
    expect(
      chooseLag([
        { lag: 0, logLik: -101 },
        { lag: 12, logLik: -100 },
        { lag: 24, logLik: -99 }
      ])
    ).toBe(24);
  });
  it('ships the shorter lag on a tie within 0.5', () => {
    expect(
      chooseLag([
        { lag: 0, logLik: -100 },
        { lag: 12, logLik: -99.6 },
        { lag: 24, logLik: -200 }
      ])
    ).toBe(0);
    expect(
      chooseLag([
        { lag: 0, logLik: -101 },
        { lag: 12, logLik: -99.5 },
        { lag: 24, logLik: -99 }
      ])
    ).toBe(12);
  });
});

describe('fitStartResponse at three lags', () => {
  let s: SynthStartPanel;
  let r: StartResponseFit;
  beforeAll(async () => {
    s = await synthRespondingStartPanel({ lots: 3000, years: [2007, 2025], lagYears: 1, seed: 7 });
    r = await fitStartResponse(inputOf(s, LIVE_LIKE));
  }, 120_000);

  it('on a panel generated with a 12-month lag, the fit at 12 ships', () => {
    expect(r.model.valueLagMonths).toBe(12);
    expect(r.report.lags.map((l) => l.lag)).toEqual([0, 12, 24]);
    expect(r.report.lags.filter((l) => l.shipped).map((l) => l.lag)).toEqual([12]);
    for (const l of r.report.lags) {
      expect(l.error).toBeUndefined();
      expect(Number.isFinite(l.logLik)).toBe(true);
      expect(l.valueOverCost.length).toBeGreaterThan(1);
    }
    expect(r.report.logLik).toBe(r.report.lags[1].logLik);
    expect(r.model.provenance.method).toContain('12 months');
  });

  it("returns the shipped fit's filled panel and context", async () => {
    const span: number[] = [];
    for (let y = 2005; y <= 2025; y++) span.push(y);
    const { stepOfYear } = yearPricesContext(
      s.panelOptions,
      s.choice,
      s.heightTime,
      s.pricesOfYear,
      SYNTH_SHIP_YEAR,
      span
    );
    const expected = await withChoiceFeatures(s.panel, r.ctx, (y) => stepOfYear(y - 1)).read(2015);
    expect(await r.filled.read(2015)).toEqual(expected);
    expect(r.ctx.m.prices).toHaveLength(span.length + 1);
    expect(r.panel.years).toEqual(s.panel.years);
  });

  it('the shipped fit has no choiceMargin term', () => {
    expect(startModelProblems(r.model)).toEqual([]);
    expect(r.model.terms.map((t) => t.feature)).toContain('valueOverCost');
  });

  it("prints each lag's log-likelihood and valueOverCost bins and which shipped", () => {
    const out = { calibration: { initiation: r.model }, startResponse: r } as unknown as CalOutput;
    const lines = initiationReportExtra(out);
    const text = lines.join('\n');
    for (const l of r.report.lags) {
      expect(text).toContain(`${l.lag} months`);
      expect(text).toContain(String(l.logLik));
      for (const b of l.valueOverCost) {
        expect(
          lines.some(
            (x) =>
              x.includes(`valueOverCost from ${b.lo}:`) &&
              x.includes(`exposure ${b.exposure}`) &&
              x.includes(`events ${b.events}`) &&
              x.includes(`coefficient ${b.coef}`) &&
              x.includes(`standard error ${b.standardError}`)
          )
        ).toBe(true);
      }
    }
    expect(lines.filter((x) => x.includes('shipped'))).toHaveLength(1);
    expect(lines.filter((x) => x.startsWith('Pooled '))).toHaveLength(r.report.poolings.length);
    expect(r.model.keptFalls).toEqual([]);
    expect(lines.filter((x) => x.startsWith('Kept fall '))).toEqual([]);
    expect(text).not.toContain('NaN');
  });
});

describe('fitStartResponse when a fit cannot be made', () => {
  it('leaves out a longer lag whose fit fails and ships another', async () => {
    const s = await synthRespondingStartPanel({
      lots: 600,
      years: [2007, 2025],
      lagYears: 1,
      seed: 11
    });
    // 2005 holds no cost data: only the 24-month fit reads it (2007's rows), and its value over
    // cost there is not finite
    const pricesOfYear = (y: number) =>
      y <= 2005 ? eraPrices(s.pricesOfYear(y), { value: 1, cost: NaN }) : s.pricesOfYear(y);
    const r = await fitStartResponse({ ...inputOf(s, LIVE_LIKE), pricesOfYear });
    const lag24 = r.report.lags.find((l) => l.lag === 24)!;
    expect(lag24.error).toMatch(/not finite/);
    expect(lag24.logLik).toBeNull();
    expect(lag24.shipped).toBe(false);
    expect(r.model.valueLagMonths).not.toBe(24);
    expect(r.report.lags.filter((l) => l.shipped)).toHaveLength(1);
    const out = { calibration: { initiation: r.model }, startResponse: r } as unknown as CalOutput;
    expect(initiationReportExtra(out).join('\n')).toContain(lag24.error!);
  }, 120_000);

  it('a fit at 0 months that cannot be made fails the build', async () => {
    const s = await synthRespondingStartPanel({
      lots: 200,
      years: [2013, 2016],
      lagYears: 0,
      seed: 3
    });
    const pricesOfYear = (y: number) => eraPrices(s.pricesOfYear(y), { value: 1, cost: NaN });
    await expect(fitStartResponse({ ...inputOf(s, LIVE_LIKE), pricesOfYear })).rejects.toThrow(
      /not finite/
    );
  });

  it('the fixture ships lag 0 with no term and prints no lag table', async () => {
    const s = await synthRespondingStartPanel({
      lots: 50,
      years: [2007, 2009],
      lagYears: 1,
      seed: 3
    });
    const r = await fitStartResponse(inputOf(s, FIXTURE_CAL));
    expect(r.model).toMatchObject({ valueLagMonths: 0, terms: [], keptFalls: [] });
    expect(r.report.lags.map((l) => [l.lag, l.shipped])).toEqual([[0, true]]);
    const out = { calibration: { initiation: r.model }, startResponse: r } as unknown as CalOutput;
    expect(initiationReportExtra(out)).toEqual([]);
  });
});
