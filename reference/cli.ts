import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { fetchCommand } from './lib/fetch';
import { nodeFetcher } from './lib/http';

const USAGE = 'usage: npx tsx reference/cli.ts fetch [--refresh] [<id>...]';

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
