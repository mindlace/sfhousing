import { join } from 'node:path';
import type { DerivedItem, Subject } from '../lib/claim';
import { readBucket, yearOf, type FileEntry } from '../lib/store';
import { thingKey } from '../group/things';
import { IMAGERY_EVENTS } from './imagery';
import { projectBucket, projectsDir, siteBucket, thingBucket, thingsDir } from './output';
import { readProjectsManifest, readThingsManifest } from './store';
import type { ThingSummary } from './summary';

/** Buckets already read, by folder, bucket and the hash the manifest names: a bucket is read once. */
const bucketsRead = new Map<string, DerivedItem[]>();

/** The bucket's items, or none when the manifest names no such bucket. */
function inBucket(dir: string, files: FileEntry[], bucket: string): DerivedItem[] {
  const entry = files.find((f) => f.bucket === bucket);
  if (!entry) return [];
  const key = `${dir}\n${entry.bucket}\n${entry.sha256}`;
  let items = bucketsRead.get(key);
  if (!items) {
    items = readBucket(dir, entry) as DerivedItem[];
    bucketsRead.set(key, items);
  }
  return items;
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

/** A site's imagery item (`imagery#<site>`), from one bucket; null when none. */
export function imageryOfSite(dataDir: string, site: string): DerivedItem | null {
  const manifest = readThingsManifest(dataDir);
  const probe = { about: { id: site } } as DerivedItem;
  return (
    inBucket(
      join(thingsDir(dataDir), 'imagery-sites'),
      manifest.files['imagery-sites'] ?? [],
      siteBucket(probe)
    ).find((i) => i.id === `imagery#${site}`) ?? null
  );
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const eventRank = (i: DerivedItem): number =>
  (IMAGERY_EVENTS as readonly string[]).indexOf(i.values.event);

/** A thing's image event items, from one bucket, by their later image, then event. */
export function imageryOfThing(dataDir: string, s: Subject): DerivedItem[] {
  const manifest = readThingsManifest(dataDir);
  const key = thingKey(s);
  const bucket = yearOf(key.slice(s.type.length + 1));
  return inBucket(
    join(thingsDir(dataDir), 'imagery-events'),
    manifest.files['imagery-events'] ?? [],
    bucket
  )
    .filter((i) => subjectText(i) === key)
    .sort(
      (a, b) =>
        cmp(a.rawWhen ?? '', b.rawWhen ?? '') || eventRank(a) - eventRank(b) || cmp(a.id, b.id)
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
