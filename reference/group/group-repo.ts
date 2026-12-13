import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Claim } from '../lib/claim';
import { closure } from '../lib/imports';
import { repoRoot } from '../test/fixture';
import { GROUP_ENTRIES } from './key';
import { writeRepo } from './test-repo';

/**
 * For tests of `group`: `writeRepo` (the committed rules, evidence of `claims`, no lots) and a
 * copy of the code the groups' key covers, so the key can be taken in `root`. Returns the data
 * folder.
 */
export function groupRepo(
  root: string,
  claims: Claim[],
  o: { rules?: Record<string, unknown> } = {}
): string {
  const dataDir = writeRepo(root, claims, o);
  for (const file of closure(repoRoot, GROUP_ENTRIES)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repoRoot, file), join(root, file));
  }
  return dataDir;
}
