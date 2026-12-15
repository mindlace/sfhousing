import { join } from 'node:path';
import type { DerivedItem, Subject } from '../lib/claim';
import { readBucket, yearOf, type FileEntry } from '../lib/store';
import { thingKey } from '../group/things';
import {
  projectBucket,
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  siteBucket,
  thingBucket,
  thingsDir,
  type HistoryThingsManifest
} from './store';
import type { ThingSummary } from './summary';

/** The bucket's items, or none when the manifest names no such bucket. */
function inBucket(dir: string, files: FileEntry[], bucket: string): DerivedItem[] {
  const entry = files.find((f) => f.bucket === bucket);
  return entry ? (readBucket(dir, entry) as DerivedItem[]) : [];
}

/** `type:id` of the subject an item is about. */
const subjectText = (item: DerivedItem): string => `${item.about.type}:${item.about.id}`;

/** One thing's thing item, events and figures, from one bucket of each folder; null when none. */
export function thingHistory(dataDir: string, s: Subject): ThingSummary | null {
  const manifest = readThingsManifest(dataDir);
  const key = thingKey(s);
  const bucket = yearOf(key.slice(s.type.length + 1));
  const dir = (folder: string): string => join(thingsDir(dataDir), folder);
  const thing = inBucket(dir('things'), manifest.files.things, bucket).find(
    (i) => i.id === `thing#${key}`
  );
  if (!thing) return null;
  const mine = (folder: 'events' | 'figures'): DerivedItem[] =>
    inBucket(dir(folder), manifest.files[folder], bucket).filter((i) => subjectText(i) === key);
  return { thing, events: mine('events'), figures: mine('figures') };
}

/** Every thing's summary: the whole things folder, for the projects step when it is not recomputed. */
export function readAllSummaries(
  dataDir: string,
  manifest: HistoryThingsManifest
): Map<string, ThingSummary> {
  const dir = (folder: string): string => join(thingsDir(dataDir), folder);
  const out = new Map<string, ThingSummary>();
  for (const entry of manifest.files.things)
    for (const item of readBucket(dir('things'), entry) as DerivedItem[])
      out.set(subjectText(item), { thing: item, events: [], figures: [] });
  for (const folder of ['events', 'figures'] as const)
    for (const entry of manifest.files[folder])
      for (const item of readBucket(dir(folder), entry) as DerivedItem[])
        out.get(subjectText(item))?.[folder].push(item);
  return out;
}

/** A project's item (`history#<project id>`), from one bucket; null when none. */
export function projectHistory(dataDir: string, project: string): DerivedItem | null {
  const manifest = readProjectsManifest(dataDir);
  const probe = { about: { id: project } } as DerivedItem;
  return (
    inBucket(
      join(projectsDir(dataDir), 'projects'),
      manifest.files.projects,
      projectBucket(probe)
    ).find((i) => i.id === `history#${project}`) ?? null
  );
}

/** A lot's site item (`site#<lot>`), from one bucket; null when none. */
export function siteHistory(dataDir: string, lot: string): DerivedItem | null {
  const manifest = readThingsManifest(dataDir);
  const probe = { about: { id: lot } } as DerivedItem;
  return (
    inBucket(join(thingsDir(dataDir), 'sites'), manifest.files.sites, siteBucket(probe)).find(
      (i) => i.id === `site#${lot}`
    ) ?? null
  );
}

/** The project id a thing is a member of, from `history-member#<key>` in one bucket; null when none. */
export function projectOfThing(dataDir: string, s: Subject): string | null {
  const manifest = readProjectsManifest(dataDir);
  const key = thingKey(s);
  const probe = { about: { id: key.slice(s.type.length + 1) } } as DerivedItem;
  const member = inBucket(
    join(projectsDir(dataDir), 'members'),
    manifest.files.members,
    thingBucket(probe)
  ).find((i) => i.id === `history-member#${key}`);
  return member?.link?.id ?? null;
}
