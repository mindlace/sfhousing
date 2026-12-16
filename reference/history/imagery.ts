import type { Ground, ImageSource, Work } from '../imagery/files';
import type { When } from '../lib/claim';
import type { ImageryTable } from './rules';

/** The events a site's image readings and documents give. */
export const IMAGERY_EVENTS = [
  'old-building-gone',
  'site-cleared',
  'work-seen',
  'structure-seen',
  'work-stopped',
  'work-resumed',
  'finished-seen',
  'ground-broken-stated',
  'pause-stated',
  'resumed-stated'
] as const;
export type ImageryEvent = (typeof IMAGERY_EVENTS)[number];

/** One image reading of a site, as its claim holds it. */
export interface SiteReading {
  claim: string;
  /** A day, or a year with the month in rawWhen; null (no when) is left out and makes no event. */
  when: When | null;
  rawWhen: string | null;
  source: ImageSource;
  ground: Ground;
  work: Work;
  /** The buildings the reading names; null is the whole site. */
  buildings: string[] | null;
}
/** A document that states a day for the site; null when makes no event. */
export interface SiteDocumentClaim {
  claim: string;
  when: When | null;
  rawWhen: string | null;
  stated: 'ground-broken' | 'paused' | 'resumed';
  buildings: string[] | null;
}
/**
 * A ranged event: it happened after the `after` claim's day and no later than the `by` claim's.
 * No day is computed between them. `buildings` null is the site's.
 */
export interface SiteEvent {
  event: ImageryEvent;
  by: string;
  after: string | null;
  buildings: string[] | null;
  /** On a stop only: no image of its buildings up to its later image's date shows work or a
   * structure, so it follows only a clearing or a demolition. */
  noWorkSeenBefore?: true;
}
export interface SiteEventsResult {
  /** The dated readings in order. */
  order: SiteReading[];
  events: SiteEvent[];
  /** Claim ids of same-day readings of the same buildings that disagree on a field, in order. */
  sameDayDiffer: string[][];
}

type Dated = SiteReading & { when: When; rawWhen: string };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * By rawWhen as text (a year before every month of it, a month before every day of it), then
 * the table's source order, then claim id. Readings with no when are left out.
 */
export function orderReadings(readings: SiteReading[], table: ImageryTable): SiteReading[] {
  const rank = (s: ImageSource) => table.sourceOrder.indexOf(s);
  return readings
    .filter((r): r is Dated => r.when !== null && r.rawWhen !== null)
    .sort(
      (a, b) =>
        cmp(a.rawWhen, b.rawWhen) || rank(a.source) - rank(b.source) || cmp(a.claim, b.claim)
    );
}

/** Calendar months, from the first day of the month (or of the year when only a year is given). */
function monthIndex(rawWhen: string): number {
  const month = rawWhen.length >= 7 ? Number(rawWhen.slice(5, 7)) : 1;
  return Number(rawWhen.slice(0, 4)) * 12 + month - 1;
}
const usableGround = (r: SiteReading): Ground | null =>
  r.ground === 'cannot-tell' ? null : r.ground;
const isStructure = (g: Ground | null): boolean =>
  g === 'structure-unfinished' || g === 'finished-building';

/** The rules over one table: what a reading says about work. */
function readers(table: ImageryTable) {
  const workSeen = (r: SiteReading) => table.seesWork[r.source] && r.work === 'seen';
  const workNotSeen = (r: SiteReading) => table.seesWork[r.source] && r.work === 'not-seen';
  /** Idle, once the site was cleared or work was seen: work not seen and nothing finished or
   * old. A pass from a source that does not see work is never idle (no satellite regrowth). */
  const idle = (r: SiteReading) =>
    workNotSeen(r) && r.ground !== 'finished-building' && r.ground !== 'old-building';
  return { workSeen, workNotSeen, idle };
}

/**
 * The last reading before `index` that passes `test` and has a strictly earlier date as written,
 * as its claim id: a range needs two dates, so readings of one date never bound each other.
 */
function lastBefore(track: Dated[], index: number, test: (r: Dated) => boolean): string | null {
  const by = track[index].rawWhen;
  for (let i = index - 1; i >= 0; i--)
    if (track[i].rawWhen < by && test(track[i])) return track[i].claim;
  return null;
}

/** Two readings are of the same ground when either names no building or they share one. */
const sameGround = (a: SiteReading, b: SiteReading): boolean =>
  a.buildings === null ||
  b.buildings === null ||
  a.buildings.some((building) => b.buildings?.includes(building));

/** A start of a building's scan: an event and the place of its later image in the order. */
interface Start {
  event: SiteEvent;
  at: number;
}

/** On a site of several buildings, a whole-site structure is work seen only with work seen. */
const wholeSiteStructure = (r: SiteReading, several: boolean): boolean =>
  several && r.buildings === null && isStructure(r.ground);

