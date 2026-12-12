import { resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { loadInputs } from '../lib/build';
import { locate } from '../lib/catalogue';
import { pagesOf } from '../lib/pages';

/**
 * Prints, as a JSON array in file order, every row of a locked JSON source whose trimmed
 * `column` equals one of `values`. For making reader fixtures from the real locked pages.
 * usage: npx tsx reference/test/pick-rows.ts <sourceId> <column> <value>...
 */
function main(argv: string[]): number {
  const [id, column, ...values] = argv;
  if (!id || !column || values.length === 0) {
    console.error('usage: npx tsx reference/test/pick-rows.ts <sourceId> <column> <value>...');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const inputs = loadInputs(repoRoot);
  const spec = inputs.catalogue.sources.find((s) => s.id === id);
  if (!spec) {
    console.error(`${id}: not in the catalogue`);
    return 2;
  }
  const entry = locate(spec, inputs.buildLock, inputs.refLock);
  const want = new Set(values);
  const picked = pagesOf(entry, sharedCache().raw)
    .flatMap((p) => p.rows)
    .filter((r) => want.has(String(r[column] ?? '').trim()));
  console.log(JSON.stringify(picked, null, 2));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
