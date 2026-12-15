import { join } from 'node:path';
import type { Claim, DerivedItem } from '../lib/claim';
import { writeBuckets, writeJson } from '../lib/store';
import { groupCommand } from '../group/run';
import { groupRepo } from '../group/group-repo';

/** A lot item as the lots step writes it: the id as a claim wrote it, and today's lot. */
function lotItem(written: string, current: string): DerivedItem {
  return {
    id: `lot#${written}`,
    origin: 'derived',
    about: { type: 'lot', id: written },
    event: 'link',
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {},
    values: { how: 'active' },
    link: { type: 'lot', id: current },
    rule: { id: 'lots/active', version: 1 },
    from: [`test#${written}`]
  };
}

/**
 * For tests of `history`: a repository in `root` as `groupRepo` makes it (the committed rules, the
 * code the groups' key covers, evidence of `claims`), with the lots step's mapping of `lots` (a
 * lot id as written to today's lot) in place of its empty one. Returns the data folder.
 */
export function historyRepo(
  root: string,
  claims: Claim[],
  lots: Record<string, string> = {}
): string {
  const dataDir = groupRepo(root, claims);
  const items = Object.entries(lots).map(([written, current]) => lotItem(written, current));
  const files = writeBuckets(join(dataDir, 'lots'), new Map([['0', items]]), []);
  writeJson(join(dataDir, 'lots', 'manifest.json'), { form: 1, key: 'k', files });
  return dataDir;
}

/** Writes the groups of the evidence in `dataDir` (no judgments). */
export function groupHere(root: string, dataDir: string): void {
  const err: string[] = [];
  const code = groupCommand({ repoRoot: root, dataDir, out: () => {}, err: (l) => err.push(l) });
  if (code !== 0) throw new Error(`group failed: ${err.join(' ')}`);
}
