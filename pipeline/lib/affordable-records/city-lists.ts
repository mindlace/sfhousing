/** Readers for the City's two affordable-housing lists (DataSF aaxw-2cb8 and pyxv-n29e). */
import type { Day } from '../../../src/lib/timelapse/time';
import { BuildError } from '../build-error';
import { MOHCD_PROGRAM } from '../fzp-cal/funding';
import type { RawRow } from '../../project-records/types';
import type { AffordableRecordsReport } from './types';

export const PORTFOLIO_SOURCE = 'datasf-mohcd-portfolio';
export const PIPELINE_SOURCE = 'datasf-mohcd-pipeline';
export const PRESERVATION = 'MOHCD 100% Affordable (Preservation)';

const DAY_MS = 86_400_000;

export interface CityPipelineRow {
  projectId: string;
  name: string;
  address: string | null; // plannning_approval_address
  blklots: string[]; // lotsOf(block, lot); [] when none is printed
  status: 'preConstruction' | 'construction';
  /** project_type Rehabilitation, or the Preservation programme */
  rehabilitation: boolean;
  programme: string; // general_housing_program
  site: string | null; // multiphase_or_multisite_project_name
  sponsor: string | null; // project_lead_sponsor
  homes: number | null; // total_project_units
  /** As printed, estimates included; the build leaves out a day after asOf. */
  days: {
    acquired: Day | null; // ssp_rad_acquisition_date
    entitled: Day | null; // entitlement_approval
    permitIssued: Day | null; // issuance_of_first_construction_document, else issuance_of_building_permit
    constructionStart: Day | null; // estimated_actual_construction_start_date
  };
}

export interface CityPortfolioRow {
  projectId: string;
  name: string;
  address: string | null;
  programme: string;
  newConstruction: boolean;
  /** development_type Rehabilitation, or the Preservation programme */
  rehabilitation: boolean;
  homes: number | null;
  completed: Day | null;
  site: string | null;
}

const text = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
const textOrNull = (v: unknown): string | null => text(v) || null;

function count(v: unknown): number | null {
  const s = text(v).replace(/,/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Pads the leading digits of `s` to `width`. */
const padDigits = (s: string, width: number): string =>
  s.replace(/^(\d+)/, (d) => d.padStart(width, '0'));

/** Splits a lot list on commas; pads the block's numeric part to 4 and the lot's to 3. */
export function lotsOf(block: unknown, lot: unknown): string[] {
  const b = text(block).toUpperCase();
  if (b === '') return [];
  const out: string[] = [];
  for (const l of text(lot).toUpperCase().split(',')) {
    const t = l.trim();
    if (t === '') continue;
    out.push(padDigits(b, 4) + padDigits(t, 3));
  }
  return out;
}

/** A floating timestamp or MM/DD/YYYY as a UTC day; blank or unreadable, null. */
export function dayOf(v: unknown): Day | null {
  const s = text(v);
  if (s === '') return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]) / DAY_MS;
  return null;
}

function statusOf(v: unknown, id: string): CityPipelineRow['status'] {
  switch (text(v)) {
    case 'Pre-Construction':
    case 'Building Rehabilitation (Pre-Construction)':
      return 'preConstruction';
    case 'Construction':
    case 'Building Rehabilitation (Construction)':
      return 'construction';
  }
  throw new BuildError(`City pipeline project ${id}: unknown project_status '${text(v)}'`);
}

export function readCityPipeline(raw: RawRow[]): CityPipelineRow[] {
  return raw.map((r) => {
    const projectId = text(r.project_id);
    const programme = text(r.general_housing_program);
    return {
      projectId,
      name: text(r.project_name),
      address: textOrNull(r.plannning_approval_address),
      blklots: lotsOf(r.block, r.lot),
      status: statusOf(r.project_status, projectId),
      rehabilitation: text(r.project_type) === 'Rehabilitation' || programme === PRESERVATION,
      programme,
      site: textOrNull(r.multiphase_or_multisite_project_name),
      sponsor: textOrNull(r.project_lead_sponsor),
      homes: count(r.total_project_units),
      days: {
        acquired: dayOf(r.ssp_rad_acquisition_date),
        entitled: dayOf(r.entitlement_approval),
        permitIssued:
          dayOf(r.issuance_of_first_construction_document) ?? dayOf(r.issuance_of_building_permit),
        constructionStart: dayOf(r.estimated_actual_construction_start_date)
      }
    };
  });
}

export function readCityPortfolio(raw: RawRow[]): CityPortfolioRow[] {
  return raw.map((r) => ({
    projectId: text(r.mohcd_development_id),
    name: text(r.development_name),
    address: textOrNull(r.marketing_address),
    programme: text(r.general_housing_program),
    newConstruction: text(r.development_type) === 'New Construction',
    rehabilitation:
      text(r.development_type) === 'Rehabilitation' ||
      text(r.general_housing_program) === PRESERVATION,
    homes: count(r.total_project_units),
    completed: dayOf(r.estimated_actual_construction),
    site: textOrNull(r.multiphase_or_multisite_project_name)
  }));
}

/** Rows; rows of MOHCD_PROGRAM with their homes and those with a lot; multi-phase rows and names. */
export function cityListCounts(rows: CityPipelineRow[]): AffordableRecordsReport['cityList'] {
  const mohcd = rows.filter((r) => r.programme === MOHCD_PROGRAM);
  const sites = new Set<string>();
  let multiPhaseRows = 0;
  for (const r of rows) {
    if (r.site === null) continue;
    multiPhaseRows++;
    sites.add(r.site);
  }
  return {
    rows: rows.length,
    projects: mohcd.length,
    homes: mohcd.reduce((n, r) => n + (r.homes ?? 0), 0),
    withLot: mohcd.filter((r) => r.blklots.length > 0).length,
    multiPhaseRows,
    multiPhaseSites: sites.size
  };
}
