// Task SP: a record's spent comes only from its own MOHCD entries, never another project's on its page.
import { describe, expect, it } from 'vitest';
import type { MohcdReportEntry } from '../../enrichment/mohcd-reports-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { linkedToNoneOf, spentByRecord } from '../../lib/affordable-records/read';
import { cityRow, rawWith } from './raw-helper';

const entry = (o: Partial<MohcdReportEntry>): MohcdReportEntry => ({
  report: 'A',
  page: 3,
  project: 'One',
  address: '1 Main St',
  homes: 40,
  status: 'Construction',
  stage: 'construction',
  procurement: null,
  loans: [],
  spent: null,
  applications: [],
  bondStatus: null,
  constructionStart: null,
  ...o
});

describe('spentByRecord', () => {
  it('gives two projects printed on one page each its own spent figure', () => {
    const mohcdReports = {
      schema: 1,
      reports: [
        {
          id: 'A',
          title: 'Report A',
          period: { from: '2024-01-01', to: '2024-03-31' },
          file: 'city/A.pdf',
          url: 'https://example.invalid/A.pdf',
          retrieved: '2026-11-01'
        }
      ],
      entries: [
        entry({ project: 'One', address: '1 Main St', spent: 100 }),
        entry({ project: 'Two', address: '2 Main St', spent: 200 })
      ],
      notFound: []
    };
    const raw = rawWith({
      cityPipeline: [
        cityRow({ project_status: 'Construction' }),
        cityRow({
          project_id: 'P2',
          project_name: 'Two',
          project_status: 'Construction',
          lot: '19',
          plannning_approval_address: '2 Main St'
        })
      ],
      mohcdReports
    });
    const { records } = buildAffordableRecords(raw, { asOf: 20742, listDay: 20742, fixture: true });
    const spent = spentByRecord(records, mohcdReports);
    expect(spent.get('AFF:P1')).toBe(100);
    expect(spent.get('AFF:P2')).toBe(200);
  });
});

describe('linkedToNoneOf', () => {
  it('lists the records a project:none link sets apart, and no other', () => {
    const links = {
      schema: 1,
      links: [
        { a: 'AFF:2008-001', b: 'project:none', reason: 'neither permit' },
        { a: 'AFF:2019-002', b: 'project:PRJ:1', reason: 'same building' }
      ]
    };
    expect([...linkedToNoneOf(links)]).toEqual(['AFF:2008-001']);
  });
});