/**
 * The site's own events, from every reading: old building gone and cleared (each against the
 * last usable reading of the same ground; no clearing once work was seen on the site). They are
 * starts every building's scan may begin at.
 */
function siteStarts(order: Dated[], table: ImageryTable, several: boolean): Start[] {
  const { workSeen } = readers(table);
  const seen = order.findIndex(
    (r) => workSeen(r) || (r.ground === 'structure-unfinished' && !wholeSiteStructure(r, several))
  );
  let gone: Start | null = null;
  let cleared: Start | null = null;
  order.forEach((r, i) => {
    const ground = usableGround(r);
    if (ground === null) return;
    // The last usable reading of the same ground from a strictly earlier date.
    let previous: Dated | null = null;
    for (let j = i - 1; j >= 0 && previous === null; j--)
      if (
        order[j].rawWhen < r.rawWhen &&
        usableGround(order[j]) !== null &&
        sameGround(order[j], r)
      )
        previous = order[j];
    if (previous === null) return;
    const event = (name: ImageryEvent): Start => ({
      event: { event: name, by: r.claim, after: (previous as Dated).claim, buildings: null },
      at: i
    });
    if (gone === null && previous.ground === 'old-building' && ground !== 'old-building')
      gone = event('old-building-gone');
    const beforeWork = seen < 0 || i <= seen;
    if (cleared === null && beforeWork && previous.ground === 'overgrown' && ground === 'bare')
      cleared = event('site-cleared');
  });
  // Set inside the loop's closure, so the types are restated.
  const found: (Start | null)[] = [gone as Start | null, cleared as Start | null];
  return found.filter((s): s is Start => s !== null);
}

/**
 * One building's work seen: the first reading with work seen that names it or names none, or
 * that names it and shows an unfinished structure (every reading on a site of one building);
 * after the last earlier reading with work not seen that names it or names none.
 */
function workSeenOf(
  order: Dated[],
  building: string | null,
  several: boolean,
  table: ImageryTable
): Start | null {
  const { workSeen, workNotSeen } = readers(table);
  const names = (r: Dated) => building !== null && (r.buildings ?? []).includes(building);
  const about = (r: Dated) => !several || r.buildings === null || names(r);
  const seen = order.findIndex(
    (r) =>
      (about(r) && workSeen(r)) || (r.ground === 'structure-unfinished' && (!several || names(r)))
  );
  if (seen < 0) return null;
  return {
    event: {
      event: 'work-seen',
      by: order[seen].claim,
      after: lastBefore(order, seen, (r) => about(r) && workNotSeen(r)),
      buildings: null
    },
    at: seen
  };
}

/** A stop or resume of one building's scan, before stops shared by buildings are merged. */
interface ScanEvent {
  event: 'work-stopped' | 'work-resumed' | 'work-seen';
  by: string;
  after: string | null;
  noWorkSeenBefore?: true;
}

/**
 * One building's scan of stops and resumes over its track (positions are places in the order;
 * an earlier end is always a reading of the track from a strictly earlier date, else null; the
 * last such of the readings that qualify),
 * from its first start until a finished reading. A run of idle readings in a row, at least
 * stop.minImages and stop.minMonths first to last, is a stop by its first, after the last
 * reading with work seen, else the start's later image. A start reading that is itself idle
 * opens the run, and the stop is then after the start event's own earlier end. The first
 * structure proves work went on: it ends a run and resumes a stop (after the last idle); if it
 * is idle it opens a new run, after the structure event's earlier end. Work seen resumes a stop.
 * A stop is marked noWorkSeenBefore when no image of the site about the building, by its first
 * idle image's date, shows work or a structure.
 * A finished reading of the building ends the scan with no resume (a whole-site one on a site of
 * several is read for its work only); any other reading is skipped.
 */
