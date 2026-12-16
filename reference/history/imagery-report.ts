import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { earthWanted, overMonths, type EarthReason } from '../imagery/earth';
import { buildingsHere, LIST_GROUPS, type ImageReading, type ImagerySite } from '../imagery/files';
import type { ListGroup } from '../imagery/files';
import { readPartnerChecks, readSiteFile, SECOND_FILES, SITE_FILES } from '../imagery/load';
import type { DerivedItem, When } from '../lib/claim';
import { siteReadingsOf } from '../imagery/list-command';
import { IMAGERY_EVENTS, siteEvents, type SiteEvent } from './imagery';
import { againstPermit, span, type ImageryCounts } from './imagery-items';
import { newStructureCounts, type NewStructureCounts } from './new-structure';
import { readHistoryRules } from './rules';

/**
 * The report's imagery section: what the readings show and how far they can be trusted. The
 * data is gathered from the written history and the site files; the lines are printed from it.
 */

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const permitKey = (b: string): string => (b.includes(':') ? b : `permit:${b}`);
const itemKey = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));
/** The months a stop's or a start's range may span before it says nothing of a day. */
const TOO_WIDE_MONTHS = 12;

export type AgreementField = 'ground' | 'work' | 'buildings';
export interface FieldAgreement {
  field: AgreementField;
  agree: number;
  total: number;
}

const whenOf = (r: ImageReading): string => r.day ?? r.month ?? String(r.year);
const imageOf = (r: ImageReading): string => `${r.source} ${r.image} ${whenOf(r)}`;
const namesOf = (r: ImageReading): string =>
  r.buildings ? [...r.buildings].sort().join(',') : '*';

/** The readings of each image, by source, image and day, the first of a pair in names order. */
function byImage(readings: ImageReading[]): Map<string, ImageReading[]> {
  const out = new Map<string, ImageReading[]>();
  for (const r of readings) out.set(imageOf(r), [...(out.get(imageOf(r)) ?? []), r]);
  for (const list of out.values()) list.sort((a, b) => cmp(namesOf(a), namesOf(b)));
  return out;
}

/**
 * How often two readers agree on each field, over the images both read, paired by source, image
 * and day (an image with several readings is paired in the order of the buildings it names).
 * 'cannot-tell' against a definite answer is a disagreement; 'buildings' compares the set named.
 */
export function readerAgreement(first: ImagerySite[], second: ImagerySite[]): FieldAgreement[] {
  const counts = { ground: [0, 0], work: [0, 0], buildings: [0, 0] };
  const secondOf = new Map(second.map((s) => [s.site, s]));
  for (const site of first) {
    const other = secondOf.get(site.site);
    if (!other) continue;
    const mine = byImage(site.readings);
    const theirs = byImage(other.readings);
    for (const [image, list] of mine) {
      const pair = theirs.get(image);
      if (!pair) continue;
      for (let i = 0; i < Math.min(list.length, pair.length); i++) {
        const a = list[i];
        const b = pair[i];
        const same: Record<AgreementField, boolean> = {
          ground: a.ground === b.ground,
          work: a.work === b.work,
          buildings: namesOf(a) === namesOf(b)
        };
        for (const f of Object.keys(same) as AgreementField[]) {
          counts[f][1]++;
          if (same[f]) counts[f][0]++;
        }
      }
    }
  }
  return (['ground', 'work', 'buildings'] as const).map((field) => ({
    field,
    agree: counts[field][0],
    total: counts[field][1]
  }));
}

/**
 * The images only one of the two readers read, and readings of one image beyond the number the
 * other gave it, as `<site> <source> <image> <day>`; they are listed apart and not counted.
 */
export function unpairedImages(first: ImagerySite[], second: ImagerySite[]): string[] {
  const out: string[] = [];
  const secondOf = new Map(second.map((s) => [s.site, s]));
  for (const site of first) {
    const other = secondOf.get(site.site);
    if (!other) continue;
    const mine = byImage(site.readings);
    const theirs = byImage(other.readings);
    for (const image of new Set([...mine.keys(), ...theirs.keys()])) {
      if ((mine.get(image)?.length ?? 0) !== (theirs.get(image)?.length ?? 0))
        out.push(`${site.site} ${image}`);
    }
  }
  return out.sort(cmp);
}

