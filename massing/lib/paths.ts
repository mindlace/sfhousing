import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';

/** The judge's own cache, outside the repository, beside the raw cache. */
export function massingCacheDir(root?: string): string {
  return join(sharedCache(root).root, 'massing');
}
