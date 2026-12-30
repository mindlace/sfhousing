import { join } from 'node:path';
import type { DerivedItem } from '../lib/claim';
import { readBucket, type FileEntry } from '../lib/store';
import type { Mark } from '../group/assemble';
import { HISTORY_PACK_QUALITY, thingsDir, type ProjectsFolder, type ThingsFolder } from './output';
import {
  newBuildingSamePairs,
  projectItems,
  readGroupsForHistory,
  type ProjectState
} from './projects';
import { readTracedWork, traceSpaceJobs } from './space-trace';
import type { ThingSummary } from './summary';
import { traceProject, type Unexplained } from './trace';
import { wholeJobs } from './whole-jobs';

/**
 * The projects step: the grouping's projects over the things' summaries, each project item traced,
 * and the projects manifest. The projects key covers this file.
 */

export interface ProjectsCounts {
  projects: Record<ProjectState, number>;
  marks: Record<Mark, number>;
  samePermitPairs: number;
  entitledDiffers: number;
  /**
   * Jobs of floor area and use, each once however many projects it lies over (`wholeJobs`): all,
   * those of several permits, and the permits bridged in them.
   */
  jobs: Record<'all' | 'several' | 'bridged', number>;
}
export interface ProjectsManifest<Inputs> {
  form: 1;
  key: string;
  inputs: Inputs;
  /** The brotli quality the files are packed at. */
  quality: number;
  counts: ProjectsCounts;
  files: Record<ProjectsFolder, FileEntry[]>;
}

export interface ProjectsMade {
  items: DerivedItem[];
  counts: ProjectsCounts;
  unexplained: Unexplained[];
}

/** The project and member items over the things' summaries, each project item traced. */
export function makeProjects(dataDir: string, summaries: Map<string, ThingSummary>): ProjectsMade {
  const groups = readGroupsForHistory(dataDir);
  const items = projectItems(groups, summaries);
  const unexplained: Unexplained[] = [];
  const counts: ProjectsCounts = {
    projects: { open: 0, ended: 0, delivered: 0, 'delivered-in-part': 0 },
    marks: { settled: 0, unsettled: 0, contradicted: 0 },
    samePermitPairs: newBuildingSamePairs(groups, summaries),
    entitledDiffers: 0,
    jobs: { all: 0, several: 0, bridged: 0 }
  };
  const work = readTracedWork(dataDir);
  for (const item of items) {
    if (item.event !== 'history-project') continue;
    unexplained.push(...traceProject(item, summaries));
    unexplained.push(...traceSpaceJobs(item, summaries, work));
    counts.projects[item.values.state as ProjectState]++;
    counts.marks[item.values.mark as Mark]++;
    const gap = item.figures.entitledLessPermitted;
    if (gap !== undefined && gap !== 0) counts.entitledDiffers++;
  }
  for (const job of wholeJobs(items, summaries)) {
    counts.jobs.all++;
    if (job.permits.length > 1) counts.jobs.several++;
    counts.jobs.bridged += job.bridged?.length ?? 0;
  }
  return { items, counts, unexplained };
}

export function projectsManifest<Inputs>(o: {
  key: string;
  inputs: Inputs;
  counts: ProjectsCounts;
  files: Record<ProjectsFolder, FileEntry[]>;
}): ProjectsManifest<Inputs> {
  return {
    form: 1,
    key: o.key,
    inputs: o.inputs,
    quality: HISTORY_PACK_QUALITY,
    counts: o.counts,
    files: o.files
  };
}

/** `type:id` of the subject an item is about. */
const subjectText = (item: DerivedItem): string => `${item.about.type}:${item.about.id}`;

/** Every thing's summary, read from the committed things folder (the things step is not rerun). */
export function readAllSummaries(
  dataDir: string,
  files: Record<ThingsFolder, FileEntry[]>
): Map<string, ThingSummary> {
  const dir = (folder: string): string => join(thingsDir(dataDir), folder);
  const out = new Map<string, ThingSummary>();
  for (const entry of files.things)
    for (const item of readBucket(dir('things'), entry) as DerivedItem[])
      out.set(subjectText(item), { thing: item, events: [], figures: [] });
  for (const folder of ['events', 'figures'] as const)
    for (const entry of files[folder])
      for (const item of readBucket(dir(folder), entry) as DerivedItem[])
        out.get(subjectText(item))?.[folder].push(item);
  return out;
}
