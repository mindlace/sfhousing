import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cacheRoot, sharedCache } from '../pipeline/lib/cache-root';
import { buildEvidence, currentKey, loadInputs } from './lib/build';
import { CannotRun } from './lib/cannot-run';
import { coverageCommand } from './lib/coverage';
import { fetchCommand } from './lib/fetch';
import { nodeFetcher } from './lib/http';
import { READERS } from './lib/registry';

const USAGE =
  'usage: npx tsx reference/cli.ts fetch [--refresh] [<id>...] | build [--force] | coverage [--markdown] | key';

/** Runs one command and returns the exit code: 0 ran, 1 a fetch failed, 2 could not run. */
export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'fetch') {
    const refresh = rest.includes('--refresh');
    return fetchCommand({
      repoRoot: resolve(import.meta.dirname, '..'),
      ids: rest.filter((a) => a !== '--refresh'),
      rawDir: sharedCache().raw,
      http: nodeFetcher,
      refresh,
      out: (l) => console.log(l),
      err: (l) => console.error(l)
    });
  }
  if (command === 'key' || command === 'build') {
    const repoRoot = resolve(import.meta.dirname, '..');
    try {
      const inputs = loadInputs(repoRoot);
      if (command === 'key') {
        console.log(currentKey(repoRoot, inputs, READERS));
        return 0;
      }
      const built = await buildEvidence({
        repoRoot,
        cacheRoot: cacheRoot(),
        rawDir: sharedCache().raw,
        inputs,
        readers: READERS,
        force: rest.includes('--force'),
        out: (l) => console.log(l)
      });
      console.log(built.key);
      return 0;
    } catch (e) {
      if (!(e instanceof CannotRun)) throw e;
      console.error(e.message);
      return 2;
    }
  }
  if (command === 'coverage') {
    return coverageCommand({
      repoRoot: resolve(import.meta.dirname, '..'),
      cacheRoot: cacheRoot(),
      markdown: rest.includes('--markdown'),
      out: (l) => console.log(l),
      err: (l) => console.error(l)
    });
  }
  console.error(command ? `unknown command: ${command}\n${USAGE}` : USAGE);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    }
  );
}
