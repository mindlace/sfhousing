import { join } from 'node:path';
import type { Claim, DerivedItem } from '../lib/claim';
import { allClaims } from '../lib/evidence';
import { readBucket } from '../lib/store';
import { readProjectsManifest, readThingsManifest, thingsDir } from './store';
import type { HistoryProjectsManifest, HistoryThingsManifest } from './store';
import type { Support } from './support';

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

/** The lots with a completed demolition, and what stands on them after it, from the site items. */
export interface ClearedSites {
  /** Lots with a demolition that has a completed day. */
  withDemolition: number;
  /** Of those, lots with a later building that has a work-began day. */
  laterBuildingBegan: number;
  /** Of those, lots with a later building that has a first certificate. */
  laterBuildingFirstCertificate: number;
  /** Of those, lots with no building at all. */
  noBuilding: number;
}

interface SiteThingRead {
  kind: string;
  events: { event: string }[];
}

export function clearedSites(sites: Iterable<DerivedItem>): ClearedSites {
  const out: ClearedSites = {
    withDemolition: 0,
    laterBuildingBegan: 0,
    laterBuildingFirstCertificate: 0,
    noBuilding: 0
  };
  for (const site of sites) {
    const order = JSON.parse(site.values.order) as SiteThingRead[];
    const cleared = order.findIndex(
      (t) => t.kind === 'demolition' && t.events.some((e) => e.event === 'permit-completed')
    );
    if (cleared < 0) continue;
    out.withDemolition++;
    const later = order.slice(cleared + 1).filter((t) => t.kind === 'building');
    if (later.some((t) => t.events.some((e) => e.event === 'work-began'))) out.laterBuildingBegan++;
    if (later.some((t) => t.events.some((e) => e.event === 'first-certificate')))
      out.laterBuildingFirstCertificate++;
    if (!order.some((t) => t.kind === 'building')) out.noBuilding++;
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

export interface HistoryReportInput {
  things: HistoryThingsManifest['counts'];
  projects: HistoryProjectsManifest['counts'];
  trace: HistoryThingsManifest['trace'];
  figureSupport: Record<string, Record<Support, number>>;
  sites: ClearedSites;
  cityTotals: CityYear[];
}

/** The input from the written history under `dataDir` and the evidence's two yearly sources. */
export function readReportInput(dataDir: string): HistoryReportInput {
  const things = readThingsManifest(dataDir);
  const projects = readProjectsManifest(dataDir);
  const items = (folder: 'figures' | 'sites'): Generator<DerivedItem> =>
    (function* () {
      for (const entry of things.files[folder])
        yield* readBucket(join(thingsDir(dataDir), folder), entry) as DerivedItem[];
    })();
  return {
    things: things.counts,
    projects: projects.counts,
    trace: things.trace,
    figureSupport: figureSupport(items('figures')),
    sites: clearedSites(items('sites')),
    cityTotals: cityTotalsOf(
      allClaims(dataDir, {
        sources: ['hand-housing-inventory-2025-table2', 'census-bps-place-annual']
      })
    )
  };
}

const share = (n: number, d: number): string =>
  d === 0 ? `${n} of 0` : `${n} of ${d} (${((100 * n) / d).toFixed(1)}%)`;

function bySupport(rows: [string, Record<Support, number>][]): string[][] {
  return rows.map(([name, by]) => [
    name,
    ...SUPPORTS.map((s) => String(by[s])),
    String(SUPPORTS.reduce((n, s) => n + by[s], 0))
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
 * is adjusted to the City's totals and a difference is not called an error.
 */
export function historyReport(o: HistoryReportInput & { markdown?: boolean }): string {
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
  const supportHead = ['name', ...SUPPORTS, 'events'];
  section(
    'Events resolved, by event and support',
    [
      ...table(supportHead, bySupport(eventsByName(t.events))),
      ...(md ? [''] : []),
      ...table(
        ['kind and event', ...SUPPORTS, 'events'],
        bySupport(
          Object.keys(t.events)
            .sort(cmp)
            .map((k) => [k, t.events[k]])
        )
      )
    ],
    'Support is counted per event: single (one claim or one measure), corroborated, conflicting. A demolition completed day is never corroborated: both of its speakers share one measure.'
  );
  section(
    'Figures resolved, by figure and support',
    table(
      ['figure', ...SUPPORTS, 'figures'],
      bySupport(
        Object.keys(o.figureSupport)
          .sort(cmp)
          .map((k) => [k, o.figureSupport[k]])
      )
    )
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
      `State day within 31 days of the issued day, over permits with no first construction document day: ${share(d.matchIssuedNoFirstDocument, d.noCityFirstDocument)}`,
      `State day within 31 days of neither desk day, over all permits: ${share(d.neither, d.permits)}`,
      `State day within 31 days of the issued day, over all permits that have an issued day (counted over permits with and without a first construction document day): ${share(d.matchIssued, d.cityIssued)}`
    ],
    'These are counters, not a partition.'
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
    `projects ${projectTotal}; entitled and permitted homes differ: ${share(o.projects.entitledDiffers, projectTotal)}`
  ]);
  const cs = o.sites;
  section(
    'Cleared sites',
    [
      `lots with a completed demolition: ${cs.withDemolition}`,
      `a later building whose work began: ${share(cs.laterBuildingBegan, cs.withDemolition)}`,
      `a later building with a first certificate: ${share(cs.laterBuildingFirstCertificate, cs.withDemolition)}`,
      `no building at all: ${share(cs.noBuilding, cs.withDemolition)}`
    ],
    'Counters over lots, not a partition.'
  );

  const years = (a: Record<string, number>, c: CityYear[], pick: (r: CityYear) => unknown) =>
    [
      ...new Set([
        ...Object.keys(a),
        ...c.filter((r) => pick(r) !== undefined).map((r) => String(r.year))
      ])
    ].sort(cmp);
  const city = new Map(o.cityTotals.map((r) => [String(r.year), r]));
  const certYears = years(
    t.firstCertificateHomesByYear,
    o.cityTotals,
    (r) => r.housingInventoryCompleted
  );
  section(
    'Homes at first certificate, by year, beside the Housing Inventory',
    table(
      [
        'year',
        "history: homes at a building's first certificate, by the year of that day",
        'Housing Inventory: units completed from new construction',
        'history minus Housing Inventory'
      ],
      certYears.map((y) => {
        const mine = t.firstCertificateHomesByYear[y];
        const theirs = city.get(y)?.housingInventoryCompleted;
        return [y, num(mine), num(theirs), diff(mine, theirs)];
      })
    ),
    'Two tables, never blended: no column is a sum of another, nothing is adjusted to the City, and a difference is a comparison for a reader.'
  );
  const permitYears = years(
    t.permittedHomesByYear,
    o.cityTotals,
    (r) => r.housingInventoryAuthorized ?? r.censusHomes
  );
  section(
    'Homes permitted, by year, beside the Housing Inventory and the Census',
    table(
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
    )
  );
  section('The trace', [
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
export function reportOf(dataDir: string, markdown: boolean): string {
  return historyReport({ ...readReportInput(dataDir), markdown });
}
