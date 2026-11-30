/**
 * R1: one joined record per affordable project, from the City's two lists, the State's workbook
 * and the three transcriptions (MOHCD's reports, the State's staff reports, the links file).
 */
import { z } from 'zod';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type { Day } from '../../../src/lib/timelapse/types';
import {
  PART_PREFIX,
  PROJECT_NONE,
  parseAffordableLinks,
  type AffordableLink
} from '../../enrichment/affordable-links-schema';
import {
  parseMohcdReports,
  type IncludedLoan,
  type LeftOutKind,
  type MohcdReport,
  type MohcdReportEntry,
  type TranscribedLoan
} from '../../enrichment/mohcd-reports-schema';
import {
  isCityCapital,
  parseStaffReports,
  type StaffReportEntry
} from '../../enrichment/staff-reports-schema';
import { CTCAC_PROJECTS_ID, parseCtcacSites } from '../../sources/ctcac';
import { BuildError } from '../build-error';
import { MOHCD_PROGRAM } from '../fzp-cal/funding';
import { stateApplicationOf } from '../fzp-cal/rounds';
import {
  mergeRecordApplications,
  recordedApplication,
  roundIdOf,
  staffApplication,
  workbookApplications,
  type SourcedApplication
} from './applications';
import {
  PIPELINE_SOURCE,
  PORTFOLIO_SOURCE,
  PRESERVATION,
  cityListCounts,
  dayOf,
  readCityPipeline,
  readCityPortfolio,
  type CityPipelineRow,
  type CityPortfolioRow
} from './city-lists';
import { addressKey } from './address';
import {
  cityNames,
  joinByKey,
  joinByLink,
  joinByName,
  joinTo,
  linkedTo,
  type JoinBy,
  type Joinable
} from './join';
import { parcelLots } from './parcel-number';
import { PROCUREMENT } from './procurement';
import { reportStatus } from './report-statuses';
import { awardedBondWithoutDay } from './programmes';
import { WORKBOOK_STAGES } from './stages';
import type {
  AffordableRaw,
  AffordableRecord,
  AffordableRecordsReport,
  BuildCtx,
  LoanKind
} from './types';

const MOHCD_DATASET = 'mohcd-reports';

/**
 * A record's MOHCD source id: its own entry, '<report> p. <page>: <project as printed>'. A page
 * prints several projects, so the page alone would name another project's entry.
 */
export const mohcdSourceId = (e: { report: string; page: number; project: string }): string =>
  `${e.report} p. ${e.page}: ${e.project}`;
const STAFF_DATASET = 'staff-reports';
/** The years the staff reports are read for: a State-only record is awarded in one of them. */
const STATE_RECORDS_FROM = 2018;
const NEW_CONSTRUCTION = 'New Construction';

/** One application of the workbook over its rows, with the three site columns. */
interface WorkbookApp {
  /** As the workbook prints it, 'CA-2021-760'. */
  printed: string;
  /** The State's form, 'CA-21-760'. */
  number: string;
  year: number;
  credit: '4%' | '9%';
  construction: string;
  stage: string;
  project: string;
  totalUnits: number;
  lots: string[];
  address: string | null;
  /** Every placed-in-service date its rows print, estimates included. */
  placedInService: Day[];
  /** 'Total State Award' summed over its rows: the State credit award. */
  stateAward: number;
}

interface Draft {
  id: string;
  city: CityPipelineRow | null;
  portfolio: CityPortfolioRow | null;
  workbook: WorkbookApp[];
  mohcd: MohcdReportEntry[];
  staff: StaffReportEntry[];
  /** San Francisco rows of the bond and credit rounds that join it (ruling closing-13). */
  rounds: RoundRow[];
}

/** A San Francisco row of a bond and credit round: an application to that round. */
interface RoundRow {
  /** The State's form, 'CA-21-514'. */
  number: string;
  printed: string;
  name: string;
  round: string;
  /** The round's award day. */
  day: Day;
  outcome: 'awarded' | 'notAwarded' | 'unknown';
}

/** The federal credits' pool id: the one programme whose rounds' rows the build reads. */
const BOND_POOL = 'federal-tax-credits';

const roundsFileRows = z.looseObject({
  programmes: z.array(z.looseObject({ pool: z.string(), rounds: z.array(z.unknown()) }))
});
const bondRound = z.looseObject({
  id: z.string().min(1),
  awarded: z.number().int(),
  sanFrancisco: z.array(
    z.looseObject({
      application: z.string().min(1),
      name: z.string(),
      awarded: z.boolean().nullable()
    })
  )
});

/**
 * R1 (ruling closing-13): the San Francisco rows of the bond and credit rounds in rounds.json, the
 * rounds of the programme whose pool is the federal credits and of no other. Each is an
 * application to its round, dated the round's award day: awarded, not awarded, or of unknown
 * outcome where the round's list is not held. Nothing else of the file is read or checked.
 */
function stateRoundRows(json: unknown): RoundRow[] {
  const where = 'rounds.json';
  const file = roundsFileRows.safeParse(json);
  if (!file.success) throw new BuildError(`${where}: no programmes with their pools and rounds`);
  const out: RoundRow[] = [];
  for (const p of file.data.programmes.filter((x) => x.pool === BOND_POOL)) {
    for (const r of p.rounds) {
      const round = bondRound.safeParse(r);
      if (!round.success) {
        throw new BuildError(`${where}: a ${BOND_POOL} round lacks its id, award day or rows`);
      }
      for (const row of round.data.sanFrancisco) {
        out.push({
          number: stateApplicationOf(row.application),
          printed: row.application,
          name: row.name,
          round: round.data.id,
          day: round.data.awarded,
          outcome:
            row.awarded === true ? 'awarded' : row.awarded === false ? 'notAwarded' : 'unknown'
        });
      }
    }
  }
  return out;
}

type Sourced = SourcedApplication & {
  year: number;
  rank: number;
  claimed?: boolean;
  /** From a round's own list (ruling closing-13): its round yields to a staff report's. */
  fromList?: boolean;
};

const roundNumbered = (round: string): boolean => round !== '' && !/-r0$/.test(round);

/**
 * The record's staff and MOHCD applications of `programme` that are workbook application `w`:
 * those carrying its State number, and of the unclaimed, unnumbered ones of its year whose outcome
 * is awarded or unknown (a lost round is never the award), one round's worth. That round is the
 * numbered round its State number already names, else the first numbered round of the year; the
 * entries with no round number of that year join it when the year holds at most one numbered round.
 * Each entry is claimed once; claimed entries take w's number and the one round. Two numbered
 * rounds under one State number fail.
 */
function claim(others: Sourced[], programme: string, w: WorkbookApp, record: string): Sourced[] {
  const byNumber = others.filter((o) => o.programme === programme && o.application === w.number);
  // A round's list gives the round where no staff report gave one (ruling closing-13).
  const numberedOf = (xs: Sourced[]) => new Set(xs.map((m) => m.round).filter(roundNumbered));
  let numbered = numberedOf(byNumber.filter((o) => !o.fromList));
  if (numbered.size === 0) numbered = numberedOf(byNumber);
  if (numbered.size > 1) {
    throw new BuildError(
      `${record}: ${w.printed} (${programme}) is printed in rounds ${[...numbered].join(' and ')}`
    );
  }
  const ofYear = others.filter(
    (o) =>
      o.programme === programme &&
      !o.claimed &&
      !o.application &&
      o.year === w.year &&
      o.outcome !== 'notAwarded'
  );
  const yearRounds = [...new Set(ofYear.map((o) => o.round).filter(roundNumbered))].sort();
  const round = [...numbered][0] ?? yearRounds[0] ?? null;
  const taken = ofYear.filter(
    (o) =>
      (round !== null && o.round === round) || (!roundNumbered(o.round) && yearRounds.length <= 1)
  );
  const matches = [...byNumber, ...taken].sort((a, b) => a.rank - b.rank);
  if (matches.length === 0) return [];
  const merged = round ?? matches[0].round;
  for (const m of matches) {
    m.round = merged;
    m.application = w.number;
    m.claimed = true;
  }
  return matches;
}

