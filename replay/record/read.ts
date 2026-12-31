import { join, resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import type { HistoryEvent } from '../../reference/history/kinds';
import {
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  thingsDir
} from '../../reference/history/store';
import type { Evidence, When as ClaimWhen } from '../../reference/lib/claim';
import { hashFiles, keyOf } from '../../reference/lib/key';
import { dataDir, readBuckets } from '../../reference/lib/store';
import { refuseDuringRun } from '../lib/during-run';
import { dataProblems, readData, writeData } from '../lib/files';
import {
  cut,
  type CannotSay,
  type DatedEvent,
  type EventName,
  type Figure,
  type FigureName,
  type IsoDay,
  type Project,
  type ReplayedHistory,
  type Thing,
  type ThingKind,
  type When
} from '../lib/form';
import { firstDayOf, isEarlier } from '../lib/days';
import { cmp } from '../lib/order';

export const RECORD_LAST_DAY: IsoDay = '2025-12-31';

/** The history's events in the replay's words; one with no word here is left out. */
const EVENT_NAMES: Partial<Record<HistoryEvent, EventName>> = {
  'application-filed': 'filed',
  'entitlement-approved': 'entitled',
  'permit-filed': 'permit-filed',
  'permit-issued': 'issued',
  authorised: 'authorised',
  'work-began': 'work-began',
  'first-certificate': 'certificate',
  'permit-completed': 'completed',
  withdrawn: 'withdrawn',
  disapproved: 'ended',
  cancelled: 'ended',
  ended: 'ended'
};
/** The order of events that share a day. */
const EVENT_ORDER: readonly EventName[] = [
  'filed',
  'entitled',
  'permit-filed',
  'issued',
  'authorised',
  'work-began',
  'certificate',
  'completed',
  'withdrawn',
  'ended'
];

/** The history holds no floor area. */
const CANNOT_SAY: CannotSay[] = ['floor-area'];

export const whenOf = (when: ClaimWhen): When => ('day' in when ? when.day : String(when.year));
export const keyOfItem = (item: Evidence): string => `${item.about.type}:${item.about.id}`;

/** Puts one event of the history among those of its thing, which keep the first of each name. */
export function takeEvent(events: Map<EventName, DatedEvent>, item: Evidence): void {
  const name = EVENT_NAMES[item.values.event as HistoryEvent];
  if (!name || !item.when) return;
  const when = whenOf(item.when);
  const before = events.get(name);
  if (before && !isEarlier(when, before.when)) return;
  // The claims for work begun are the on-site inspections: the first is the start, and the later
  // visits are not other claims of that day. Sources do disagree about the other events.
  const claimed =
    name === 'work-began' ? [] : (JSON.parse(item.values.claimed) as ClaimWhen[]).map(whenOf);
  const also = [...new Set(claimed)].filter((day) => day !== when).sort(cmp);
  events.set(name, { name, when, also });
}

interface Gathered {
  kind: ThingKind;
  lots: string[];
  events: Map<EventName, DatedEvent>;
  /** By the history's figure name, the latest dated. */
  figures: Map<string, { value: number; when: When | null }>;
}

function figuresOf(g: Gathered): Figure[] {
  const homes =
    g.kind === 'building'
      ? g.figures.get('homesPermitted')
      : g.kind === 'planning-case'
        ? (g.figures.get('homesEntitled') ?? g.figures.get('homesAppliedFor'))
        : undefined;
  const named: [FigureName, { value: number; when: When | null } | undefined][] = [
    ['affordable-homes', g.figures.get('affordableHomes')],
    ['homes', homes],
    ['homes-after', g.figures.get('homesAfter')],
    ['homes-before', g.figures.get('homesBefore')],
    ['homes-removed', g.figures.get('homesRemoved')],
    ['net-homes', g.kind === 'alteration' ? g.figures.get('netHomesHousingProduction') : undefined],
    ['stories', g.figures.get('stories')]
  ];
  return named.flatMap(([name, f]) => (f ? [{ name, value: f.value, when: f.when }] : []));
}

/** Every project of the committed history, one pass over each folder. */
function gather(repoRoot: string): Project[] {
  const data = dataDir(repoRoot);
  const things = readThingsManifest(data);
  const projects = readProjectsManifest(data);
  const items = (folder: 'things' | 'events' | 'figures') =>
    readBuckets(join(thingsDir(data), folder), things.files[folder]);

  const held = new Map<string, Gathered>();
  for (const item of items('things')) {
    const kind = item.values.kind;
    // An alteration of space, like an unresolved permit, is no thing of the replay's record.
    if (kind === 'unresolved' || kind === 'space-alteration') continue;
    held.set(keyOfItem(item), {
      kind: kind as ThingKind,
      lots: item.values.lots.split(/[\s,]+/).filter((lot) => lot !== ''),
      events: new Map(),
      figures: new Map()
    });
  }

  for (const item of items('events')) {
    const g = held.get(keyOfItem(item));
    if (g) takeEvent(g.events, item);
  }

  for (const item of items('figures')) {
    const g = held.get(keyOfItem(item));
    if (!g) continue;
    const when = item.when ? whenOf(item.when) : null;
    const before = g.figures.get(item.values.figure);
    if (before && (before.when ?? '') >= (when ?? '')) continue;
    g.figures.set(item.values.figure, { value: item.figures.value, when });
  }

  const projectOf = new Map<string, string>();
  for (const item of readBuckets(join(projectsDir(data), 'members'), projects.files.members)) {
    if (item.link) projectOf.set(keyOfItem(item), item.link.id);
  }

  const grouped = new Map<string, Thing[]>();
  for (const [id, g] of [...held].sort(([a], [b]) => cmp(a, b))) {
    const events = [...g.events.values()].sort(
      (a, b) => cmp(a.when, b.when) || EVENT_ORDER.indexOf(a.name) - EVENT_ORDER.indexOf(b.name)
    );
    const thing: Thing = {
      id,
      kind: g.kind,
      lots: g.lots,
      events,
      figures: figuresOf(g),
      site: null
    };
    const project = projectOf.get(id) ?? id;
    const list = grouped.get(project);
    if (list) list.push(thing);
    else grouped.set(project, [thing]);
  }
  return [...grouped].sort(([a], [b]) => cmp(a, b)).map(([id, list]) => ({ id, things: list }));
}

/** What shapes the gathered record: this file, what it reads and keeps with, and the days. */
const READER_CODE = [
  'pipeline/lib/lock.ts',
  'reference/history/store.ts',
  'reference/lib/claim.ts',
  'reference/lib/store.ts',
  'replay/lib/days.ts',
  'replay/lib/order.ts',
  'replay/lib/files.ts',
  'replay/record/read.ts'
];

/** Both history manifests' keys and the hashes of READER_CODE. */
export function recordKey(repoRoot: string): string {
  const data = dataDir(repoRoot);
  return keyOf({
    things: readThingsManifest(data).key,
    projects: readProjectsManifest(data).key,
    reader: hashFiles(resolve(import.meta.dirname, '../..'), READER_CODE)
  });
}

/**
 * The whole committed history, from its first event, cut at RECORD_LAST_DAY; `site` is null. What
 * is gathered, before the cut, is kept in the shared cache by `recordKey` and read from there.
 */
export function readRecord(repoRoot: string): ReplayedHistory {
  refuseDuringRun('the record');
  const key = recordKey(repoRoot);
  const cache = join(sharedCache().root, 'replay', 'record', key);
  let projects: Project[];
  if (dataProblems(cache, { record: key }).length === 0) {
    projects = readData<Project>(cache, 'projects');
  } else {
    projects = gather(repoRoot);
    writeData(cache, { projects }, { record: key });
  }
  const record = cut(
    { from: RECORD_LAST_DAY, until: RECORD_LAST_DAY, projects, cannotSay: CANNOT_SAY },
    RECORD_LAST_DAY
  );
  let from = record.from;
  for (const project of record.projects)
    for (const thing of project.things) {
      const first = firstDayOf(thing.events[0].when);
      if (first < from) from = first;
    }
  return { ...record, from };
}
