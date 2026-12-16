import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './fixture';
import { tempRepoWithHand } from './temp-repo';

describe('tempRepoWithHand', () => {
  it('replaces an existing hand file in the temp root and leaves the real one alone', () => {
    const real = join(repoRoot, 'reference/hand/site-documents.json');
    const before = readFileSync(real, 'utf8');
    let root = '';
    try {
      root = tempRepoWithHand({ 'site-documents.json': '{"changed": true}\n' });
      expect(readFileSync(join(root, 'reference/hand/site-documents.json'), 'utf8')).toBe(
        '{"changed": true}\n'
      );
      expect(readFileSync(real, 'utf8')).toBe(before);
    } finally {
      // Never leave the real file changed, even while red; never rewrite it when it is not, so
      // a spec reading it at the same moment never sees it empty.
      if (readFileSync(real, 'utf8') !== before) writeFileSync(real, before);
      if (root) rmSync(root, { recursive: true, force: true });
    }
  });
});
