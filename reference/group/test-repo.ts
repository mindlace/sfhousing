import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Claim } from '../lib/claim';
import { evidenceDir, MANIFEST } from '../lib/evidence';
import { writeBuckets, writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { CANDIDATE_RULES_PATH } from './candidates';
import { REFILES_PATH } from './known';
import { POLICY_PATH } from './policy';
import { QUESTIONS_PATH } from './questions';

/** No copied reviews. */
export const NO_REFILES = {
  source: 'pipeline/enrichment/refiles.json',
  sha256: '0',
  pairs: [],
  unmatched: []
};

/**
 * For tests: a repository in `root` holding the committed rules (candidates, questions, policy),
 * any rule file given in `rules` in their place, evidence of `claims` (one bucket a source), no
 * lots and the copied reviews `refiles` (none by default). Returns the data folder.
 */
export function writeRepo(
  root: string,
  claims: Claim[],
  o: { refiles?: unknown; rules?: Record<string, unknown> } = {}
): string {
  mkdirSync(join(root, 'reference/rules'), { recursive: true });
  for (const p of [CANDIDATE_RULES_PATH, QUESTIONS_PATH, POLICY_PATH])
    copyFileSync(join(repoRoot, p), join(root, p));
  for (const [p, body] of Object.entries(o.rules ?? {})) writeJson(join(root, p), body);
  writeJson(join(root, REFILES_PATH), o.refiles ?? NO_REFILES);
  const dataDir = join(root, 'reference/data');
  const bySource = new Map<string, Claim[]>();
  for (const c of claims) {
    const list = bySource.get(c.row.source) ?? [];
    list.push(c);
    bySource.set(c.row.source, list);
  }
  const sources = [...bySource].map(([id, cs]) => ({
    id,
    rows: cs.length,
    claims: cs.length,
    skipped: {},
    redacted: {},
    notes: {},
    raw: [],
    files: writeBuckets(join(evidenceDir(dataDir), id), new Map([['all', cs]]), [])
  }));
  writeJson(join(evidenceDir(dataDir), MANIFEST), { form: 2, key: 'k', inputs: {}, sources });
  writeJson(join(dataDir, 'lots', 'manifest.json'), { form: 1, key: 'k', files: [] });
  return dataDir;
}
