// The mini calibration input shared by the calibrate tests: synthetic histories over fixture-0's
// parcels, their permits, a fake panel and the mini enrichment.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { optionTableOf } from '../../../src/lib/data/option-table';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import {
  PATHWAYS,
  pathwayStages,
  type Day,
  type Pathway,
  type ProjectHistory,
  type Stage
} from '../../../src/lib/timelapse/types';
import { parseFundingFile } from '../../enrichment/funding-schema';
import { parseMarketFile } from '../../enrichment/market-schema';
import type { CalInput } from '../../lib/fzp-cal/calibrate';
import { PANEL_FEATURES, type PanelSource, type PanelYearRow } from '../../lib/fzp-cal/panel';
import type { PermitRow } from '../../lib/fzp-cal/types';
import { listDay } from '../../lib/affordable-records/list-day';
import { readLock } from '../../lib/lock';
import { isoOf } from '../../project-records/parse';
import { isoToDay } from '../../project-records/multiphase';
import { annualCostIndex } from '../../sources/dgs';
import { readOptionsBin } from '../../steps/options';
import { readParcelsBin } from '../../steps/scenario';
import { CCCI_CSV } from '../fixtures/mini/ccci-raw';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';

const d = isoToDay;
export const MARKET_JSON_PATH = join(import.meta.dirname, '../../enrichment/market.json');
export const marketFile = parseMarketFile(
  JSON.parse(readFileSync(MARKET_JSON_PATH, 'utf8')),
  'market.json'
);
export const FUNDING_JSON_PATH = join(
  import.meta.dirname,
  '../fixtures/mini/enrichment/funding.json'
);
export const fundingFile = parseFundingFile(
  JSON.parse(readFileSync(FUNDING_JSON_PATH, 'utf8')),
  FUNDING_JSON_PATH
);
export const AS_OF = d('2026-06-30');
/** The mini lock's City list day. */
export const MOHCD_DAY = isoOf(
  listDay(
    readLock(join(import.meta.dirname, '../fixtures/mini/sources.lock.json')).sources.find(
      (e) => e.id === 'datasf-mohcd-pipeline'
    )!
  )
);
export const FIXTURE_BIN = join(
  import.meta.dirname,
  '../../../e2e/fixtures/data/fixture-0/scenarios/fzp/parcels.bin'
);
export const FIXTURE_OPTIONS = join(
  import.meta.dirname,
  '../../../e2e/fixtures/data/fixture-0/scenarios/fzp/options.bin'
);
export const LOCATION_VALUE = {
  tier: 2 as const,
  label: 'test location value',
  sources: [],
  method: 'm'
};

/** Days between successive stages and the end of each synthetic history. */
export function synthetic(parcelIds: string[]): ProjectHistory[] {
  const out: ProjectHistory[] = [];
  for (let i = 0; i < 18; i++) {
    const pathway: Pathway = PATHWAYS[i % 3];
    const stages = pathwayStages(pathway).filter((s) => s !== 'preApplication' || i % 4 === 0);
    // How far this history gets: some complete, some exit, some stay open.
    const reach = 1 + (i % stages.length);
    const start = d('2016-01-01') + 97 * i;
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

export function permitRows(hs: ProjectHistory[]): PermitRow[] {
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

export function fakePanel(ids: string[]): PanelSource {
  const sorted = [...ids].sort();
  return {
    years: [2023, 2024, 2025],
    async read(y) {
      return sorted.map((mapblklot, k): PanelYearRow => ({
        mapblklot,
        hostableBase: k % 4 !== 3,
        imputed: k === 0 ? 1 : 0,
        features: Object.fromEntries(
          PANEL_FEATURES.map((f) => [f, f === 'landUseClass' ? k % 2 : (k + y) % 7])
        ) as PanelYearRow['features']
      }));
    }
  };
}

/** The mini input `calibrate.test.ts` runs on: 18 synthetic histories over fixture-0's parcels. */
export function miniCalInput(parcels: ScenarioParcels = readParcelsBin(FIXTURE_BIN)): CalInput {
  const histories = synthetic(parcels.id.slice(0, 6));
  const inFlight = [
    { id: 'PRJ:H01', pathway: 'streamlined', stage: 'filed', parcelIds: [parcels.id[0]] }
  ] as unknown as InFlightProject[];
  return {
    asOf: AS_OF,
    histories,
    permits: permitRows(histories),
    panel: fakePanel(parcels.id.slice(0, 8)),
    parcels,
    inFlight,
    options: readOptionsBin(FIXTURE_OPTIONS),
    panelOptions: optionTableOf('test-0', []),
    locationValue: LOCATION_VALUE,
    datasetVersion: 'test-0',
    market: { file: marketFile, path: 'market.json' },
    funding: fundingFile,
    mohcd: MOHCD_RAW,
    mohcdDay: MOHCD_DAY,
    costIndex: annualCostIndex(CCCI_CSV)
  };
}
