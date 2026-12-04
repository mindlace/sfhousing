import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WorkbookApplication } from '../../lib/affordable-records/applications';
import {
  heldStaffReports,
  staffReportsMissing
} from '../../lib/affordable-records/staff-report-census';

const app = (o: Partial<WorkbookApplication>): WorkbookApplication => ({
  application: 'CA-19-000',
  year: 2019,
  credit: '4%',
  construction: 'New Construction',
  stage: 'Placed in Service',
  project: 'A project',
  totalUnits: 100,
  lowIncomeUnits: 99,
  rows: 1,
  ...o
});

describe('staffReportsMissing', () => {
  it('lists the award with neither a held report nor a notFound entry', () => {
    const apps = [
      app({ application: 'CA-19-509' }),
      app({ application: 'CA-19-545' }),
      app({ application: 'CA-19-555' })
    ];
    expect(staffReportsMissing(apps, new Set(['CA-19-509']), ['CA-19-545'])).toEqual(['CA-19-555']);
  });

  it('looks only at new construction of 2018 to 2025, either credit', () => {
    const apps = [
      app({ application: 'CA-17-100', year: 2017 }),
      app({ application: 'CA-26-100', year: 2026 }),
      app({ application: 'CA-20-100', construction: 'Acquisition/Rehabilitation' }),
      app({ application: 'CA-22-100', construction: 'Rehabilitation' }),
      app({ application: 'CA-18-100', year: 2018, credit: '9%' }),
      app({ application: 'CA-25-100', year: 2025 })
    ];
    expect(staffReportsMissing(apps, new Set(), [])).toEqual(['CA-18-100', 'CA-25-100']);
  });
});

describe('heldStaffReports', () => {
  it('is the applications of the staff-<application> folders that hold a PDF', () => {
    const dir = mkdtempSync(join(tmpdir(), 'census-'));
    mkdirSync(join(dir, 'staff-CA-18-602'));
    writeFileSync(join(dir, 'staff-CA-18-602', 'CA-18-602.pdf'), '');
    mkdirSync(join(dir, 'staff-CA-19-509'));
    mkdirSync(join(dir, 'b-binders-2024'));
    writeFileSync(join(dir, 'b-binders-2024', 'binder1.pdf'), '');
    expect([...heldStaffReports(dir)]).toEqual(['CA-18-602']);
  });
});