function scanBuilding(
  track: { reading: Dated; at: number }[],
  start: Start,
  structure: SiteEvent | null,
  table: ImageryTable,
  several: boolean,
  workShownBy: (rawWhen: string) => boolean
): ScanEvent[] {
  const { workSeen, idle } = readers(table);
  const out: ScanEvent[] = [];
  // An earlier end is only ever a reading of the building's own track.
  const own = new Set(track.map(({ reading }) => reading.claim));
  const ownOrNull = (claim: string | null) => (claim !== null && own.has(claim) ? claim : null);
  const dateOf = new Map(track.map(({ reading }) => [reading.claim, reading.rawWhen]));
  const ownList = (claim: string | null): string[] => {
    const held = ownOrNull(claim);
    return held === null ? [] : [held];
  };
  /** The last of `list` from a strictly earlier date than `by`'s. */
  const latestBefore = (list: string[], by: Dated): string | null => {
    for (let i = list.length - 1; i >= 0; i--)
      if ((dateOf.get(list[i]) as string) < by.rawWhen) return list[i];
    return null;
  };
  let run: Dated[] = [];
  // The readings that may end a stop (work seen, or the fallback), and the idle ones.
  let seen: string[] = ownList(start.event.by);
  const idles: string[] = [];
  let stopped = false;
  const openRun = (r: Dated, earlierEnd: string | null) => {
    run = [r];
    seen = ownList(earlierEnd);
    idles.push(r.claim);
  };
  for (const { reading: r, at } of track) {
    if (at < start.at) continue;
    // A whole-site finish on a site of several is not this building's: only its work is read.
    if (r.ground === 'finished-building' && (!several || r.buildings !== null)) break;
    const firstStructure = structure !== null && r.claim === structure.by;
    if (at === start.at && r.claim === start.event.by) {
      if (!workSeen(r) && idle(r)) openRun(r, start.event.after);
      else seen.push(r.claim);
      continue;
    }
    if (workSeen(r)) {
      if (stopped) out.push({ event: 'work-resumed', by: r.claim, after: latestBefore(idles, r) });
      stopped = false;
      run = [];
      seen.push(r.claim);
      continue;
    }
    if (firstStructure) {
      if (stopped) out.push({ event: 'work-resumed', by: r.claim, after: latestBefore(idles, r) });
      stopped = false;
      run = [];
      if (idle(r)) openRun(r, (structure as SiteEvent).after);
      else seen.push(r.claim);
      continue;
    }
    if (!idle(r)) continue;
    idles.push(r.claim);
    if (stopped) continue;
    run.push(r);
    const months = monthIndex(r.rawWhen) - monthIndex(run[0].rawWhen);
    if (run.length >= table.stop.minImages && months >= table.stop.minMonths) {
      out.push({
        event: 'work-stopped',
        by: run[0].claim,
        after: latestBefore(seen, run[0]),
        ...(workShownBy(run[0].rawWhen) ? {} : { noWorkSeenBefore: true as const })
      });
      stopped = true;
      run = [];
    }
  }
  return out;
}

/** A building's structure seen and finished seen, from its track. */
function structureEvents(
  track: Dated[],
  building: string | null
): { structure: SiteEvent | null; finished: SiteEvent | null } {
  // A site with no building named is read as one unnamed building: its events are the site's.
  const buildings = building === null ? null : [building];
  const first = track.findIndex((r) => isStructure(usableGround(r)));
  if (first < 0) return { structure: null, finished: null };
  const structure: SiteEvent = {
    event: 'structure-seen',
    by: track[first].claim,
    after: lastBefore(track, first, (r) => {
      const ground = usableGround(r);
      return ground !== null && !isStructure(ground);
    }),
    buildings
  };
  const done = track.findIndex((r) => r.ground === 'finished-building');
  const finished: SiteEvent | null =
    done < 0
      ? null
      : {
          event: 'finished-seen',
          by: track[done].claim,
          after: lastBefore(track, done, (r) => {
            const ground = usableGround(r);
            return ground !== null && ground !== 'finished-building';
          }),
          buildings
        };
  return { structure, finished };
}

/** Same-day readings of the same buildings that disagree on a field; cannot-tell disagrees with
 * nothing, and work is compared only between sources that see it. */
function sameDayDisagreements(order: Dated[], table: ImageryTable): string[][] {
  const groups = new Map<string, Dated[]>();
  for (const r of order) {
    if (r.rawWhen.length !== 10) continue;
    const key = JSON.stringify([r.rawWhen, r.buildings ? [...r.buildings].sort(cmp) : null]);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const differ = (values: (string | null)[]) =>
    new Set(values.filter((v): v is string => v !== null)).size > 1;
  const out: string[][] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const grounds = group.map(usableGround);
    const works = group.map((r) =>
      table.seesWork[r.source] && r.work !== 'cannot-tell' ? r.work : null
    );
    if (differ(grounds) || differ(works)) out.push(group.map((r) => r.claim));
  }
  return out;
}

/** The order of events by one image: a resume before a stop. */
const SORT_ORDER: readonly ImageryEvent[] = [
  'old-building-gone',
  'site-cleared',
  'work-seen',
  'structure-seen',
  'work-resumed',
  'work-stopped',
  'finished-seen',
  'ground-broken-stated',
  'pause-stated',
  'resumed-stated'
];

const STATED_EVENT: Record<SiteDocumentClaim['stated'], ImageryEvent> = {
  'ground-broken': 'ground-broken-stated',
  paused: 'pause-stated',
  resumed: 'resumed-stated'
};

