import type { Ground, ImageSource, Work } from '../imagery/files';
import type { Claim, DerivedItem } from '../lib/claim';
import { thingKey, type Index } from '../group/things';
import type { HeldClaim, ThingClaims } from './gather';
import {
  imageryItems,
  type ImageryCounts,
  type ImagerySiteInput,
  type PartnerCheckClaim
} from './imagery-items';
import { loadThings } from './load';
import { HISTORY_KINDS, PERMIT_DESK_SOURCES, type HistoryKind } from './kinds';
import { readLotHows } from './lot-hows';
import { newStructureWanted, readHandReadStructure, readNewStructure } from './new-structure';
import { leftOutFigures, notHomesWanted, readNotHomes } from './not-homes';
import { resolveThing, thingItems, type ThingHistory } from './resolve';
import { readHistoryRules, UNUSED_REASONS, type UnusedReason } from './rules';
import { siteItem, sitesOf } from './site';
import { markNewStructure } from './thing';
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
  /**
   * The alterations asked whether they put up a new structure, those with a stored answer to their
   * current request and those with none, the distinct lots they are asked on, and the bar. Of the
   * asked: `byHandRead` decided by a hand-read yes or no (`newByHandRead` of them yes), `byBar`
   * by the answer at the bar (`newAtBar` of them drawn as new). `handReadNotAsked`: the
   * hand-read permits that are no asked alteration, sorted; their reading decides nothing.
   */
  newStructure: {
    wanted: number;
    answered: number;
    unanswered: number;
    lots: number;
    newAtBar: number;
    bar: number | null;
    byHandRead: number;
    byBar: number;
    newByHandRead: number;
    handReadNotAsked: string[];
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
   * BP_ISSUE_DT1 day and a desk first construction document or issued day.
   * `cityFirstDocument` + `noCityFirstDocument` = `permits`. `matchFirstDocument` (a State day
   * within 31 days of a desk first-construction-document day) is of `cityFirstDocument`, and its
   * share is the spec's 80% bar; `matchIssuedNoFirstDocument` (a State day within 31 days of the
   * desk issued day) is of `noCityFirstDocument`, the permits whose authorised day the issued day
   * stands in for: the evidence for that rule. `neither` matches neither desk day, over `permits`.
   */
  stateDay: {
    permits: number;
    cityFirstDocument: number;
    matchFirstDocument: number;
    noCityFirstDocument: number;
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
  /** The image readings, their events and the partner's verdicts (one on no site not compared). */
  imagery: ImageryCounts;
}

