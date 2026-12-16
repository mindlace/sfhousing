import { thingKey } from '../group/things';
import type { ImageSource } from '../imagery/files';
import type { DerivedItem, When } from '../lib/claim';
import {
  IMAGERY_EVENTS,
  siteEvents,
  type ImageryEvent,
  type SiteDocumentClaim,
  type SiteEvent,
  type SiteReading
} from './imagery';
import type { HistoryEvent } from './kinds';
import type { ThingHistory } from './resolve';
import type { ImageryTable } from './rules';

/** One of the partner's saved verdicts, as its claim holds it. */
export interface PartnerCheckClaim {
  claim: string;
  thing: string;
  verdict: 'dead' | 'complete' | 'unknown';
  restsOn: string;
  lots: string[];
}
/** One site: its lots, its buildings (thing keys) and every claim about it. */
export interface ImagerySiteInput {
  site: string;
  lots: string[];
  buildings: string[];
  /**
   * Buildings of the site that stand on another parcel of their permit's lot (thing keys), with
   * why: the site's images give them no event and hold them to nothing.
   */
  elsewhere: { building: string; why: string }[];
  readings: SiteReading[];
  documents: SiteDocumentClaim[];
  checks: PartnerCheckClaim[];
}
export interface ImageryCounts {
  sites: number;
  readings: number;
  bySource: Record<string, number>;
  events: Record<ImageryEvent, number>;
  againstPermit: { agrees: number; conflicts: number; noPermitDay: number };
  unassigned: number;
  finishedNotDelivered: number;
  partner: { agrees: number; differs: number; notCompared: number };
  /** Site events of work stopped with no work or structure seen before them. */
  stopsNoWorkSeenBefore: number;
}
export type AgainstPermit = 'agrees' | 'conflicts' | 'no-permit-day';

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
/** The first and last day numbers a day, month or year text covers. */
export function span(text: string): { first: number; last: number } {
  const year = Number(text.slice(0, 4));
  if (text.length === 10) return { first: dayNumber(text), last: dayNumber(text) };
  if (text.length === 7) {
    const month = Number(text.slice(5, 7));
    return {
      first: Date.UTC(year, month - 1, 1) / DAY_MS,
      last: Date.UTC(year, month, 0) / DAY_MS
    };
  }
  return { first: Date.UTC(year, 0, 1) / DAY_MS, last: Date.UTC(year, 11, 31) / DAY_MS };
}

/**
 * A permit's day against an image range (after the `after` image, by the `by` image), each a
 * day, month or year text taken as its span of days. It agrees when the permit's span could fall
 * within the range widened by agreeDays on each side: its last day no earlier than after's first
 * less agreeDays, its first day no later than by's last plus agreeDays. No earlier image is no
 * lower bound. Nothing computed here is stored.
 */
export function againstPermit(
  permit: string | null,
  after: string | null,
  by: string,
  agreeDays: number
): AgainstPermit {
  if (permit === null) return 'no-permit-day';
  const held = span(permit);
  const fromAfter = after === null || held.last >= span(after).first - agreeDays;
  return fromAfter && held.first <= span(by).last + agreeDays ? 'agrees' : 'conflicts';
}

/** The events by which the City states a building delivered. */
const DELIVERY_EVENTS: readonly HistoryEvent[] = [
  'certificate',
  'first-certificate',
  'final-certificate',
  'permit-completed'
];
/** Events that go to the buildings they name, finished or not. */
const NAMED_ALWAYS: readonly ImageryEvent[] = ['structure-seen', 'finished-seen'];

const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));
/** The first and last day a day, month or year text covers, as comparable text. */
const spanStart = (t: string): string =>
  t.length === 4 ? `${t}-01-01` : t.length === 7 ? `${t}-01` : t;
const spanEnd = (t: string): string =>
  t.length === 4 ? `${t}-12-31` : t.length === 7 ? `${t}-31` : t;
/** Wholly before: the first text's last day is before the second's first. */
const wholly = (earlier: string, later: string): boolean => spanEnd(earlier) < spanStart(later);

