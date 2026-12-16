import { cpSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from './fixture';

/**
 * A temp repo root that links every real entry but reference/hand, which is a copy of the real
 * folder with `hand` (path under reference/hand: text) written over it, so a write never reaches
 * the real tree. The caller removes it.
 */
export function tempRepoWithHand(hand: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'hand-dir-'));
  for (const name of readdirSync(repoRoot)) {
    if (name !== 'reference') symlinkSync(join(repoRoot, name), join(root, name));
  }
  mkdirSync(join(root, 'reference/hand'), { recursive: true });
  for (const name of readdirSync(join(repoRoot, 'reference'))) {
    if (name !== 'hand')
      symlinkSync(join(repoRoot, 'reference', name), join(root, 'reference', name));
  }
  cpSync(join(repoRoot, 'reference/hand'), join(root, 'reference/hand'), { recursive: true });
  for (const [path, text] of Object.entries(hand)) {
    mkdirSync(join(root, 'reference/hand', path, '..'), { recursive: true });
    writeFileSync(join(root, 'reference/hand', path), text);
  }
  return root;
}
