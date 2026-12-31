/** What the questions of the sizes are made from: the committed history, and the evidence. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DerivedItem } from '../lib/claim';
import { readBuckets } from '../lib/store';
import { thingKey } from '../group/things';
import { loadAllThings } from '../history/load';
import { readAllSummaries } from '../history/projects-step';
import { projectsDir, readProjectsManifest, readThingsManifest } from '../history/store';
import type { ThingSummary } from '../history/summary';

/** What was made last, kept while the manifests it was made from are the same. */
function kept<T>(manifests: string[], make: (dataDir: string) => T): (dataDir: string) => T {
  let last: { from: string; made: T } | null = null;
  return (dataDir) => {
    const paths = manifests.map((m) => join(dataDir, m, 'manifest.json'));
    const texts = paths.map((p) => (existsSync(p) ? readFileSync(p, 'utf8') : ''));
    const from = JSON.stringify([dataDir, ...texts]);
    if (last?.from !== from) {
      last = null;
      last = { from, made: make(dataDir) };
    }
    return last.made;
  };
}

export interface History {
  /** By thing key. */
  things: Map<string, ThingSummary>;
  /** The history's project items, as `wholeJobs` reads them. */
  projects: DerivedItem[];
  /** The id of a thing's project, by thing key. */
  projectOf: Map<string, string>;
}

/** The committed history, whole. Read once for all the questions. */
export const readHistory = kept(['history/things', 'history/projects'], (dataDir): History => {
  const { files } = readProjectsManifest(dataDir);
  const read = (folder: 'members' | 'projects'): DerivedItem[] =>
    [...readBuckets(join(projectsDir(dataDir), folder), files[folder])] as DerivedItem[];
  return {
    things: readAllSummaries(dataDir, readThingsManifest(dataDir).files),
    projects: read('projects'),
    projectOf: new Map(read('members').map((m) => [thingKey(m.about), m.link!.id]))
  };
});

/** All the evidence, as the questions show it. Read once for all of them: it is the slow part. */
export const readRecords = kept(['evidence', 'lots'], loadAllThings);
