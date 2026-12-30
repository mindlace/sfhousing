import { join } from 'node:path';
import { sortKeys } from '../../pipeline/lib/lock';
import type { DerivedItem, Evidence } from '../lib/claim';
import { prepare, writePrepared, yearOf, type FileEntry, type Prepared } from '../lib/store';
import type { ThingsCounts } from './things';
import type { TraceResult } from './trace';

/**
 * What the history writes and how: the folders, the buckets, the packing and the things manifest.
 * Both keys cover this file, so a change here moves them.
 */

/** Under reference/data: `things/` and `projects/`, each with its manifest. */
export const HISTORY_DIR = 'history';
export const HISTORY_MANIFEST = 'manifest.json';
export const THINGS_FOLDERS = [
  'events',
  'figures',
  'things',
  'sites',
  'imagery-sites',
  'imagery-events',
  'unsure'
] as const;
export type ThingsFolder = (typeof THINGS_FOLDERS)[number];
export const PROJECTS_FOLDERS = ['projects', 'members'] as const;
export type ProjectsFolder = (typeof PROJECTS_FOLDERS)[number];
/**
 * The brotli quality the buckets are packed at; recorded in each manifest. 5 packs the 563 MB of
 * lines in 2 s to 18.1 MB; 11 takes about 10 minutes for 15.1 MB.
 */
export const HISTORY_PACK_QUALITY = 5;

export const thingsDir = (dataDir: string): string => join(dataDir, HISTORY_DIR, 'things');
export const projectsDir = (dataDir: string): string => join(dataDir, HISTORY_DIR, 'projects');

const afterType = (id: string): string => id.slice(id.indexOf(':') + 1);
/** A thing's events, figures, thing item and image events: the year in its id, else 'other'. */
export const thingBucket = (item: DerivedItem): string => yearOf(item.about.id);
/** A site or an imaged site: the first digit of the lot's block, else 'other'. */
export const siteBucket = (item: DerivedItem): string =>
  /^[0-9]/.test(item.about.id) ? item.about.id[0] : 'other';
/** A project item: the year in the first member's id (the project id after its type). */
export const projectBucket = (item: DerivedItem): string => yearOf(afterType(item.about.id));
/** A member: the year in the thing's id. */
export const memberBucket = thingBucket;

/** The items in their buckets, checked and sorted as the store does. */
export function prepared(items: DerivedItem[], bucketOf: (i: DerivedItem) => string): Prepared[] {
  const buckets = new Map<string, Evidence[]>();
  for (const item of items) {
    const b = bucketOf(item);
    const list = buckets.get(b);
    if (list) list.push(item);
    else buckets.set(b, [item]);
  }
  return prepare(buckets);
}

export function thingsBuckets(out: {
  events: DerivedItem[];
  figures: DerivedItem[];
  things: DerivedItem[];
  sites: DerivedItem[];
  imagerySites: DerivedItem[];
  imageryEvents: DerivedItem[];
  unsure: DerivedItem[];
}): Record<ThingsFolder, Prepared[]> {
  return {
    events: prepared(out.events, thingBucket),
    figures: prepared(out.figures, thingBucket),
    things: prepared(out.things, thingBucket),
    sites: prepared(out.sites, siteBucket),
    'imagery-sites': prepared(out.imagerySites, siteBucket),
    'imagery-events': prepared(out.imageryEvents, thingBucket),
    unsure: prepared(out.unsure, thingBucket)
  };
}

/** `projectItems`' items: the project items and the member items, each in its own folder. */
export function projectsBuckets(items: DerivedItem[]): Record<ProjectsFolder, Prepared[]> {
  return {
    projects: prepared(
      items.filter((i) => i.event === 'history-project'),
      projectBucket
    ),
    members: prepared(
      items.filter((i) => i.event === 'link'),
      memberBucket
    )
  };
}

/** Writes each folder's buckets under `dir`; `force` rewrites every file. */
export function writeFolders<F extends string>(
  dir: string,
  folders: readonly F[],
  files: Record<F, Prepared[]>,
  before: Record<F, FileEntry[]> | undefined,
  force: boolean
): Record<F, FileEntry[]> {
  const written = {} as Record<F, FileEntry[]>;
  for (const folder of folders)
    written[folder] = writePrepared(
      join(dir, folder),
      files[folder],
      force ? [] : (before?.[folder] ?? []),
      HISTORY_PACK_QUALITY
    ).files;
  return written;
}

export const manifestText = (m: unknown): string => JSON.stringify(sortKeys(m), null, 2) + '\n';

export interface ThingsManifest<Inputs> {
  form: 1;
  key: string;
  inputs: Inputs;
  /** The brotli quality the files are packed at. */
  quality: number;
  counts: ThingsCounts;
  trace: Pick<TraceResult, 'things' | 'items' | 'claims' | 'used' | 'itemsByRule'>;
  files: Record<ThingsFolder, FileEntry[]>;
}

export function thingsManifest<Inputs>(o: {
  key: string;
  inputs: Inputs;
  counts: ThingsCounts;
  trace: TraceResult;
  files: Record<ThingsFolder, FileEntry[]>;
}): ThingsManifest<Inputs> {
  const { things, items, claims, used, itemsByRule } = o.trace;
  return {
    form: 1,
    key: o.key,
    inputs: o.inputs,
    quality: HISTORY_PACK_QUALITY,
    counts: o.counts,
    trace: { things, items, claims, used, itemsByRule },
    files: o.files
  };
}