const isoOf = (d: Day): string => new Date(d * 86_400_000).toISOString().slice(0, 10);

function workbookApps(csv: string): WorkbookApp[] {
  const sites = new Map<string, ReturnType<typeof parseCtcacSites>>();
  for (const r of parseCtcacSites(csv)) {
    const n = stateApplicationOf(r.application);
    sites.set(n, [...(sites.get(n) ?? []), r]);
  }
  // workbookApplications checks one application's rows agree.
  return workbookApplications(csv).map((a) => {
    const rows = sites.get(a.application) ?? [];
    const lots = new Set<string>();
    for (const r of rows) for (const l of parcelLots(r.parcel)) lots.add(l);
    return {
      printed: rows[0]?.application ?? a.application,
      number: a.application,
      year: a.year,
      credit: a.credit,
      construction: a.construction,
      stage: a.stage,
      project: a.project,
      totalUnits: a.totalUnits,
      lots: [...lots],
      address: rows.find((r) => r.address !== null)?.address ?? null,
      placedInService: rows
        .map((r) => dayOf(r.placedInService))
        .filter((x): x is Day => x !== null),
      stateAward: rows.reduce((n, r) => n + r.stateAward, 0)
    };
  });
}

function checkLinks(
  links: readonly AffordableLink[],
  known: { state: Set<string>; mohcd: Set<string>; project: Set<string> }
): void {
  const has = (id: string): boolean => {
    if (id.startsWith('AFF:')) return true; // checked against the records once they are made
    if (id.startsWith('state:')) return known.state.has(id.slice('state:'.length));
    if (id.startsWith('mohcd:')) return known.mohcd.has(id.slice('mohcd:'.length));
    if (id === PROJECT_NONE) return true;
    if (id.startsWith(PART_PREFIX)) return known.project.has(id.slice(PART_PREFIX.length));
    if (id.startsWith('project:')) return known.project.has(id.slice('project:'.length));
    return false;
  };
  for (const l of links) {
    for (const id of [l.a, l.b]) {
      if (!has(id)) {
        throw new BuildError(
          `affordable-links.json: the link ${l.a} and ${l.b} names ${id}, which no source has`
        );
      }
    }
  }
}

