import type { DerivedItem, When } from '../lib/claim';
import type { ThingHistory } from './resolve';

export interface SiteEntry {
  lot: string;
  /** Demolitions and buildings, in day order. */
  things: string[];
}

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
  const byLot = new Map<string, { key: string; first: string | null }[]>();
  for (const h of histories) {
    if (h.entry.kind !== 'demolition' && h.entry.kind !== 'building') continue;
    const first = firstOf(h);
    for (const lot of h.entry.lots) {
      const list = byLot.get(lot) ?? [];
      list.push({ key: h.entry.key, first });
      byLot.set(lot, list);
    }
  }
  return [...byLot.keys()].sort(cmp).map((lot) => ({
    lot,
    things: byLot
      .get(lot)!
      .sort((a, b) =>
        a.first === b.first
          ? cmp(a.key, b.key)
          : a.first === null
            ? 1
            : b.first === null
              ? -1
              : cmp(a.first, b.first)
      )
      .map((t) => t.key)
  }));
}

/** The lot's site as derived evidence: the order of its things, from their thing items. */
export function siteItem(s: SiteEntry): DerivedItem {
  return {
    id: `site#${s.lot}`,
    about: { type: 'lot', id: s.lot },
    event: 'history-site',
    when: null,
    figures: {},
    values: { order: JSON.stringify(s.things) },
    rule: SITE_RULE,
    from: s.things.map((key) => `thing#${key}`),
    origin: 'derived',
    rawWhen: null,
    implausible: null,
    link: null
  };
}