export interface StartsRange {
  inside: number;
  outside: number;
  none: number;
  /** A range over 12 months or with no earlier end: it says nothing of a start day. */
  tooWide: number;
  /** Over the ranges counted inside or outside, a month or year end at its widest. */
  medianRangeDays: number | null;
}

/** Whether the first text's span of days begins, or ends, before the second's. */
const earlier = (a: string, b: string): boolean => {
  const x = span(a);
  const y = span(b);
  return x.first !== y.first ? x.first < y.first : x.last < y.last;
};

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Where the permit's start days fall against the work-seen ranges of the buildings given (their
 * work-seen event items, on a site in `siteItems`): the work-began day (`inspections`) and the
 * authorised day, each by `againstPermit`'s span comparison within `agreeDays`. A building with
 * no such permit day is none; a building with no work seen is not counted here.
 */
export function startsInRange(
  siteItems: DerivedItem[],
  eventItems: DerivedItem[],
  thingEvents: DerivedItem[],
  agreeDays: number
): Record<'inspections' | 'authorised', StartsRange> {
  const sites = new Set(siteItems.map((i) => i.about.id));
  const seen = new Map<string, DerivedItem>();
  for (const item of eventItems) {
    if (item.values.event !== 'work-seen' || !sites.has(item.values.site)) continue;
    const key = itemKey(item);
    const held = seen.get(key);
    if (!held || earlier(item.rawWhen as string, held.rawWhen as string)) seen.set(key, item);
  }
  const permitDay = (key: string, event: string): string | null => {
    const days = thingEvents
      .filter((e) => e.values.event === event && itemKey(e) === key && e.when !== null)
      .map((e) => whenText(e.when as When))
      .sort(cmp);
    return days[0] ?? null;
  };
  const tally = (event: string): StartsRange => {
    const out: StartsRange = { inside: 0, outside: 0, none: 0, tooWide: 0, medianRangeDays: null };
    const widths: number[] = [];
    for (const [key, item] of seen) {
      const day = permitDay(key, event);
      const by = item.rawWhen as string;
      const after = item.values.after ?? null;
      if (day === null) out.none++;
      else if (after === null || overMonths(after, by, TOO_WIDE_MONTHS)) out.tooWide++;
      else {
        if (againstPermit(day, after, by, agreeDays) === 'agrees') out.inside++;
        else out.outside++;
        widths.push(span(by).last - span(after).first);
      }
    }
    out.medianRangeDays = median(widths);
    return out;
  };
  return { inspections: tally('work-began'), authorised: tally('authorised') };
}

export interface PartnerRow {
  thing: string;
  verdict: string;
  restsOn: string;
  why: string;
}

export interface ImageryReportData {
  counts: ImageryCounts;
  /** Site files with a reading, by group. */
  sitesRead: { total: number; byGroup: Record<ListGroup, number> };
  /** Readings by `<source> <role>`, the first reader's files and the second's together. */
  readings: Record<string, number>;
  finishedNotDelivered: string[];
  partnerDifferences: PartnerRow[];
  /** Verdicts joined to no site, with why. */
  partnerNoSite: { thing: string; verdict: string; why: string }[];
  agreement: FieldAgreement[];
  /** Readings in the first reader's files and in the second's, apart. */
  readingCount: { first: number; second: number };
  /** The rule table's days within which a permit day agrees. */
  agreeDays: number;
  secondSites: number;
  unpaired: string[];
  /** The finished-sample buildings, those with no work seen, and the start days against ranges. */
  sample: { buildings: number; noWorkSeen: number };
  starts: Record<'inspections' | 'authorised', StartsRange>;
  earth: { wanted: number; read: number; left: { site: string; reasons: EarthReason[] }[] };
  /** Buildings a site file says stand on another parcel: its images are not held to them. */
  elsewhere: { site: string; building: string; why: string }[];
  /** Readings and documents that name only buildings standing elsewhere, by site. */
  aboutElsewhere: { site: string; claim: string }[];
  /** Sites with a stop that no image showed work or a structure before, and the buildings given
   * one (none when it is the site's alone). */
  stopsNoWorkSeen: { site: string; buildings: string[] }[];
  newStructure: NewStructureCounts;
}