export function buildAffordableRecords(
  raw: AffordableRaw,
  ctx: BuildCtx
): {
  records: AffordableRecord[];
  report: AffordableRecordsReport;
} {
  const mohcd = parseMohcdReports(raw.mohcdReports, 'mohcd-reports.json');
  const staff = parseStaffReports(raw.staffReports, 'staff-reports.json');
  const parsedLinks = parseAffordableLinks(raw.links, 'affordable-links.json').links;
  const pipeline = readCityPipeline(raw.cityPipeline);
  const portfolio = readCityPortfolio(raw.cityPortfolio);
  const workbook = workbookApps(raw.stateWorkbook);
  const roundRows = raw.stateRounds === undefined ? [] : stateRoundRows(raw.stateRounds);

  for (const a of workbook) {
    if (!(a.stage in WORKBOOK_STAGES)) {
      throw new BuildError(
        `workbook stage '${a.stage}' (application ${a.printed}) is not in WORKBOOK_STAGES`
      );
    }
  }
  checkLinks(parsedLinks, {
    state: new Set([
      ...workbook.map((a) => a.number),
      ...staff.entries.map((e) => e.application),
      ...roundRows.map((r) => r.number)
    ]),
    mohcd: new Set(mohcd.entries.map((e) => e.project)),
    project: new Set(raw.projects.map((p) => p.id))
  });

  // Seed: every City pipeline row of the two 100% programmes.
  const drafts = new Map<string, Draft>();
  for (const r of pipeline) {
    if (r.programme !== MOHCD_PROGRAM && r.programme !== PRESERVATION) continue;
    if (r.projectId === '') {
      if (r.programme === MOHCD_PROGRAM && r.status === 'preConstruction') {
        throw new BuildError(
          `City list row '${r.name}' is a pre-construction ${MOHCD_PROGRAM} row with no record: its project_id is blank`
        );
      }
      continue;
    }
    const id = `AFF:${r.projectId}`;
    if (drafts.has(id)) throw new BuildError(`City list project ${r.projectId} is listed twice`);
    drafts.set(id, {
      id,
      city: r,
      portfolio: null,
      workbook: [],
      mohcd: [],
      staff: [],
      rounds: []
    });
  }

  // R1 (ruling project-records-20): a link between two City rows' AFF: ids makes them one record.
  // The first row stands; the second is set aside, and every other link and the name rule read
  // it as the first, so its sources join the standing record.
  const alias = new Map<string, string>();
  const rowsSetAside: AffordableRecordsReport['rowsSetAside']['rows'] = [];
  const setAsideProgramme: string[] = [];
  for (const l of parsedLinks) {
    if (!l.a.startsWith('AFF:') || !l.b.startsWith('AFF:')) continue;
    const what = `affordable-links.json: the link ${l.a} and ${l.b}`;
    for (const id of [l.a, l.b]) {
      if (drafts.get(id)?.city == null) {
        throw new BuildError(`${what}: ${id} is no row of the City pipeline list`);
      }
    }
    const [a, b] = [drafts.get(l.a)!.city!, drafts.get(l.b)!.city!];
    if (a.status !== b.status) {
      throw new BuildError(
        `${what}: the two City rows differ in status (${a.status} and ${b.status})`
      );
    }
    if (a.homes !== b.homes) {
      throw new BuildError(
        `${what}: the two City rows differ in homes (${a.homes} and ${b.homes})`
      );
    }
    alias.set(l.b, l.a);
    drafts.delete(l.b);
    rowsSetAside.push({ record: l.b, standing: l.a, homes: b.homes ?? 0 });
    setAsideProgramme.push(b.programme);
  }
  const asStanding = (id: string): string => alias.get(id) ?? id;
  const links = parsedLinks
    .filter((l) => !(l.a.startsWith('AFF:') && l.b.startsWith('AFF:')))
    .map((l) => ({ ...l, a: asStanding(l.a), b: asStanding(l.b) }));
  const cityJoinables: Joinable[] = [...drafts.values()].map((d) => ({
    id: d.id,
    lots: d.city!.blklots,
    address: d.city!.address
  }));
  const portfolioById = new Map(portfolio.map((p) => [`AFF:${p.projectId}`, p]));
  const joinableOf = (d: Draft): Joinable => ({
    id: d.id,
    lots: d.city?.blklots.length ? d.city.blklots : d.workbook.flatMap((a) => a.lots),
    address:
      d.city?.address ??
      d.portfolio?.address ??
      d.workbook.find((a) => a.address !== null)?.address ??
      null
  });
  /** Portfolio rows not yet records, then the records made so far. */
  const laterCandidates = (): Joinable[] => [
    ...portfolio
      .filter((p) => p.projectId !== '' && !drafts.has(`AFF:${p.projectId}`))
      .map((p) => ({ id: `AFF:${p.projectId}`, lots: [], address: p.address })),
    ...[...drafts.values()].filter((d) => d.city === null).map(joinableOf)
  ];
  const draftFor = (id: string): Draft => {
    let d = drafts.get(id);
    if (!d) {
      d = {
        id,
        city: null,
        portfolio: portfolioById.get(id) ?? null,
        workbook: [],
        mohcd: [],
        staff: [],
        rounds: []
      };
      drafts.set(id, d);
    }
    return d;
  };

  const portfolioJoinables: Joinable[] = portfolio
    .filter((p) => p.projectId !== '')
    .map((p) => ({ id: `AFF:${p.projectId}`, lots: [], address: p.address }));
  /** Whether the City's portfolio list holds a probe's site: a row at its address, or a link. */
  const onPortfolio = (probe: { key: string; address: string | null }): boolean => {
    const key = addressKey(probe.address);
    return portfolioJoinables.some(
      (c) => (key !== null && addressKey(c.address) === key) || linkedTo(probe.key, c.id, links)
    );
  };

  // The workbook: join a City project, else a record of its own when R1 makes one.
  let workbookBefore2018 = 0;
  const workbookNoConstruction: string[] = [];
  for (const a of workbook) {
    const probe = { key: `state:${a.number}`, lots: a.lots, address: a.address };
    const city = joinTo(cityJoinables, probe, links);
    if (city) {
      drafts.get(city.id)!.workbook.push(a);
      continue;
    }
    if (a.construction === '') {
      workbookNoConstruction.push(a.printed);
      continue;
    }
    if (a.construction !== NEW_CONSTRUCTION) continue;
    if (a.year < STATE_RECORDS_FROM) {
      // It only decides a count, so it joins nothing and asks no link: counted only where the
      // City's portfolio list holds no row at its site, one row or several.
      if (!onPortfolio(probe)) workbookBefore2018++;
      continue;
    }
    const later = joinTo(laterCandidates(), probe, links);
    draftFor(later ? later.id : `AFF:${a.printed}`).workbook.push(a);
  }

  // MOHCD's entries that are no new affordable project: left out by the report's heading, else by
  // the transcription's leftOut list, whose rehabilitations' City rows are checked.
  const leftOutList = mohcd.leftOut ?? [];
  const leftOutByName = new Map(leftOutList.map((l) => [l.project.trim(), l]));
  for (const l of leftOutList) {
    if (!mohcd.entries.some((e) => e.project.trim() === l.project.trim())) {
      throw new BuildError(
        `mohcd-reports.json: leftOut names '${l.project}', which no entry prints`
      );
    }
    if (l.kind !== 'rehabilitation') continue;
    // The row of whichever City list it names: the pipeline list, else the portfolio list.
    const onPortfolio = l.cityList === 'portfolio';
    const what = onPortfolio ? 'portfolio row' : 'City row';
    const row = onPortfolio
      ? portfolio.find((r) => r.projectId === l.cityProject)
      : pipeline.find((r) => r.projectId === l.cityProject);
    if (!row) {
      throw new BuildError(
        `mohcd-reports.json: leftOut rehabilitation '${l.project}' names ${what} ${l.cityProject}, which is not on the ${onPortfolio ? 'portfolio list' : 'City pipeline list'}`
      );
    }
    if (!row.rehabilitation) {
      throw new BuildError(
        `mohcd-reports.json: leftOut rehabilitation '${l.project}' names ${what} ${l.cityProject}, which is not marked rehabilitation or preservation`
      );
    }
  }
  const mohcdLeftOut: AffordableRecordsReport['mohcdLeftOut'] = {
    rehabilitation: { entries: 0, projects: [] },
    infrastructure: { entries: 0, projects: [] },
    neitherList: { entries: 0, projects: [] }
  };
  const leaveOut = (kind: LeftOutKind, project: string): void => {
    const k = mohcdLeftOut[kind];
    k.entries++;
    if (!k.projects.includes(project)) k.projects.push(project);
  };

  // The name rule's index: the City's two lists, a project both carry under one id one project.
  const names = cityNames([
    ...pipeline.map((r, i) => ({
      id: r.projectId ? asStanding(`AFF:${r.projectId}`) : `row:${i}`,
      name: r.name
    })),
    ...portfolio.map((p, i) => ({
      id: p.projectId ? `AFF:${p.projectId}` : `portfolio-row:${i}`,
      name: p.name
    }))
  ]);
  const byName = new Map<string, MohcdReportEntry[]>();

  // MOHCD's entries: join a record, else a portfolio row, by address; else by name; else by a
  // link; else fail.
  for (const e of mohcd.entries) {
    if (reportStatus(e.status, `report ${e.report}, page ${e.page}`).heading) {
      leaveOut('rehabilitation', e.project.trim());
      continue;
    }
    const listed = leftOutByName.get(e.project.trim());
    if (listed) {
      leaveOut(listed.kind, listed.project.trim());
      continue;
    }
    // A left-out entry's procurement is never read.
    if (e.procurement !== null && !(e.procurement in PROCUREMENT)) {
      throw new BuildError(
        `procurement '${e.procurement}' (report ${e.report}, page ${e.page}, ${e.project}) is not in PROCUREMENT`
      );
    }
    const probe = { key: `mohcd:${e.project}`, lots: [], address: e.address };
    const all = [...drafts.values()].map(joinableOf);
    const rest = laterCandidates().filter((c) => !drafts.has(c.id));
    const byKey = joinByKey(all, probe, links) ?? joinByKey(rest, probe, links);
    const named = joinByName(names, e.project);
    const nameId = named !== null && (drafts.has(named) || portfolioById.has(named)) ? named : null;
    let found: { id: string; by: JoinBy } | null;
    if (byKey !== null && nameId !== null && byKey.id !== nameId) {
      const linked = [byKey.id, nameId].filter((id) => linkedTo(probe.key, id, links));
      if (linked.length !== 1) {
        throw new BuildError(
          `MOHCD entry '${e.project}' (report ${e.report}, page ${e.page}) joins ${byKey.id} by ${byKey.by} and ${nameId} by name; add a link to decide`
        );
      }
      found = { id: linked[0], by: 'link' };
    } else {
      found =
        byKey ??
        (nameId !== null ? { id: nameId, by: 'name' } : null) ??
        joinByLink(all, probe.key, links) ??
        joinByLink(rest, probe.key, links);
    }
    if (found?.by === 'name') byName.set(found.id, [...(byName.get(found.id) ?? []), e]);
    if (!found) {
      throw new BuildError(
        `MOHCD entry '${e.project}' (report ${e.report}, page ${e.page}) joins no record; add a link`
      );
    }
    draftFor(found.id).mohcd.push(e);
  }

  // Staff reports: the record holding the application, else a join by address or link. One that
  // joins nothing is left out and named where the workbook does not hold its application.
  const staffReportsLeftOut: AffordableRecordsReport['staffReportsLeftOut'] = [];
  for (const s of staff.entries) {
    const n = stateApplicationOf(s.application);
    let d = [...drafts.values()].find((x) => x.workbook.some((a) => a.number === n));
    if (!d) {
      const found = joinTo(
        [...drafts.values()].map(joinableOf),
        { key: `state:${n}`, lots: [], address: s.address },
        links
      );
      d = found ? drafts.get(found.id) : undefined;
    }
    if (!d) {
      if (workbook.some((a) => a.number === n)) {
        throw new BuildError(
          `staff report ${s.application} (page ${s.page}, ${s.project}) joins no record; add a link`
        );
      }
      staffReportsLeftOut.push({ application: s.application, project: s.project });
      continue;
    }
    d.staff.push(s);
  }

  // R1 (ruling closing-13): each San Francisco row of a bond and credit round joins the record
  // holding its application number (the workbook's or a staff report's), else the record a
  // state: link names; no name is matched. A row that joins no record fails nothing: it is
  // counted and named.
  const roundRowsUnjoined: AffordableRecordsReport['roundRowsUnjoined'] = [];
  for (const row of roundRows) {
    const key = `state:${row.number}`;
    let d = [...drafts.values()].find(
      (x) =>
        x.workbook.some((a) => a.number === row.number) ||
        x.staff.some((s) => stateApplicationOf(s.application) === row.number)
    );
    if (!d) {
      const linked = links
        .flatMap((l) => (l.a === key ? [l.b] : l.b === key ? [l.a] : []))
        .filter((id) => drafts.has(id));
      if (linked.length > 1) {
        throw new BuildError(
          `affordable-links.json: ${key} is linked to ${linked.join(' and ')}; keep one`
        );
      }
      d = linked.length === 1 ? drafts.get(linked[0]) : undefined;
    }
    if (!d) {
      roundRowsUnjoined.push({
        application: row.printed,
        name: row.name,
        round: row.round,
        outcome: row.outcome
      });
      continue;
    }
    d.rounds.push(row);
  }

  const reportOrder = new Map<string, MohcdReport>(mohcd.reports.map((r) => [r.id, r]));
  const byReport = (x: MohcdReportEntry, y: MohcdReportEntry): number => {
    const a = reportOrder.get(x.report)!;
    const b = reportOrder.get(y.report)!;
    return (
      a.period.to.localeCompare(b.period.to) ||
      a.period.from.localeCompare(b.period.from) ||
      x.page - y.page
    );
  };

  let loansKept = 0;
  let phaseRecords = 0;
  let afterListDay = 0;
  const records: AffordableRecord[] = [];
  for (const d of drafts.values()) {
    const filled = fillRecord(d, { ctx, links, projects: raw.projects, byReport, reportOrder });
    loansKept += filled.loansKept;
    if (filled.onPhase) phaseRecords++;
    afterListDay += filled.afterListDay;
    records.push(filled.record);
  }

  // Checks over the records.
  const recordIds = new Set(records.map((r) => r.id));
  for (const l of links) {
    for (const id of [l.a, l.b]) {
      if (id.startsWith('AFF:') && !recordIds.has(id)) {
        throw new BuildError(
          `affordable-links.json: the link ${l.a} and ${l.b} names ${id}, which is not a record`
        );
      }
    }
  }
  // One building listed twice: two records on one lot with one status at one address, or where
  // either has no address. Two addresses on one lot are two buildings, and both stand.
  const addressOf = new Map(
    [...drafts.values()].map((d) => [d.id, addressKey(joinableOf(d).address)])
  );
  for (let i = 0; i < records.length; i++) {
    const lots = new Set(records[i].lots);
    for (let j = i + 1; j < records.length; j++) {
      const [a, b] = [records[i], records[j]];
      if (a.status !== b.status || !b.lots.some((l) => lots.has(l))) continue;
      const [x, y] = [addressOf.get(a.id) ?? null, addressOf.get(b.id) ?? null];
      if (x === null || y === null) {
        throw new BuildError(
          `${a.id} and ${b.id} share a lot and the status ${a.status}, and one has no address`
        );
      }
      if (x === y) {
        throw new BuildError(
          `${a.id} and ${b.id} share a lot, the status ${a.status} and the address ${x}`
        );
      }
    }
  }
  for (const r of records) {
    for (const a of r.applications) {
      // A rehabilitation record needs no day: it is not loaded and is in no fit (R1).
      if (awardedBondWithoutDay(a, r.status, !r.newConstruction)) {
        throw new BuildError(
          `${r.id}: awarded federal-tax-credits application in round ${a.round} has no day; ` +
            `its staff report's meeting, else MOHCD's award date, is needed`
        );
      }
    }
    if (r.origin === 'own' && r.loans.length > 0) {
      throw new BuildError(`${r.id}: origin own with a City loan`);
    }
  }

  const noStart = records.filter(
    (r) => r.status === 'construction' && r.days.constructionStart === null
  );
  return {
    records,
    report: {
      cityList: cityListCounts(pipeline),
      roundRowsUnjoined,
      rowsSetAside: (() => {
        // The buildings: the list's new 100% affordable projects less the rows set aside.
        const list = cityListCounts(pipeline);
        const gone = rowsSetAside.filter((_, i) => setAsideProgramme[i] === MOHCD_PROGRAM);
        return {
          rows: rowsSetAside,
          buildings: list.projects - gone.length,
          homes: list.homes - gone.reduce((n, x) => n + x.homes, 0)
        };
      })(),
      byOrigin: {
        call: records.filter((r) => r.origin === 'call').length,
        site: records.filter((r) => r.origin === 'site').length,
        own: records.filter((r) => r.origin === 'own').length,
        notStated: records.filter((r) => r.origin === null).length
      },
      byProcurement: records.reduce<Record<string, number>>((out, r) => {
        if (r.procurement !== null) out[r.procurement] = (out[r.procurement] ?? 0) + 1;
        return out;
      }, {}),
      noCityCapital: {
        records: records.filter((r) => r.cityCapital === false).length,
        homes: records.filter((r) => r.cityCapital === false).reduce((n, r) => n + r.homes, 0),
        own: records.filter((r) => r.cityCapital === false && r.origin === 'own').length
      },
      loansKept,
      noLot: {
        records: records.filter((r) => r.lots.length === 0).length,
        homes: records.filter((r) => r.lots.length === 0).reduce((n, r) => n + r.homes, 0)
      },
      notFound: {
        mohcdReports: mohcd.notFound.map((n) => n.name),
        staffReports: staff.notFound.map((n) => n.name)
      },
      lostBeforeAward: lostBeforeAward(records),
      phaseRecords,
      workbookBefore2018,
      workbookNoConstruction,
      mohcdLeftOut,
      joinedByName: [...byName].map(([id, es]) => {
        const d = drafts.get(id)!;
        const homes = [...es]
          .sort(byReport)
          .map((e) => e.homes)
          .filter((h): h is number => h !== null);
        return {
          id,
          name: d.city?.name ?? d.portfolio?.name ?? es[0].project.trim(),
          reportHomes: [...new Set(homes)],
          listHomes: d.city?.homes ?? d.portfolio?.homes ?? null
        };
      }),
      staffReportsLeftOut,
      listDay: ctx.listDay,
      afterListDay,
      noStartDay: {
        records: noStart.length,
        homes: noStart.reduce((n, r) => n + r.homes, 0)
      },
      joinedHomes: records
        .filter((r) => r.inFlightId !== null)
        .map((r) => ({
          record: r.id,
          homes: r.homes,
          project: r.inFlightId!,
          projectHomes: raw.projects.find((p) => p.id === r.inFlightId)!.units
        })),
      plannedApplications: [...drafts.values()].flatMap((d) =>
        [...d.mohcd].sort(byReport).flatMap((e) =>
          (e.planned ?? []).map((printed) => ({
            record: d.id,
            report: e.report,
            page: e.page,
            printed
          }))
        )
      )
    }
  };
}

