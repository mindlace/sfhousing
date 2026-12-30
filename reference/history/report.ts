import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Claim, DerivedItem } from '../lib/claim';
import { allClaims } from '../lib/evidence';
import { readBucket } from '../lib/store';
import { readProjectsManifest, readThingsManifest, thingsDir } from './store';
import type { HistoryProjectsManifest, HistoryThingsManifest } from './store';
import type { ThingsFolder } from './output';
import type { Support } from './support';
import {
  imageryLines,
  imageryNote,
  imageryReportData,
  type ImageryReportData
} from './imagery-report';
import { readHistoryRules } from './rules';
import { spaceReportData, spaceSections, type SpaceReportData } from './space-report';

/**
 * The report `history` prints: counts and shares each stated with the count it is over, and two
 * yearly tables beside the City's own totals, never blended. Reads the written history; it is
 * not on either history key.
 */

const SUPPORTS: readonly Support[] = ['single', 'corroborated', 'conflicting'];
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The City's yearly totals: the Housing Inventory's completed and authorized homes, the Census's permitted homes. */
export interface CityYear {
  year: number;
  /** hi-completed-new: Units Completed from New Construction. */
  housingInventoryCompleted?: number;
  /** hi-net-authorized: Net Units Authorized for Construction. */
  housingInventoryAuthorized?: number;
  /** census-bps-new-private-authorised: homes of every size class, summed. */
  censusHomes?: number;
}

/** The City's yearly totals from the claims of the two sources that hold them, by year. */
export function cityTotalsOf(claims: Iterable<Claim>): CityYear[] {
  const byYear = new Map<number, CityYear>();
  const of = (year: number): CityYear => {
    let row = byYear.get(year);
    if (!row) byYear.set(year, (row = { year }));
    return row;
  };
  for (const c of claims) {
    if (c.event !== 'yearly-total' || !c.when || !('year' in c.when)) continue;
    const homes = c.figures.homes;
    if (homes === undefined) continue;
    const definition = c.values.definition;
    if (definition === 'hi-completed-new')
      of(c.when.year).housingInventoryCompleted =
        (of(c.when.year).housingInventoryCompleted ?? 0) + homes;
    else if (definition === 'hi-net-authorized')
      of(c.when.year).housingInventoryAuthorized =
        (of(c.when.year).housingInventoryAuthorized ?? 0) + homes;
    else if (definition === 'census-bps-new-private-authorised')
      of(c.when.year).censusHomes = (of(c.when.year).censusHomes ?? 0) + homes;
  }
  return [...byYear.values()].sort((a, b) => a.year - b.year);
}

/**
 * The lots with a demolition completed on a day, and the buildings dated after it, from the site
 * items alone, by days, never by the site's order (a building with no work began or authorised
 * day is placed by its first day, which can fall before the demolition's completion). Where a
 * lot has several demolitions completed on a day, the earliest of those days counts. A building's
 * events here are those the site item carries: work began, first certificate, permit completed.
 * After is strictly later; a building event on the demolition's own day is not after it. A
 * building event with only a year is after only when its year is later than the day's year.
 */
export interface ClearedSites {
  /** Lots with a demolition that has a completed day. */
  withDemolition: number;
  /** Of those, lots with a building that has any event dated after that day. */
  buildingAfter: number;
  /** Of those, lots with a building whose work began after that day. */
  buildingBeganAfter: number;
  /** Of those, lots with a building whose first certificate is after that day. */
  buildingCertificateAfter: number;
  /**
   * Of those, lots with a building and no building event after that day: every dated event of
   * each building on or before it (a building with none of the three events counts here).
   */
  buildingsNotAfter: number;
  /** Of those, lots with no building at all. */
  noBuilding: number;
}

interface SiteThingRead {
  kind: string;
  events: { event: string; when: { day: string } | { year: number } }[];
}

/** Whether `when` is after `day`: a day strictly later, a year only when a later year. */
const isAfter = (when: SiteThingRead['events'][number]['when'], day: string): boolean =>
  'day' in when ? when.day > day : when.year > Number(day.slice(0, 4));

