import { describe, expect, it } from 'vitest';
import {
  applicationKey,
  mergeRecordApplications,
  recordedApplication,
  roundIdOf,
  staffApplication,
  workbookApplications
} from '../../lib/affordable-records/applications';
import type { TranscribedApplication } from '../../enrichment/mohcd-reports-schema';
import type { StaffReportEntry } from '../../enrichment/staff-reports-schema';

const app = (o: Partial<TranscribedApplication> = {}): TranscribedApplication => ({
  programme: 'federal-tax-credits',
  year: 2019,
  stateRound: null,
  roundPrinted: '2019',
  outcome: 'awarded',
  dollars: null,
  day: '2019-06-12',
  printed: 'CDLAC',
  ...o
});
const staff = (o: Partial<StaffReportEntry> = {}): StaffReportEntry => ({
  application: 'CA-21-760',
  meeting: '2023-06-12',
  project: 'X',
  address: null,
  homes: 50,
  credit: '4%',
  round: 2,
  roundPrinted: 'Round 2',
  file: 'f.pdf',
  url: 'https://example.org/f.pdf',
  retrieved: '2026-11-01',
  page: 3,
  construction: [],
  permanent: [],
  roundSource: { file: 'list.pdf', page: 1, day: '2023-06-12' },
  cityLease: null,
  ...o
});
const HEAD =
  'application,year,credit,construction,stage,project,totalUnits,lowIncomeUnits,stateAward';

describe('applications', () => {
  it('writes a bond award of 2019 as federal-tax-credits, round federal-tax-credits-2019-r0', () => {
    const a = recordedApplication(app());
    expect(a).toMatchObject({
      programme: 'federal-tax-credits',
      round: 'federal-tax-credits-2019-r0'
    });
    expect(a.day).toBeGreaterThan(0);
  });
  it('gives a State credit application its bond round id', () => {
    const a = recordedApplication(
      app({ programme: 'state-tax-credits', year: 2022, stateRound: 2 })
    );
    expect(a.round).toBe('federal-tax-credits-2022-r2');
    expect(a.programme).toBe('state-tax-credits');
    expect(roundIdOf('state-mhp-general-fund-2026', 2026, null)).toBe('state-prop-1-2026-2026-r0');
  });
  it('keeps an unlisted programme as other: with its printed round', () => {
    const a = recordedApplication(app({ programme: 'other:IIG', roundPrinted: 'IIG Round 12' }));
    expect(a).toMatchObject({ programme: 'other:IIG', round: 'IIG Round 12' });
  });
  it('refuses a programme that is no id', () => {
    expect(() => recordedApplication(app({ programme: 'IIG' }))).toThrow(/not a programme id/);
  });
  it('reads one application from several workbook rows', () => {
    const csv = [
      HEAD,
      ...[1, 2, 3, 4, 5].map((i) => `CA-2021-588,2021,4%,New Construction,Allocated,P ${i},10,9,0`),
      'CA-2021-760,2021,4%,New Construction,Allocated,Q,20,19,0'
    ].join('\n');
    const apps = workbookApplications(csv);
    expect(apps).toHaveLength(2);
    expect(apps[0]).toMatchObject({ application: 'CA-21-588', rows: 5 });
    expect(apps[1]).toMatchObject({ application: 'CA-21-760', rows: 1 });
  });
  it('matches the workbook spelling to the staff report spelling', () => {
    const [w] = workbookApplications(`${HEAD}\nCA-2021-760,2021,4%,New Construction,x,Q,20,19,0`);
    expect(w.application).toBe(staff().application);
  });
  it('writes a 9% staff report as other:9% tax credits with its printed round', () => {
    expect(
      staffApplication(staff({ credit: '9%', round: null, roundPrinted: 'Round 1' }))
    ).toMatchObject({
      programme: 'other:9% tax credits',
      round: 'Round 1',
      outcome: 'awarded'
    });
  });
  it('gives a 4% staff report the round it prints', () => {
    expect(staffApplication(staff())).toMatchObject({
      programme: 'federal-tax-credits',
      round: 'federal-tax-credits-2023-r2'
    });
  });
  it('forms a 4% round id from the year of its round source and keeps the meeting as its day', () => {
    const a = staffApplication(
      staff({
        meeting: '2022-01-19',
        round: 3,
        roundSource: { file: 'list.pdf', page: 4, day: '2021-12-08' }
      })
    );
    expect(a.round).toBe('federal-tax-credits-2021-r3');
    expect(a.day).toBe(Date.UTC(2022, 0, 19) / 86_400_000);
  });
  it('forms a 4% round id from the meeting when there is no round source', () => {
    const a = staffApplication(staff({ meeting: '2019-10-16', round: null, roundSource: null }));
    expect(a.round).toBe('federal-tax-credits-2019-r0');
  });
  it('keys one application once though the MOHCD entry and the staff report both hold it', () => {
    const fromStaff = {
      application: 'CA-21-760',
      source: 'staff report CA-21-760',
      ...staffApplication(staff({ meeting: '2019-06-12', round: null, roundSource: null }))
    };
    const fromMohcd = {
      source: 'MOHCD report',
      ...recordedApplication(app({ outcome: 'unknown', dollars: 5 }))
    };
    const { applications, notes } = mergeRecordApplications([fromMohcd, fromStaff]);
    expect(applications).toHaveLength(1);
    expect(applications[0]).toMatchObject({ outcome: 'awarded', dollars: 5 });
    expect(notes).toEqual([]);
    expect(applicationKey({ programme: 'p', round: 'r' })).toBe('p|r');
  });
  it('keeps the numbered source and notes a disagreement', () => {
    const fromStaff = {
      application: 'CA-21-760',
      source: 'staff report',
      ...staffApplication(staff({ meeting: '2019-06-12', round: null, roundSource: null }))
    };
    const fromMohcd = {
      source: 'MOHCD report',
      ...recordedApplication(app({ day: '2019-07-01' }))
    };
    const { applications, notes } = mergeRecordApplications([fromMohcd, fromStaff]);
    expect(applications).toHaveLength(1);
    expect(applications[0].day).toBe(fromStaff.day);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/staff report.*MOHCD report/);
  });
  it('keeps two State numbers in one round as two applications', () => {
    const mk = (n: string) => ({
      application: n,
      source: n,
      ...staffApplication(staff({ application: n, meeting: '2019-06-12', round: null }))
    });
    const { applications } = mergeRecordApplications([mk('CA-19-001'), mk('CA-19-002')]);
    expect(applications).toHaveLength(2);
  });
  it('fails a workbook application whose rows differ', () => {
    const csv = [
      HEAD,
      'CA-2021-588,2021,4%,New Construction,Allocated,A,10,9,0',
      'CA-2021-588,2021,4%,Rehabilitation,Allocated,B,10,9,0'
    ].join('\n');
    expect(() => workbookApplications(csv)).toThrow(/CA-21-588.*construction/);
  });
  it('reads a blank construction on some rows as the first non-blank value', () => {
    const later = [
      HEAD,
      'CA-2009-503,2009,9%,Rehabilitation,Extended,A,82,80,0',
      'CA-2009-503,2009,9%,,Extended,B,0,0,0'
    ].join('\n');
    expect(workbookApplications(later)[0]).toMatchObject({
      construction: 'Rehabilitation',
      rows: 2
    });
    const first = [
      HEAD,
      'CA-2009-503,2009,9%,,Extended,A,82,80,0',
      'CA-2009-503,2009,9%,Rehabilitation,Extended,B,0,0,0'
    ].join('\n');
    expect(workbookApplications(first)[0].construction).toBe('Rehabilitation');
  });
});