const roundYear = (round: string): number | null => {
  const m = /-(\d{4})-r\d+$/.exec(round);
  return m ? Number(m[1]) : null;
};

/** Over records with an awarded bond: entry n counts those with n notAwarded bond applications before the award. */
function lostBeforeAward(records: readonly AffordableRecord[]): number[] {
  const out: number[] = [];
  for (const r of records) {
    const bond = r.applications.filter((a) => a.programme === 'federal-tax-credits');
    const awards = bond.filter((a) => a.outcome === 'awarded');
    if (awards.length === 0) continue;
    const days = awards.map((a) => a.day).filter((d): d is Day => d !== null);
    const awardDay = days.length ? Math.min(...days) : null;
    const years = awards.map((a) => roundYear(a.round)).filter((y): y is number => y !== null);
    const awardYear = years.length ? Math.min(...years) : null;
    const lost = bond.filter((a) => {
      if (a.outcome !== 'notAwarded') return false;
      if (a.day !== null && awardDay !== null) return a.day < awardDay;
      const y = roundYear(a.round);
      return y !== null && awardYear !== null && y < awardYear;
    }).length;
    while (out.length <= lost) out.push(0);
    out[lost]++;
  }
  return out;
}

/** The list that prints a City row's days, as a record's quality names it. */
const CITY_LIST = 'City pipeline list';

