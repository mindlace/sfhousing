import { describe, expect, it } from 'vitest';
import { DESIGN_COUNTS, affordableRecordsReport } from '../../lib/affordable-records/report';
import type { AffordableRecordsReport } from '../../lib/affordable-records/types';

const live = { asOf: 20742, listDay: 20594, fixture: false };
const fixture = { asOf: 20742, listDay: 20594, fixture: true };

const designReport = (): AffordableRecordsReport => ({
  cityList: {
    rows: 190,
    projects: 57,
    homes: 7079,
    withLot: 46,
    multiPhaseRows: 40,
    multiPhaseSites: 14
  },
  byOrigin: { call: 30, site: 12, own: 2, notStated: 13 },
  byProcurement: { '2018 RFQ': 5, 'Development Agreement': 12 },
  noCityCapital: { records: 8, homes: 1263, own: 2 },
  loansKept: 3,
  noLot: { records: 11, homes: 1460 },
  notFound: { mohcdReports: [], staffReports: [] },
  lostBeforeAward: [20, 4, 1],
  phaseRecords: 6,
  workbookBefore2018: 41,
  workbookNoConstruction: ['CA-2019-901', 'CA-2020-077'],
  mohcdLeftOut: {
    rehabilitation: { entries: 62, projects: ['Knox SRO', 'The Dudley Apartments'] },
    infrastructure: { entries: 2, projects: ['Sunnydale Phase 3 Infrastructure'] },
    neitherList: { entries: 3, projects: ['725 Harrison'] }
  },
  joinedByName: [
    {
      id: 'AFF:2016-034',
      name: 'Transbay Block 4W (Family)',
      reportHomes: [183, 184],
      listHomes: 184
    },
    {
      id: 'AFF:2019-011',
      name: 'Mission Bay South Block 4 East (Phase I)',
      reportHomes: [],
      listHomes: null
    }
  ],
  staffReportsLeftOut: [{ application: 'CA-22-570', project: '98 Franklin' }],
  listDay: 20594,
  afterListDay: 1234,
  noStartDay: { records: 3, homes: 1250 },
  plannedApplications: [
    {
      record: 'AFF:2019-002',
      report: 'mohcd-109-3-cy2022-q4',
      page: 3,
      printed: 'MHP (2022 SuperNOFA)'
    }
  ],
  joinedHomes: [
    { record: 'AFF:2019-002', homes: 74, project: 'PRJ:2019-000123PRJ', projectHomes: 26 }
  ],
  roundRowsUnjoined: [
    {
      application: 'CA-21-515',
      name: '180 Jones Street',
      round: 'federal-tax-credits-2021-r1',
      outcome: 'notAwarded'
    }
  ],
  rowsSetAside: {
    rows: [{ record: 'AFF:2025-001', standing: 'AFF:2016-133', homes: 314 }],
    buildings: 56,
    homes: 6765
  }
});

