/**
 * D1's fixture cases (project-records spec, sec-if-d1): four rows of the City's pipeline list,
 * appended to MOHCD_RAW on the mini's `datasf-mohcd-pipeline` page, and the mini portfolio page.
 * With `enrichment/{mohcd-reports,staff-reports,affordable-links}.json` and the mini workbook
 * extract they make the full mini record set.
 *
 * | row                | lot                     | case                                                   |
 * | ------------------ | ----------------------- | ------------------------------------------------------ |
 * | FIXTURE-AFF-WAIT   | 008 (PRJ:2026-000012PRJ) | City-backed, waiting for money: joins the project     |
 * | FIXTURE-AFF-AWARD  | 013 (PRJ:2026-000002PRJ) | awarded CA-25-601: joins the project                  |
 * | FIXTURE-AFF-OWN    | 007 (free)              | a sponsor's own: a new AFF: project                    |
 * | FIXTURE-AFF-PHASE  | 014 (Phase A, separate) | the Fixture Shipyard's affordable phase: a new AFF:    |
 *
 * Three rows more serve the fit (C1, K1) alone (spec sec-design-dataset). They are in construction
 * and print no block and lot, so they load no project and the fixture's world keeps D1's four cases:
 *
 * | row                | days and money                                                           |
 * | ------------------ | ------------------------------------------------------------------------ |
 * | FIXTURE-AFF-START  | acquired, then a bond award and an AHSC award (its MOHCD entry), started |
 * | FIXTURE-AFF-HILL-1 | the Fixture Hillside's first phase: a permit day and a start             |
 * | FIXTURE-AFF-HILL-2 | its second phase: a permit day and a start                               |
 *
 * Every row carries all its homes as `ami_undeclared`. WAIT's homes are its project's 24; AWARD keeps
 * the 140 its State application CA-25-601 has in the mini workbook and rounds file, so it does not
 * agree with the 40 units of the project on lot 013 it joins (the one in-flight project whose lot
 * was free for it); a joined project keeps its own units (D1).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { InFlightProject } from '../../../../src/lib/timelapse/projects';
import { MOHCD_PROGRAM } from '../../../lib/fzp-cal/funding';
import type { AffordableRaw } from '../../../lib/affordable-records/types';
import type { RawRow } from '../../../project-records/types';
import { MOHCD_RAW } from './projects-raw';

/** SODA floating timestamp. */
const ts = (iso: string) => `${iso}T00:00:00.000`;

const AMI_ZERO = Object.fromEntries(
  [20, 30, 40, 50, 55, 60, 80, 90, 100, 105, 110, 120, 130, 150].map((n) => [`_${n}_ami`, '0'])
);

function row(o: {
  id: string;
  name: string;
  homes: number;
  /** None for a row the fit alone reads: no block and lot either. */
  lot?: string;
  address: string;
  /** project_status; Pre-Construction unless given. */
  status?: string;
  stage: string;
  sponsor: string;
  site?: string;
  dates?: Record<string, string>;
}): RawRow {
  return {
    project_id: o.id,
    project_name: o.name,
    project_status: o.status ?? 'Pre-Construction',
    general_housing_program: MOHCD_PROGRAM,
    project_type: 'New Construction',
    housing_tenure: 'Rental',
    total_project_units: String(o.homes),
    mohcd_affordable_units: String(o.homes),
    ...AMI_ZERO,
    ami_undeclared: String(o.homes),
    construction_status: o.stage,
    plannning_approval_address: o.address,
    ...(o.lot ? { block: '3512', lot: o.lot } : {}),
    ...(o.site ? { multiphase_or_multisite_project_name: o.site } : {}),
    project_lead_sponsor: o.sponsor,
    ...Object.fromEntries(Object.entries(o.dates ?? {}).map(([k, v]) => [k, ts(v)]))
  };
}