/** A reading's or document's building name as a thing key: a permit number, or a key already. */
const keyOf = (name: string): string =>
  name.includes(':') ? name : thingKey({ type: 'permit', id: name });
const keysOf = (names: string[] | null): string[] | null => (names ? names.map(keyOf) : null);

type Dated = { claim: string; when: When; rawWhen: string };

const derived = (item: Omit<DerivedItem, 'origin' | 'implausible' | 'link'>): DerivedItem => ({
  ...item,
  origin: 'derived',
  implausible: null,
  link: null
});

interface SiteResult {
  site: DerivedItem;
  events: DerivedItem[];
  siteEvents: SiteEvent[];
  unassigned: number;
  finishedNotDelivered: number;
  partner: { outcome: 'agrees' | 'differs' | 'not-compared' }[];
}

function oneSite(
  input: ImagerySiteInput,
  histories: Map<string, ThingHistory>,
  table: ImageryTable
): SiteResult {
  // A building that stands elsewhere is not on the site's images: names of it are dropped, and a
  // reading or document that names only such buildings changes none.
  const away = new Set(input.elsewhere.map((e) => e.building));
  const here = input.buildings.filter((b) => !away.has(b));
  const onSite = <T extends { buildings: string[] | null }>(list: T[]): T[] =>
    list
      .map((r) => {
        const named = keysOf(r.buildings);
        return { ...r, buildings: named === null ? null : named.filter((b) => !away.has(b)) };
      })
      .filter((r) => r.buildings === null || r.buildings.length > 0);
  const readings = onSite(input.readings);
  const documents = onSite(input.documents);
  // Readings and documents that name only buildings standing elsewhere: listed, used for nothing.
  const used = new Set([...readings, ...documents].map((r) => r.claim));
  const aboutElsewhere = [...input.readings, ...input.documents]
    .map((r) => r.claim)
    .filter((claim) => !used.has(claim));
  const result = siteEvents(readings, documents, here, table);
  const dated = new Map<string, Dated>();
  for (const r of [...readings, ...documents])
    if (r.when !== null && r.rawWhen !== null)
      dated.set(r.claim, { claim: r.claim, when: r.when, rawWhen: r.rawWhen });
  const at = (claim: string) => dated.get(claim) as Dated;

  // A building is unfinished at an event while no finished image of it and no City delivery
  // lies wholly before the event's later image.
  const finishedBy = new Map<string, string>();
  for (const e of result.events)
    if (e.event === 'finished-seen')
      for (const b of e.buildings ?? here)
        if (!finishedBy.has(b)) finishedBy.set(b, at(e.by).rawWhen);
  const deliveries = (b: string): string[] =>
    (histories.get(b)?.events ?? [])
      .filter((e) => DELIVERY_EVENTS.includes(e.event))
      .map((e) => whenText(e.when));
  const unfinished = (b: string, laterRaw: string): boolean => {
    const image = finishedBy.get(b);
    if (image !== undefined && wholly(image, laterRaw)) return false;
    return !deliveries(b).some((day) => wholly(day, laterRaw));
  };
  const permitWhen = (b: string, event: HistoryEvent): When | null =>
    histories.get(b)?.events.find((e) => e.event === event)?.when ?? null;

  const drafts: { base: string; item: DerivedItem }[] = [];
  for (const e of result.events) {
    const by = at(e.by);
    const after = e.after === null ? null : at(e.after);
    const owners = e.buildings ?? here;
    const to = NAMED_ALWAYS.includes(e.event)
      ? owners
      : owners.filter((b) => unfinished(b, by.rawWhen));
    const paired = table.againstPermit.find((p) => p.imagery === e.event);
    for (const b of to) {
      const values: Record<string, string> = { event: e.event, site: input.site };
      if (after) values.after = after.rawWhen;
      if (e.noWorkSeenBefore) values.noWorkSeenBefore = 'true';
      if (paired) {
        const permit = permitWhen(b, paired.permit);
        const permitDay = permit ? whenText(permit) : null;
        values.againstPermit = againstPermit(
          permitDay,
          after?.rawWhen ?? null,
          by.rawWhen,
          table.agreeDays
        );
        if (permit) values.permitDay = whenText(permit);
      }
      const subject = histories.get(b)?.entry.subject ?? subjectOf(b);
      const base = `imagery-event#${b}:${e.event}:${by.rawWhen}`;
      drafts.push({
        base,
        item: derived({
          id: base,
          about: subject,
          event: 'history-event',
          when: by.when,
          rawWhen: by.rawWhen,
          figures: {},
          values,
          rule: { id: `history/imagery/${e.event}`, version: table.version },
          from: after ? [e.by, e.after as string] : [e.by]
        })
      });
    }
  }
  // Two events of one kind for one building by one image's day: each id adds its later claim.
  const uses = new Map<string, number>();
  for (const { base } of drafts) uses.set(base, (uses.get(base) ?? 0) + 1);
  const events = drafts.map(({ base, item }) =>
    (uses.get(base) as number) > 1 ? { ...item, id: `${base}:${item.from[0]}` } : item
  );

  const unassigned =
    here.length > 1
      ? result.order
          .filter(
            (r) =>
              r.buildings === null &&
              (r.ground === 'structure-unfinished' || r.ground === 'finished-building')
          )
          .map((r) => r.claim)
      : [];
  const finishedNotDelivered = here.filter(
    (b) => finishedBy.has(b) && histories.get(b)?.entry.state !== 'delivered'
  );
  const gone = result.events.find((e) => e.event === 'old-building-gone');
  const demolitionAgainst = gone
    ? [...histories.values()]
        .filter(
          (h) =>
            h.entry.kind === 'demolition' && h.entry.lots.some((lot) => input.lots.includes(lot))
        )
        .map((h) => {
          const completed = h.events.find((e) => e.event === 'permit-completed')?.when ?? null;
          const permitDay = completed ? whenText(completed) : null;
          const after = gone.after === null ? null : at(gone.after).rawWhen;
          return {
            thing: h.entry.key,
            permitDay,
            outcome: againstPermit(permitDay, after, at(gone.by).rawWhen, table.agreeDays)
          };
        })
    : [];
  const partner = input.checks.map((c) => ({
    thing: c.thing,
    verdict: c.verdict,
    restsOn: c.restsOn,
    ...partnerOutcome(c, {
      buildings: here,
      away,
      histories,
      read: result.order.length > 0,
      finishedBy,
      siteFinished: result.events.some((e) => e.event === 'finished-seen')
    })
  }));

  const site = derived({
    id: `imagery#${input.site}`,
    about: { type: 'lot', id: input.site },
    event: 'history-imagery',
    when: null,
    rawWhen: null,
    figures: {},
    values: {
      lots: input.lots.join(','),
      buildings: input.buildings.join(','),
      elsewhere: JSON.stringify(input.elsewhere),
      aboutElsewhere: JSON.stringify(aboutElsewhere),
      order: JSON.stringify(
        result.order.map((r) => ({
          claim: r.claim,
          when: r.rawWhen,
          source: r.source,
          ground: r.ground,
          work: r.work,
          buildings: r.buildings
        }))
      ),
      events: JSON.stringify(result.events),
      unassigned: JSON.stringify(unassigned),
      sameDayDiffer: JSON.stringify(result.sameDayDiffer),
      demolitionAgainst: JSON.stringify(demolitionAgainst),
      partner: JSON.stringify(partner),
      finishedNotDelivered: JSON.stringify(finishedNotDelivered)
    },
    rule: { id: 'history/imagery/site', version: table.version },
    from: [
      ...new Set([
        ...input.readings.map((r) => r.claim),
        ...input.documents.map((d) => d.claim),
        ...input.checks.map((c) => c.claim)
      ])
    ]
  });
  return {
    site,
    events,
    siteEvents: result.events,
    unassigned: unassigned.length,
    finishedNotDelivered: finishedNotDelivered.length,
    partner
  };
}