function fillRecord(
  d: Draft,
  o: {
    ctx: BuildCtx;
    links: readonly AffordableLink[];
    projects: readonly InFlightProject[];
    byReport: (a: MohcdReportEntry, b: MohcdReportEntry) => number;
    reportOrder: ReadonlyMap<string, MohcdReport>;
  }
): { record: AffordableRecord; loansKept: number; onPhase: boolean; afterListDay: number } {
  const quality: string[] = [];
  const actual = (day: Day | null, what: string): Day | null => {
    if (day === null || day <= o.ctx.asOf) return day;
    quality.push(`${what} ${isoOf(day)} is after the dataset date: an estimate, left out`);
    return null;
  };
  // A day of either City list is kept on or before both the list's date and the dataset date;
  // one after the list's date alone is counted.
  let afterListDay = 0;
  const listed = (day: Day | null, what: string): Day | null => {
    if (day === null || day > o.ctx.asOf) return actual(day, what);
    if (day <= o.ctx.listDay) return day;
    afterListDay++;
    quality.push(
      `${what} ${isoOf(day)} is after the City list's date ${isoOf(o.ctx.listDay)}: an estimate, left out`
    );
    return null;
  };
  const notStarted = (what: string, day: Day): void => {
    quality.push(
      `${what} ${isoOf(day)} is printed for a project not yet in construction: an estimate, left out`
    );
  };
  const entries = [...d.mohcd].sort(o.byReport);
  const latest = entries.at(-1) ?? null;
  const city = d.city;

  // Lots: the City's; else the workbook's parcel numbers.
  const lots = city?.blklots.length
    ? [...city.blklots]
    : [...new Set(d.workbook.flatMap((a) => a.lots))];

  // inFlightId: a lot of a project that is not a master; a lot of a master or its phase is a
  // record on a master's phase (never named); else a project: link.
  const lotSet = new Set(lots);
  let inFlight: InFlightProject | null;
  // R1: the one project that holds a lot of the record; among several, the one the links file
  // names, else a stop naming them; where none holds one, the one the links file names.
  const held = o.projects.filter((p) => !p.multiPhase && p.parcelIds.some((id) => lotSet.has(id)));
  const linkedIds = o.links.flatMap((l) => (l.a === d.id ? [l.b] : l.b === d.id ? [l.a] : []));
  const linked = linkedIds
    .filter((x) => x.startsWith('project:') && x !== PROJECT_NONE)
    .map((x) => x.slice('project:'.length));
  // One decision per record: a part: link stands alone (ruling project-records-19).
  const parts = linkedIds.filter((x) => x.startsWith(PART_PREFIX));
  if (parts.length > 0) {
    const others = linkedIds.filter((x) => x === PROJECT_NONE || x.startsWith('project:'));
    if (parts.length + others.length > 1) {
      throw new BuildError(
        `${d.id}: links decide its project twice: ${[...parts, ...others].join(' and ')}; keep one`
      );
    }
  }
  if (parts.length > 0) {
    // R1: one building of a larger filing: no inFlightId; the merge loads it apart and lowers the
    // filing's homes by its own.
    inFlight = null;
    quality.push(`one building of the filing ${parts[0].slice(PART_PREFIX.length)}`);
  } else if (linkedIds.includes(PROJECT_NONE)) {
    // R1: a link says the record is none of the projects on its lot: no inFlightId, whatever
    // holds the lot. The merge refuses one whose resolved lots no project holds: only it resolves
    // a retired lot through parcel lineage.
    if (linked.length > 0) {
      throw new BuildError(
        `${d.id}: links name it none of the projects on its lot and ${linked.join(' and ')}; keep one`
      );
    }
    inFlight = null;
    quality.push(
      held.length > 0
        ? `lot held by ${held.map((p) => p.id).join(' and ')}; a link says it is none of them`
        : 'a link says it is none of the projects on its lot'
    );
  } else if (held.length === 1) {
    inFlight = held[0];
    const other = linked.filter((id) => id !== held[0].id);
    if (other.length > 0) {
      quality.push(
        `lot held by ${held[0].id}; the link to ${other.join(' and ')} does not override it`
      );
    }
  } else if (held.length > 1) {
    const chosen = held.filter((p) => linked.includes(p.id));
    if (chosen.length > 1) {
      throw new BuildError(
        `${d.id}: links name both ${chosen.map((p) => p.id).join(' and ')}, which hold its lots; keep one`
      );
    }
    if (chosen.length === 0) {
      throw new BuildError(
        `${d.id}: its lots are held by ${held.map((p) => p.id).join(' and ')}; add a link to decide`
      );
    }
    inFlight = chosen[0];
  } else {
    inFlight = o.projects.find((p) => linked.includes(p.id)) ?? null;
    if (inFlight?.multiPhase) {
      throw new BuildError(
        `${d.id} is linked to ${inFlight.id}, a master: link the phase's own project`
      );
    }
  }
  const onPhase =
    inFlight === null &&
    o.projects.some(
      (p) =>
        p.multiPhase &&
        (p.parcelIds.some((id) => lotSet.has(id)) ||
          (p.phases ?? []).some((ph) => ph.parcelIds.some((id) => lotSet.has(id))))
    );

  // Days.
  // The latest actual placed-in-service date; an estimate on one application hides no other.
  const serviceDays = d.workbook
    .flatMap((a) =>
      a.placedInService.map((x) => actual(x, `placed-in-service date (${a.printed})`))
    )
    .filter((x): x is Day => x !== null);
  const placedInService = serviceDays.length
    ? Math.max(...serviceDays)
    : listed(d.portfolio?.completed ?? null, 'portfolio completion date');
  // The City's start column is an actual day only on a row in construction; a MOHCD report's only
  // where that report gives the project in construction or complete.
  let constructionStart: Day | null = null;
  const printedStart = city?.days.constructionStart ?? null;
  if (printedStart !== null && city!.status !== 'construction') {
    notStarted(`${CITY_LIST} construction start`, printedStart);
  } else {
    constructionStart = listed(printedStart, `${CITY_LIST} construction start`);
  }
  let reportStart: string | null = null;
  for (const e of [...entries].reverse()) {
    if (constructionStart !== null) break;
    const start = dayOf(e.constructionStart);
    if (start === null) continue;
    const what = `construction start (report ${e.report}, page ${e.page})`;
    if (e.stage === 'preConstruction') {
      notStarted(what, start);
      continue;
    }
    constructionStart = actual(start, what);
    if (constructionStart !== null) reportStart = what;
  }
  if (constructionStart === null && inFlight?.history.construction !== undefined) {
    constructionStart = actual(
      inFlight.history.construction,
      `construction start of ${inFlight.id}`
    );
  }
  const days = {
    acquired: listed(city?.days.acquired ?? null, `${CITY_LIST} acquisition date`),
    entitled: listed(city?.days.entitled ?? null, `${CITY_LIST} entitlement date`),
    permitIssued: listed(city?.days.permitIssued ?? null, `${CITY_LIST} permit date`),
    constructionStart,
    placedInService
  };

  const status: AffordableRecord['status'] = city
    ? city.status
    : placedInService !== null || d.workbook.some((a) => WORKBOOK_STAGES[a.stage] === 'inService')
      ? 'complete'
      : constructionStart !== null
        ? 'construction'
        : 'preConstruction';
  if (city?.status === 'preConstruction' && reportStart !== null) {
    quality.push(`${reportStart} kept; the City's list gives the project as before construction`);
  }
  // D1 enters such a record at construction on the dataset date.
  if (status === 'construction' && constructionStart === null) {
    quality.push('in construction with no construction start on record');
  }

  let homes =
    city?.homes ??
    d.workbook[0]?.totalUnits ??
    d.portfolio?.homes ??
    [...entries].reverse().find((e) => e.homes !== null)?.homes ??
    null;
  if (homes === null) {
    quality.push('no source prints its homes');
    homes = 0;
  }

  // Loans: an untyped table amount is typed first (R1); then the latest report's loans of a kind
  // replace the earlier, and a kind absent later is kept.
  const typedLoans = dateLoans(entries, typeUntyped(entries, quality), o.reportOrder, quality);
  checkMarks(d.id, entries, typedLoans);
  typedLoans.forEach((ls, i) => {
    for (const l of ls) {
      if (l.printedKind === undefined) continue;
      quality.push(
        `the ${l.dollars} approval (report ${entries[i].report}, page ${entries[i].page}) is printed as ${l.printedKind}; taken as ${l.kind}, which another page bears out`
      );
    }
  });
  const byKind = new Map<
    LoanKind,
    { at: number; loans: { kind: LoanKind; day: Day; dollars: number; includes: IncludedLoan[] }[] }
  >();
  entries.forEach((e, i) => {
    const kinds = new Map<LoanKind, TranscribedLoan[]>();
    for (const l of typedLoans[i]) kinds.set(l.kind, [...(kinds.get(l.kind) ?? []), l]);
    for (const [kind, ls] of kinds) {
      byKind.set(kind, {
        at: i,
        loans: ls.map((l) => ({
          kind,
          day: dayOf(l.approved)!,
          dollars: l.dollars,
          includes: l.includes ?? []
        }))
      });
    }
  });
  if (byKind.has('finalGap') && byKind.has('preliminaryGap')) {
    byKind.delete('preliminaryGap');
    quality.push('the preliminary gap loan is replaced by the final gap loan');
  }
  let loansKept = 0;
  for (const { at, loans } of byKind.values()) {
    if (at < entries.length - 1) loansKept += loans.length;
  }
  const kept = [...byKind.values()].flatMap((k) => k.loans);
  /** Each kept loan's entry index, in kept's order. */
  const keptFrom = [...byKind.values()].flatMap((k) => k.loans.map(() => k.at));
  // R1: no rule marks a preliminary gap; where one stands beside a predevelopment line, nothing
  // shows which way it is, and the gap commitment rests on it, quality says so.
  const preliminary = byKind.get('preliminaryGap');
  if (
    preliminary !== undefined &&
    typedLoans[preliminary.at].some((l) => l.kind === 'predevelopment') &&
    !preliminary.loans.some((l) => l.includes.some((m) => m.kind === 'predevelopment'))
  ) {
    const e = entries[preliminary.at];
    quality.push(
      `the preliminaryGap loan (report ${e.report}, page ${e.page}) is printed beside a predevelopment loan and nothing shows whether it contains it; the gap commitment rests on it as printed`
    );
  }
  const loans = netLoans(d.id, kept, quality);
  // Where the latest report prints its lines with no total, the build lowers one of them and the
  // record's loans sum to another figure, the loans are an inference from the sums, tier 2: quality
  // says so and gives the lines' own sum (R1, 78 Haight).
  const last = entries.length - 1;
  if (last >= 0 && entries[last].cityTotal == null) {
    const fromLast = kept.map((k, i) => ({ k, net: loans[i], at: keptFrom[i] }));
    const latestLines = fromLast.filter((x) => x.at === last);
    const lines = latestLines.reduce((n, x) => n + x.k.dollars, 0);
    const net = loans.reduce((n, l) => n + l.dollars, 0);
    if (latestLines.some((x) => x.net.dollars !== x.k.dollars) && lines !== net) {
      quality.push(
        `report ${entries[last].report}, page ${entries[last].page} prints no total; its lines sum to ${lines} as printed; the record's loans, ${net}, are an inference from the two sums, tier 2`
      );
    }
  }
  const totalAt = [...entries].reverse().find((e) => e.cityTotal != null);
  if (totalAt !== undefined) {
    const sum = loans.reduce((n, l) => n + l.dollars, 0);
    if (sum !== totalAt.cityTotal) {
      quality.push(
        `the loans sum to ${sum}; report ${totalAt.report}, page ${totalAt.page} prints the City's total as ${totalAt.cityTotal}`
      );
    }
  }

  loans.sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind));

  // Applications. The staff reports' and MOHCD's are read first; a workbook application is
  // matched to theirs (by State number, else by programme and year) and keeps their round.
  const others: Sourced[] = [];
  for (const s of d.staff) {
    others.push({
      ...staffApplication(s),
      application: stateApplicationOf(s.application),
      source: `staff report ${s.application}`,
      year: Number(s.meeting.slice(0, 4)),
      rank: 0
    });
  }
  // The rounds' own lists, after the staff reports and before MOHCD's (ruling closing-13). One
  // number is one application: a row of a staff report's number takes the staff round where the
  // staff report numbers one, and gives the staff application its own round where it does not.
  for (const row of d.rounds) {
    const fromStaff = others.find(
      (o) => o.rank === 0 && o.programme === BOND_POOL && o.application === row.number
    );
    if (fromStaff !== undefined && !roundNumbered(fromStaff.round)) fromStaff.round = row.round;
    others.push({
      programme: BOND_POOL,
      round: row.round,
      outcome: row.outcome,
      dollars: null,
      day: row.day,
      application: row.number,
      source: `round list ${row.round}`,
      ...(fromStaff !== undefined && roundNumbered(fromStaff.round)
        ? { round: fromStaff.round }
        : {}),
      year: new Date(row.day * 86_400_000).getUTCFullYear(),
      rank: 0.5,
      fromList: true
    });
  }
  for (const e of [...entries].reverse()) {
    for (const a of e.applications) {
      others.push({
        ...recordedApplication(a),
        application: null,
        source: `MOHCD report ${e.report} p. ${e.page}`,
        year: a.year,
        rank: 1
      });
    }
  }
  for (const a of others) {
    a.day = actual(a.day, `${a.round} decision day (${a.source})`);
  }
  const fromWorkbook: Sourced[] = [];
  const credits: Sourced[] = [];
  for (const w of d.workbook) {
    const programme = w.credit === '4%' ? 'federal-tax-credits' : 'other:9% tax credits';
    const bondSources = claim(others, programme, w, d.id);
    const bondRound =
      bondSources[0]?.round ??
      (w.credit === '4%' ? roundIdOf('federal-tax-credits', w.year, null) : '');
    if (bondSources.length === 0 && w.credit === '9%') {
      quality.push(`${w.printed}: no round is printed (9% of ${w.year})`);
    }
    fromWorkbook.push({
      programme,
      round: bondRound,
      outcome: 'awarded',
      dollars: null,
      day: null,
      application: w.number,
      source: `workbook ${w.printed}`,
      year: w.year,
      rank: 2
    });
    if (w.credit === '4%' && w.stateAward > 0) {
      // The State credit rides on the bond round: its round and its day are the bond award's.
      const creditSources = claim(others, 'state-tax-credits', w, d.id);
      for (const c of creditSources) c.round = bondRound;
      credits.push({
        programme: 'state-tax-credits',
        round: bondRound,
        outcome: 'awarded',
        dollars: w.stateAward,
        day: bondSources.map((b) => b.day).find((x) => x !== null) ?? null,
        application: w.number,
        source: `workbook ${w.printed}`,
        year: w.year,
        rank: 2
      });
    }
  }
  // The workbook's State credit award decides its dollars; elsewhere staff, then MOHCD, lead.
  const sourced: SourcedApplication[] = [...credits, ...others, ...fromWorkbook].map(
    ({ year: _year, rank: _rank, claimed: _claimed, ...a }) => a
  );
  const merged = mergeRecordApplications(sourced);
  quality.push(...merged.notes);

  // City capital and the lease.
  let cityCapital: boolean | null = null;
  let lease = false;
  if (d.staff.length > 0) {
    cityCapital = d.staff.some((s) => [...s.construction, ...s.permanent].some(isCityCapital));
    for (const s of d.staff) {
      if (s.cityLease) {
        lease = true;
        quality.push(
          `staff report ${s.application}: City lease at ${s.cityLease.file} p. ${s.cityLease.page}: ${s.cityLease.printed}`
        );
      }
    }
  }

  // A value the table gives no origin is the City's money printed in that column: no procurement
  // source (R1).
  for (const e of entries) {
    if (e.procurement !== null && PROCUREMENT[e.procurement].origin === null) {
      quality.push(
        `procurement '${e.procurement}' (report ${e.report}, page ${e.page}) is no procurement source`
      );
    }
  }
  const procurement =
    [...entries]
      .reverse()
      .find((e) => e.procurement !== null && PROCUREMENT[e.procurement].origin !== null)
      ?.procurement ?? null;
  // A City loan in MOHCD's reports is a document of the City paying the debt: never own (R1).
  const cityLoan = typedLoans.some((ls) => ls.length > 0);
  if (procurement === null && cityCapital === false && !lease && cityLoan) {
    quality.push("a City loan in MOHCD's reports: never own, whatever its staff report lists");
  }
  const origin: AffordableRecord['origin'] =
    procurement !== null
      ? PROCUREMENT[procurement].origin
      : cityCapital === false && !lease && !cityLoan
        ? 'own'
        : null;

  const sources: AffordableRecord['sources'] = [];
  if (city) sources.push({ dataset: PIPELINE_SOURCE, id: city.projectId });
  if (d.portfolio) sources.push({ dataset: PORTFOLIO_SOURCE, id: d.portfolio.projectId });
  for (const a of d.workbook) sources.push({ dataset: CTCAC_PROJECTS_ID, id: a.printed });
  for (const e of entries) {
    sources.push({ dataset: MOHCD_DATASET, id: mohcdSourceId(e) });
  }
  for (const s of d.staff) sources.push({ dataset: STAFF_DATASET, id: s.application });

  return {
    record: {
      id: d.id,
      name:
        city?.name ??
        d.portfolio?.name ??
        d.workbook[0]?.project ??
        latest?.project ??
        d.id.slice('AFF:'.length),
      lots,
      homes,
      newConstruction: city ? !city.rehabilitation : (d.portfolio?.newConstruction ?? true),
      site: city?.site ?? d.portfolio?.site ?? null,
      procurement,
      origin,
      cityCapital,
      sponsor: city?.sponsor ?? null,
      status,
      days,
      loans,
      applications: merged.applications,
      inFlightId: inFlight?.id ?? null,
      sources,
      quality
    },
    loansKept,
    onPhase,
    afterListDay
  };
}

