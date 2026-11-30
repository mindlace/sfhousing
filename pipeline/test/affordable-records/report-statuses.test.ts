import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MohcdReportsFile } from '../../enrichment/mohcd-reports-schema';
import { BuildError } from '../../lib/build-error';
import { REPORT_STATUSES, reportStatus } from '../../lib/affordable-records/report-statuses';

const where = 'report R, page 2';

describe('reportStatus', () => {
  it('marks each Rehabilitation or Preservation heading, with its stage', () => {
    expect(reportStatus('REHABILITATION', where)).toEqual({
      stage: 'preConstruction',
      heading: true
    });
    expect(reportStatus('PRESERVATION / PREDEVELOPMENT', where)).toEqual({
      stage: 'preConstruction',
      heading: true
    });
    expect(reportStatus('PRESERVATION / CONSTRUCTION', where)).toEqual({
      stage: 'construction',
      heading: true
    });
    expect(reportStatus('PRESERVATION / COMPLETE', where)).toEqual({
      stage: 'complete',
      heading: true
    });
    const headings = Object.entries(REPORT_STATUSES)
      .filter(([, s]) => s.heading)
      .map(([k]) => k)
      .sort();
    expect(headings).toEqual([
      'PRESERVATION / COMPLETE',
      'PRESERVATION / CONSTRUCTION',
      'PRESERVATION / PREDEVELOPMENT',
      'REHABILITATION'
    ]);
  });

  it('maps an ordinary status to its stage, no heading', () => {
    expect(reportStatus('PREDEVELOPMENT', where)).toEqual({
      stage: 'preConstruction',
      heading: false
    });
    expect(reportStatus('CONSTRUCTION', where)).toEqual({ stage: 'construction', heading: false });
    expect(reportStatus('COMPLETE / LEASED UP', where)).toEqual({
      stage: 'complete',
      heading: false
    });
    expect(reportStatus('Construction of Infrastructure - Vertical Permitting', where)).toEqual({
      stage: 'preConstruction',
      heading: false
    });
    // A finished building's milestone (1101 Connecticut, FY2018-19 Q4: "Construction complete.
    // Grand Opening celebrated 5/9/19") is complete.
    expect(reportStatus('Construction complete', where)).toEqual({
      stage: 'complete',
      heading: false
    });
    // A group heading printed in the status column names no stage.
    expect(reportStatus('VERTICAL NON-DA PROJECTS', where)).toEqual({
      stage: null,
      heading: false
    });
  });

  it('fails on a status the table lacks, naming it and where, matching exactly', () => {
    for (const s of [
      'Rehabilitation',
      'REHABILITATION ',
      'Preservation / Construction',
      'BRIDGE'
    ]) {
      expect(() => reportStatus(s, where)).toThrow(BuildError);
      expect(() => reportStatus(s, where)).toThrow(`'${s}' (report R, page 2)`);
    }
  });

  it('holds every status the transcription prints, each with the stage its entries take', () => {
    const file = JSON.parse(
      readFileSync('pipeline/enrichment/mohcd-reports.json', 'utf8')
    ) as MohcdReportsFile;
    const printed = new Set(file.entries.map((e) => e.status));
    expect([...printed].filter((s) => !(s in REPORT_STATUSES))).toEqual([]);
    // One entry's stage is read past its status: 490 S. Van Ness, started 2018-10-08.
    const differ = file.entries
      .filter((e) => {
        const stage = REPORT_STATUSES[e.status]?.stage;
        return stage != null && stage !== e.stage;
      })
      .map((e) => `${e.report} p. ${e.page} ${e.project}`);
    expect(differ).toEqual(['mohcd-109-3-fy2018-19-q2 p. 2 490 S. Van Ness']);
  });
});
