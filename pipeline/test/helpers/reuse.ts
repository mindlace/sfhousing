// What the reuse tests share (pipeline/test/groups/reuse-*.test.ts): builds of the mini lock as
// live data, whole or with its entries edited. Each test file mocks the build's parts itself.
import { join } from 'node:path';
import { readLock, writeLock, type LockEntry } from '../../lib/lock';
import { build, type BuildOpts } from '../../steps/build';
import { keptKey, liveBuild, liveLock, resetFakes } from './fake-groups';
import { MINI } from '../helpers';

/** Builds, and forgets which parts ran for it. */
export async function first(over: Parameters<typeof liveBuild>[0] = {}): Promise<string> {
  const { outDir } = await build(liveBuild(over));
  resetFakes();
  return outDir;
}
/** The copy of `group` in the shared cache, which a test points at a folder of its own. */
export const kept = (group: 'simulation' | 'map') => {
  const cache = process.env.SFH_CACHE_DIR!;
  return join(cache, 'products', group, keptKey(cache, group));
};

export type Edit = (sources: LockEntry[]) => LockEntry[];
export const builtFrom = (sources: LockEntry[], over: Partial<BuildOpts>) => {
  const lockPath = liveLock();
  writeLock(lockPath, { sources });
  return liveBuild({ lockPath, ...over });
};
/** A live build whose lock has gone through `edit`. */
export const edited = (edit: Edit, over: Partial<BuildOpts> = {}) =>
  builtFrom(edit(readLock(liveLock()).sources), over);
/** As `edited`, of the mini's own lock, which has house fronts. */
export const editedMini = (edit: Edit, over: Partial<BuildOpts> = {}) =>
  builtFrom(edit(readLock(join(MINI, 'sources.lock.json')).sources), over);
export const without = (...ids: string[]) => {
  return (sources: LockEntry[]) => sources.filter((s) => !ids.includes(s.id));
};
/** Every artifact of the lock as made from another `id`: what a new one leaves behind. */
export const madeFromAnother = (id: string) => (sources: LockEntry[]) =>
  sources.map((s) => ({
    ...s,
    upstreamVersion: s.upstreamVersion.replace(
      new RegExp(` ${id}=\\w{12}`),
      ` ${id}=${'0'.repeat(12)}`
    )
  }));