export interface ThingsOutput {
  events: DerivedItem[];
  figures: DerivedItem[];
  things: DerivedItem[];
  sites: DerivedItem[];
  /** A site item per imaged site, and the image event items of its buildings. */
  imagerySites: DerivedItem[];
  imageryEvents: DerivedItem[];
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
    if (matchFirst) counts.matchFirstDocument++;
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

/** The three imagery sources: readings, documents and the partner's verdicts. */
const IMAGERY_SOURCES: readonly string[] = [
  'hand-imagery',
  'hand-site-documents',
  'hand-partner-checks'
];
const names = (text: string | undefined): string[] =>
  text === undefined || text === '' ? [] : text.split(',');
/** A building as a reading or document names it: a permit number, or a thing key already. */
const buildingKey = (name: string): string =>
  name.includes(':') ? name : thingKey({ type: 'permit', id: name });

/**
 * The sites the imagery claims make: each site's lots and buildings from its readings' values,
 * or for a site known only from documents, the buildings those documents name; its readings,
 * documents and the verdicts on its lots. A verdict joins the first site by id whose lots hold
 * one of its lots; one that joins none is in `unsited`. Sites in order of their id.
 */
export function imagerySiteInputs(claims: Claim[]): {
  sites: ImagerySiteInput[];
  unsited: PartnerCheckClaim[];
} {
  const bySite = new Map<string, ImagerySiteInput>();
  const siteOf = (id: string): ImagerySiteInput => {
    let s = bySite.get(id);
    if (!s) {
      s = { site: id, lots: [], buildings: [], readings: [], documents: [], checks: [] };
      bySite.set(id, s);
    }
    return s;
  };
  const addAll = (into: string[], more: string[]): void => {
    for (const x of more) if (!into.includes(x)) into.push(x);
  };
  const fromDocuments = new Map<string, string[]>();
  const checks: PartnerCheckClaim[] = [];
  for (const c of claims) {
    const v = c.values;
    const named = v.buildings === undefined ? null : names(v.buildings);
    if (c.event === 'image-reading') {
      const s = siteOf(v.site);
      addAll(s.lots, names(v.lots));
      addAll(s.buildings, names(v.siteBuildings).map(buildingKey));
      s.readings.push({
        claim: c.id,
        when: c.when,
        rawWhen: c.rawWhen,
        source: v.source as ImageSource,
        ground: v.ground as Ground,
        work: v.work as Work,
        buildings: named
      });
    } else if (c.event === 'site-document') {
      const s = siteOf(v.site);
      addAll(s.lots, names(v.lots));
      const held = fromDocuments.get(v.site) ?? [];
      addAll(held, (named ?? []).map(buildingKey));
      fromDocuments.set(v.site, held);
      s.documents.push({
        claim: c.id,
        when: c.when,
        rawWhen: c.rawWhen,
        stated: v.stated as ImagerySiteInput['documents'][number]['stated'],
        buildings: named
      });
    } else if (c.event === 'site-check')
      checks.push({
        claim: c.id,
        thing: v.thing,
        verdict: v.verdict as PartnerCheckClaim['verdict'],
        restsOn: v.restsOn,
        lots: names(v.lots)
      });
  }
  const sites = [...bySite.values()].sort((a, b) => cmp(a.site, b.site));
  for (const s of sites) {
    if (s.readings.length === 0) s.buildings = fromDocuments.get(s.site) ?? [];
    s.lots.sort(cmp);
  }
  const unsited: PartnerCheckClaim[] = [];
  for (const check of checks) {
    const site = sites.find((s) => s.lots.some((lot) => check.lots.includes(lot)));
    if (site) site.checks.push(check);
    else unsited.push(check);
  }
  return { sites, unsited };
}

interface Loaded {
  index: Index;
  things: Map<string, ThingClaims>;
  wanted: ReturnType<typeof notHomesWanted>;
  state: ThingsCounts['state'];
  /** The claims of the three imagery sources. */
  imagery: Claim[];
}

/** The evidence in one pass: the held claims by thing, the not-homes requests and the State's rows. */
function load(dataDir: string, table: ReturnType<typeof readHistoryRules>['notHomes']): Loaded {
  const rows = new Set<string>();
  const joinedRows = new Map<string, string>();
  const subjects = new Set<string>();
  const joinedSubjects = new Set<string>();
  const imagery: Claim[] = [];
  const { index, things } = loadThings(dataDir, (c) => {
    if (IMAGERY_SOURCES.includes(c.row.source)) imagery.push(c);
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
    index,
    things,
    wanted,
    imagery,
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
 * events', figures' and sites' items, traced against the claims. Reads the evidence, lots,
 * not-homes and new-structure answers under `dataDir`, and the rule tables and the hand-read
 * alterations under `repoRoot`.
 */
export function runThings(repoRoot: string, dataDir: string): ThingsOutput {
  const rules = readHistoryRules(repoRoot);
  const { index, things, wanted, state, imagery } = load(dataDir, rules.notHomes);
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
  const counts: Omit<ThingsCounts, 'imagery'> = {
    things: Object.fromEntries(HISTORY_KINDS.map((k) => [k, 0])) as Record<HistoryKind, number>,
    events: {},
    absent: {},
    unused: Object.fromEntries(UNUSED_REASONS.map((r) => [r, 0])) as Record<UnusedReason, number>,
    contradicted: {},
    notHomes: { things: wanted.length, asked, notAsked, leftOut: 0, bar: rules.notHomes.bar },
    newStructure: {
      wanted: 0,
      answered: 0,
      unanswered: 0,
      lots: 0,
      newAtBar: 0,
      bar: rules.newStructure.bar,
      byHandRead: 0,
      byBar: 0,
      newByHandRead: 0,
      handReadNotAsked: []
    },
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

  // An asked alteration's thing item takes its answer, asked of these very items.
  const structure = newStructureWanted({
    index,
    things,
    thingItems: out.things,
    figureItems: out.figures,
    table: rules.newStructure
  });
  const structureAnswers = readNewStructure(dataDir);
  const handRead = new Map(readHandReadStructure(repoRoot).map((c) => [c.thing, c.newStructure]));
  const structureAsked = new Set(structure.map((w) => w.thing));
  const answered = new Map<string, DerivedItem>();
  const handReadAsked = new Map<string, 'yes' | 'no' | 'unsure'>();
  for (const w of structure) {
    const answer = structureAnswers.get(w.hash);
    const hand = handRead.get(w.thing);
    if (hand) handReadAsked.set(w.thing, hand);
    if (answer) answered.set(w.thing, answer);
    const thing = summaries.get(w.thing)!.thing;
    markNewStructure(thing, answer?.figures.newStructure ?? null, rules.newStructure.bar, hand);
    const yes = thing.values.newStructure === 'yes';
    if (thing.values.newStructureBy === 'hand-read') {
      counts.newStructure.byHandRead++;
      if (yes) counts.newStructure.newByHandRead++;
    } else if (thing.values.newStructureBy === 'bar') {
      counts.newStructure.byBar++;
      if (yes) counts.newStructure.newAtBar++;
    }
  }
  counts.newStructure.handReadNotAsked = [...handRead.keys()]
    .filter((k) => !structureAsked.has(k))
    .sort(cmp);
  counts.newStructure.wanted = structure.length;
  counts.newStructure.answered = answered.size;
  counts.newStructure.unanswered = structure.length - answered.size;
  counts.newStructure.lots = new Set(structure.flatMap((w) => w.lots)).size;

  const sites = sitesOf(histories).map(siteItem);
  const { sites: imaged, unsited } = imagerySiteInputs(imagery);
  const made = imageryItems({
    sites: imaged,
    histories: new Map(histories.map((h) => [h.entry.key, h])),
    table: rules.imagery
  });
  made.counts.partner.notCompared += unsited.length;
  const trace = traceRecord({
    things: rows,
    upper: sites,
    rules,
    leftOutFigures: leftOut,
    newStructure: { answers: answered, bar: rules.newStructure.bar, hand: handReadAsked },
    imagery: { claims: imagery, siteItems: made.siteItems, eventItems: made.eventItems }
  });
  for (const reason of UNUSED_REASONS) counts.unused[reason] = trace.unused[reason];
  counts.beforeCoverage = trace.unused['before-coverage'];
  counts.notHomes.leftOut = trace.leftOutFigures;
  return {
    ...out,
    sites,
    imagerySites: made.siteItems,
    imageryEvents: made.eventItems,
    counts: { ...counts, imagery: made.counts },
    trace,
    summaries
  };
}