const NO_COUNTS: ImageryCounts = {
  sites: 0,
  readings: 0,
  bySource: {},
  events: Object.fromEntries(IMAGERY_EVENTS.map((e) => [e, 0])) as ImageryCounts['events'],
  againstPermit: { agrees: 0, conflicts: 0, noPermitDay: 0 },
  unassigned: 0,
  finishedNotDelivered: 0,
  partner: { agrees: 0, differs: 0, notCompared: 0 },
  stopsNoWorkSeenBefore: 0
};

/** Every site file in a folder, in file order; none when the folder is absent. */
function siteFilesIn(dir: string): ImagerySite[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readSiteFile(dir, f.slice(0, -'.json'.length)) as ImagerySite);
}

const jsonList = <T>(text: string | undefined): T[] => JSON.parse(text ?? '[]') as T[];

/** The section's data from the written history's items and counts and the repository's files. */
export function imageryReportData(o: {
  repoRoot: string;
  counts: { imagery?: ImageryCounts; newStructure?: Partial<NewStructureCounts> };
  siteItems: DerivedItem[];
  eventItems: DerivedItem[];
  thingItems: DerivedItem[];
  thingEvents: DerivedItem[];
}): ImageryReportData {
  const table = readHistoryRules(o.repoRoot).imagery;
  const first = siteFilesIn(join(o.repoRoot, SITE_FILES)).filter((s) => s.readings.length > 0);
  const secondAll = siteFilesIn(join(o.repoRoot, SECOND_FILES));
  const second = secondAll.filter((s) => s.readings.length > 0);
  const secondOf = new Map(secondAll.map((s) => [s.site, s]));
  const byGroup = Object.fromEntries(LIST_GROUPS.map((g) => [g, 0])) as Record<ListGroup, number>;
  const readings: Record<string, number> = {};
  const readingCount = {
    first: first.reduce((n, s) => n + s.readings.length, 0),
    second: second.reduce((n, s) => n + s.readings.length, 0)
  };
  for (const s of [...first, ...second]) {
    for (const r of s.readings)
      readings[`${r.source} ${r.role}`] = (readings[`${r.source} ${r.role}`] ?? 0) + 1;
  }
  for (const s of first) for (const g of s.groups) byGroup[g]++;

  const delivered = new Set(
    o.thingItems
      .filter((t) => t.values.state === 'delivered' && t.about.type === 'permit')
      .map((t) => t.about.id)
  );
  const partnerOf = new Map(
    o.siteItems.map((s) => [
      s.about.id,
      jsonList<PartnerRow & { outcome: string }>(s.values.partner)
    ])
  );
  const finishedNotDelivered = [
    ...new Set(o.siteItems.flatMap((s) => jsonList<string>(s.values.finishedNotDelivered)))
  ].sort(cmp);
  const partnerDifferences = [...partnerOf.values()]
    .flat()
    .filter((p) => p.outcome === 'differs')
    .map(({ thing, verdict, restsOn, why }) => ({ thing, verdict, restsOn, why }))
    .sort((a, b) => cmp(a.thing, b.thing));

  // A verdict in no site item joined no site: it has only unmatched lots, no site file with
  // readings holds its lots, or its site's item has no such verdict.
  const joined = new Map<string, number>();
  for (const p of [...partnerOf.values()].flat())
    joined.set(`${p.thing} ${p.verdict}`, (joined.get(`${p.thing} ${p.verdict}`) ?? 0) + 1);
  const partnerNoSite: ImageryReportData['partnerNoSite'] = [];
  const checksFile = join(o.repoRoot, 'reference/hand/partner-checks.json');
  for (const c of existsSync(checksFile) ? readPartnerChecks(o.repoRoot) : []) {
    const held = joined.get(`${c.thing} ${c.verdict}`) ?? 0;
    if (held > 0) joined.set(`${c.thing} ${c.verdict}`, held - 1);
    else
      partnerNoSite.push({
        thing: c.thing,
        verdict: c.verdict,
        why:
          c.lots.length === 0 && c.unmatchedLots.length > 0
            ? 'only unmatched lots'
            : first.some((f) => f.lots.some((lot) => c.lots.includes(lot)))
              ? 'its site item holds no such verdict'
              : 'its site was not read'
      });
  }

  const sample = new Set(
    first
      .filter((s) => s.groups.includes('finished-sample'))
      .flatMap((s) => buildingsHere(s).map(permitKey))
  );
  const inSample = (i: DerivedItem): boolean => sample.has(itemKey(i));
  const sampleEvents = o.eventItems.filter(inSample);
  const starts = startsInRange(
    o.siteItems,
    sampleEvents,
    o.thingEvents.filter(inSample),
    table.agreeDays
  );
  const withWork = new Set(
    sampleEvents.filter((i) => i.values.event === 'work-seen').map((i) => itemKey(i))
  );

  const wantedSites: { site: string; reasons: EarthReason[]; read: boolean }[] = [];
  for (const file of first) {
    const reasons = earthWanted({
      site: file,
      events: siteEvents(siteReadingsOf(file), [], buildingsHere(file), table),
      second: secondOf.get(file.site) ?? null,
      partner: partnerOf.get(file.site) ?? [],
      delivered,
      seesWork: table.seesWork
    });
    if (reasons.length > 0)
      wantedSites.push({
        site: file.site,
        reasons,
        read: file.readings.some(
          (r) => r.source === 'google-earth' || r.role === 'earth' || r.role === 'person'
        )
      });
  }

  const stopsNoWorkSeen = o.siteItems
    .filter((s) =>
      jsonList<SiteEvent>(s.values.events).some(
        (e) => e.event === 'work-stopped' && e.noWorkSeenBefore === true
      )
    )
    .map((s) => ({
      site: s.about.id,
      buildings: [
        ...new Set(
          o.eventItems
            .filter(
              (i) =>
                i.values.site === s.about.id &&
                i.values.event === 'work-stopped' &&
                i.values.noWorkSeenBefore === 'true'
            )
            .map(itemKey)
        )
      ].sort(cmp)
    }))
    .sort((a, b) => cmp(a.site, b.site));

  return {
    counts: o.counts.imagery ?? NO_COUNTS,
    sitesRead: { total: first.length, byGroup },
    readings,
    readingCount,
    agreeDays: table.agreeDays,
    finishedNotDelivered,
    partnerDifferences,
    partnerNoSite,
    agreement: readerAgreement(first, second),
    secondSites: second.filter((s) => first.some((f) => f.site === s.site)).length,
    unpaired: unpairedImages(first, second),
    sample: {
      buildings: sample.size,
      noWorkSeen: [...sample].filter((b) => !withWork.has(b)).length
    },
    starts,
    earth: {
      wanted: wantedSites.length,
      read: wantedSites.filter((s) => s.read).length,
      left: wantedSites.filter((s) => !s.read).map(({ site, reasons }) => ({ site, reasons }))
    },
    elsewhere: first.flatMap((s) =>
      (s.elsewhere ?? []).map((e) => ({
        site: s.site,
        building: permitKey(e.building),
        why: e.why
      }))
    ),
    aboutElsewhere: o.siteItems.flatMap((s) =>
      jsonList<string>(s.values.aboutElsewhere).map((claim) => ({ site: s.about.id, claim }))
    ),
    stopsNoWorkSeen,
    newStructure: newStructureCounts(o.counts.newStructure)
  };
}

