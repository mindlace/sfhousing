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
   * old, or regrowth on a pass from a source that does not see work. */
  const idle = (r: SiteReading) =>
    (workNotSeen(r) && r.ground !== 'finished-building' && r.ground !== 'old-building') ||
    (!table.seesWork[r.source] && r.ground === 'overgrown');
  return { workSeen, workNotSeen, idle };
}

/**
 * Stops and resumes on a track, from its start (the clearing, the old building gone, the first
 * work or the structure). A run of idle readings in a row, at least stop.minImages and
 * stop.minMonths first to last, is a stop by its first, after the last reading with work seen,
 * else the start's later image. A start reading that is itself idle is the run's first, and the
 * stop is then after the start event's own earlier end (`startAfter`, null when it has none).
 * Readings that are neither idle nor show work are skipped; work seen or a finished building
 * ends the run. A resume is the first reading with work seen after a stop, after the last idle.
 */
function stopsAndResumes(
  track: Dated[],
  start: number,
  startAfter: string | null,
  buildings: string[] | null,
  table: ImageryTable,
  out: SiteEvent[]
): void {
  const { workSeen, idle } = readers(table);
  const startIdle = !workSeen(track[start]) && idle(track[start]);
  let run: Dated[] = startIdle ? [track[start]] : [];
  let lastSeen = startIdle ? startAfter : track[start].claim;
  let lastIdle: string | null = startIdle ? track[start].claim : null;
  let stopped = false;
  for (const r of track.slice(start + 1)) {
    if (workSeen(r)) {
      if (stopped) out.push({ event: 'work-resumed', by: r.claim, after: lastIdle, buildings });
      stopped = false;
      run = [];
      lastSeen = r.claim;
      continue;
    }
    if (r.ground === 'finished-building') break;
    if (!idle(r)) continue;
    lastIdle = r.claim;
    if (stopped) continue;
    run.push(r);
    const months = monthIndex(r.rawWhen) - monthIndex(run[0].rawWhen);
    if (run.length >= table.stop.minImages && months >= table.stop.minMonths) {
      out.push({ event: 'work-stopped', by: run[0].claim, after: lastSeen, buildings });
      stopped = true;
      run = [];
    }
  }
}

/** The last reading before `index` that passes `test`, as its claim id. */
function lastBefore(track: Dated[], index: number, test: (r: Dated) => boolean): string | null {
  for (let i = index - 1; i >= 0; i--) if (test(track[i])) return track[i].claim;
  return null;
}

/** Two readings are of the same ground when either names no building or they share one. */
const sameGround = (a: SiteReading, b: SiteReading): boolean =>
  a.buildings === null ||
  b.buildings === null ||
  a.buildings.some((building) => b.buildings?.includes(building));

function siteTrack(order: Dated[], table: ImageryTable, out: SiteEvent[]): void {
  const { workSeen, workNotSeen } = readers(table);
  let gone: SiteEvent | null = null;
  let cleared: SiteEvent | null = null;
  const at = new Map<SiteEvent, number>();
  order.forEach((r, i) => {
    const ground = usableGround(r);
    if (ground === null) return;
    let previous: Dated | null = null;
    for (let j = i - 1; j >= 0 && previous === null; j--)
      if (usableGround(order[j]) !== null && sameGround(order[j], r)) previous = order[j];
    if (previous === null) return;
    if (gone === null && previous.ground === 'old-building' && ground !== 'old-building') {
      gone = { event: 'old-building-gone', by: r.claim, after: previous.claim, buildings: null };
      at.set(gone, i);
    }
    if (cleared === null && previous.ground === 'overgrown' && ground === 'bare') {
      cleared = { event: 'site-cleared', by: r.claim, after: previous.claim, buildings: null };
      at.set(cleared, i);
    }
  });
  const seen = order.findIndex((r) => workSeen(r) || r.ground === 'structure-unfinished');
  let workEvent: SiteEvent | null = null;
  if (seen >= 0) {
    workEvent = {
      event: 'work-seen',
      by: order[seen].claim,
      after: lastBefore(order, seen, workNotSeen),
      buildings: null
    };
    at.set(workEvent, seen);
  }
  const starts = [gone, cleared, workEvent].filter((e): e is SiteEvent => e !== null);
  out.push(...starts);
  if (starts.length === 0) return;
  // The earliest start; a clearing before work seen on one reading.
  const first = starts.reduce((a, b) => ((at.get(b) as number) < (at.get(a) as number) ? b : a));
  const start = at.get(first) as number;
  const structure = order.findIndex((r) => isStructure(usableGround(r)));
  const beforeStructure = structure >= 0 ? order.slice(0, structure) : order;
  if (start < beforeStructure.length)
    stopsAndResumes(beforeStructure, start, first.after, null, table, out);
}

/**
 * `track`: the readings that name the building (every reading on a site of one). `context`: the
 * track with the whole-site readings beside it; a whole-site reading with no structure says no
 * building stands, so it may be the structure's earlier end, but it never makes an event here.
 */
function buildingTrack(
  track: Dated[],
  context: Dated[],
  building: string,
  table: ImageryTable,
  out: SiteEvent[]
): void {
  const buildings = [building];
  const structure = track.findIndex((r) => isStructure(usableGround(r)));
  if (structure < 0) return;
  const structureSeen: SiteEvent = {
    event: 'structure-seen',
    by: track[structure].claim,
    after: lastBefore(context, context.indexOf(track[structure]), (r) => {
      const ground = usableGround(r);
      return ground !== null && !isStructure(ground);
    }),
    buildings
  };
  out.push(structureSeen);
  const finished = track.findIndex((r) => r.ground === 'finished-building');
  if (finished >= 0)
    out.push({
      event: 'finished-seen',
      by: track[finished].claim,
      after: lastBefore(track, finished, (r) => {
        const ground = usableGround(r);
        return ground !== null && ground !== 'finished-building';
      }),
      buildings
    });
  stopsAndResumes(track, structure, structureSeen.after, buildings, table, out);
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

const STATED_EVENT: Record<SiteDocumentClaim['stated'], ImageryEvent> = {
  'ground-broken': 'ground-broken-stated',
  paused: 'pause-stated',
  resumed: 'resumed-stated'
};

/**
 * A site's events from its readings and documents. The site track reads every reading: old
 * building gone and cleared (each against the last reading of the same ground), work seen, and stops and resumes while no structure is seen. Each
 * building's track reads the readings that name it (every reading on a site of one building):
 * structure seen, finished seen, and stops and resumes after its structure. Each document is its
 * own event, with no earlier end. Events in order of their later end.
 */
export function siteEvents(
  readings: SiteReading[],
  documents: SiteDocumentClaim[],
  buildings: string[],
  table: ImageryTable
): SiteEventsResult {
  const order = orderReadings(readings, table) as Dated[];
  const events: SiteEvent[] = [];
  siteTrack(order, table, events);
  for (const building of buildings) {
    const names = (r: Dated) => r.buildings !== null && r.buildings.includes(building);
    const track = buildings.length === 1 ? order : order.filter(names);
    const context =
      buildings.length === 1 ? order : order.filter((r) => r.buildings === null || names(r));
    buildingTrack(track, context, building, table, events);
  }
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
  const eventRank = (e: SiteEvent) => IMAGERY_EVENTS.indexOf(e.event);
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
