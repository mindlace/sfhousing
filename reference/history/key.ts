import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { closure } from '../lib/imports';
import { hashFiles, keyOf, type FileHash } from '../lib/key';
import { readJson, type FileEntry } from '../lib/store';
import { HAND_READ_STRUCTURE_PATH } from './new-structure';
import { HISTORY_RULE_PATHS } from './rules';

/**
 * The files whose imports make up the things step: the run, what it reads, and `output.ts` (the
 * folders, buckets, packing and manifest). `group/things`, `state`, `stated` and `questions` are in
 * it by design: they are the shared index and pair-state code the not-homes questions use, not the
 * grouping (its run, assemble, policy, candidates and judgments are outside).
 */
export const HISTORY_THINGS_ENTRIES = [
  'reference/history/things.ts',
  'reference/history/output.ts'
];
/** The projects step: its run (`projects-step.ts`, which reads the summaries) and `output.ts`. */
export const HISTORY_PROJECTS_ENTRIES = [
  'reference/history/projects.ts',
  'reference/history/projects-step.ts',
  'reference/history/output.ts'
];

export interface HistoryThingsInputs {
  step: 'history-things';
  form: 1;
  /** The evidence manifest's key and the lots manifest's key; 'none' when absent. */
  evidence: string;
  lots: string;
  /** keyOf of the not-homes manifest's files; 'none' when absent. */
  notHomes: string;
  /** keyOf of the new-structure manifest's files; 'none' when absent. */
  newStructure: string;
  /** closure(HISTORY_THINGS_ENTRIES), the eight rule files and the hand-read alterations. */
  files: FileHash[];
}
export interface HistoryProjectsInputs {
  step: 'history-projects';
  form: 1;
  /** The things manifest's key and the groups manifest's key; 'none' when absent. */
  things: string;
  groups: string;
  /** closure(HISTORY_PROJECTS_ENTRIES). */
  files: FileHash[];
}

const keyIn = (path: string): string => readJson<{ key: string }>(path)?.key ?? 'none';
const filesIn = (path: string): string => {
  const m = readJson<{ files: FileEntry[] }>(path);
  return m ? keyOf(m.files) : 'none';
};

export function historyThingsInputs(repoRoot: string, dataDir: string): HistoryThingsInputs {
  return {
    step: 'history-things',
    form: 1,
    evidence: keyIn(join(dataDir, 'evidence', 'manifest.json')),
    lots: keyIn(join(dataDir, 'lots', 'manifest.json')),
    notHomes: filesIn(join(dataDir, 'not-homes', 'manifest.json')),
    newStructure: filesIn(join(dataDir, 'new-structure', 'manifest.json')),
    files: hashFiles(repoRoot, [
      ...closure(repoRoot, HISTORY_THINGS_ENTRIES),
      ...Object.values(HISTORY_RULE_PATHS),
      // Absent, it decides nothing and is left out.
      ...(existsSync(join(repoRoot, HAND_READ_STRUCTURE_PATH)) ? [HAND_READ_STRUCTURE_PATH] : [])
    ])
  };
}

/** `thingsKey` stands in for the things manifest's key when the run is about to write it. */
export function historyProjectsInputs(
  repoRoot: string,
  dataDir: string,
  thingsKey?: string
): HistoryProjectsInputs {
  return {
    step: 'history-projects',
    form: 1,
    things: thingsKey ?? keyIn(join(dataDir, 'history', 'things', 'manifest.json')),
    groups: keyIn(join(dataDir, 'groups', 'manifest.json')),
    files: hashFiles(repoRoot, closure(repoRoot, HISTORY_PROJECTS_ENTRIES))
  };
}
