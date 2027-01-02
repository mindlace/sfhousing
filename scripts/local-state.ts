import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/**
 * The folder of wrangler's local R2, D1 and cache, as `--persist-to` takes it: the worktree's own,
 * or the one SFH_LOCAL_STATE names, as for a run of the browser tests (scripts/e2e-workspace.ts).
 */
export const localState = (root: string = ROOT): string =>
  process.env.SFH_LOCAL_STATE || join(root, '.wrangler/state');
