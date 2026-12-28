import { resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { nodeFetcher } from '../../reference/lib/http';
import type { Io } from '../cli';
import { fetchSources, readSources } from '../lib/sources';

/** Fetches the replay's own sources, all of them or those named, into the shared raw cache. */
export async function run(args: string[], io: Io): Promise<number> {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const ids = args.length > 0 ? args : readSources(repoRoot).map((s) => s.id);
  return fetchSources({ repoRoot, ids, rawDir: sharedCache().raw, http: nodeFetcher, io });
}
