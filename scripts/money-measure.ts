// `npx tsx scripts/money-measure.ts <datasetDir> [--seed n] [--json]` (closing design,
// Measurements): runs current law in the world engine under the money system through the window's
// horizon and prints the money counts the docs quote, one line per count (`scripts/lib/
// money-measure.ts`), or them all as JSON. A report, never a gate: exits 0 once printed, 2 with one
// stderr line (`money-measure: {reason}`) when it cannot run.
import { pathToFileURL } from 'node:url';
import { isoOf } from '../src/lib/sim/world/dates';
import { SEED } from '../src/lib/sim/world/runner/ensemble';
import { formatMoneyCounts, measureRun, moneyCounts } from './lib/money-measure';

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface Args {
  dir: string;
  seed: number;
  json: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let dir: string | null = null;
  let seed = SEED;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--seed') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v)) throw new Error('--seed takes a whole number');
      seed = v;
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (dir === null) dir = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (dir === null) throw new Error('usage: money-measure <datasetDir> [--seed n] [--json]');
  return { dir, seed, json };
}

export async function main(
  argv: readonly string[],
  io: { out(line: string): void; err(line: string): void } = {
    out: (l) => console.log(l),
    err: (l) => console.error(l)
  }
): Promise<number> {
  try {
    const args = parseArgs(argv);
    const run = await measureRun(args.dir, args.seed);
    const cal = run.timeline.frameAt(1).calibration;
    const counts = moneyCounts(run, cal, args.seed);
    const record = cal.baselineFunding?.check.record;
    const version = run.datasetVersion;
    const asOf = isoOf(run.statics.asOf);
    if (args.json) {
      io.out(JSON.stringify({ datasetVersion: version, asOf, seed: args.seed, counts }, null, 2));
    } else {
      io.out(`Dataset ${version}, dated ${asOf}; seed ${args.seed}`);
      io.out(`Current law, model months 1 to ${run.world.month}`);
      for (const line of formatMoneyCounts(counts, record)) io.out(line);
    }
    return 0;
  } catch (e) {
    io.err(`money-measure: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`money-measure: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
