// `npx tsx scripts/ctcac-extract.ts [--workbook <path> --out <path>]`: transcribes the CTCAC List
// of Projects workbook's San Francisco sheet to pipeline/enrichment/ctcac-sf-awards.csv. With no
// arguments it reads the lock's `ctcac-list-of-projects` entry and its raw file in the shared cache.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { sharedCache } from '../pipeline/lib/cache-root';
import { rawPath, readLock } from '../pipeline/lib/lock';
import {
  CTCAC_AWARDS_CSV,
  CTCAC_PROJECTS_ID,
  CTCAC_PROJECTS_URL,
  ctcacAwardsOf,
  ctcacCsv
} from '../pipeline/sources/ctcac';
import { LOCK_PATH } from '../pipeline/steps/fetch';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const workbook = flag('--workbook');
const out = flag('--out') ?? CTCAC_AWARDS_CSV;
let file: string;
let sha256: string;
let retrieved: string;
if (workbook) {
  file = workbook;
  sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  retrieved = new Date().toISOString().slice(0, 10);
} else {
  const entry = readLock(LOCK_PATH).sources.find((s) => s.id === CTCAC_PROJECTS_ID);
  if (!entry) {
    console.error(
      `the lock has no ${CTCAC_PROJECTS_ID} entry (run fetch --only ${CTCAC_PROJECTS_ID})`
    );
    process.exit(2);
  }
  file = rawPath(sharedCache().raw, entry.files[0]);
  sha256 = entry.files[0].sha256;
  retrieved = entry.retrievedAt.slice(0, 10);
}
const awards = ctcacAwardsOf(readFileSync(file));
writeFileSync(out, ctcacCsv(awards, { sha256, url: CTCAC_PROJECTS_URL, retrieved }));
console.log(`wrote ${out}: ${awards.length} rows from ${sha256}`);
