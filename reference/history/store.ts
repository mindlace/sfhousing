import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { readJson, yearOf, type FileEntry } from '../lib/store';
import type { Mark } from '../group/assemble';
import type { HistoryProjectsInputs, HistoryThingsInputs } from './key';
import type { ProjectState } from './projects';
import type { ThingsCounts } from './things';
import type { TraceResult } from './trace';

/** Under reference/data: `things/` and `projects/`, each with its manifest. */
export const HISTORY_DIR = 'history';
export const HISTORY_MANIFEST = 'manifest.json';
export const THINGS_RUN_HINT = 'run npx tsx reference/cli.ts history';

export const THINGS_FOLDERS = ['events', 'figures', 'things', 'sites'] as const;
export type ThingsFolder = (typeof THINGS_FOLDERS)[number];
export const PROJECTS_FOLDERS = ['projects', 'members'] as const;
export type ProjectsFolder = (typeof PROJECTS_FOLDERS)[number];

export interface HistoryThingsManifest {
  form: 1;
  key: string;
  inputs: HistoryThingsInputs;
  counts: ThingsCounts;
  trace: Pick<TraceResult, 'things' | 'items' | 'claims' | 'used' | 'itemsByRule'>;
  files: Record<ThingsFolder, FileEntry[]>;
}
export interface HistoryProjectsManifest {
  form: 1;
  key: string;
  inputs: HistoryProjectsInputs;
  counts: {
    projects: Record<ProjectState, number>;
    marks: Record<Mark, number>;
    samePermitPairs: number;
    entitledDiffers: number;
  };
  files: Record<ProjectsFolder, FileEntry[]>;
}

export const thingsDir = (dataDir: string): string => join(dataDir, HISTORY_DIR, 'things');
export const projectsDir = (dataDir: string): string => join(dataDir, HISTORY_DIR, 'projects');

/** CannotRun 'no history things under reference/data: run npx tsx reference/cli.ts history' when absent. */
export function readThingsManifest(dataDir: string): HistoryThingsManifest {
  const m = readJson<HistoryThingsManifest>(join(thingsDir(dataDir), HISTORY_MANIFEST));
  if (!m) throw new CannotRun(`no history things under reference/data: ${THINGS_RUN_HINT}`);
  return m;
}
export function readProjectsManifest(dataDir: string): HistoryProjectsManifest {
  const m = readJson<HistoryProjectsManifest>(join(projectsDir(dataDir), HISTORY_MANIFEST));
  if (!m) throw new CannotRun(`no history projects under reference/data: ${THINGS_RUN_HINT}`);
  return m;
}

const afterType = (id: string): string => id.slice(id.indexOf(':') + 1);

/** A thing's events, figures and thing item: the year in its id, else 'other'. */
export const thingBucket = (item: DerivedItem): string => yearOf(item.about.id);
/** A site: the first digit of the lot's block, else 'other'. */
export const siteBucket = (item: DerivedItem): string =>
  /^[0-9]/.test(item.about.id) ? item.about.id[0] : 'other';
/** A project item: the year in the first member's id (the project id after its type). */
export const projectBucket = (item: DerivedItem): string => yearOf(afterType(item.about.id));
/** A member: the year in the thing's id. */
export const memberBucket = thingBucket;