export function clearedSites(sites: Iterable<DerivedItem>): ClearedSites {
  const out: ClearedSites = {
    withDemolition: 0,
    buildingAfter: 0,
    buildingBeganAfter: 0,
    buildingCertificateAfter: 0,
    buildingsNotAfter: 0,
    noBuilding: 0
  };
  for (const site of sites) {
    const order = JSON.parse(site.values.order) as SiteThingRead[];
    const days = order
      .filter((t) => t.kind === 'demolition')
      .flatMap((t) => t.events)
      .flatMap((e) => (e.event === 'permit-completed' && 'day' in e.when ? [e.when.day] : []))
      .sort();
    if (days.length === 0) continue;
    const cleared = days[0];
    out.withDemolition++;
    const buildings = order.filter((t) => t.kind === 'building');
    const after = (t: SiteThingRead, event?: string): boolean =>
      t.events.some((e) => (event === undefined || e.event === event) && isAfter(e.when, cleared));
    if (buildings.length === 0) out.noBuilding++;
    else if (buildings.some((t) => after(t))) out.buildingAfter++;
    else out.buildingsNotAfter++;
    if (buildings.some((t) => after(t, 'work-began'))) out.buildingBeganAfter++;
    if (buildings.some((t) => after(t, 'first-certificate'))) out.buildingCertificateAfter++;
  }
  return out;
}

/** The figures' support, by figure name. */
export function figureSupport(
  figures: Iterable<DerivedItem>
): Record<string, Record<Support, number>> {
  const out: Record<string, Record<Support, number>> = {};
  for (const f of figures) {
    const by = (out[f.values.figure] ??= { single: 0, corroborated: 0, conflicting: 0 });
    by[f.values.support as Support]++;
  }
  return out;
}

const sourceOf = (claimId: string): string => claimId.slice(0, claimId.indexOf('#'));

/**
 * Items whose `from` holds claims of two or more sources and whose support is not conflicting, by
 * `keyOf`. Support is computed over the same claims, so a non-conflicting item has days (events)
 * or values (figures) that agree. A source is the claim id's prefix before `#`.
 */
