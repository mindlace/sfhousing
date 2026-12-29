import { join, resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { hashFiles, keyOf } from '../../reference/lib/key';
import { dataProblems, readData, writeData } from '../lib/files';
import { WINDOW } from '../lib/days';
import type { MeasureContext, Project, ReplayedHistory } from '../lib/form';
import { blockCount, type LotRow, type SiteBefore } from '../lots/facts';
import { readRecord, recordKey } from './read';

const LOTS = 'replay/data/lots';

const CODE_ROOT = resolve(import.meta.dirname, '../..');

/** The code that shapes what is kept, besides what recordKey covers. */
export const SITES_CODE = ['replay/lib/form.ts', 'replay/lots/facts.ts', 'replay/record/sites.ts'];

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

/** recordKey, the lot files joined and the code, read under `codeRoot`, that shapes the rest. */
export function sitesKey(repoRoot: string, codeRoot: string = CODE_ROOT): string {
  return keyOf({
    record: recordKey(repoRoot),
    lots: hashFiles(repoRoot, [`${LOTS}/before.ndjson.br`, `${LOTS}/lots.ndjson.br`]),
    code: hashFiles(codeRoot, SITES_CODE)
  });
}

/** The record with its sites, and what it is measured over, kept in the shared cache by `key`. */
export function theRecord(repoRoot: string): {
  history: ReplayedHistory;
  context: MeasureContext;
  key: string;
} {
  const key = sitesKey(repoRoot);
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
