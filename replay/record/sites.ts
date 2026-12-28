import { join, resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { hashFiles, keyOf } from '../../reference/lib/key';
import { dataProblems, readData, writeData } from '../lib/files';
import { WINDOW } from '../lib/days';
import type { MeasureContext, Project, ReplayedHistory } from '../lib/form';
import { blockCount, type LotRow, type SiteBefore } from '../lots/facts';
import { readRecord, recordKey } from './read';

const LOTS = 'replay/data/lots';

type Held = Omit<ReplayedHistory, 'projects'> & { blocks: number };

/** The record with the committed site of each thing that has one. */
function joined(repoRoot: string): { history: ReplayedHistory; blocks: number } {
  const dir = join(repoRoot, LOTS);
  const sites = new Map(readData<SiteBefore>(dir, 'before').map((b) => [b.thing, b.site]));
  const record = readRecord(repoRoot);
  const projects = record.projects.map((project) => ({
    ...project,
    things: project.things.map((thing) => ({ ...thing, site: sites.get(thing.id) ?? null }))
  }));
  return { history: { ...record, projects }, blocks: blockCount(readData<LotRow>(dir, 'lots')) };
}

/**
 * The record with its sites, and what it is measured over. It is kept in the shared cache by
 * `key`: recordKey, the lot files joined and the code that joins them.
 */
export function theRecord(repoRoot: string): {
  history: ReplayedHistory;
  context: MeasureContext;
  key: string;
} {
  const key = keyOf({
    record: recordKey(repoRoot),
    lots: hashFiles(repoRoot, [`${LOTS}/before.ndjson.br`, `${LOTS}/lots.ndjson.br`]),
    code: hashFiles(resolve(import.meta.dirname, '../..'), [
      'replay/lots/facts.ts',
      'replay/record/sites.ts'
    ])
  });
  const cache = join(sharedCache().root, 'replay', 'sites', key);
  let history: ReplayedHistory;
  let blocks: number;
  if (dataProblems(cache, { sites: key }).length === 0) {
    const [{ blocks: held, ...rest }] = readData<Held>(cache, 'record');
    blocks = held;
    history = { ...rest, projects: readData<Project>(cache, 'projects') };
  } else {
    ({ history, blocks } = joined(repoRoot));
    const { projects, ...rest } = history;
    writeData(cache, { projects, record: [{ ...rest, blocks }] }, { sites: key });
  }
  return { history, context: { ...WINDOW, blocks }, key };
}
