// `npm run pipeline -- decks --fixture`: lock the mini fixture's bridge decks as the `bridge-decks`
// artifact. `build` only reads the artifact.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DECKS_FILES,
  DECKS_HOMEPAGE,
  DECKS_ID,
  DECKS_LABEL,
  DECKS_LICENSE,
  parseDeckLines,
  type DeckLine
} from '../lib/decks/artifact.js';
import { canonicalJson, readLock, writeLock, type LockFile } from '../lib/lock.js';
import { storeDerivedFile } from '../lib/raw.js';

/** The mini fixture's fixed retrieval date (make-fixture.ts); `decks --fixture` stamps it. */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';

/** decks.json: a line a deck, so a diff names the decks that moved. */
const decksJson = (lines: readonly DeckLine[]): string =>
  `[\n${lines.map((l) => canonicalJson(l)).join(',\n')}\n]\n`;

/** Lock the mini fixture's decks, by name, from `linesFile` (a list of DeckLine). */
export async function decksFixtureCommand(o: {
  lockPath: string;
  rawDir: string;
  linesFile: string;
}): Promise<number> {
  const lines = parseDeckLines(JSON.parse(readFileSync(o.linesFile, 'utf8')));
  const work = mkdtempSync(join(tmpdir(), 'sfh-decks-fixture-'));
  try {
    const local = { decks: join(work, 'decks.json'), inputs: join(work, 'inputs.json') };
    writeFileSync(local.decks, decksJson(lines));
    // Hand-made: derived from no source.
    writeFileSync(local.inputs, `${canonicalJson({ sources: {} })}\n`);
    const files: LockFile[] = [];
    for (const key of ['decks', 'inputs'] as const)
      files.push(await storeDerivedFile(o.rawDir, true, DECKS_FILES[key], local[key]));
    const others = readLock(o.lockPath).sources.filter((s) => s.id !== DECKS_ID);
    writeLock(o.lockPath, {
      sources: [
        ...others,
        {
          id: DECKS_ID,
          files,
          retrievedAt: FIXTURE_RETRIEVED_AT,
          upstreamVersion: 'decks/1 fixture',
          rowCount: lines.length,
          license: DECKS_LICENSE,
          label: DECKS_LABEL,
          homepage: DECKS_HOMEPAGE
        }
      ]
    });
    console.log(`${DECKS_ID} ${files.map((f) => `${f.name} ${f.bytes} B`).join(', ')}`);
    console.log(`wrote the ${DECKS_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
