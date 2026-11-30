/**
 * R1: one joined record per affordable project, from the City's two lists, the State's workbook
 * and the three transcriptions (MOHCD's reports, the State's staff reports, the links file).
 */
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type { Day } from '../../../src/lib/timelapse/types';
import {
  parseAffordableLinks,
  type AffordableLink
} from '../../enrichment/affordable-links-schema';
import {
  parseMohcdReports,
  type MohcdReport,
  type MohcdReportEntry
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
import { joinTo, type Joinable } from './join';
import { parcelLots } from './parcel-number';
import { PROCUREMENT } from './procurement';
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
  placedInService: Day | null;
}

interface Draft {
  id: string;
  city: CityPipelineRow | null;
  portfolio: CityPortfolioRow | null;
  workbook: WorkbookApp[];
  mohcd: MohcdReportEntry[];
  staff: StaffReportEntry[];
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
      placedInService: dayOf(rows.find((r) => r.placedInService !== null)?.placedInService)
    };
  });
}

function checkLinks(
  links: readonly AffordableLink[],
  known: { aff: Set<string>; state: Set<string>; mohcd: Set<string>; project: Set<string> }
): void {
  const has = (id: string): boolean => {
    if (id.startsWith('AFF:')) return known.aff.has(id);
    if (id.startsWith('state:')) return known.state.has(id.slice('state:'.length));
    if (id.startsWith('mohcd:')) return known.mohcd.has(id.slice('mohcd:'.length));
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
  const links = parseAffordableLinks(raw.links, 'affordable-links.json').links;
  const pipeline = readCityPipeline(raw.cityPipeline);
  const portfolio = readCityPortfolio(raw.cityPortfolio);
  const workbook = workbookApps(raw.stateWorkbook);

  for (const a of workbook) {
    if (!(a.stage in WORKBOOK_STAGES)) {
      throw new BuildError(
        `workbook stage '${a.stage}' (application ${a.printed}) is not in WORKBOOK_STAGES`
      );
    }
  }
  for (const e of mohcd.entries) {
    if (e.procurement !== null && !(e.procurement in PROCUREMENT)) {
      throw new BuildError(
        `procurement '${e.procurement}' (report ${e.report}, page ${e.page}, ${e.project}) is not in PROCUREMENT`
      );
    }
  }
  checkLinks(links, {
    aff: new Set([
      ...pipeline.filter((r) => r.projectId !== '').map((r) => `AFF:${r.projectId}`),
      ...portfolio.filter((r) => r.projectId !== '').map((r) => `AFF:${r.projectId}`),
      ...workbook.map((a) => `AFF:${a.printed}`)
    ]),
    state: new Set([...workbook.map((a) => a.number), ...staff.entries.map((e) => e.application)]),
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
    drafts.set(id, { id, city: r, portfolio: null, workbook: [], mohcd: [], staff: [] });
  }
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
        staff: []
      };
      drafts.set(id, d);
    }
    return d;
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
      workbookBefore2018++;
      continue;
    }
    const later = joinTo(laterCandidates(), probe, links);
    draftFor(later ? later.id : `AFF:${a.printed}`).workbook.push(a);
  }

  // MOHCD's entries: join a record, else a portfolio row, else fail.
  for (const e of mohcd.entries) {
    const probe = { key: `mohcd:${e.project}`, lots: [], address: e.address };
    const all = [...drafts.values()].map(joinableOf);
    const found =
      joinTo(all, probe, links) ??
      joinTo(
        laterCandidates().filter((c) => !drafts.has(c.id)),
        probe,
        links
      );
    if (!found) {
      throw new BuildError(
        `MOHCD entry '${e.project}' (report ${e.report}, page ${e.page}) joins no record; add a link`
      );
    }
    draftFor(found.id).mohcd.push(e);
  }

  // Staff reports: the record holding the application, else a join by address or link.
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
      throw new BuildError(
        `staff report ${s.application} (page ${s.page}, ${s.project}) joins no record; add a link`
      );
    }
    d.staff.push(s);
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
  const records: AffordableRecord[] = [];
  for (const d of drafts.values()) {
    const filled = fillRecord(d, { ctx, links, projects: raw.projects, byReport });
    loansKept += filled.loansKept;
    if (filled.onPhase) phaseRecords++;
    records.push(filled.record);
  }

  // Checks over the records.
  for (let i = 0; i < records.length; i++) {
    const lots = new Set(records[i].lots);
    for (let j = i + 1; j < records.length; j++) {
      if (records[i].status !== records[j].status) continue;
      if (records[j].lots.some((l) => lots.has(l))) {
        throw new BuildError(
          `${records[i].id} and ${records[j].id} share a lot and the status ${records[i].status}`
        );
      }
    }
  }
  for (const r of records) {
    for (const a of r.applications) {
      if (awardedBondWithoutDay(a, r.status)) {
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

  return {
    records,
    report: {
      cityList: cityListCounts(pipeline),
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
      workbookNoConstruction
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

function fillRecord(
  d: Draft,
  o: {
    ctx: BuildCtx;
    links: readonly AffordableLink[];
    projects: readonly InFlightProject[];
    byReport: (a: MohcdReportEntry, b: MohcdReportEntry) => number;
  }
): { record: AffordableRecord; loansKept: number; onPhase: boolean } {
  const quality: string[] = [];
  const actual = (day: Day | null, what: string): Day | null => {
    if (day === null || day <= o.ctx.asOf) return day;
    quality.push(`${what} ${isoOf(day)} is after the dataset date: an estimate, left out`);
    return null;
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
  let inFlight: InFlightProject | null = null;
  let onPhase = false;
  const held = o.projects.filter((p) => !p.multiPhase && p.parcelIds.some((id) => lotSet.has(id)));
  if (held.length > 0) {
    inFlight = held[0];
    if (held.length > 1) {
      quality.push(`lots held by ${held.map((p) => p.id).join(' and ')}; joined ${held[0].id}`);
    }
  } else if (
    o.projects.some(
      (p) =>
        p.multiPhase &&
        (p.parcelIds.some((id) => lotSet.has(id)) ||
          (p.phases ?? []).some((ph) => ph.parcelIds.some((id) => lotSet.has(id))))
    )
  ) {
    onPhase = true;
  } else {
    const linked = o.links
      .flatMap((l) => (l.a === d.id ? [l.b] : l.b === d.id ? [l.a] : []))
      .filter((x) => x.startsWith('project:'))
      .map((x) => x.slice('project:'.length));
    inFlight = o.projects.find((p) => linked.includes(p.id)) ?? null;
  }

  // Days.
  const placedInService = actual(
    d.workbook.map((a) => a.placedInService).find((x) => x !== null) ??
      d.portfolio?.completed ??
      null,
    'placed-in-service date'
  );
  let constructionStart = actual(city?.days.constructionStart ?? null, 'construction start');
  for (const e of [...entries].reverse()) {
    if (constructionStart !== null) break;
    constructionStart = actual(
      dayOf(e.constructionStart),
      `construction start (report ${e.report}, page ${e.page})`
    );
  }
  if (constructionStart === null && inFlight?.history.construction !== undefined) {
    constructionStart = actual(
      inFlight.history.construction,
      `construction start of ${inFlight.id}`
    );
  }
  const days = {
    acquired: actual(city?.days.acquired ?? null, 'acquisition date'),
    entitled: actual(city?.days.entitled ?? null, 'entitlement date'),
    permitIssued: actual(city?.days.permitIssued ?? null, 'permit date'),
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

  // Loans: the latest report's loans of a kind replace the earlier; a kind absent later is kept.
  const byKind = new Map<
    LoanKind,
    { at: number; loans: { kind: LoanKind; day: Day; dollars: number; includes: LoanKind[] }[] }
  >();
  entries.forEach((e, i) => {
    const kinds = new Map<LoanKind, typeof e.loans>();
    for (const l of e.loans) kinds.set(l.kind, [...(kinds.get(l.kind) ?? []), l]);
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
  for (const l of kept) {
    for (const k of l.includes) {
      if (k === l.kind) continue;
      const earlier = kept.filter((x) => x.kind === k).reduce((n, x) => n + x.dollars, 0);
      if (earlier === 0) continue;
      if (earlier > l.dollars) {
        throw new BuildError(`${d.id}: the ${l.kind} loan includes more ${k} than its amount`);
      }
      l.dollars -= earlier;
      quality.push(`the ${l.kind} loan includes the ${k} loan; ${earlier} counted once`);
    }
  }
  const loans = kept.map(({ kind, day, dollars }) => ({ kind, day, dollars }));
  loans.sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind));

  // Applications.
  const staffBy = new Map(d.staff.map((s) => [stateApplicationOf(s.application), s]));
  const sourced: SourcedApplication[] = [];
  for (const a of d.workbook) {
    const s = staffBy.get(a.number);
    if (s) continue; // the staff report holds it, with its round
    sourced.push({
      ...(a.credit === '4%'
        ? {
            programme: 'federal-tax-credits',
            round: roundIdOf('federal-tax-credits', a.year, null)
          }
        : { programme: 'other:9% tax credits', round: String(a.year) }),
      outcome: 'awarded',
      dollars: null,
      day: null,
      application: a.number,
      source: `workbook ${a.printed}`
    });
  }
  for (const s of d.staff) {
    sourced.push({
      ...staffApplication(s),
      application: stateApplicationOf(s.application),
      source: `staff report ${s.application}`
    });
  }
  for (const e of [...entries].reverse()) {
    for (const a of e.applications) {
      sourced.push({
        ...recordedApplication(a),
        application: null,
        source: `MOHCD report ${e.report} p. ${e.page}`
      });
    }
  }
  for (const a of sourced) {
    a.day = actual(a.day, `${a.round} decision day (${a.source})`);
  }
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
          `staff report ${s.application} p. ${s.cityLease.page}: City lease '${s.cityLease.printed}'`
        );
      }
    }
  }

  const procurement =
    [...entries].reverse().find((e) => e.procurement !== null)?.procurement ?? null;
  const origin: AffordableRecord['origin'] =
    procurement !== null
      ? PROCUREMENT[procurement].origin
      : cityCapital === false && !lease
        ? 'own'
        : null;

  const sources: AffordableRecord['sources'] = [];
  if (city) sources.push({ dataset: PIPELINE_SOURCE, id: city.projectId });
  if (d.portfolio) sources.push({ dataset: PORTFOLIO_SOURCE, id: d.portfolio.projectId });
  for (const a of d.workbook) sources.push({ dataset: CTCAC_PROJECTS_ID, id: a.printed });
  for (const e of entries) {
    sources.push({ dataset: MOHCD_DATASET, id: `${e.report} p. ${e.page}` });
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
    onPhase
  };
}
