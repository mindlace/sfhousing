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
import { yearOf } from './support';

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
}
export type AgainstPermit = 'agrees' | 'conflicts' | 'no-permit-day';

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** `a` no later than `b`, give or take `slack` days; a year on either side compares by year. */
function noLater(a: When, b: When, slack: number): boolean {
  if ('day' in a && 'day' in b) return dayNumber(a.day) <= dayNumber(b.day) + slack;
  return yearOf(a) <= yearOf(b);
}

/**
 * A permit day against an image range (after the `after` image, by the `by` image): it agrees
 * when after - agreeDays <= permit <= by + agreeDays, a year comparing by year. No earlier
 * image is no lower bound.
 */
export function againstPermit(
  permit: When | null,
  after: When | null,
  by: When,
  agreeDays: number
): AgainstPermit {
  if (permit === null) return 'no-permit-day';
  const fromAfter = after === null || noLater(after, permit, agreeDays);
  return fromAfter && noLater(permit, by, agreeDays) ? 'agrees' : 'conflicts';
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
  const readings = input.readings.map((r) => ({ ...r, buildings: keysOf(r.buildings) }));
  const documents = input.documents.map((d) => ({ ...d, buildings: keysOf(d.buildings) }));
  const result = siteEvents(readings, documents, input.buildings, table);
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
      for (const b of e.buildings ?? input.buildings)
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
    const owners = e.buildings ?? input.buildings;
    const to = NAMED_ALWAYS.includes(e.event)
      ? owners
      : owners.filter((b) => unfinished(b, by.rawWhen));
    const paired = table.againstPermit.find((p) => p.imagery === e.event);
    for (const b of to) {
      const values: Record<string, string> = { event: e.event, site: input.site };
      if (after) values.after = after.rawWhen;
      if (paired) {
        const permit = permitWhen(b, paired.permit);
        values.againstPermit = againstPermit(permit, after?.when ?? null, by.when, table.agreeDays);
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
    input.buildings.length > 1
      ? result.order
          .filter(
            (r) =>
              r.buildings === null &&
              (r.ground === 'structure-unfinished' || r.ground === 'finished-building')
          )
          .map((r) => r.claim)
      : [];
  const finishedNotDelivered = input.buildings.filter(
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
          const after = gone.after === null ? null : at(gone.after).when;
          return {
            thing: h.entry.key,
            permitDay: completed ? whenText(completed) : null,
            outcome: againstPermit(completed, after, at(gone.by).when, table.agreeDays)
          };
        })
    : [];
  const partner = input.checks.map((c) => ({
    thing: c.thing,
    verdict: c.verdict,
    restsOn: c.restsOn,
    ...partnerOutcome(c, input, result.order.length > 0, finishedBy)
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
 * A verdict against the site's images. Complete agrees with a finished image of the thing (any
 * of the site's buildings when the thing is not one of them), dead with none; unknown, and a
 * site with no dated reading, are not compared.
 */
function partnerOutcome(
  c: PartnerCheckClaim,
  input: ImagerySiteInput,
  read: boolean,
  finishedBy: Map<string, string>
): { outcome: 'agrees' | 'differs' | 'not-compared'; why: string } {
  if (c.verdict === 'unknown') return { outcome: 'not-compared', why: 'unknown' };
  if (!read) return { outcome: 'not-compared', why: 'no-site' };
  const about = input.buildings.includes(c.thing) ? [c.thing] : input.buildings;
  const finished = about.some((b) => finishedBy.has(b));
  const why = finished ? 'finished-seen' : 'no-finished-image';
  const agrees = c.verdict === 'complete' ? finished : !finished;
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
    partner: { agrees: 0, differs: 0, notCompared: 0 }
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
    for (const e of r.siteEvents) counts.events[e.event]++;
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
