/** The affordable records' section of the calibration report; affordable-fit adds it. */
import type { Day } from '../../../src/lib/timelapse/types';
import type { AffordableRecordsReport, BuildCtx } from './types';

/** The counts the design quotes from the City's list and the staff reports. */
export const DESIGN_COUNTS = {
  rows: 190,
  projects: 57,
  homes: 7079,
  withLot: 46,
  multiPhaseRows: 40,
  multiPhaseSites: 14,
  noCityCapital: 4
} as const;

const fmt = (n: number): string => n.toLocaleString('en-US');
const isoOf = (d: Day): string => new Date(d * 86_400_000).toISOString().slice(0, 10);
const listOr = (xs: readonly string[], sep: string): string => (xs.length ? xs.join(sep) : 'none');

/** The calibration report's section; affordable-fit adds it. The design column only when live. */
export function affordableRecordsReport(report: AffordableRecordsReport, ctx: BuildCtx): string[] {
  const count = (n: number, design: number): string => {
    if (ctx.fixture) return fmt(n);
    return n === design
      ? `${fmt(n)} (design ${fmt(design)})`
      : `${fmt(n)} (design ${fmt(design)}; differs, a question for the operator)`;
  };
  const c = report.cityList;
  const o = report.byOrigin;
  const procurement = Object.entries(report.byProcurement)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `'${k}' ${fmt(n)}`);
  const lost = report.lostBeforeAward.map((n, i) => `${i} lost ${fmt(n)}`);
  return [
    'Affordable project records',
    `City list rows: ${count(c.rows, DESIGN_COUNTS.rows)}`,
    `New 100% affordable projects: ${count(c.projects, DESIGN_COUNTS.projects)}`,
    `Their homes: ${count(c.homes, DESIGN_COUNTS.homes)}`,
    `With a block and lot: ${count(c.withLot, DESIGN_COUNTS.withLot)}`,
    `Multi-phase rows: ${count(c.multiPhaseRows, DESIGN_COUNTS.multiPhaseRows)}`,
    `Multi-phase sites: ${count(c.multiPhaseSites, DESIGN_COUNTS.multiPhaseSites)}`,
    `Records by origin: call ${fmt(o.call)}, site ${fmt(o.site)}, own ${fmt(o.own)}, not stated ${fmt(o.notStated)}`,
    `By procurement: ${listOr(procurement, ', ')}`,
    `Records with no City capital: ${count(report.noCityCapital.records, DESIGN_COUNTS.noCityCapital)}, ${fmt(report.noCityCapital.homes)} homes`,
    `Of those, origin own: ${fmt(report.noCityCapital.own)}`,
    `Loans kept from an earlier report: ${fmt(report.loansKept)}`,
    `Records with no lot: ${fmt(report.noLot.records)}, ${fmt(report.noLot.homes)} homes`,
    `MOHCD reports not found: ${listOr(report.notFound.mohcdReports, '; ')}`,
    `Staff reports not found: ${listOr(report.notFound.staffReports, '; ')}`,
    `Records by bond rounds lost before an award: ${listOr(lost, ', ')}`,
    `Records on a master's phase: ${fmt(report.phaseRecords)}`,
    `Workbook applications before 2018 left out: ${fmt(report.workbookBefore2018)}`,
    `Workbook applications with no construction kind: ${listOr(report.workbookNoConstruction, ', ')}`,
    `City lists' date: ${isoOf(report.listDay)}`,
    `City list days after the lists' date, on or before the dataset date, left out: ${fmt(report.afterListDay)}`,
    `Records in construction with no construction start on record: ${fmt(report.noStartDay.records)}, ${fmt(report.noStartDay.homes)} homes`
  ];
}