describe('affordableRecordsReport', () => {
  it('holds the design counts', () => {
    expect(DESIGN_COUNTS).toEqual({
      rows: 190,
      projects: 57,
      homes: 7079,
      withLot: 46,
      multiPhaseRows: 40,
      multiPhaseSites: 14,
      noCityCapital: 8,
      noCityCapitalHomes: 1263,
      buildings: 56,
      buildingHomes: 6765
    });
  });

  it('prints each design count beside the build count on a live build', () => {
    const lines = affordableRecordsReport(designReport(), live);
    expect(lines).toContain('City list rows: 190 (design 190)');
    expect(lines).toContain('New 100% affordable projects: 57 (design 57)');
    expect(lines).toContain('Their homes: 7,079 (design 7,079)');
    expect(lines).toContain('With a block and lot: 46 (design 46)');
    expect(lines).toContain('Multi-phase rows: 40 (design 40)');
    expect(lines).toContain('Multi-phase sites: 14 (design 14)');
    expect(lines).toContain(
      'Records with no City capital: 8 (design 8), 1,263 homes (design 1,263)'
    );
  });

  it('marks a count that differs from the design', () => {
    const r = designReport();
    r.cityList.rows = 191;
    const lines = affordableRecordsReport(r, live);
    expect(lines).toContain(
      'City list rows: 191 (design 190; differs, a question for the operator)'
    );
    expect(lines).toContain('New 100% affordable projects: 57 (design 57)');
  });

  it('prints no design column on the fixture', () => {
    const lines = affordableRecordsReport(designReport(), fixture);
    expect(lines).toContain('City list rows: 190');
    expect(lines).toContain('Their homes: 7,079');
    expect(lines.some((l) => l.includes('design'))).toBe(false);
  });

  it('prints origins, procurement, loans kept, no lot and rounds lost', () => {
    const lines = affordableRecordsReport(designReport(), fixture);
    expect(lines).toContain('Records by origin: call 30, site 12, own 2, not stated 13');
    expect(lines).toContain("By procurement: '2018 RFQ' 5, 'Development Agreement' 12");
    expect(lines).toContain('Loans kept from an earlier report: 3');
    expect(lines).toContain('Records with no lot: 11, 1,460 homes');
    expect(lines).toContain(
      'Records by bond rounds lost before an award: 0 lost 20, 1 lost 4, 2 lost 1'
    );
  });

  it('lists the reports and staff reports not found, by name, or none', () => {
    const r = designReport();
    expect(affordableRecordsReport(r, fixture)).toEqual(
      expect.arrayContaining(['MOHCD reports not found: none', 'Staff reports not found: none'])
    );
    r.notFound = { mohcdReports: ['Q2 2019', 'Q3 2019'], staffReports: ['CA-20-555'] };
    expect(affordableRecordsReport(r, fixture)).toEqual(
      expect.arrayContaining([
        'MOHCD reports not found: Q2 2019; Q3 2019',
        'Staff reports not found: CA-20-555'
      ])
    );
  });

  it('prints the records with no City capital, and of those the own ones', () => {
    const lines = affordableRecordsReport(designReport(), fixture);
    expect(lines).toContain('Records with no City capital: 8, 1,263 homes');
    expect(lines).toContain('Of those, origin own: 2');
  });

  it('prints the phase records, the workbook applications before 2018 and those with no construction kind', () => {
    const lines = affordableRecordsReport(designReport(), fixture);
    expect(lines).toContain("Records on a master's phase: 6");
    expect(lines).toContain('Workbook applications before 2018 left out: 41');
    expect(lines).toContain(
      'Workbook applications with no construction kind: CA-2019-901, CA-2020-077'
    );
    const r = designReport();
    r.workbookNoConstruction = [];
    expect(affordableRecordsReport(r, fixture)).toContain(
      'Workbook applications with no construction kind: none'
    );
  });

  it("prints the City lists' date, the days left out after it and the starts not on record", () => {
    const lines = affordableRecordsReport(designReport(), live);
    expect(lines).toContain("City lists' date: 2026-05-21");
    expect(lines).toContain(
      "City list days after the lists' date, on or before the dataset date, left out: 1,234"
    );
    expect(lines).toContain(
      'Records in construction with no construction start on record: 3, 1,250 homes'
    );
  });

  it('prints the report entries left out by kind, the joins by name and the staff reports left out', () => {
    const lines = affordableRecordsReport(designReport(), fixture);
    expect(lines).toContain(
      'MOHCD entries left out, rehabilitation or preservation: 62 (Knox SRO; The Dudley Apartments)'
    );
    expect(lines).toContain(
      "MOHCD entries left out, a site's infrastructure: 2 (Sunnydale Phase 3 Infrastructure)"
    );
    expect(lines).toContain('MOHCD entries left out, on neither City list: 3 (725 Harrison)');
    expect(lines).toContain(
      'Joined by name: AFF:2016-034 Transbay Block 4W (Family), reports 183 and 184 homes, City list 184; ' +
        'AFF:2019-011 Mission Bay South Block 4 East (Phase I), reports none, City list none'
    );
    expect(lines).toContain('Staff reports left out, joining no record: CA-22-570 (98 Franklin)');
    const r = designReport();
    r.mohcdLeftOut.neitherList = { entries: 0, projects: [] };
    r.joinedByName = [];
    r.staffReportsLeftOut = [];
    expect(affordableRecordsReport(r, fixture)).toEqual(
      expect.arrayContaining([
        'MOHCD entries left out, on neither City list: 0',
        'Joined by name: none',
        'Staff reports left out, joining no record: none'
      ])
    );
  });

  it('names the planned applications no list bears out, or none', () => {
    expect(affordableRecordsReport(designReport(), fixture)).toContain(
      'Planned applications, no list bears out: AFF:2019-002 (report mohcd-109-3-cy2022-q4, page 3): MHP (2022 SuperNOFA)'
    );
    const r = designReport();
    r.plannedApplications = [];
    expect(affordableRecordsReport(r, fixture)).toContain(
      'Planned applications, no list bears out: none'
    );
  });

  it("prints each joined record's homes beside its project's, or none", () => {
    expect(affordableRecordsReport(designReport(), fixture)).toContain(
      "Joined records' homes beside their projects': AFF:2019-002 74, PRJ:2019-000123PRJ 26"
    );
    const r = designReport();
    r.joinedHomes = [];
    expect(affordableRecordsReport(r, fixture)).toContain(
      "Joined records' homes beside their projects': none"
    );
  });

  it('prints the rows set aside as one building with another, and the buildings beside the design', () => {
    const lines = affordableRecordsReport(designReport(), live);
    expect(lines).toContain(
      'City list rows set aside as one building with another: AFF:2025-001 as AFF:2016-133 (314 homes)'
    );
    expect(lines).toContain('Buildings: 56 (design 56), 6,765 homes (design 6,765)');
    const r = designReport();
    r.rowsSetAside = { rows: [], buildings: 57, homes: 7079 };
    expect(affordableRecordsReport(r, live)).toEqual(
      expect.arrayContaining([
        'City list rows set aside as one building with another: none',
        'Buildings: 57 (design 56; differs, a question for the operator), 7,079 homes (design 6,765; differs, a question for the operator)'
      ])
    );
  });

  it('names each round row that joins no record, with its round and outcome, or none', () => {
    expect(affordableRecordsReport(designReport(), fixture)).toContain(
      "Bond rounds' San Francisco rows joining no record: 1 (CA-21-515 180 Jones Street, federal-tax-credits-2021-r1, notAwarded)"
    );
    const r = designReport();
    r.roundRowsUnjoined = [];
    expect(affordableRecordsReport(r, fixture)).toContain(
      "Bond rounds' San Francisco rows joining no record: 0"
    );
  });
});
