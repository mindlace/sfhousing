/** Hand-made raw inputs for buildAffordableRecords (tests only). */
import { MOHCD_PROGRAM } from '../../lib/fzp-cal/funding';
import type { AffordableRaw } from '../../lib/affordable-records/types';
import type { RawRow } from '../../project-records/types';

export const WORKBOOK_HEADER =
  'application,year,credit,construction,stage,project,totalUnits,lowIncomeUnits,stateAward,' +
  'placedInService,parcel,address';

/** Empty transcriptions, a workbook with no rows, no City rows and no projects. */
export function rawWith(patch: Partial<AffordableRaw>): AffordableRaw {
  return {
    cityPipeline: [],
    cityPortfolio: [],
    stateWorkbook: `${WORKBOOK_HEADER}\n`,
    mohcdReports: { schema: 1, reports: [], entries: [], notFound: [] },
    staffReports: { schema: 1, entries: [], notFound: [] },
    links: { schema: 1, links: [] },
    projects: [],
    ...patch
  };
}

/** A pre-construction 100% new development row of the City's pipeline list. */
export function cityRow(p: Partial<Record<string, string>>): RawRow {
  return {
    project_id: 'P1',
    project_name: 'One',
    project_status: 'Pre-Construction',
    general_housing_program: MOHCD_PROGRAM,
    project_type: 'New Construction',
    total_project_units: '40',
    block: '3580',
    lot: '18',
    plannning_approval_address: '1 Main St',
    multiphase_or_multisite_project_name: '',
    project_lead_sponsor: 'Sponsor A',
    ...p
  };
}
