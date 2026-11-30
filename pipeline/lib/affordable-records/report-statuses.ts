/**
 * MOHCD's 109.3 reports' printed statuses, one line per value the transcription holds, matched
 * exactly: the stage each gives an entry, and whether it is a Rehabilitation or Preservation
 * heading. The reports from the last of 2023 to the last of 2024 print the headings; an entry under
 * one is left out (R1). A value not in the table fails the build.
 *
 * `stage` is null where the status column prints a group heading or nothing (VERTICAL NON-DA
 * PROJECTS, a blank): the stage is read from the row. An entry's transcribed stage may be read past
 * its status, as 490 S. Van Ness's in FY2018-19 Q2 is (its start, 8 October 2018).
 */
import type { MohcdReportEntry } from '../../enrichment/mohcd-reports-schema';
import { BuildError } from '../build-error';

export interface ReportStatus {
  stage: MohcdReportEntry['stage'] | null;
  heading: boolean;
}

export const REPORT_STATUSES: Readonly<Record<string, ReportStatus>> = {
  '': { stage: null, heading: false },
  '(1) Preliminary Phase': { stage: 'preConstruction', heading: false },
  '(2) Predevelopment Feasibility': { stage: 'preConstruction', heading: false },
  '(3) Design with Entitlements Approved': { stage: 'preConstruction', heading: false },
  '(4) Site Work Permit Issued': { stage: 'construction', heading: false },
  '(5) First Construction Document Issued': { stage: 'construction', heading: false },
  '(6) Complete': { stage: 'complete', heading: false },
  '(6) Completed in Q1/Q2 2026': { stage: 'complete', heading: false },
  Closing: { stage: 'preConstruction', heading: false },
  COMPLETE: { stage: 'complete', heading: false },
  Complete: { stage: 'complete', heading: false },
  'COMPLETE / FULLY LEASED': { stage: 'complete', heading: false },
  'COMPLETE / IN LEASE-UP': { stage: 'complete', heading: false },
  'COMPLETE / LEASED UP': { stage: 'complete', heading: false },
  CONSTRUCTION: { stage: 'construction', heading: false },
  Construction: { stage: 'construction', heading: false },
  'Construction complete': { stage: 'construction', heading: false },
  'CONSTRUCTION COMPLETING': { stage: 'construction', heading: false },
  'Construction of Infrastructure - Vertical Permitting': {
    stage: 'preConstruction',
    heading: false
  },
  'Construction Start 6/17/19': { stage: 'construction', heading: false },
  'Construction Started 6/17/19': { stage: 'construction', heading: false },
  Feasibility: { stage: 'preConstruction', heading: false },
  'Full TCO by 4/10/19': { stage: 'construction', heading: false },
  'HUNTERS VIEW HOPE SF - PHASE III': { stage: 'preConstruction', heading: false },
  'Land dedication pending': { stage: 'preConstruction', heading: false },
  OTHER: { stage: 'preConstruction', heading: false },
  Permiing: { stage: 'preConstruction', heading: false },
  PERMITTING: { stage: 'preConstruction', heading: false },
  Permitting: { stage: 'preConstruction', heading: false },
  'Post Entitlement (Pre-Construction)': { stage: 'preConstruction', heading: false },
  'Post Entitlement: Pre-construction': { stage: 'preConstruction', heading: false },
  'PRE-DEVELOPMENT / PLANNING': { stage: 'preConstruction', heading: false },
  'Pre-EnItlement': { stage: 'preConstruction', heading: false },
  'Pre-Entitlement': { stage: 'preConstruction', heading: false },
  'Pre-Entitlement:': { stage: 'preConstruction', heading: false },
  PREDEVELOPMENT: { stage: 'preConstruction', heading: false },
  Predevelopment: { stage: 'preConstruction', heading: false },
  'PRESERVATION / COMPLETE': { stage: 'complete', heading: true },
  'PRESERVATION / CONSTRUCTION': { stage: 'construction', heading: true },
  'PRESERVATION / PREDEVELOPMENT': { stage: 'preConstruction', heading: true },
  REHABILITATION: { stage: 'preConstruction', heading: true },
  'TCO by 04/15/2020': { stage: 'construction', heading: false },
  'TCO by 08/20/2020': { stage: 'construction', heading: false },
  'TCO by 10/27/20': { stage: 'construction', heading: false },
  'TCO by 10/4/19': { stage: 'construction', heading: false },
  'TCO by 11/13/19': { stage: 'construction', heading: false },
  'TCO by 12/11/20': { stage: 'construction', heading: false },
  'TCO by 3/31/2019': { stage: 'construction', heading: false },
  'TCO by 4/23/19': { stage: 'construction', heading: false },
  'TCO by 7/22/19': { stage: 'construction', heading: false },
  'TCO by 7/30/19': { stage: 'construction', heading: false },
  'TCO issued 4/30/19': { stage: 'construction', heading: false },
  'TCO received 4/25/19': { stage: 'construction', heading: false },
  'TREASURE ISLAND': { stage: 'preConstruction', heading: false },
  'VERTICAL NON-DA PROJECTS': { stage: null, heading: false }
};

/** The table's line for a printed status; a status it lacks fails, naming it and `where`. */
export function reportStatus(status: string, where: string): ReportStatus {
  if (!Object.hasOwn(REPORT_STATUSES, status)) {
    throw new BuildError(`MOHCD report status '${status}' (${where}) is not in REPORT_STATUSES`);
  }
  return REPORT_STATUSES[status];
}