export function agreementOf(
  items: Iterable<DerivedItem>,
  keyOf: (item: DerivedItem) => string
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    if (item.values.support === 'conflicting') continue;
    if (new Set(item.from.map(sourceOf)).size < 2) continue;
    const key = keyOf(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** The catalogue's sources with their ways of measuring. */
export interface MeasureSource {
  id: string;
  measure: { default: string; byEvent?: Record<string, string> };
}

/** Each way of measuring and the sources that use it, from the catalogue. */
export function measureTable(sources: MeasureSource[]): { measure: string; sources: string }[] {
  const by = new Map<string, string[]>();
  const add = (measure: string, text: string): void => {
    by.set(measure, [...(by.get(measure) ?? []), text]);
  };
  for (const src of sources) {
    const events = Object.entries(src.measure.byEvent ?? {}).sort(([a], [b]) => cmp(a, b));
    add(
      src.measure.default,
      events.length > 0 ? `${src.id} (except ${events.map(([e]) => e).join(', ')})` : src.id
    );
    for (const [event, measure] of events) add(measure, `${src.id} (${event} only)`);
  }
  return [...by]
    .sort(([a], [b]) => cmp(a, b))
    .map(([measure, list]) => ({ measure, sources: list.sort(cmp).join(', ') }));
}

export interface ReportOptions {
  /** In tables, in place of plain lines. */
  markdown?: boolean;
  /** Every permit left out as unsure, in place of those nearest their bar. */
  unsure?: boolean;
}
export interface HistoryReportInput {
  things: HistoryThingsManifest['counts'];
  projects: HistoryProjectsManifest['counts'];
  trace: HistoryThingsManifest['trace'];
  figureSupport: Record<string, Record<Support, number>>;
  /** Items with claims of two or more sources and no conflict: events by `<kind> <event>`, figures by name. */
  agreement: { events: Record<string, number>; figures: Record<string, number> };
  measures: { measure: string; sources: string }[];
  sites: ClearedSites;
  imagery: ImageryReportData;
  /** Floor area and use; absent for a history written before it held any. */
  space?: SpaceReportData;
  cityTotals: CityYear[];
}

/** The input from the written history under `dataDir` and the evidence's two yearly sources. */
export function readReportInput(repoRoot: string, dataDir: string): HistoryReportInput {
  const things = readThingsManifest(dataDir);
  const projects = readProjectsManifest(dataDir);
  const items = (folder: ThingsFolder): Generator<DerivedItem> =>
    (function* () {
      for (const entry of things.files[folder] ?? [])
        yield* readBucket(join(thingsDir(dataDir), folder), entry) as DerivedItem[];
    })();
  return {
    things: things.counts,
    projects: projects.counts,
    trace: things.trace,
    figureSupport: figureSupport(items('figures')),
    agreement: {
      events: agreementOf(items('events'), (i) => i.rule.id.split('/').slice(2, 4).join(' ')),
      figures: agreementOf(items('figures'), (i) => i.values.figure)
    },
    measures: measureTable(
      (
        JSON.parse(readFileSync(join(repoRoot, 'reference/sources.json'), 'utf8')) as {
          sources: MeasureSource[];
        }
      ).sources
    ),
    sites: clearedSites(items('sites')),
    imagery: imageryReportData({
      repoRoot,
      counts: things.counts,
      siteItems: [...items('imagery-sites')],
      eventItems: [...items('imagery-events')],
      thingItems: [...items('things')],
      thingEvents: [...items('events')].filter((i) => i.event === 'history-event')
    }),
    ...(things.counts.space
      ? {
          space: spaceReportData(
            items('figures'),
            items('unsure'),
            readHistoryRules(repoRoot).space.bars
          )
        }
      : {}),
    cityTotals: cityTotalsOf(
      allClaims(dataDir, {
        sources: ['hand-housing-inventory-2025-table2', 'census-bps-place-annual']
      })
    )
  };
}

const share = (n: number, d: number): string =>
  d === 0 ? `${n} of 0` : `${n} of ${d} (${((100 * n) / d).toFixed(1)}%)`;

/** Rows of name, the three supports, their total and the items where two or more sources agree. */
function bySupport(
  rows: [string, Record<Support, number>][],
  agree: (name: string) => number
): string[][] {
  return rows.map(([name, by]) => [
    name,
    ...SUPPORTS.map((s) => String(by[s])),
    String(SUPPORTS.reduce((n, s) => n + by[s], 0)),
    String(agree(name))
  ]);
}

/** Events by name, summed over the kinds. */
function eventsByName(events: HistoryReportInput['things']['events']) {
  const out = new Map<string, Record<Support, number>>();
  for (const [key, by] of Object.entries(events)) {
    const name = key.slice(key.indexOf(' ') + 1);
    const sum = out.get(name) ?? { single: 0, corroborated: 0, conflicting: 0 };
    for (const s of SUPPORTS) sum[s] += by[s];
    out.set(name, sum);
  }
  return [...out].sort(([a], [b]) => cmp(a, b));
}

const num = (n: number | undefined): string => (n === undefined ? '-' : String(n));
const diff = (a: number | undefined, b: number | undefined): string =>
  a === undefined || b === undefined ? '-' : String(a - b);

/**
 * The report, in plain lines or, with `markdown`, in tables. The yearly tables print the
 * history's column and the City's columns apart, with the difference as its own column; nothing
 * is adjusted to the City's totals and a difference is not called an error. With `unsure` every
 * permit left out as unsure is listed.
 */
export function historyReport(o: HistoryReportInput & ReportOptions): string {
  const md = o.markdown === true;
  const lines: string[] = [];
  const section = (title: string, body: string[], note?: string): void => {
    lines.push(md ? `## ${title}` : title);
    if (md) lines.push('');
    if (note) lines.push(note, ...(md ? [''] : []));
    // In markdown a line that is not a table row is a bullet, so lines do not run together.
    lines.push(
      ...body.map((l) => (md && l !== '' && !l.startsWith('|') ? `- ${l}` : l)),
      ...(md ? [''] : [])
    );
  };
  const table = (headers: string[], rows: string[][]): string[] => {
    if (md)
      return [
        `| ${headers.join(' | ')} |`,
        `| ${headers.map(() => '---').join(' | ')} |`,
        ...rows.map((r) => `| ${r.join(' | ')} |`)
      ];
    const all = [headers, ...rows];
    const width = headers.map((_, i) => Math.max(...all.map((r) => r[i].length)));
    return all.map((r) =>
      r
        .map((c, i) => c.padEnd(width[i]))
        .join('  ')
        .trimEnd()
    );
  };
  const pairs = (rec: Record<string, number>, head: string): string[] =>
    table(
      [head, 'count'],
      Object.keys(rec)
        .sort(cmp)
        .map((k) => [k, String(rec[k])])
    );
  const t = o.things;
  const totalThings = Object.values(t.things).reduce((n, v) => n + v, 0);

  section('Things by kind', [
    ...pairs(t.things, 'kind'),
    ...(md ? [''] : []),
    `things ${totalThings}`
  ]);
  const agreeEvents = o.agreement.events;
  const agreeByName = (name: string): number =>
    Object.entries(agreeEvents)
      .filter(([k]) => k.slice(k.indexOf(' ') + 1) === name)
      .reduce((n, [, v]) => n + v, 0);
  const AGREE = 'two or more sources agree';
  section(
    'Events resolved, by event and support',
    [
      ...table(
        ['name', ...SUPPORTS, 'events', AGREE],
        bySupport(eventsByName(t.events), agreeByName)
      ),
      ...(md ? [''] : []),
      ...table(
        ['kind and event', ...SUPPORTS, 'events', AGREE],
        bySupport(
          Object.keys(t.events)
            .sort(cmp)
            .map((k) => [k, t.events[k]]),
          (k) => agreeEvents[k] ?? 0
        )
      ),
      ...(md ? [''] : []),
      ...table(
        ['way of measuring', 'sources'],
        o.measures.map((m) => [m.measure, m.sources])
      )
    ],
    "Corroborated needs two ways of measuring to agree. Sources that share a way of measuring count once. The permit desk can be corroborated by the State's report (authorised, the first certificate) and by Housing Production (the first certificate, a demolition's completed day); Planning by the State's report (application filed, entitlement approved). Every other event has one way of measuring, so it is single or conflicting. \"" +
      AGREE +
      '" counts the events whose claims come from two or more sources with no conflict among them (days within 31 days of each other); it is apart from the support columns.'
  );
  section(
    'Figures resolved, by figure and support',
    table(
      ['figure', ...SUPPORTS, 'figures', AGREE],
      bySupport(
        Object.keys(o.figureSupport)
          .sort(cmp)
          .map((k) => [k, o.figureSupport[k]]),
        (k) => o.agreement.figures[k] ?? 0
      )
    ),
    'Figures have no tolerance: two values at one event conflict, so the sources agree where their values are equal values. As for events, corroborated needs two ways of measuring with equal values.'
  );
  section(
    'Absent events, by kind and event',
    pairs(t.absent, 'kind and event'),
    'An event no claim dates is absent; no day is filled in.'
  );
  section('Unused claims, by reason', pairs(t.unused, 'reason'));
  section(
    'Contradicted things, by rule',
    Object.keys(t.contradicted).length === 0
      ? ['none']
      : pairs(t.contradicted, 'contradictions row')
  );
  if (o.space)
    for (const { title, body, note } of spaceSections(t, o.space, table, md ? [''] : [], o.unsure))
      section(title, body, note);
  const nh = t.notHomes;
  section('Not homes', [
    `things with a homes figure: ${nh.things}`,
    `asked: ${nh.asked}`,
    `not asked: ${nh.notAsked}`,
    `figures left out as not homes: ${nh.leftOut}`,
    `the bar: ${nh.bar === null ? 'none' : nh.bar}`
  ]);
  section('Alterations and lots', [
    `alterations with one count blank and no other figure: ${t.blankCountAlterations}`,
    `things whose only lots are unmatched: ${t.unmatchedLotThings} of ${totalThings}`,
    `things with a claim left absent as before the inspections' record: ${share(t.beforeCoverageThings, totalThings)}`,
    `claims left absent as before the inspections' record: ${t.beforeCoverage}`
  ]);
  section('The State rows joined', [
    `rows ${t.state.rows}, joined to a permit, case or building ${share(t.state.joined, t.state.rows)}`,
    ...Object.keys(t.state.bySubject)
      .sort(cmp)
      .map((k) => `joined rows about a ${k}: ${t.state.bySubject[k]} of ${t.state.joined}`),
    `distinct subjects ${t.state.subjects}, joined ${share(t.state.subjectsJoined, t.state.subjects)}`
  ]);
  const d = t.stateDay;
  const bar =
    d.cityFirstDocument === 0
      ? 'no permit to hold to the bar'
      : d.matchFirstDocument * 5 >= d.cityFirstDocument * 4
        ? 'pass'
        : 'fail';
  section(
    'The State permit day against the City desk',
    [
      `permits with a State day and a desk first-construction-document or issued day: ${d.permits}`,
      `State day within 31 days of the first construction document day, over permits that have one: ${share(d.matchFirstDocument, d.cityFirstDocument)}; the bar is at least 80%: ${bar}`,
      `State day within 31 days of the issued day, over permits with no first construction document day: ${share(d.matchIssuedNoFirstDocument, d.noCityFirstDocument)}; the evidence for the issued day standing in as authorised where no first construction document is given`,
      `State day within 31 days of neither desk day, over all permits: ${share(d.neither, d.permits)}`
    ],
    "The second and third lines' denominators partition the permits by whether the City gives a first construction document day."
  );
  section('Pairs of new-building permits the groups join as same', [
    `pairs ${o.projects.samePermitPairs}`
  ]);
  const projectTotal = Object.values(o.projects.projects).reduce((n, v) => n + v, 0);
  section('Projects', [
    ...pairs(o.projects.projects, 'state'),
    ...(md ? [''] : []),
    ...pairs(o.projects.marks, 'mark'),
    ...(md ? [''] : []),
    `jobs of floor area and use: ${o.projects.jobs.all}; of several permits: ${o.projects.jobs.several}; permits bridged by a third: ${o.projects.jobs.bridged}`,
    `projects ${projectTotal}; entitled and permitted homes differ: ${share(o.projects.entitledDiffers, projectTotal)}`,
    `buildings whose certificates sum above their permitted homes: ${t.certificatesOverPermitted.buildings}, total excess ${t.certificatesOverPermitted.excess} homes (some are stale permit counts, some are units certified twice)`
  ]);
  const cs = o.sites;
  section(
    'Cleared sites',
    [
      `lots with a demolition completed on a day: ${cs.withDemolition} (on a lot with several, the earliest demolition's completed day)`,
      `a building with any event dated after that day: ${share(cs.buildingAfter, cs.withDemolition)}`,
      `a building whose work began after that day: ${share(cs.buildingBeganAfter, cs.withDemolition)}`,
      `a building whose first certificate is after that day: ${share(cs.buildingCertificateAfter, cs.withDemolition)}`,
      `buildings, every dated event of each on or before that day: ${share(cs.buildingsNotAfter, cs.withDemolition)}`,
      `no building: ${share(cs.noBuilding, cs.withDemolition)}`
    ],
    "Counted over lots by days, from the site items. A building's events here are its work began, first certificate and permit completed days; after is strictly later, a building event known only to a year counts as after only when its year is later than the demolition's year, and a building with none of them is on or before. The first, fifth and sixth lines after the count partition the lots; the second and third count within the first."
  );

  const years = (a: Record<string, number>, c: CityYear[], pick: (r: CityYear) => unknown) =>
    [
      ...new Set([
        ...Object.keys(a),
        ...c.filter((r) => pick(r) !== undefined).map((r) => String(r.year))
      ])
    ].sort(cmp);
  const city = new Map(o.cityTotals.map((r) => [String(r.year), r]));
  const certYears = [
    ...new Set([
      ...years(t.certificateHomesByYear, o.cityTotals, (r) => r.housingInventoryCompleted),
      ...Object.keys(t.stateRowHomesByYear)
    ])
  ].sort(cmp);
  const historyHomes = (y: string): number | undefined => {
    const parts = [t.certificateHomesByYear[y], t.stateRowHomesByYear[y]].filter(
      (n): n is number => n !== undefined
    );
    return parts.length === 0 ? undefined : parts.reduce((a, b) => a + b, 0);
  };
  const cov = t.certificates;
  const covYears = Object.keys(cov.byYear)
    .filter((y) => cov.byYear[y].withHomes > 0)
    .sort(cmp);
  // A year with history homes and no coverage entry is as thin as one with too few buildings.
  const thin = (y: string): boolean => {
    const c = cov.byYear[y];
    return c === undefined
      ? t.certificateHomesByYear[y] !== undefined
      : c.withHomes * 2 < c.buildings;
  };
  const thinYears = [
    ...new Set([...Object.keys(cov.byYear), ...Object.keys(t.certificateHomesByYear)])
  ]
    .filter(thin)
    .sort(cmp);
  section(
    'Homes on certificates, by year, beside the Housing Inventory',
    [
      ...table(
        [
          'year',
          "history, City: homes on buildings' certificates, each certificate's own units, by the year of that certificate",
          "history, State: the State's certificate row homes, for a building no City certificate gives homes, by the year of that row",
          'history: the two added',
          'Housing Inventory: units completed from new construction',
          'history sum minus Housing Inventory'
        ],
        certYears.map((y) => {
          const cityHomes = t.certificateHomesByYear[y];
          const state = t.stateRowHomesByYear[y];
          const mine = historyHomes(y);
          const theirs = city.get(y)?.housingInventoryCompleted;
          return [
            y,
            num(cityHomes),
            num(state),
            num(mine),
            num(theirs),
            thin(y) ? '-' : diff(mine, theirs)
          ];
        })
      ),
      ...(md ? [''] : []),
      `buildings with a certificate: ${cov.buildings}, of them with a homes figure on a certificate: ${share(cov.withHomes, cov.buildings)}`,
      thinYears.length === 0
        ? 'every year has a homes figure on at least half of its buildings with a certificate'
        : `no difference is printed for ${thinYears.join(', ')}: fewer than half of that year's buildings with a certificate carry a homes figure`,
      `buildings whose only certificate homes figure is the State's row are included above in their own column: ${t.stateOnlyCertificates.buildings} buildings, ${t.stateOnlyCertificates.homes} homes`,
      ...(md ? [''] : []),
      ...table(
        [
          'year of a certificate',
          'buildings with a certificate',
          'of them with a homes figure on a certificate',
          'share'
        ],
        covYears.length === 0
          ? []
          : Object.keys(cov.byYear)
              .filter((y) => y >= covYears[0])
              .sort(cmp)
              .map((y) => {
                const c = cov.byYear[y];
                return [
                  y,
                  String(c.buildings),
                  String(c.withHomes),
                  `${((100 * c.withHomes) / c.buildings).toFixed(1)}%`
                ];
              })
      )
    ],
    "A certificate's homes are that certificate's own units, not the building's running total: a building of 74 homes has certificates of 35, 12, 8, 10 and 1. The history has a certificate figure only where the unit-completions record holds one. Two tables, never blended: no column is a sum of another, nothing is adjusted to the City, and a difference is a comparison for a reader."
  );
  const permitYears = years(
    t.permittedHomesByYear,
    o.cityTotals,
    (r) => r.housingInventoryAuthorized ?? r.censusHomes
  );
  section('Homes permitted, by year, beside the Housing Inventory and the Census', [
    ...table(
      [
        'year',
        'history: homes permitted by a building, by the year it was authorised',
        'Housing Inventory: net units authorized for construction',
        'Census: new private homes authorised, all size classes',
        'history minus Housing Inventory',
        'history minus Census'
      ],
      permitYears.map((y) => {
        const mine = t.permittedHomesByYear[y];
        const row = city.get(y);
        return [
          y,
          num(mine),
          num(row?.housingInventoryAuthorized),
          num(row?.censusHomes),
          diff(mine, row?.housingInventoryAuthorized),
          diff(mine, row?.censusHomes)
        ];
      })
    ),
    ...(md ? [''] : []),
    "the history's column is gross (homes permitted by new buildings); the Housing Inventory's is net (units authorized after demolitions and alterations)"
  ]);
  section('Imagery', imageryLines(o.imagery, table, md ? [''] : []), imageryNote(o.imagery));
  section('The trace, from the run that wrote the files', [
    `things ${o.trace.things}, items ${o.trace.items}`,
    `claims ${o.trace.claims}, used ${o.trace.used}`,
    'unexplained 0',
    ...(md ? [''] : []),
    ...table(
      ['rule', 'items'],
      Object.keys(o.trace.itemsByRule)
        .sort(cmp)
        .map((k) => [k, String(o.trace.itemsByRule[k])])
    )
  ]);
  return lines.join('\n').replace(/\n+$/, '');
}

/** The report of the history written under `dataDir`. */
export function reportOf(repoRoot: string, dataDir: string, o: ReportOptions = {}): string {
  return historyReport({ ...readReportInput(repoRoot, dataDir), ...o });
}
