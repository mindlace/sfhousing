// The least a tree needs for its tower checks to have a key: one test, its setup and one shape.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const TOWER_TREE = {
  test: 'pipeline/test/towers-fold.test.ts',
  setup: 'pipeline/test/setup-cache-root.ts',
  shape: 'pipeline/towers/0001001_a.json'
} as const;

/** Writes those files under `root`. */
export function writeTowerTree(root: string): void {
  for (const file of Object.values(TOWER_TREE)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), file.endsWith('.json') ? '{}' : 'export {};\n');
  }
}
