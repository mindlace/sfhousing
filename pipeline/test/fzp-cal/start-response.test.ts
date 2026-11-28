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
import { calibrate, type CalInput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { fitStartResponse } from '../../lib/fzp-cal/initiation';
import { PANEL_FEATURES, type PanelSource, type PanelYearRow } from '../../lib/fzp-cal/panel';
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
 * the seam landed; re-taken when the pools' provenance gained the arrival sentence. The json digest
 * leaves out `outlooks` (added by the calibration step's wiring, checked apart), so it shows no
 * older value moved; the report's was re-taken then for its byte count only.
 */
const WAS: Record<string, { json: string; report: string }> = {
  FIXTURE_DIGEST: {
    json: '934f7544a9621bc2a1c5fde56126a96a53816b14f154171e51ffbfc777689ad9',
    report: '559b47add14e449cd3a5ee986f5276d05d69e18276dca88ecdab29c6408ca0b8'
  },
  LIVE_DIGEST: {
    json: 'f3b74bd366eb2def43d305ad9339500a8055b7930db230922f910aac0ec04326',
    report: '1c3182a57753346107a60987c36435830bb00b55921e73baffbb2c167c947317'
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
    datasetVersion: 'test-0',
    market: { file: marketFile, path: 'market.json' },
    funding: fundingFile,
    mohcd: MOHCD_RAW,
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
