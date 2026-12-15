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
  /** Demolitions and buildings, in day order. */
  things: SiteThing[];
}

/** What the cleared site reads: the day the site was cleared, work began on it, it was delivered. */
const SITE_EVENTS: Record<SiteThing['kind'], readonly HistoryEvent[]> = {
  demolition: ['permit-completed'],
  building: ['work-began', 'first-certificate', 'permit-completed']
};

const SITE_RULE = { id: 'history/site', version: 1 } as const;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Orders days and years on one line; a day sorts before a year of the same year. */
const orderKey = (w: When): string => ('day' in w ? `${w.day}a` : `${w.year}-12-31z`);

/** The thing's first resolved day (or year) of any event; null when it has none. */
function firstOf(h: ThingHistory): string | null {
  let first: string | null = null;
  for (const e of h.events) {
    const k = orderKey(e.when);
    if (first === null || k < first) first = k;
  }
  return first;
}

/**
 * For each of today's lots any demolition or building stands on: its things ordered by the first
 * resolved day (a day before a year of the same year; ties, and things with no day, by key, the
 * undated last). Nothing is moved or filled: a demolition with no completed day is placed by what
 * it has. A thing on several lots is on each; a thing with only unmatched lots is on none.
 */
export function sitesOf(histories: Iterable<ThingHistory>): SiteEntry[] {
  const byLot = new Map<string, { thing: SiteThing; first: string | null }[]>();
  for (const h of histories) {
    if (h.entry.kind !== 'demolition' && h.entry.kind !== 'building') continue;
    const first = firstOf(h);
    const kind = h.entry.kind;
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
