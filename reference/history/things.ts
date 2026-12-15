import type { DerivedItem } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import { loadThings } from './load';
import { HISTORY_KINDS, PERMIT_DESK_SOURCES, type HistoryKind } from './kinds';
import { readLotHows } from './lot-hows';
import { leftOutFigures, notHomesWanted, readNotHomes } from './not-homes';
import { resolveThing, thingItems, type ThingHistory } from './resolve';
import { readHistoryRules, UNUSED_REASONS, type UnusedReason } from './rules';
import { siteItem, sitesOf } from './site';
import { AGREE_DAYS, yearOf, type Support } from './support';
import type { ThingSummary } from './summary';
import { traceRecord, type TraceResult } from './trace';

export interface ThingsCounts {
  things: Record<HistoryKind, number>;
  /** By `<kind> <event>`, the events resolved at each support. */
  events: Record<string, Record<Support, number>>;
  /** By `<kind> <event>`, the things of the kind with no such event. */
  absent: Record<string, number>;
  unused: Record<UnusedReason, number>;
  /** By contradictions row id. */
  contradicted: Record<string, number>;
  notHomes: {
    things: number;
    asked: number;
    notAsked: number;
    leftOut: number;
    bar: number | null;
  };
  /** Permit-desk permits of type 3 or 8 with one of the two counts blank, read as no alteration. */
  blankCountAlterations: number;
  /** Things with a lot id the lots step could not match to today's. */
  unmatchedLotThings: number;
  /** Claims listed unused as before the inspections' coverage. */
  beforeCoverage: number;
  /**
   * The State's rows (a row is a source and its row key, over hcd-apr-table-a and -a2), those with
   * a claim about a permit, case or building (`joined`) and those by the subject's type, and the
   * distinct subjects the rows are about, all and joined.
   */
  state: {
    rows: number;
    joined: number;
    bySubject: Record<string, number>;
    subjects: number;
    subjectsJoined: number;
  };
  /**
   * The State's permit day against the permit desk's, over `permits`: the permits with a State
   * BP_ISSUE_DT1 day and a desk first construction document or issued day. These are counters,
   * not a partition: `cityFirstDocument` + `noCityFirstDocument` = `permits`;
   * `matchFirstDocument` (a State day within 31 days of a desk first-construction-document day)
   * is of `cityFirstDocument`, and its share is the spec's 80% bar; `matchIssuedNoFirstDocument`
   * (a State day within 31 days of the desk issued day) is of `noCityFirstDocument`, the permits
   * the first-document day does not speak for; `cityIssued` and `matchIssued` are counted over all
   * permits, either way, so `matchIssued` / `cityIssued` mixes both; `neither` matches no day.
   */
  stateDay: {
    permits: number;
    cityFirstDocument: number;
    matchFirstDocument: number;
    noCityFirstDocument: number;
    cityIssued: number;
    matchIssued: number;
    matchIssuedNoFirstDocument: number;
    neither: number;
  };
  /**
   * Homes on the certificates of buildings: each certificate's own homes figure, summed by the
   * year of that certificate's day.
   */
  certificateHomesByYear: Record<string, number>;
  /**
   * Homes of buildings with no City certificate homes figure, from the State's certificate row
   * (the first certificate's homes where it picked that row), by the year of that row's day.
   */
  stateRowHomesByYear: Record<string, number>;
  /**
   * Buildings with a certificate (a `certificate` or `first-certificate` event), and how many of
   * them carry a homes figure on a certificate, in all; and by year, the buildings with a
   * certificate whose own day is in that year (a building counts in every year it has one; a
   * building with only a first-certificate event counts in its day's year) and those among them
   * whose certificate of that year carries a homes figure, or, where the City gives none, whose
   * State row does. `withHomes` in all counts a building carrying homes either way.
   */
  certificates: {
    buildings: number;
    withHomes: number;
    byYear: Record<string, { buildings: number; withHomes: number }>;
  };
  /**
   * Buildings with no City `certificate` homes figure whose `first-certificate` homes figure is
   * the State's certificate row, and those homes. They are not in `certificateHomesByYear`.
   */
  stateOnlyCertificates: { buildings: number; homes: number };
  /**
   * Buildings whose certificate homes sum above their permitted homes (both figures given), and
   * the total excess. Some are stale permit counts, some are units certified twice.
   */
  certificatesOverPermitted: { buildings: number; excess: number };
  /** Things with a claim listed unused as before the inspections' coverage. */
  beforeCoverageThings: number;
  /** Homes permitted by a building, summed by the year it was authorised. */
  permittedHomesByYear: Record<string, number>;
}

