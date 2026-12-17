import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { CannotRun } from './lib/cannot-run';
import { massingCacheDir } from './lib/paths';
import { buildPopulation, writeSample } from './population/build';

const USAGE =
  'usage: npx tsx massing/cli.ts build [--force] [--write-sample] | score | pairs | proof | imagery';

const repoRoot = resolve(import.meta.dirname, '..');
export const SAMPLE_PATH = resolve(repoRoot, 'massing/test/sample.json');

async function build(flags: string[]): Promise<number> {
  const unknown = flags.filter((f) => f !== '--force' && f !== '--write-sample');
  if (unknown.length) {
    console.error(`unknown flag: ${unknown.join(' ')}\n${USAGE}`);
    return 2;
  }
  const pop = await buildPopulation({
    rawDir: sharedCache().raw,
    lockPath: resolve(repoRoot, 'pipeline/sources.lock.json'),
    cacheDir: massingCacheDir(),
    force: flags.includes('--force'),
    out: (line) => console.log(line)
  });
  const t = pop.counts.population;
  console.log(
    `population ${t.total} (sample ${pop.buildings.length}), key ${pop.key}; removed ` +
      Object.entries(pop.counts.removals)
        .map(([reason, n]) => `${reason} ${n}`)
        .join(', ')
  );
  if (flags.includes('--write-sample')) {
    writeSample(pop, SAMPLE_PATH);
    console.log(`sample written to ${SAMPLE_PATH}`);
  }
  return 0;
}

/** Runs one command and returns the exit code: 0 ran, 1 a check or fetch failed, 2 could not run. */
export async function main(argv: string[]): Promise<number> {
  const [command, ...flags] = argv;
  try {
    if (command === 'build') return await build(flags);
    console.error(command ? `unknown command: ${command}\n${USAGE}` : USAGE);
    return 2;
  } catch (e) {
    if (e instanceof CannotRun) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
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