function subjectOf(key: string): DerivedItem['about'] {
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as DerivedItem['about']['type'], id: key.slice(at + 1) };
}

/**
 * A verdict against the site's images. A verdict on a building that stands elsewhere is not
 * compared. A verdict on a building of the site is held to it; any
 * other to the site's buildings on the check's own lots, or to all of them when none stands
 * there; on a site with no building thing, to whether the site has a finished image. Complete
 * agrees only when every one is finished on images, dead only when none is; unknown, and a site
 * with no dated reading, are not compared.
 */
function partnerOutcome(
  c: PartnerCheckClaim,
  o: {
    buildings: string[];
    away: Set<string>;
    histories: Map<string, ThingHistory>;
    read: boolean;
    finishedBy: Map<string, string>;
    siteFinished: boolean;
  }
): { outcome: 'agrees' | 'differs' | 'not-compared'; why: string } {
  if (c.verdict === 'unknown') return { outcome: 'not-compared', why: 'unknown' };
  if (o.away.has(c.thing)) return { outcome: 'not-compared', why: 'elsewhere' };
  if (!o.read) return { outcome: 'not-compared', why: 'no-site' };
  const { buildings } = o;
  const onLots = buildings.filter((b) =>
    (o.histories.get(b)?.entry.lots ?? []).some((lot) => c.lots.includes(lot))
  );
  const about = buildings.includes(c.thing) ? [c.thing] : onLots.length > 0 ? onLots : buildings;
  const finished = about.length === 0 ? [o.siteFinished] : about.map((b) => o.finishedBy.has(b));
  const all = finished.every(Boolean);
  const none = !finished.some(Boolean);
  const why = all ? 'finished-seen' : none ? 'no-finished-image' : 'some-finished';
  const agrees = c.verdict === 'complete' ? all : none;
  return { outcome: agrees ? 'agrees' : 'differs', why };
}

