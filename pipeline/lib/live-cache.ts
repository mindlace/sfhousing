import { cacheRoot, sharedCache, type SharedCache } from './cache-root';

/** The machine's own cache, whatever `SFH_CACHE_DIR` says: a test's setup sets it to an empty folder. */
export const liveCache = (): SharedCache =>
  sharedCache(cacheRoot({ ...process.env, SFH_CACHE_DIR: undefined }));