export interface ThingsOutput {
  events: DerivedItem[];
  figures: DerivedItem[];
  things: DerivedItem[];
  sites: DerivedItem[];
  counts: ThingsCounts;
  trace: TraceResult;
  /** Each thing's items by thing key, for the projects step. */
  summaries: Map<string, ThingSummary>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const STATE_SOURCES: readonly string[] = ['hcd-apr-table-a', 'hcd-apr-table-a2'];
const STATE_SOURCE = 'hcd-apr-table-a2';
const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** The days of the claims that state `event` in `field` of `sources`, plausible ones only. */
function daysOf(
  claims: HeldClaim[],
  sources: readonly string[],
  event: string,
  field: string
): number[] {
  const out: number[] = [];
  for (const c of claims)
    if (
      !c.implausible &&
      c.event === event &&
      c.field === field &&
      sources.includes(c.source) &&
      c.when &&
      'day' in c.when
    )
      out.push(dayNumber(c.when.day));
  return out;
}
const near = (state: number[], city: number[]): boolean =>
  state.some((s) => city.some((c) => Math.abs(s - c) <= AGREE_DAYS));

/** The State permit day against the permit desk's two days; see `ThingsCounts.stateDay`. */
export function stateDayCounts(things: Iterable<ThingClaims>): ThingsCounts['stateDay'] {
  const counts = {
    permits: 0,
    cityFirstDocument: 0,
    matchFirstDocument: 0,
    noCityFirstDocument: 0,
    cityIssued: 0,
    matchIssued: 0,
    matchIssuedNoFirstDocument: 0,
    neither: 0
  };
  for (const t of things) {
    const state = daysOf(t.claims, [STATE_SOURCE], 'issued', 'BP_ISSUE_DT1');
    if (state.length === 0) continue;
    const first = daysOf(
      t.claims,
      PERMIT_DESK_SOURCES,
      'first-construction-document',
      'first_construction_document_date'
    );
    const issued = daysOf(t.claims, PERMIT_DESK_SOURCES, 'issued', 'issued_date');
    if (first.length === 0 && issued.length === 0) continue;
    counts.permits++;
    const matchFirst = near(state, first);
    const matchIssued = near(state, issued);
    if (first.length > 0) counts.cityFirstDocument++;
    else counts.noCityFirstDocument++;
    if (issued.length > 0) counts.cityIssued++;
    if (matchFirst) counts.matchFirstDocument++;
    if (matchIssued) counts.matchIssued++;
    if (first.length === 0 && matchIssued) counts.matchIssuedNoFirstDocument++;
    if (!matchFirst && !matchIssued) counts.neither++;
  }
  return counts;
}

/** A permit-desk permit of type 3 or 8 whose existing or proposed count is given and the other blank. */
function hasBlankCount(t: ThingClaims): boolean {
  return t.claims.some(
    (c) =>
      PERMIT_DESK_SOURCES.includes(c.source) &&
      (c.values.permitType === '3' || c.values.permitType === '8') &&
      (c.figures.existingHomes === undefined) !== (c.figures.proposedHomes === undefined)
  );
}

interface Loaded {
  things: Map<string, ThingClaims>;
  wanted: ReturnType<typeof notHomesWanted>;
  state: ThingsCounts['state'];
}

/** The evidence in one pass: the held claims by thing, the not-homes requests and the State's rows. */
function load(dataDir: string, table: ReturnType<typeof readHistoryRules>['notHomes']): Loaded {
  const rows = new Set<string>();
  const joinedRows = new Map<string, string>();
  const subjects = new Set<string>();
  const joinedSubjects = new Set<string>();
  const { index, things } = loadThings(dataDir, (c) => {
    if (!STATE_SOURCES.includes(c.row.source)) return;
    const row = `${c.row.source}#${c.row.key}`;
    const subject = `${c.about.type}:${c.about.id}`;
    rows.add(row);
    subjects.add(subject);
    if (c.about.type === 'permit' || c.about.type === 'case' || c.about.type === 'building') {
      if (!joinedRows.has(row)) joinedRows.set(row, c.about.type);
      joinedSubjects.add(subject);
    }
  });
  const wanted = notHomesWanted(index, things, table);
  const bySubject: Record<string, number> = {};
  for (const type of joinedRows.values()) bySubject[type] = (bySubject[type] ?? 0) + 1;
  return {
    things,
    wanted,
    state: {
      rows: rows.size,
      joined: joinedRows.size,
      bySubject,
      subjects: subjects.size,
      subjectsJoined: joinedSubjects.size
    }
  };
}

/**
 * Resolves every thing the committed evidence holds a claim about, once, and makes the things',
 * events', figures' and sites' items, traced against the claims. Reads the evidence, lots and
 * not-homes answers under `dataDir` and the rule tables under `repoRoot`.
 */
export function runThings(repoRoot: string, dataDir: string): ThingsOutput {
  const rules = readHistoryRules(repoRoot);
  const { things, wanted, state } = load(dataDir, rules.notHomes);
  const lots = readLotHows(dataDir);
  const { leftOut, asked, notAsked } = leftOutFigures(
    wanted,
    readNotHomes(dataDir),
    rules.notHomes
  );

  const keys = [...things.keys()].sort(cmp);
  const histories: ThingHistory[] = [];
  const rows: { t: ThingClaims; items: DerivedItem[] }[] = [];
  const summaries = new Map<string, ThingSummary>();
  const out: Pick<ThingsOutput, 'events' | 'figures' | 'things'> = {
    events: [],
    figures: [],
    things: []
  };
  const counts: ThingsCounts = {
    things: Object.fromEntries(HISTORY_KINDS.map((k) => [k, 0])) as Record<HistoryKind, number>,
    events: {},
    absent: {},
    unused: Object.fromEntries(UNUSED_REASONS.map((r) => [r, 0])) as Record<UnusedReason, number>,
    contradicted: {},
    notHomes: { things: wanted.length, asked, notAsked, leftOut: 0, bar: rules.notHomes.bar },
    blankCountAlterations: 0,
    unmatchedLotThings: 0,
    beforeCoverage: 0,
    state,
    stateDay: stateDayCounts(things.values()),
    certificateHomesByYear: {},
    stateRowHomesByYear: {},
    certificates: { buildings: 0, withHomes: 0, byYear: {} },
    stateOnlyCertificates: { buildings: 0, homes: 0 },
    certificatesOverPermitted: { buildings: 0, excess: 0 },
    beforeCoverageThings: 0,
    permittedHomesByYear: {}
  };
  const add = (into: Record<string, number>, year: string, n: number): void => {
    into[year] = (into[year] ?? 0) + n;
  };
  for (const key of keys) {
    const t = things.get(key)!;
    const h = resolveThing(t, rules, lots, leftOut);
    const items = thingItems(h, rules);
    histories.push(h);
    rows.push({ t, items });
    const { entry } = h;
    counts.things[entry.kind]++;
    if (entry.kind === 'unresolved' && hasBlankCount(t)) counts.blankCountAlterations++;
    if (entry.unmatchedLots.length > 0) counts.unmatchedLotThings++;
    if (entry.contradicted) add(counts.contradicted, entry.contradicted, 1);
    for (const e of h.events) {
      const by = (counts.events[`${entry.kind} ${e.event}`] ??= {
        conflicting: 0,
        corroborated: 0,
        single: 0
      });
      by[e.support]++;
    }
    for (const row of rules.events.rows)
      if (row.kind === entry.kind && !h.events.some((e) => e.event === row.event))
        add(counts.absent, `${row.kind} ${row.event}`, 1);
    if (entry.kind === 'building') {
      const authorised = h.events.find((e) => e.event === 'authorised');
      for (const f of h.figures) {
        if (f.figure === 'homes' && f.event === 'certificate' && f.when)
          add(counts.certificateHomesByYear, String(yearOf(f.when)), f.value);
        if (f.figure === 'homesPermitted' && authorised)
          add(counts.permittedHomesByYear, String(yearOf(authorised.when)), f.value);
      }
    }
    if (entry.kind === 'building') {
      const certificates = h.events.filter((e) => e.event === 'certificate');
      const firsts = h.events.filter((e) => e.event === 'first-certificate');
      const homes = h.figures.filter((f) => f.figure === 'homes' && f.event === 'certificate');
      // The certificates' own days; a building with only the first-certificate view has its day.
      const state =
        homes.length > 0
          ? undefined
          : h.figures.find(
              (f) =>
                f.figure === 'homes' &&
                f.event === 'first-certificate' &&
                f.picked.startsWith('hcd-apr-table-a2#')
            );
      const days = certificates.length > 0 ? certificates : firsts;
      if (days.length > 0) {
        counts.certificates.buildings++;
        if (homes.length > 0 || state) counts.certificates.withHomes++;
        const carrying = new Set(homes.flatMap((f) => (f.when ? [String(yearOf(f.when))] : [])));
        if (state?.when) carrying.add(String(yearOf(state.when)));
        const years = new Set(days.map((e) => String(yearOf(e.when))));
        for (const year of carrying) years.add(year);
        for (const year of years) {
          const by = (counts.certificates.byYear[year] ??= { buildings: 0, withHomes: 0 });
          by.buildings++;
          if (carrying.has(year)) by.withHomes++;
        }
      }
      if (homes.length === 0) {
        if (state) {
          counts.stateOnlyCertificates.buildings++;
          counts.stateOnlyCertificates.homes += state.value;
          if (state.when) add(counts.stateRowHomesByYear, String(yearOf(state.when)), state.value);
        }
      } else {
        const permitted = h.figures.find((f) => f.figure === 'homesPermitted');
        const total = homes.reduce((n, f) => n + f.value, 0);
        if (permitted && total > permitted.value) {
          counts.certificatesOverPermitted.buildings++;
          counts.certificatesOverPermitted.excess += total - permitted.value;
        }
      }
    }
    if ((entry.unused.get('before-coverage') ?? []).length > 0) counts.beforeCoverageThings++;
    const thing = items.find((i) => i.event === 'history-thing')!;
    const events = items.filter((i) => i.event === 'history-event');
    const figures = items.filter((i) => i.event === 'history-figure');
    out.events.push(...events);
    out.figures.push(...figures);
    out.things.push(thing);
    summaries.set(key, { thing, events, figures });
  }

  const sites = sitesOf(histories).map(siteItem);
  const trace = traceRecord({ things: rows, upper: sites, rules, leftOutFigures: leftOut });
  for (const reason of UNUSED_REASONS) counts.unused[reason] = trace.unused[reason];
  counts.beforeCoverage = trace.unused['before-coverage'];
  counts.notHomes.leftOut = trace.leftOutFigures;
  return { ...out, sites, counts, trace, summaries };
}
