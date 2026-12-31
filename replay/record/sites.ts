import { join, resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { hashFiles, keyOf } from '../../reference/lib/key';
import { dataProblems, readData, writeData } from '../lib/files';
import { WINDOW } from '../lib/days';
import { cut, type MeasureContext, type Project, type ReplayedHistory } from '../lib/form';
import { blockCount, type LotRow, type SiteBefore } from '../lots/facts';
import { floorKey, recordFloor } from './floor';
import { readRecord, RECORD_LAST_DAY, recordKey } from './read';

const LOTS = 'replay/data/lots';

const CODE_ROOT = resolve(import.meta.dirname, '../..');

/** The code that shapes what is kept, besides what recordKey covers. */
export const SITES_CODE = [
  'reference/sizes/range.ts',
  'replay/lib/form.ts',
  'replay/lots/facts.ts',
  'replay/record/estimates.ts',
  'replay/record/floor.ts',
  'replay/record/sites.ts',
  'replay/score/crps.ts'
];

/** What the measures are told of the record besides its window. */
type Told = Omit<MeasureContext, keyof typeof WINDOW>;
type Held = Omit<ReplayedHistory, 'projects'> & { told: Told };
/** The record as it is joined, one source after another. */
interface Joined {
  history: ReplayedHistory;
  told: Told;
}

/** With the committed site of each thing that has one. */
function withSites(history: ReplayedHistory, repoRoot: string): Joined {
  const dir = join(repoRoot, LOTS);
  const sites = new Map(readData<SiteBefore>(dir, 'before').map((b) => [b.thing, b.site]));
  const projects = history.projects.map((project) => ({
    ...project,
    things: project.things.map((thing) => ({ ...thing, site: sites.get(thing.id) ?? null }))
  }));
  return {
    history: { ...history, projects },
    told: { blocks: blockCount(readData<LotRow>(dir, 'lots')) }
  };
}

/** With the floor of each thing that has a size or a reason for none, the jobs and the unsure. */
function withFloor({ history, told }: Joined, repoRoot: string): Joined {
  const { byThing, jobs, unsure, spreads } = recordFloor(repoRoot);
  const projects = history.projects.map((project) => ({
    ...project,
    things: project.things.map((thing) => {
      const floor = byThing.get(thing.id);
      return floor ? { ...thing, floor } : thing;
    })
  }));
  const cannotSay = history.cannotSay.filter((what) => what !== 'floor-area');
  return {
    history: cut({ ...history, projects, jobs, unsure, cannotSay }, RECORD_LAST_DAY),
    told: { ...told, spreads }
  };
}

/** The keys of what is joined, and the code, read under `codeRoot`, that shapes the rest. */
export function sitesKey(repoRoot: string, codeRoot: string = CODE_ROOT): string {
  return keyOf({
    record: recordKey(repoRoot),
    lots: hashFiles(repoRoot, [`${LOTS}/before.ndjson.br`, `${LOTS}/lots.ndjson.br`]),
    floor: floorKey(repoRoot),
    code: hashFiles(codeRoot, SITES_CODE)
  });
}

/**
 * The record with its sites and its floor, and what it is measured over, kept in the shared cache
 * by `key`.
 */
export function theRecord(repoRoot: string): {
  history: ReplayedHistory;
  context: MeasureContext;
  key: string;
} {
  const key = sitesKey(repoRoot);
  const cache = join(sharedCache().root, 'replay', 'sites', key);
  let history: ReplayedHistory;
  let told: Told;
  if (dataProblems(cache, { sites: key }).length === 0) {
    const [{ told: held, ...rest }] = readData<Held>(cache, 'record');
    told = held;
    history = { ...rest, projects: readData<Project>(cache, 'projects') };
  } else {
    ({ history, told } = withFloor(withSites(readRecord(repoRoot), repoRoot), repoRoot));
    const { projects, ...rest } = history;
    writeData(cache, { projects, record: [{ ...rest, told }] }, { sites: key });
  }
  return { history, context: { ...WINDOW, ...told }, key };
}