/**
 * R1: an undated committed line keeps its kind and takes a day: the latest day any report of the
 * record gives a loan of its kind, on or before the end of the line's report's period, the
 * approval of the same dollars first (the same approval); where the approval taken prints another
 * amount, quality says so. Else the last day of the period of the first report that prints the
 * kind for the record: an estimate, tier 2, said in quality.
 */
function dateLoans(
  entries: MohcdReportEntry[],
  typed: TranscribedLoan[][],
  reports: ReadonlyMap<string, MohcdReport>,
  quality: string[]
): TranscribedLoan[][] {
  const dated = typed.flatMap((ls, i) =>
    ls
      .filter((l) => l.approved !== null)
      .map((l) => ({ l, at: `report ${entries[i].report}, page ${entries[i].page}` }))
  );
  const latest = (xs: typeof dated) =>
    [...xs].sort((a, b) => b.l.approved!.localeCompare(a.l.approved!))[0];
  return typed.map((ls, i) =>
    ls.map((l) => {
      if (l.approved !== null) return l;
      const e = entries[i];
      const what = `the undated ${l.kind} loan of ${l.dollars} (report ${e.report}, page ${e.page})`;
      const end = reports.get(e.report)!.period.to;
      const kindByEnd = dated.filter((x) => x.l.kind === l.kind && x.l.approved! <= end);
      const same = latest(kindByEnd.filter((x) => x.l.dollars === l.dollars));
      if (same !== undefined) {
        quality.push(
          `${what} is the ${l.kind} approval of ${same.l.approved} of the same dollars (${same.at})`
        );
        return { ...l, approved: same.l.approved };
      }
      const ofKind = latest(kindByEnd);
      if (ofKind !== undefined) {
        const other = ofKind.l.dollars === l.dollars ? '' : `, which prints ${ofKind.l.dollars}`;
        quality.push(
          `${what} takes the day ${ofKind.l.approved} of the latest ${l.kind} approval (${ofKind.at})${other}`
        );
        return { ...l, approved: ofKind.l.approved };
      }
      const first = entries[typed.findIndex((xs) => xs.some((x) => x.kind === l.kind))];
      const day = reports.get(first.report)!.period.to;
      const datedLater = dated.some((x) => x.l.kind === l.kind);
      quality.push(
        `${what}: no report dates a ${l.kind} loan${datedLater ? ` on or before ${end}` : ''}; dated ${day}, the end of the period of report ${first.report}, the first that prints it: an estimate, tier 2`
      );
      return { ...l, approved: day };
    })
  );
}

