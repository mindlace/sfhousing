/**
 * The panel buckets (docs/dev/history-page.md, "Panel buckets"): each project's events, with
 * their days, support and sources, in the bucket its id hashes to. A source carries the claim's
 * source name, and its link, title and quote as recorded; nothing else of a claim (no reader, no
 * checker, no note) reaches the page.
 */
import { OFFICE_EVENTS, type HistoryEvent } from '../../reference/history/kinds';
import type { DerivedItem, Subject } from '../../reference/lib/claim';
import { knownFrom, type Recorded } from '../../src/lib/history/days';
import type { HistoryRecord, PanelThing } from '../../src/lib/history/file';
import type { HistoryInput } from './record';

/** How many bucket files the panel's details are spread over. */
export const PANEL_BUCKETS = 64;

/** The bucket a project's details sit in: FNV-1a of its id, modulo PANEL_BUCKETS. */
export function panelBucketOf(projectId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < projectId.length; i++) {
    hash ^= projectId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % PANEL_BUCKETS;
}

/** A reading's image source, by the name the panel gives it. */
const IMAGE_SOURCE_NAMES: Record<string, string> = {
  naip: 'NAIP aerial photo',
  'sentinel-2': 'Copernicus Sentinel-2',
  'google-earth': 'Google Earth',
  'street-view': 'Google Street View'
};

type Source = PanelThing['events'][number]['sources'][number];

const isWebLink = (text: string | undefined): text is string => {
  if (!text) return false;
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
};

/** The sources of an item's claims, once each, in the order of `from`. */
function sourcesOf(input: HistoryInput, from: string[]): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const id of from) {
    const claim = input.claim(id);
    const source = claim?.row.source ?? id.slice(0, id.indexOf('#'));
    const v = claim?.values ?? {};
    const name =
      source === 'hand-imagery' && IMAGE_SOURCE_NAMES[v.source]
        ? IMAGE_SOURCE_NAMES[v.source]
        : input.sourceLabel(source);
    const entry: Source = { name };
    const link = v.url ?? v.link;
    if (isWebLink(link)) entry.link = link;
    const title = v.title ?? v.documentTitle;
    if (title) entry.title = title;
    if (v.quote) entry.quote = v.quote;
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

const recordedOfWhen = (when: DerivedItem['when']): Recorded | null =>
  when === null ? null : 'day' in when ? { day: when.day } : { year: when.year };

/** A day, month or year text as written, as a Recorded; null for any other text. */
export function recordedOf(text: string | null | undefined): Recorded | null {
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { day: text };
  if (/^\d{4}-\d{2}$/.test(text)) return { month: text };
  if (/^\d{4}$/.test(text)) return { year: Number(text) };
  return null;
}

const STATED = new Set(['ground-broken-stated', 'pause-stated', 'resumed-stated']);

type PanelEvent = PanelThing['events'][number];

/** Whether the page draws a history event; a planning case's office entries it does not yet. */
export const isDrawnEvent = (e: DerivedItem): boolean =>
  !OFFICE_EVENTS.includes(e.values.event as HistoryEvent);

/** A thing's events for the panel: the history's own, then its image and document events. */
function thingEvents(input: HistoryInput, s: Subject): PanelEvent[] {
  const events: PanelEvent[] = [];
  for (const item of (input.thingHistory(s)?.events ?? []).filter(isDrawnEvent))
    events.push({
      event: item.values.event,
      when: recordedOfWhen(item.when),
      support: item.values.support || 'single',
      sources: sourcesOf(input, item.from)
    });
  for (const item of input.imageryOfThing(s)) {
    const event: PanelEvent = {
      event: item.values.event,
      when: recordedOf(item.rawWhen),
      support: 'single',
      sources: sourcesOf(input, item.from)
    };
    if (!STATED.has(item.values.event)) event.range = { after: recordedOf(item.values.after) };
    events.push(event);
  }
  const order = (e: PanelEvent) => (e.when ? knownFrom(e.when) : Infinity);
  return events.sort(
    (a, b) => order(a) - order(b) || (a.event < b.event ? -1 : a.event > b.event ? 1 : 0)
  );
}

/** Every project's things' details, by bucket. */
export function panelBuckets(
  input: HistoryInput,
  r: HistoryRecord
): Map<number, Record<string, PanelThing[]>> {
  const out = new Map<number, Record<string, PanelThing[]>>();
  for (const p of r.projects) {
    const bucket = out.get(p.bucket) ?? {};
    bucket[p.id] = p.things.map((t) => {
      const at = t.id.indexOf(':');
      const s = { type: t.id.slice(0, at), id: t.id.slice(at + 1) } as Subject;
      return { id: t.id, events: thingEvents(input, s) };
    });
    out.set(p.bucket, bucket);
  }
  return new Map([...out].sort(([a], [b]) => a - b));
}
