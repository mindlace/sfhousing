// decks.bin of `build`: the locked bridge decks with their ends landed on the locked ground.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { inflateRawBody } from '../../src/lib/data/column-file';
import { DECK_ENDS, decodeDecks, encodeDecks, type Deck } from '../../src/lib/data/decks-codec';
import { DECKS_ID, parseDeckLines } from '../lib/decks/artifact';
import { landDecks } from '../lib/decks/land';
import { GROUND_ID } from '../lib/ground/artifact';
import { readGroundBin } from './ground-files';

export const DECKS_BIN = 'decks.bin';
/** The golden dump of decks.bin. */
export const DECKS_DUMP = 'decks.json';

export const readDecksBin = async (file: string): Promise<Deck[]> =>
  decodeDecks(await inflateRawBody(new Uint8Array(readFileSync(file))));

/**
 * Lands the artifact's lines (`decksFile`) on the locked ground and writes DECKS_BIN, encodeDecks'
 * bytes raw-deflated, into outDir. Without either artifact nothing is written. `live` adds
 * `decks.bytes`, which can vary between zlib builds and would move the fixture report.
 */
export async function writeDeckFiles(a: {
  decksFile: string | null;
  groundFile: string | null;
  outDir: string;
  live: boolean;
}): Promise<{ written: boolean; counts: Record<string, number>; warnings: string[] }> {
  const without = (id: string) => {
    const warnings = [`no ${id} artifact: ${DECKS_BIN} not written`];
    return { written: false, counts: {}, warnings };
  };
  if (!a.decksFile) return without(DECKS_ID);
  if (!a.groundFile) return without(GROUND_ID);
  const lines = parseDeckLines(JSON.parse(readFileSync(a.decksFile, 'utf8')));
  const decks = landDecks(lines, await readGroundBin(a.groundFile));
  const bytes = deflateRawSync(encodeDecks(decks), { level: 9 });
  writeFileSync(join(a.outDir, DECKS_BIN), bytes);
  const counts: Record<string, number> = {
    'decks.count': decks.length,
    'decks.stations': decks.reduce((sum, d) => sum + d.lng.length, 0)
  };
  for (const end of DECK_ENDS)
    counts[`decks.ends.${end}`] = decks.flatMap((d) => d.ends).filter((e) => e === end).length;
  if (a.live) counts['decks.bytes'] = bytes.length;
  return { written: true, counts, warnings: [] };
}

/** The decks of a dataset's DECKS_BIN, a JSON line each, heights and widths in whole decimetres. */
export async function formatDecksDump(outDir: string): Promise<string> {
  const decks = await readDecksBin(join(outDir, DECKS_BIN));
  const metres = (column: Float32Array) => Array.from(column, (v) => Math.round(v * 10) / 10);
  return decks
    .map(
      (d) =>
        JSON.stringify({
          ...d,
          lng: Array.from(d.lng),
          lat: Array.from(d.lat),
          topM: metres(d.topM),
          leftM: metres(d.leftM),
          rightM: metres(d.rightM)
        }) + '\n'
    )
    .join('');
}
