import type { Claim, DerivedItem } from '../lib/claim';
import { allClaims, readEvidenceManifest } from '../lib/evidence';
import { buildIndex } from '../group/things';
import { readLots } from '../lots/run';
import { gather, type HeldClaim, type ThingClaims } from './gather';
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
  /** The State's subjects (distinct), those that are a thing, and those by subject type. */
  state: { rows: number; joined: number; bySubject: Record<string, number> };
  /**
   * Permits with a State BP_ISSUE_DT1 day and a permit desk day: `cityFirstDocument` have the
   * desk's first construction document day and `matchFirstDocument` of them are within 31 days of
   * it; `noCityFirstDocument` have none; `matchIssued` are within 31 days of the desk's issued
   * day; `neither` match neither day.
   */
  stateDay: {
    rows: number;
    cityFirstDocument: number;
    matchFirstDocument: number;
    noCityFirstDocument: number;
    matchIssued: number;
    neither: number;
  };
  /** Homes at the first certificate of a building, summed by the year of the day. */
  firstCertificateHomesByYear: Record<string, number>;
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
const BATCH = 20_000;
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

/** The State permit day against the permit desk's two days, over every thing both date. */
export function stateDayCounts(things: Iterable<ThingClaims>): ThingsCounts['stateDay'] {
  const counts = {
    rows: 0,
    cityFirstDocument: 0,
    matchFirstDocument: 0,
    noCityFirstDocument: 0,
    matchIssued: 0,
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
    counts.rows++;
    const matchFirst = near(state, first);
    const matchIssued = near(state, issued);
    if (first.length > 0) counts.cityFirstDocument++;
    else counts.noCityFirstDocument++;
    if (matchFirst) counts.matchFirstDocument++;
    if (matchIssued) counts.matchIssued++;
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

/** The evidence in one pass: the held claims by thing, the not-homes requests and the State's subjects. */
function load(dataDir: string, table: ReturnType<typeof readHistoryRules>['notHomes']): Loaded {
  readEvidenceManifest(dataDir);
  const things = new Map<string, ThingClaims>();
  const stateSubjects = new Set<string>();
  let batch: Claim[] = [];
  const flush = (): void => {
    for (const [key, t] of gather(batch)) {
      const have = things.get(key);
      if (have) have.claims.push(...t.claims);
      else things.set(key, t);
    }
    batch = [];
  };
  function* feed(): Generator<Claim> {
    for (const c of allClaims(dataDir)) {
      if (STATE_SOURCES.includes(c.row.source)) stateSubjects.add(`${c.about.type}:${c.about.id}`);
      batch.push(c);
      if (batch.length >= BATCH) flush();
      yield c;
    }
  }
  const index = buildIndex(feed(), readLots(dataDir));
  flush();
  for (const t of things.values()) t.claims.sort((a, b) => cmp(a.id, b.id));
  const wanted = notHomesWanted(index, things, table);
  const bySubject: Record<string, number> = {};
  let joined = 0;
  for (const s of stateSubjects) {
    const type = s.slice(0, s.indexOf(':'));
    if (type !== 'permit' && type !== 'case' && type !== 'building') continue;
    joined++;
    bySubject[type] = (bySubject[type] ?? 0) + 1;
  }
  return { things, wanted, state: { rows: stateSubjects.size, joined, bySubject } };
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
    firstCertificateHomesByYear: {},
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
        if (f.figure === 'homes' && f.event === 'first-certificate' && f.when)
          add(counts.firstCertificateHomesByYear, String(yearOf(f.when)), f.value);
        if (f.figure === 'homesPermitted' && authorised)
          add(counts.permittedHomesByYear, String(yearOf(authorised.when)), f.value);
      }
    }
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
