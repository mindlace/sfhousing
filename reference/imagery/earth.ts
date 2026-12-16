import { join } from 'node:path';
import type { SiteEventsResult, SiteReading } from '../history/imagery';
import { readHistoryRules } from '../history/rules';
import { buildingsHere, type ImageReading, type ImagerySite, type ImageSource } from './files';

/**
 * Which sites go on to Google Earth, and why. A site with an unfinished building (one the City
 * did not deliver), or with no building, goes on for any reason but the last; a site listed only
 * as part of the finished sample goes on only for the last.
 */
export const EARTH_REASONS = [
  'stop-range-over-12-months',
  'stop-unconfirmed',
  'readers-differ',
  'partner-differs',
  'finished-not-delivered',
  'nothing-told',
  'start-range-over-3-months'
] as const;
export type EarthReason = (typeof EARTH_REASONS)[number];

/** The sources free to read; Google Earth and Street View are not. */
const FREE_SOURCES: readonly ImageSource[] = ['naip', 'sentinel-2'];
const STOP_MONTHS = 12;
const START_MONTHS = 3;

let committed: Record<ImageSource, boolean> | null = null;
/**
 * Which sources see work, from the committed imagery table, read once, when the caller gives
 * none; CannotRun when the table cannot be read.
 */
function committedSeesWork(): Record<ImageSource, boolean> {
  committed ??= readHistoryRules(join(import.meta.dirname, '../..')).imagery.seesWork;
  return committed;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The first (or last) day a day, month or year text covers, as a UTC day number. */
function edge(text: string, end: 'first' | 'last'): { y: number; m: number; d: number } {
  const y = Number(text.slice(0, 4));
  if (text.length === 10) return { y, m: Number(text.slice(5, 7)), d: Number(text.slice(8, 10)) };
  const m = text.length === 7 ? Number(text.slice(5, 7)) : end === 'first' ? 1 : 12;
  const d = end === 'first' ? 1 : new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, d };
}
const dayNumber = (p: { y: number; m: number; d: number }): number =>
  Date.UTC(p.y, p.m - 1, p.d) / DAY_MS;

/**
 * Whether the range after `after` and by `by` (day, month or year texts, as written) is over
 * `months` whole months at its widest: from the first day `after` allows to the last day `by`
 * allows. Exactly `months` is not over.
 */
export function overMonths(after: string, by: string, months: number): boolean {
  const from = edge(after, 'first');
  const to = edge(by, 'last');
  const total = from.m - 1 + months;
  const y = from.y + Math.floor(total / 12);
  const m = (total % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return dayNumber(to) > dayNumber({ y, m, d: Math.min(from.d, last) });
}

const permitOf = (b: string): string => (b.startsWith('permit:') ? b.slice('permit:'.length) : b);
const whenOf = (r: ImageReading): string => r.day ?? r.month ?? String(r.year);
/** One image of the same ground: source, image, its date and the buildings named. */
const imageKey = (r: ImageReading): string =>
  [r.source, r.image, whenOf(r), r.buildings ? [...r.buildings].sort().join(',') : '*'].join('|');

/**
 * The reasons a read site goes on to Google Earth, in EARTH_REASONS order; none for a site with
 * no readings. Ranges are measured on dates as written; a range with no earlier end is over any
 * bound. `delivered` holds the permit numbers the City delivered; `partner`, the outcomes of
 * the partner's verdicts held to the site.
 */
export function earthWanted(o: {
  site: ImagerySite;
  events: SiteEventsResult;
  second: ImagerySite | null;
  partner: { outcome: string }[];
  delivered: Set<string>;
  seesWork?: Record<ImageSource, boolean>;
}): EarthReason[] {
  const { site, events } = o;
  if (site.readings.length === 0) return [];
  const seesWork = o.seesWork ?? committedSeesWork();
  const raw = new Map(events.order.map((r) => [r.claim, r.rawWhen as string]));
  const position = new Map(events.order.map((r, i) => [r.claim, i]));
  const wider = (after: string | null, by: string, months: number): boolean => {
    const from = after === null ? undefined : raw.get(after);
    const to = raw.get(by);
    return from === undefined || to === undefined || overMonths(from, to, months);
  };

  // A building that stands elsewhere is not on these images: it is not in the sample, does not
  // make the site unfinished, and is not finished on them. A site with buildings, all elsewhere,
  // has none of its own to read for.
  const here = buildingsHere(site);
  if (site.buildings.length > 0 && here.length === 0) return [];
  const sampleOnly = site.groups.length > 0 && site.groups.every((g) => g === 'finished-sample');
  if (sampleOnly) {
    const starts = events.events.filter((e) => e.event === 'work-seen');
    const wide = starts.length === 0 || starts.some((e) => wider(e.after, e.by, START_MONTHS));
    return wide ? ['start-range-over-3-months'] : [];
  }
  const unfinished = here.length === 0 || here.some((b) => !o.delivered.has(b));
  if (!unfinished) return [];

  const reasons = new Set<EarthReason>();
  const stops = events.events.filter((e) => e.event === 'work-stopped');
  if (stops.some((e) => wider(e.after, e.by, STOP_MONTHS)))
    reasons.add('stop-range-over-12-months');

  // Work seen, and the last image that says anything of work idle with no stop after the work.
  const workSeen = (r: SiteReading) => seesWork[r.source] && r.work === 'seen';
  // A pass from a source that does not see work is never idle (no satellite regrowth).
  const idle = (r: SiteReading) =>
    seesWork[r.source] &&
    r.work === 'not-seen' &&
    r.ground !== 'finished-building' &&
    r.ground !== 'old-building';
  const usable = events.order.filter(
    (r) => (seesWork[r.source] && r.work !== 'cannot-tell') || idle(r)
  );
  const starts = events.events.filter((e) => e.event === 'work-seen' || e.event === 'work-resumed');
  if (starts.length > 0 && usable.length > 0 && idle(usable[usable.length - 1])) {
    const lastWork = Math.max(
      ...events.order.map((r, i) => (workSeen(r) ? i : -1)),
      ...starts.map((e) => position.get(e.by) ?? -1)
    );
    if (!stops.some((e) => (position.get(e.by) ?? -1) > lastWork)) reasons.add('stop-unconfirmed');
  }

  if (o.second) {
    const firstRead = new Map(site.readings.map((r) => [imageKey(r), r]));
    if (
      o.second.readings.some((r) => {
        const mine = firstRead.get(imageKey(r));
        return mine !== undefined && (mine.ground !== r.ground || mine.work !== r.work);
      })
    )
      reasons.add('readers-differ');
  }
  if (o.partner.some((p) => p.outcome === 'differs')) reasons.add('partner-differs');

  for (const e of events.events)
    if (e.event === 'finished-seen') {
      const owners = (e.buildings ?? here).map(permitOf);
      if (owners.length === 0 || owners.some((b) => !o.delivered.has(b)))
        reasons.add('finished-not-delivered');
    }

  const free = site.readings.filter((r) => FREE_SOURCES.includes(r.source));
  if (free.length > 0 && free.every((r) => r.ground === 'cannot-tell')) reasons.add('nothing-told');

  return EARTH_REASONS.filter((r) => reasons.has(r));
}