/**
 * The site items and event items of every site. An event of the site (buildings null) goes to
 * every building unfinished at its later image; one that names buildings goes to those of them
 * unfinished, except structure seen and finished seen, which go to the buildings named. Nothing
 * here changes a thing's own item or its state.
 */
export function imageryItems(o: {
  sites: ImagerySiteInput[];
  histories: Map<string, ThingHistory>;
  table: ImageryTable;
}): { siteItems: DerivedItem[]; eventItems: DerivedItem[]; counts: ImageryCounts } {
  const counts: ImageryCounts = {
    sites: o.sites.length,
    readings: 0,
    bySource: {},
    events: Object.fromEntries(IMAGERY_EVENTS.map((e) => [e, 0])) as Record<ImageryEvent, number>,
    againstPermit: { agrees: 0, conflicts: 0, noPermitDay: 0 },
    unassigned: 0,
    finishedNotDelivered: 0,
    partner: { agrees: 0, differs: 0, notCompared: 0 },
    stopsNoWorkSeenBefore: 0
  };
  const siteItems: DerivedItem[] = [];
  const eventItems: DerivedItem[] = [];
  for (const input of o.sites) {
    const r = oneSite(input, o.histories, o.table);
    siteItems.push(r.site);
    eventItems.push(...r.events);
    counts.readings += input.readings.length;
    for (const reading of input.readings) {
      const source: ImageSource = reading.source;
      counts.bySource[source] = (counts.bySource[source] ?? 0) + 1;
    }
    for (const e of r.siteEvents) {
      counts.events[e.event]++;
      if (e.noWorkSeenBefore) counts.stopsNoWorkSeenBefore++;
    }
    for (const item of r.events) {
      const against = item.values.againstPermit;
      if (against === 'agrees') counts.againstPermit.agrees++;
      else if (against === 'conflicts') counts.againstPermit.conflicts++;
      else if (against === 'no-permit-day') counts.againstPermit.noPermitDay++;
    }
    counts.unassigned += r.unassigned;
    counts.finishedNotDelivered += r.finishedNotDelivered;
    for (const p of r.partner)
      if (p.outcome === 'agrees') counts.partner.agrees++;
      else if (p.outcome === 'differs') counts.partner.differs++;
      else counts.partner.notCompared++;
  }
  return { siteItems, eventItems, counts };
}