/** The four D1 rows and the fit's three, appended to MOHCD_RAW on the pipeline page. */
export const AFFORDABLE_ROWS: RawRow[] = [
  row({
    id: 'FIXTURE-AFF-WAIT',
    name: 'Fixture Wait',
    homes: 24,
    lot: '008',
    address: '800 Fixture St',
    stage: '(2) Predevelopment',
    sponsor: 'Fixture Sponsor W'
  }),
  row({
    id: 'FIXTURE-AFF-AWARD',
    name: 'Fixture Award',
    homes: 140,
    lot: '013',
    address: '1300 Fixture St',
    stage: '(3) Construction Financing',
    sponsor: 'Fixture Sponsor A',
    dates: { entitlement_approval: '2024-11-01' }
  }),
  row({
    id: 'FIXTURE-AFF-OWN',
    name: 'Fixture Own',
    homes: 50,
    lot: '007',
    address: '700 Fixture St',
    stage: '(2) Predevelopment',
    sponsor: 'Fixture Sponsor O',
    dates: { entitlement_approval: '2025-06-02' }
  }),
  row({
    id: 'FIXTURE-AFF-PHASE',
    name: 'Fixture Shipyard Block A',
    homes: 120,
    lot: '014',
    address: '1400 Fixture St',
    stage: '(0) Multiphase Project before Predevelopment',
    sponsor: 'Fixture Sponsor P',
    site: 'Fixture Shipyard'
  }),
  row({
    id: 'FIXTURE-AFF-START',
    name: 'Fixture Start',
    homes: 60,
    address: '2100 Fixture Ave',
    status: 'Construction',
    stage: '(5) Construction',
    sponsor: 'Fixture Sponsor S',
    dates: {
      ssp_rad_acquisition_date: '2019-03-01',
      entitlement_approval: '2021-04-01',
      issuance_of_first_construction_document: '2023-10-02',
      estimated_actual_construction_start_date: '2023-11-01'
    }
  }),
  row({
    id: 'FIXTURE-AFF-HILL-1',
    name: 'Fixture Hillside Phase 1',
    homes: 80,
    address: '2200 Fixture Ave',
    status: 'Construction',
    stage: '(5) Construction',
    sponsor: 'Fixture Sponsor H',
    site: 'Fixture Hillside',
    dates: {
      issuance_of_first_construction_document: '2021-08-02',
      estimated_actual_construction_start_date: '2021-10-04'
    }
  }),
  row({
    id: 'FIXTURE-AFF-HILL-2',
    name: 'Fixture Hillside Phase 2',
    homes: 70,
    address: '2300 Fixture Ave',
    status: 'Construction',
    stage: '(4) Construction',
    sponsor: 'Fixture Sponsor H',
    site: 'Fixture Hillside',
    dates: {
      issuance_of_first_construction_document: '2024-01-08',
      estimated_actual_construction_start_date: '2024-03-04'
    }
  })
];

/** The mini portfolio page: one completed building no source names, so no record. */
export const PORTFOLIO_RAW: RawRow[] = [
  {
    mohcd_development_id: 'FIXTURE-PORT-1',
    development_name: 'Fixture Portfolio 1',
    marketing_address: '900 Fixture Way',
    project_status: 'Completed',
    development_type: 'New Construction',
    general_housing_program: MOHCD_PROGRAM,
    estimated_actual_construction: ts('2019-06-01'),
    total_project_units: '30',
    income_restricted_resid_units: '29'
  }
];

const enrichment = (name: string): string =>
  fileURLToPath(new URL(`./enrichment/${name}`, import.meta.url));
const json = (name: string): unknown => JSON.parse(readFileSync(enrichment(name), 'utf8'));

/** The mini AffordableRaw: the pipeline page's rows, the portfolio page and the mini enrichment. */
export function miniAffordableRaw(projects: InFlightProject[]): AffordableRaw {
  return {
    cityPipeline: [...MOHCD_RAW, ...AFFORDABLE_ROWS],
    cityPortfolio: PORTFOLIO_RAW,
    stateWorkbook: readFileSync(enrichment('ctcac-sf-awards.csv'), 'utf8'),
    mohcdReports: json('mohcd-reports.json'),
    staffReports: json('staff-reports.json'),
    links: json('affordable-links.json'),
    stateRounds: json('rounds.json'),
    projects
  };
}
