import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import { readJson } from '../lib/store';
import type { HistoryProjectsInputs, HistoryThingsInputs } from './key';
import { HISTORY_MANIFEST, projectsDir, thingsDir, type ThingsManifest } from './output';
import type { ProjectsManifest } from './projects-step';

export {
  HISTORY_DIR,
  HISTORY_MANIFEST,
  PROJECTS_FOLDERS,
  THINGS_FOLDERS,
  memberBucket,
  projectBucket,
  projectsDir,
  siteBucket,
  thingBucket,
  thingsDir,
  type ProjectsFolder,
  type ThingsFolder
} from './output';

export const THINGS_RUN_HINT = 'run npx tsx reference/cli.ts history';

export type HistoryThingsManifest = ThingsManifest<HistoryThingsInputs>;
export type HistoryProjectsManifest = ProjectsManifest<HistoryProjectsInputs>;

function read<T extends { form: unknown; quality: unknown }>(path: string, absent: string): T {
  const m = readJson<T>(path);
  if (!m) throw new CannotRun(absent);
  if (m.form !== 1) throw new CannotRun(`${path}: form ${String(m.form)}, expected 1`);
  if (typeof m.quality !== 'number') throw new CannotRun(`${path}: not a history manifest`);
  return m;
}

/** CannotRun 'no history things under reference/data: run npx tsx reference/cli.ts history' when absent. */
export function readThingsManifest(dataDir: string): HistoryThingsManifest {
  return read(
    join(thingsDir(dataDir), HISTORY_MANIFEST),
    `no history things under reference/data: ${THINGS_RUN_HINT}`
  );
}
export function readProjectsManifest(dataDir: string): HistoryProjectsManifest {
  return read(
    join(projectsDir(dataDir), HISTORY_MANIFEST),
    `no history projects under reference/data: ${THINGS_RUN_HINT}`
  );
}
