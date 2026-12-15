import type { DerivedItem, When } from '../lib/claim';
import type { HistoryEvent } from './kinds';
import type { ThingHistory } from './resolve';
import type { Support } from './support';

/** One of the cleared site's events as the resolved event item states it. */
export interface SiteEvent {
  /** The resolved event's own item id. */
  id: string;
  event: HistoryEvent;
  when: When;
  support: Support;
}
export interface SiteThing {
  key: string;
  kind: 'demolition' | 'building';
  /** The events the cleared site needs that the thing has, in the order of SITE_EVENTS. */
  events: SiteEvent[];
}
export interface SiteEntry {
  lot: string;
  /** Demolitions and buildings, in the order of what happened on the lot (`sitesOf`). */
  things: SiteThing[];
}

/** What the cleared site reads: the day the site was cleared, work began on it, it was delivered. */
const SITE_EVENTS: Record<SiteThing['kind'], readonly HistoryEvent[]> = {
  demolition: ['permit-completed'],
  building: ['work-began', 'first-certificate', 'permit-completed']
};

const SITE_RULE = { id: 'history/site', version: 2 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);

/** The earliest resolved day (or year) of the named events, or of any event when none is named. */
function earliestOf(h: ThingHistory, events?: readonly HistoryEvent[]): string | null {
  let first: string | null = null;
  for (const e of h.events) {
    if (events && !events.includes(e.event)) continue;
    const k = orderKey(e.when);
    if (first === null || k < first) first = k;
  }
  return first;
}

/**
 * What places the thing on its lot: what happened there, not when it was first heard of. A
 * demolition by its completed day; a building by the day work began, else its authorised day;
 * either, lacking those, by its first resolved day of any event. Null when it has none.
 */
const SITE_DAY_EVENTS: Record<SiteThing['kind'], readonly (readonly HistoryEvent[])[]> = {
  demolition: [['permit-completed']],
  building: [['work-began'], ['authorised']]
};
function siteDayOf(h: ThingHistory, kind: SiteThing['kind']): string | null {
  for (const events of SITE_DAY_EVENTS[kind]) {
    const day = earliestOf(h, events);
    if (day !== null) return day;
  }
  return earliestOf(h);
}

/**
 * For each of today's lots any demolition or building stands on: its things ordered by what
 * happened on the lot (a demolition's completed day; a building's work began, else authorised
 * day; else the thing's first resolved day; a day before a year of the same year; ties, and
 * things with no day, by key, the undated last). Nothing is moved or filled: a demolition with no
 * completed day is placed by what it has. A thing on several lots is on each; a thing with only
 * unmatched lots is on none.
 */
export function sitesOf(histories: Iterable<ThingHistory>): SiteEntry[] {
  const byLot = new Map<string, { thing: SiteThing; first: string | null }[]>();
  for (const h of histories) {
    if (h.entry.kind !== 'demolition' && h.entry.kind !== 'building') continue;
    const kind = h.entry.kind;
    const first = siteDayOf(h, kind);
    const thing: SiteThing = {
      key: h.entry.key,
      kind,
      events: SITE_EVENTS[kind].flatMap((name) =>
        h.events
          .filter((e) => e.event === name)
          .map((e) => ({ id: e.id, event: e.event, when: e.when, support: e.support }))
      )
    };
    for (const lot of h.entry.lots) {
      const list = byLot.get(lot) ?? [];
      list.push({ thing, first });
      byLot.set(lot, list);
    }
  }
  return [...byLot.keys()].sort(cmp).map((lot) => ({
    lot,
    things: byLot
      .get(lot)!
      .sort((a, b) =>
        a.first === b.first
          ? cmp(a.thing.key, b.thing.key)
          : a.first === null
            ? 1
            : b.first === null
              ? -1
              : cmp(a.first, b.first)
      )
      .map((t) => t.thing)
  }));
}

/**
 * The lot's site as derived evidence. `values.order` is the JSON of its things in order, each with
 * its kind and the cleared site's events (id, when, support) the thing has; an event it lacks is
 * absent. `from` is the thing item ids in order, then those events' item ids in the same order.
 */
export function siteItem(s: SiteEntry): DerivedItem {
  return {
    id: `site#${s.lot}`,
    about: { type: 'lot', id: s.lot },
    event: 'history-site',
    when: null,
    figures: {},
    values: { order: JSON.stringify(s.things) },
    rule: SITE_RULE,
    from: [
      ...s.things.map((t) => `thing#${t.key}`),
      ...s.things.flatMap((t) => t.events.map((e) => e.id))
    ],
    origin: 'derived',
    rawWhen: null,
    implausible: null,
    link: null
  };
}