/** The kind the gap stage before the table's latest amount takes, by the table's order. */
const STAGE_BEFORE: Partial<Record<LoanKind, LoanKind>> = {
  finalGap: 'preliminaryGap',
  additionalGap: 'finalGap'
};

/**
 * R1: an amount the table prints with no kind is typed by another report's typing of the same
 * approval (its day and dollars); else by the table's order, an inference (tier 2): the amount
 * with no dollars per home is the predevelopment loan, and the amount just before the latest is
 * the gap stage before it. An amount neither types is left out. Each is said in quality. Returns
 * each entry's loans with its typed amounts added.
 */
function typeUntyped(entries: MohcdReportEntry[], quality: string[]): TranscribedLoan[][] {
  return entries.map((e) => {
    const loans = [...e.loans];
    for (const u of e.untyped ?? []) {
      const what = `the untyped amount of ${u.dollars} (report ${e.report}, page ${e.page})`;
      const other = entries
        .filter((x) => x !== e)
        .flatMap((x) => x.loans.map((l) => ({ x, l })))
        .find(
          ({ l }) => (l.approved === u.approved || l.approved === null) && l.dollars === u.dollars
        );
      let kind: LoanKind | undefined;
      if (other !== undefined) {
        kind = other.l.kind;
        quality.push(`${what} is typed ${kind} by report ${other.x.report}, page ${other.x.page}`);
      } else {
        kind =
          u.perHome === null
            ? 'predevelopment'
            : u.column === 1
              ? STAGE_BEFORE[u.latest]
              : undefined;
        quality.push(
          kind === undefined
            ? `${what} is left out: no report and not the table's order types it`
            : `${what} is typed ${kind} by the table's order, inferred (tier 2)`
        );
      }
      if (kind === undefined) continue;
      loans.push({
        kind,
        approved: u.approved,
        dollars: u.dollars,
        printed: u.printed,
        includes: u.includes
      });
    }
    return loans;
  });
}