/**
 * A site's events from its readings and documents. The site's own events (old building gone,
 * cleared) read every reading; each building's work seen reads those that name it or none.
 * Each building's track is the readings that name it and the whole-site readings that show no
 * structure, up to its first structure (every reading on a site of one building): structure
 * seen, finished seen, and one scan of stops and resumes from its first start. Work seen, stops
 * and resumes shared by every building are the site's (buildings null), else name the buildings
 * that share them. Each document is its own event, with no earlier end. Events in order of their
 * later end; a resume before a stop by the same image.
 */
export function siteEvents(
  readings: SiteReading[],
  documents: SiteDocumentClaim[],
  buildings: string[],
  table: ImageryTable
): SiteEventsResult {
  const order = orderReadings(readings, table) as Dated[];
  const several = buildings.length > 1;
  const { workSeen } = readers(table);
  const starts = siteStarts(order, table, several);
  const events: SiteEvent[] = starts.map((s) => s.event);
  const place = new Map(order.map((r, i) => [r.claim, i]));
  // Work seen, stops and resumes, by building, merged where buildings share them.
  const scanned = new Map<string, { event: ScanEvent; buildings: string[] }>();
  const share = (event: ScanEvent, building: string | null) => {
    const key = JSON.stringify([event.event, event.by, event.after, !!event.noWorkSeenBefore]);
    const entry = scanned.get(key) ?? { event, buildings: [] };
    if (building !== null) entry.buildings.push(building);
    scanned.set(key, entry);
  };
  // A site with no buildings named is scanned once, as the site.
  const scanFor = buildings.length > 0 ? buildings : [null];
  for (const building of scanFor) {
    const work = workSeenOf(order, building, several, table);
    if (work) share({ event: 'work-seen', by: work.event.by, after: work.event.after }, building);
    const names = (r: Dated) => building !== null && (r.buildings ?? []).includes(building);
    const candidates =
      scanFor.length === 1
        ? order
        : order.filter((r) => names(r) || (r.buildings === null && !isStructure(r.ground)));
    // Once the building's own structure is seen, a whole-site reading with no structure is
    // not about it; the structure is the same read either way.
    const first = structureEvents(candidates, building).structure;
    const structureAt = first ? (place.get(first.by) as number) : Infinity;
    const track =
      scanFor.length === 1
        ? candidates
        : candidates.filter(
            (r) => r.buildings !== null || (place.get(r.claim) as number) < structureAt
          );
    const { structure, finished } = structureEvents(track, building);
    if (structure) events.push(structure);
    if (finished) events.push(finished);
    // The scan also reads a whole-site structure with work seen, before the building's own.
    const inTrack = new Set(track);
    const scanTrack = several
      ? order.filter(
          (r) =>
            inTrack.has(r) ||
            (wholeSiteStructure(r, several) &&
              workSeen(r) &&
              (place.get(r.claim) as number) < structureAt)
        )
      : track;
    const buildingStarts = [
      ...starts,
      ...(work ? [work] : []),
      ...(structure ? [{ event: structure, at: place.get(structure.by) as number }] : [])
    ];
    if (buildingStarts.length === 0) continue;
    // The earliest start; on one image, the structure.
    const start = buildingStarts.reduce((a, b) =>
      b.at < a.at || (b.at === a.at && b.event === structure) ? b : a
    );
    const placed = scanTrack.map((reading) => ({
      reading,
      at: place.get(reading.claim) as number
    }));
    // Work or a structure shown, by the date given, on any image of the site about the building.
    const workShownBy = (rawWhen: string) =>
      order.some(
        (r) =>
          r.rawWhen <= rawWhen &&
          (building === null || r.buildings === null || r.buildings.includes(building)) &&
          (workSeen(r) || isStructure(r.ground))
      );
    for (const event of scanBuilding(placed, start, structure, table, several, workShownBy))
      share(event, building);
  }
  for (const { event, buildings: sharing } of scanned.values())
    events.push({
      ...event,
      buildings: sharing.length === buildings.length ? null : [...sharing].sort(cmp)
    });
  const dated = documents.filter((d) => d.when !== null && d.rawWhen !== null);
  for (const d of dated)
    events.push({
      event: STATED_EVENT[d.stated],
      by: d.claim,
      after: null,
      buildings: d.buildings
    });

  const position = new Map<string, [string, number]>();
  order.forEach((r, i) => position.set(r.claim, [r.rawWhen, i]));
  for (const d of dated) position.set(d.claim, [d.rawWhen as string, order.length]);
  const eventRank = (e: SiteEvent) => SORT_ORDER.indexOf(e.event);
  const sorted = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const [whenA, placeA] = position.get(a.e.by) as [string, number];
      const [whenB, placeB] = position.get(b.e.by) as [string, number];
      return cmp(whenA, whenB) || placeA - placeB || eventRank(a.e) - eventRank(b.e) || a.i - b.i;
    })
    .map(({ e }) => e);
  return { order, events: sorted, sameDayDiffer: sameDayDisagreements(order, table) };
}