type Table = (headers: string[], rows: string[][]) => string[];

const share = (n: number, d: number): string =>
  d === 0 ? `${n} of 0` : `${n} of ${d} (${((100 * n) / d).toFixed(1)}%)`;

/** The section's lines, in the order the spec gives; `table` and `gap` are the report's own. */
export function imageryLines(d: ImageryReportData, table: Table, gap: string[]): string[] {
  const c = d.counts;
  const keys = (rec: Record<string, number>): string[] => Object.keys(rec).sort(cmp);
  const ap = c.againstPermit;
  const pc = c.partner;
  const none = (rows: string[]): string[] => (rows.length === 0 ? ['  no differences'] : rows);
  const range = (name: string, s: StartsRange): string =>
    `${name}: inside ${s.inside}, outside ${s.outside}, no permit day ${s.none}, ` +
    `range over ${TOO_WIDE_MONTHS} months or with no earlier end ${s.tooWide} ` +
    `(told nothing); median width of the ranges counted ${s.medianRangeDays ?? '-'} days`;
  const ns = d.newStructure;
  return [
    ...table(
      ['group', 'sites read'],
      LIST_GROUPS.map((g) => [g, String(d.sitesRead.byGroup[g])])
    ),
    `sites read ${d.sitesRead.total}, each once; a site in two groups is in both rows above`,
    ...(d.sitesRead.total === 0 ? ['no site has been read'] : []),
    ...gap,
    ...table(
      ['source and role (both readers)', 'readings'],
      keys(d.readings).map((k) => [k, String(d.readings[k])])
    ),
    `readings: first reader's ${d.readingCount.first}, second reader's ${d.readingCount.second}`,
    ...gap,
    ...table(
      ['image event', 'count'],
      IMAGERY_EVENTS.map((e) => [e, String(c.events[e] ?? 0)])
    ),
    ...gap,
    `the permit's day against the image range: agrees ${ap.agrees}, conflicts ${ap.conflicts}, ` +
      `no permit day ${ap.noPermitDay}`,
    `readings that change no building: ${c.unassigned}`,
    `buildings finished on images and not by the City: ${d.finishedNotDelivered.length}`,
    ...d.finishedNotDelivered.map((b) => `  ${b}`),
    `the partner's verdicts: agree ${pc.agrees}, differ ${pc.differs}, ` +
      `not compared ${pc.notCompared}`,
    ...none(
      d.partnerDifferences.map((p) => `  differs ${p.thing} ${p.verdict} (${p.restsOn}): ${p.why}`)
    ),
    `verdicts with no site: ${d.partnerNoSite.length}`,
    ...d.partnerNoSite.map((p) => `  ${p.thing} ${p.verdict}: ${p.why}`),
    ...gap,
    ...table(
      ['field', 'agree', 'total', 'share'],
      d.agreement.map((a) => [
        a.field,
        String(a.agree),
        String(a.total),
        a.total === 0 ? '-' : `${((100 * a.agree) / a.total).toFixed(1)}%`
      ])
    ),
    `the second reader read ${d.secondSites} sites; cannot-tell against a definite answer ` +
      'is a disagreement',
    `read by one reader only, not counted: ${d.unpaired.length}`,
    ...d.unpaired.map((u) => `  ${u}`),
    ...gap,
    `finished buildings listed: ${d.sample.buildings}; ` +
      `with no work seen, not counted below: ${d.sample.noWorkSeen}`,
    range('work began (inspections)', d.starts.inspections),
    range('authorised', d.starts.authorised),
    `work stopped with no work or structure seen before it: ${c.stopsNoWorkSeenBefore}`,
    ...d.stopsNoWorkSeen.map(
      (s) => `  ${s.site}: ${s.buildings.length > 0 ? s.buildings.join(', ') : 'the site only'}`
    ),
    ...gap,
    `buildings their site's images are not held to (another parcel): ${d.elsewhere.length}`,
    ...d.elsewhere.map((e) => `  ${e.site} ${e.building}: ${e.why}`),
    `readings and documents naming only those, used for nothing: ${d.aboutElsewhere.length}`,
    ...d.aboutElsewhere.map((a) => `  ${a.site} ${a.claim}`),
    ...gap,
    `Google Earth wanted for ${d.earth.wanted} sites, read ${d.earth.read}, ` +
      `wanted and not viewed ${d.earth.left.length}`,
    ...d.earth.left.map((s) => `  ${s.site}: ${s.reasons.join(', ')}`),
    ...gap,
    `new structure: asked ${ns.wanted}, answered ${ns.answered}, unanswered ${ns.unanswered}`,
    `lots they are asked on ${ns.lots}`,
    `decided by the cases read from documents ${ns.byHandRead} (new ${ns.newByHandRead}), ` +
      `by the bar ${ns.byBar}; drawn as new at the bar ${share(ns.newAtBar, ns.byBar)}`,
    `the bar: ${ns.bar === null ? 'none' : ns.bar}`,
    `read from documents and not asked: ${ns.handReadNotAsked.length}`,
    ...ns.handReadNotAsked.map((t) => `  ${t}`)
  ];
}

/** The section's note, with the rule table's days and the range limit it holds the report to. */
export function imageryNote(d: ImageryReportData): string {
  return (
    'Counts are over the committed readings; the image events and the partner counts are the ' +
    "history's. A range is between two image days, a month or year end at its widest; a start " +
    `day is held to it within ${d.agreeDays} days; a range over ${TOO_WIDE_MONTHS} months, or ` +
    'with no earlier end, tells nothing of a day. No day is made between two images.'
  );
}
