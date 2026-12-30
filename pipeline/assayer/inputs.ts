// What the assayer's version follows: every file an answer depends on besides the building's own.
// The client (rust/assay/src/version.rs) hashes the files that inputs.txt names, so the list is
// made ahead and committed.
//
//   npx tsx pipeline/assayer/inputs.ts --write
import { existsSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importClosure } from '../lib/import-closure.js';
import { CITY_CODE_PATHS } from '../steps/towers-building.js';

export const INPUTS_FILE = 'pipeline/assayer/inputs.txt';

/** The modules the server runs in Node. */
export const ASSAYER_MODULES = ['pipeline/assayer/worker.ts', 'pipeline/assayer/city.ts'];

/** Not counted in a folder that is listed: version.rs and scripts/assay leave out the same. */
const LEFT_OUT = ['rust/target', 'rust/golden'];

/** The paths of inputs.txt, repo-relative and sorted; a folder stands for all that is in it. */
export function assayerInputs(repoRoot: string): string[] {
  const paths = [
    ...importClosure(repoRoot, ASSAYER_MODULES),
    ...CITY_CODE_PATHS,
    'pipeline/sources.lock.json',
    'pipeline/lidar.lock.json',
    // read by no import: other answers or moves refuse the lock's outlines (lib/outlines/gate.ts)
    'pipeline/outlines/answers.tsv',
    'pipeline/outlines/moves.tsv',
    'package.json',
    'package-lock.json',
    'rust'
  ];
  const inAnother = (path: string) => paths.some((other) => path.startsWith(`${other}/`));
  return [...new Set(paths)].filter((path) => !inAnother(path)).sort();
}

/**
 * Every file under the paths, repo-relative; throws on a path that is not there. A link counts as
 * what it leads to, and is passed over in a folder when that is nothing: version.rs has the same.
 */
export function filesUnder(repoRoot: string, paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    if (LEFT_OUT.includes(path)) return [];
    if (!statSync(join(repoRoot, path)).isDirectory()) return [path];
    const entries = readdirSync(join(repoRoot, path), { withFileTypes: true })
      .map((entry) => ({ entry, inner: posix.join(path, entry.name) }))
      .filter(({ entry, inner }) => !entry.isSymbolicLink() || existsSync(join(repoRoot, inner)));
    return filesUnder(
      repoRoot,
      entries.map(({ inner }) => inner)
    );
  });
}

const [, startedBy, flag] = process.argv;
if (startedBy && import.meta.url === pathToFileURL(realpathSync(startedBy)).href) {
  const root = resolve(import.meta.dirname, '../..');
  const text = assayerInputs(root)
    .map((path) => `${path}\n`)
    .join('');
  if (flag === '--write') writeFileSync(join(root, INPUTS_FILE), text);
  else process.stdout.write(text);
}
