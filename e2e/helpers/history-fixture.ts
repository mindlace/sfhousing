// The history page's file for the browser tests: the one key's folder `cli.ts fixture` writes from
// the hand-built file (scripts/history-page/cli.spec.ts holds it to that file). Both
// playwright.config.ts and the specs that open /history read it here.
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** e2e/fixtures/history, from this file's own place. */
export const HISTORY_FIXTURE_DIR = fileURLToPath(new URL('../fixtures/history', import.meta.url));

const WRITE_IT = 'npx tsx scripts/history-page/cli.ts fixture';

/** The fixture's key, or why there is none (no folder, or not exactly one key's folder in it). */
export function historyFixture(): { key: string } | { error: string } {
  const keys = existsSync(HISTORY_FIXTURE_DIR)
    ? readdirSync(HISTORY_FIXTURE_DIR).filter((name) => /^[0-9a-f]{16}$/.test(name))
    : [];
  if (keys.length === 1) return { key: keys[0] };
  return {
    error: `${HISTORY_FIXTURE_DIR} must hold one key's folder; it holds ${keys.length}. Write it with \`${WRITE_IT}\`.`
  };
}

/** The fixture's key; throws, naming the command that writes it, when there is none. */
export function historyFixtureKey(): string {
  const f = historyFixture();
  if ('error' in f) throw new Error(f.error);
  return f.key;
}
