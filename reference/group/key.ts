import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { closure } from '../lib/imports';
import { hashFiles, keyOf, type FileHash } from '../lib/key';
import { HISTORY_RULE_PATHS } from '../history/rules';
import { HAND_READ_SPACE_PATH } from '../history/space';
import { readJson, type FileEntry } from '../lib/store';
import { CANDIDATE_RULES_PATH } from './candidates';
import { FINDINGS_DIR } from './findings';
import { POLICY_PATH } from './policy';
import { QUESTIONS_PATH } from './questions';

/** The files whose imports make up the grouping step: the run and what it reads. */
export const GROUP_ENTRIES = ['reference/group/run.ts'];

export interface GroupInputs {
  step: 'groups';
  /** The evidence manifest's key and the lots manifest's key; 'none' when absent. */
  evidence: string;
  lots: string;
  /** keyOf of the judgments' and the checks' manifest files; 'none' when absent. */
  judgments: string;
  checks: string;
  /** keyOf of the manifest's files of the answers on floor area and use; 'none' when absent. */
  space: string;
  /**
   * closure(GROUP_ENTRIES), the three rule files, the space questions' table and hand readings
   * where they are there, every file under reference/findings/.
   */
  files: FileHash[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every file under `rel` (relative to `root`), at any depth, with '/'; none when it is absent. */
function filesUnder(root: string, rel: string): string[] {
  if (!existsSync(join(root, rel))) return [];
  const out: string[] = [];
  for (const name of readdirSync(join(root, rel)).sort(cmp)) {
    const r = `${rel}/${name}`;
    if (statSync(join(root, r)).isDirectory()) out.push(...filesUnder(root, r));
    else out.push(r);
  }
  return out;
}

const keyIn = (path: string): string => readJson<{ key: string }>(path)?.key ?? 'none';
const filesIn = (path: string): string => {
  const m = readJson<{ files: FileEntry[] }>(path);
  return m ? keyOf(m.files) : 'none';
};

export function groupInputs(repoRoot: string, dataDir: string): GroupInputs {
  return {
    step: 'groups',
    evidence: keyIn(join(dataDir, 'evidence', 'manifest.json')),
    lots: keyIn(join(dataDir, 'lots', 'manifest.json')),
    judgments: filesIn(join(dataDir, 'judgments', 'manifest.json')),
    checks: filesIn(join(dataDir, 'checks', 'manifest.json')),
    space: filesIn(join(dataDir, 'space', 'manifest.json')),
    files: hashFiles(repoRoot, [
      ...closure(repoRoot, GROUP_ENTRIES),
      CANDIDATE_RULES_PATH,
      POLICY_PATH,
      QUESTIONS_PATH,
      ...[HISTORY_RULE_PATHS.space, HAND_READ_SPACE_PATH].filter((path) =>
        existsSync(join(repoRoot, path))
      ),
      ...filesUnder(repoRoot, FINDINGS_DIR)
    ])
  };
}
