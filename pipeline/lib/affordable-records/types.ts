import type { ParcelId } from '../../../src/lib/data/parcel';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type { Day } from '../../../src/lib/timelapse/types';
import type { RawRow } from '../../project-records/types';

export type LoanKind =
  'acquisition' | 'predevelopment' | 'preliminaryGap' | 'finalGap' | 'additionalGap';

export interface RecordedApplication {
  /** A programme id of R2. */
  programme: string;
  /** A round id in R2's form, '<programme>-<year>-r<n>', whether or not the rounds file holds that round. */
  round: string;
  outcome: 'awarded' | 'notAwarded' | 'unknown';
  dollars: number | null;
  /** The day of the award or the decision, as the source prints it. */
  day: Day | null;
}

export interface AffordableRecord {
  /** 'AFF:<the City's project id>', or 'AFF:<State application number>' when the City lists none. */
  id: string;
  name: string;
  lots: ParcelId[];
  homes: number;
  newConstruction: boolean;
  /** The multi-phase site's name as the City's list prints it. */
  site: string | null;
  /** How the site was secured, as MOHCD's report prints it. */
  procurement: string | null;
  origin: 'call' | 'site' | 'own' | null;
  /** Whether a State staff report's sources list City capital; null when none was read. */
  cityCapital: boolean | null;
  sponsor: string | null;
  status: 'preConstruction' | 'construction' | 'complete';
  days: {
    acquired: Day | null;
    entitled: Day | null;
    permitIssued: Day | null;
    constructionStart: Day | null;
    placedInService: Day | null;
  };
  loans: { kind: LoanKind; day: Day; dollars: number }[];
  applications: RecordedApplication[];
  /** The id of the same project in projects.json, when the records link them. */
  inFlightId: string | null;
  sources: { dataset: string; id: string }[];
  quality: string[];
}

export interface BuildCtx {
  /** The dataset date. */
  asOf: Day;
  /** The City's lists' date: the earlier of the two lists' `listDay`. */
  listDay: Day;
  /** True for the fixture's synthetic sources. */
  fixture: boolean;
}

export interface AffordableRaw {
  /** The City's pipeline list (aaxw-2cb8), its rows as fetched. */
  cityPipeline: RawRow[];
  /** The City's portfolio list (pyxv-n29e), its rows as fetched. */
  cityPortfolio: RawRow[];
  /** The State's workbook: the text of the locked extract ctcac-sf-awards.csv. */
  stateWorkbook: string;
  /** mohcd-reports.json as read; the build checks it with its schema file. */
  mohcdReports: unknown;
  /** staff-reports.json as read; the build checks it with its schema file. */
  staffReports: unknown;
  /** affordable-links.json as read; the build checks it with its schema file. */
  links: unknown;
  /** rounds.json as read, where given: the build reads the San Francisco rows of its bond and credit rounds and nothing else of it. */
  stateRounds?: unknown;
  /** The derived project records, for `inFlightId` and a construction start: never the `AFF:` projects made from these records. */
  projects: InFlightProject[];
}

export interface AffordableRecordsReport {
  /** The City's pipeline list: rows, new 100% affordable projects, their homes, those with a block and lot, multi-phase rows and sites. */
  cityList: {
    rows: number;
    projects: number;
    homes: number;
    withLot: number;
    multiPhaseRows: number;
    multiPhaseSites: number;
  };
  /** Records by origin; `notStated` for a null origin. */
  byOrigin: { call: number; site: number; own: number; notStated: number };
  /** Records by printed procurement source. */
  byProcurement: Record<string, number>;
  /** Records whose staff reports list no City capital; `own` those of them whose origin is own. */
  noCityCapital: { records: number; homes: number; own: number };
  /** Loans kept from an earlier report. */
  loansKept: number;
  noLot: { records: number; homes: number };
  /** Reports and staff reports looked for and not found, each by name. */
  notFound: { mohcdReports: string[]; staffReports: string[] };
  /** Records by bond and credit applications lost before an award: entry n counts those with n. */
  lostBeforeAward: number[];
  /** Records on a master's phase: inFlightId never names a master. */
  phaseRecords: number;
  /** New construction workbook applications joining no City project, awarded before 2018: left out. */
  workbookBefore2018: number;
  /** Workbook applications joining no City project with a blank construction column, by number. */
  workbookNoConstruction: string[];
  /**
   * MOHCD report entries that are no new affordable project, left out by kind: a rehabilitation or
   * preservation, a site's infrastructure, a project on neither City list. Each kind's entries and
   * the names of their projects.
   */
  mohcdLeftOut: {
    rehabilitation: { entries: number; projects: string[] };
    infrastructure: { entries: number; projects: string[] };
    neitherList: { entries: number; projects: string[] };
  };
  /** Projects a MOHCD entry joined by name: the homes its reports print beside the City list's. */
  joinedByName: { id: string; name: string; reportHomes: number[]; listHomes: number | null }[];
  /** Staff reports joining no record whose application the workbook does not hold: left out. */
  staffReportsLeftOut: { application: string; project: string }[];
  /** The City's lists' date, as the build was given it. */
  listDay: Day;
  /** Days of the City's lists left out as after that date, though on or before the dataset date. */
  afterListDay: number;
  /** Records in construction with no construction start on record. */
  noStartDay: { records: number; homes: number };
  /** Applications MOHCD's reports print that no round's list bears out: planned, no application. */
  plannedApplications: { record: string; report: string; page: number; printed: string }[];
  /** Each record with an inFlightId: its homes beside its project's, so that a wrong join shows. */
  joinedHomes: { record: string; homes: number; project: string; projectHomes: number }[];
  /**
   * City list rows a link makes one building with another (ruling project-records-20): each row
   * set aside and the row that stands, and the buildings and their homes, the list's new 100%
   * affordable projects less those rows. The list's own counts (`cityList`) stay as printed.
   */
  rowsSetAside: {
    rows: { record: string; standing: string; homes: number }[];
    buildings: number;
    homes: number;
  };
  /**
   * San Francisco rows of the bond and credit rounds that join no record (ruling closing-13): a
   * rehabilitation's, or a project's with no record, each with its round and outcome.
   */
  roundRowsUnjoined: {
    application: string;
    name: string;
    round: string;
    outcome: 'awarded' | 'notAwarded' | 'unknown';
  }[];
}
