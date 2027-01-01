import { resolve } from 'node:path';

/**
 * What a run that starts the e2e server holds in chreode's queue. Each run has a port of its own,
 * so runs in different worktrees may overlap; two in one worktree would overwrite each other's
 * build (.svelte-kit) and local database (.wrangler). package.json's scripts spell the same name in
 * shell. A lock's name takes no spaces.
 */
export const E2E_LOCK = `e2e:${resolve(import.meta.dirname, '../..').replace(/ /g, '_')}`;
