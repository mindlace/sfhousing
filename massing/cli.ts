import { pathToFileURL } from 'node:url';
import { CannotRun } from './lib/cannot-run';

const USAGE = 'usage: npx tsx massing/cli.ts build | score | pairs | proof | imagery';

/** Runs one command and returns the exit code: 0 ran, 1 a check or fetch failed, 2 could not run. */
export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  try {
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