/**
 * The marks' data checks: a mark names a loan the record held (in any report), and a rolled-in
 * mark sits only on a loan whose own report prints no line of the kind it marks.
 */
/** The table rule's one mark per kind: what a final and an additional gap there contain. */
const TABLE_RULE: Partial<Record<LoanKind, LoanKind>> = {
  finalGap: 'predevelopment',
  additionalGap: 'finalGap'
};

function checkMarks(id: string, entries: MohcdReportEntry[], typed: TranscribedLoan[][]): void {
  const held = new Set(typed.flat().map((l) => l.kind));
  typed.forEach((loans, i) => {
    const e = entries[i];
    for (const l of loans) {
      for (const m of l.includes) {
        if (!held.has(m.kind)) {
          throw new BuildError(
            `${id}: the ${l.kind} loan (report ${e.report}, page ${e.page}) includes ${m.kind}, a loan the record never held`
          );
        }
        const where = `${id}: the ${l.kind} loan (report ${e.report}, page ${e.page})`;
        if (m.known === 'tableTotalRule') {
          // The table rule: a final gap contains the predevelopment amount beside it, an additional
          // gap the final gap beside it; it marks nothing else.
          const target = TABLE_RULE[l.kind];
          if (target !== m.kind) {
            throw new BuildError(
              `${where} is marked tableTotalRule as containing ${m.kind}; the table rule marks a final gap's predevelopment amount and an additional gap's final gap only`
            );
          }
          if (!loans.some((x) => x.kind === m.kind)) {
            throw new BuildError(
              `${where} is marked tableTotalRule, with no ${m.kind} line beside it in its report`
            );
          }
        }
        if (m.known === 'rolledInRule' && (l.kind !== 'finalGap' || m.kind !== 'predevelopment')) {
          throw new BuildError(
            `${where} is marked rolledInRule as containing ${m.kind}; the rule marks a final gap's predevelopment loan only`
          );
        }
        if (m.known === 'rolledInRule' && loans.some((x) => x.kind === m.kind)) {
          throw new BuildError(
            `${id}: report ${e.report}, page ${e.page}: the ${l.kind} loan is marked rolledInRule with a ${m.kind} line beside it`
          );
        }
      }
    }
  });
}

/**
 * R1's netting: each contained loan's printed amount comes off the loan that contains it, never an
 * amount already lowered, so the order the loans are held in changes nothing and a record's loans
 * sum to the City's latest total. A listed loan that another listed loan already contains is not
 * taken off twice. A loan of the record not kept (a preliminary gap the final replaced) is not
 * taken off.
 */
function netLoans(
  id: string,
  kept: { kind: LoanKind; day: Day; dollars: number; includes: IncludedLoan[] }[],
  quality: string[]
): AffordableRecord['loans'] {
  /**
   * The kept lines a mark of line `i` means: the one it names by amount, else every kept line of
   * its kind. A line its mark names that is not kept, a line naming its own amount, and a mark
   * naming no line among two of its kind fail.
   */
  const targets = (i: number, m: IncludedLoan): number[] => {
    const l = kept[i];
    const ofKind = kept.map((x, j) => ({ x, j })).filter(({ x }) => x.kind === m.kind);
    if (m.dollars === undefined) {
      if (ofKind.length > 1) {
        throw new BuildError(
          `${id}: the ${l.kind} loan's ${m.kind} mark names no line, and the record keeps ${ofKind.length} ${m.kind} lines; name the line by its amount`
        );
      }
      return ofKind.map(({ j }) => j);
    }
    const hit = ofKind.find(({ x }) => x.dollars === m.dollars);
    if (hit === undefined) {
      throw new BuildError(
        `${id}: the ${l.kind} loan names a ${m.kind} line of ${m.dollars}, which the record does not keep`
      );
    }
    if (hit.j === i) {
      throw new BuildError(`${id}: the ${l.kind} line of ${l.dollars} names its own amount`);
    }
    return [hit.j];
  };
  const marks = kept.map((l, i) => l.includes.map((m) => ({ m, to: targets(i, m) })));
  /** Every line line `i` holds, directly or through what it holds. */
  const within = (i: number, seen = new Set<number>()): Set<number> => {
    for (const { to } of marks[i]) {
      for (const j of to) {
        if (seen.has(j)) continue;
        seen.add(j);
        within(j, seen);
      }
    }
    return seen;
  };
  return kept.map((l, i) => {
    if (within(i).has(i)) {
      throw new BuildError(
        `${id}: the ${l.kind} loan and the loans it includes contain each other`
      );
    }
    // A mark meaning no kept line (a loan not kept, as a preliminary gap the final replaced) takes
    // nothing off.
    const listed = marks[i].filter(({ to }) => to.length > 0);
    /** Lines a mark's lines hold, beyond the lines themselves. */
    const deep = (to: number[]): Set<number> => {
      const out = new Set<number>();
      for (const j of to) for (const k of within(j)) out.add(k);
      return out;
    };
    const direct = listed.filter(
      (a) => !listed.some((b) => b !== a && a.to.every((j) => deep(b.to).has(j)))
    );
    let dollars = l.dollars;
    for (const a of listed) {
      const { m } = a;
      if (!direct.includes(a)) {
        quality.push(
          `the ${l.kind} loan lists the ${m.kind} loan, which a loan it contains holds; counted once`
        );
        continue;
      }
      const earlier = a.to.reduce((n, j) => n + kept[j].dollars, 0);
      if (earlier > dollars) {
        throw new BuildError(`${id}: the ${l.kind} loan includes more ${m.kind} than its amount`);
      }
      dollars -= earlier;
      quality.push(
        m.known === 'rolledInRule'
          ? `the ${l.kind} loan includes the ${m.kind} loan, inferred (tier 2): rolled in at closing, its report prints no ${m.kind} line; ${earlier} counted once`
          : m.known === 'tableTotalRule'
            ? `the ${l.kind} loan includes the ${m.kind} loan, inferred (tier 2) by the table rule: the amount beside it is an earlier approval; ${earlier} counted once`
            : `the ${l.kind} loan includes the ${m.kind} loan (${m.known}); ${earlier} counted once`
      );
    }
    return { kind: l.kind, day: l.day, dollars };
  });
}
