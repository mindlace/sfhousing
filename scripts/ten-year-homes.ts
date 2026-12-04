// `npx tsx scripts/ten-year-homes.ts <datasetDir> [--code <root>] [--json]` (closing design,
// Measurements): the first ten years' affordable completions of current law on a dataset's
// default outlook, read from the run's view at the end of model month 120: the homes completed in
// each income tier below market (`TimelineScore.tiers.completed`) and `money.fundedHomes`.
//
// The engine is the code tree at `<root>` (default this repository): `openEngine`,
// `DEFAULT_POLICY4` and `INCOME_TIERS` are taken only through `import()` of that tree's
// `scripts/lib/engine-runner.ts`, `src/lib/timeline/policy4.ts` and `src/lib/timelapse/types.ts`,
// so one file runs this branch's engine and another tree's (a read-only checkout of main, run from
// its own directory so its `tsconfig.json` paths and `node_modules` resolve its code) and writes
// nothing in either. The types below are this file's own, the subset both trees share.
// Exits 0 once printed, 2 with one stderr line (`ten-year-homes: {reason}`) when it cannot run.
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The model month read: the end of the first ten years. */
export const TEN_YEARS = 120;

/** The view fields read: a subset of `TimelineView` that has the same shape in both trees. */
export interface TimelineView {
  /** The first day (UTC days) of each calendar month of the view. */
  months: number[];
  filledThrough: number;
  /** Cumulative homes completed by income tier at each month's end. */
  tiers: { veryLow: number; low: number; moderate: number }[] | null;
  money: { fundedHomes: number[] } | null;
}

export interface TenYearHomes {
  datasetVersion: string;
  outlook: string;
  /**
   * The month read: the last day of the view's entry 120, the calendar month holding the end of
   * model month 120 (`months[0]` is the dataset date's own month).
   */
  month: number;
  /** Homes completed in each income tier below market, cumulative to that month. */
  completed: { veryLow: number; low: number; moderate: number };
  /** money.fundedHomes at that month; null for a run with no public money. */
  fundedHomes: number | null;
}

const DAY_MS = 86_400_000;

/** The last day (UTC days) of the calendar month holding `day`. */
function monthEnd(day: number): number {
  const d = new Date(day * DAY_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY_MS;
}

/**
 * The homes below market and the funded homes of `view` at the end of model month 120: its entry
 * 120, since entry 0 is the dataset date's own calendar month and entry m holds the end of model
 * month m. Throws when the view is not filled through it or carries no tiers.
 */
export function tenYearHomes(
  view: TimelineView,
  datasetVersion: string,
  outlook: string
): TenYearHomes {
  const i = TEN_YEARS;
  if (view.filledThrough < i || view.months.length <= i) {
    throw new Error(
      `the view is filled through entry ${view.filledThrough}, not entry ${i} (model month ${TEN_YEARS})`
    );
  }
  const tier = view.tiers?.[i];
  if (tier === undefined) throw new Error(`the view has no income tiers at month ${TEN_YEARS}`);
  return {
    datasetVersion,
    outlook,
    month: monthEnd(view.months[i]),
    completed: { veryLow: tier.veryLow, low: tier.low, moderate: tier.moderate },
    fundedHomes: view.money === null ? null : (view.money.fundedHomes[i] ?? null)
  };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** This repository: the default code tree. */
const HERE = fileURLToPath(new URL('..', import.meta.url));

/** The three names this script takes from a code tree, and their modules there. */
interface Tree {
  openEngine(
    src: { dir: string },
    opts?: { warn?: (msg: string) => void }
  ): Promise<{
    datasetVersion: string;
    outlook: string;
    view(doc: unknown): Promise<TimelineView>;
    close(): void;
  }>;
  DEFAULT_POLICY4: unknown;
  INCOME_TIERS: readonly string[];
}

async function treeAt(root: string): Promise<Tree> {
  const load = (path: string) => import(pathToFileURL(join(root, path)).href);
  const runner = await load('scripts/lib/engine-runner.ts');
  const policy = await load('src/lib/timeline/policy4.ts');
  const types = await load('src/lib/timelapse/types.ts');
  return {
    openEngine: runner.openEngine,
    DEFAULT_POLICY4: policy.DEFAULT_POLICY4,
    INCOME_TIERS: types.INCOME_TIERS
  };
}

/** The tiers below market, in the order this file reads them. */
const BELOW_MARKET = ['veryLow', 'low', 'moderate'];

const iso = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

interface Args {
  dir: string;
  root: string;
  json: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let dir: string | null = null;
  let root = HERE;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--code') {
      const v = argv[++i];
      if (v === undefined) throw new Error('--code takes a directory');
      root = resolve(v);
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (dir === null) dir = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (dir === null) throw new Error('usage: ten-year-homes <datasetDir> [--code <root>] [--json]');
  return { dir: resolve(dir), root, json };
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
    const tree = await treeAt(args.root);
    // The tree's tiers below market must be the three this file reads, in its order.
    const below = tree.INCOME_TIERS.filter((t) => t !== 'aboveModerate');
    if (below.join() !== BELOW_MARKET.join())
      throw new Error(`the code at ${args.root} has income tiers ${tree.INCOME_TIERS.join(', ')}`);
    const engine = await tree.openEngine({ dir: args.dir });
    try {
      const view = await engine.view(tree.DEFAULT_POLICY4);
      const read = tenYearHomes(view, engine.datasetVersion, engine.outlook);
      if (args.json) io.out(JSON.stringify({ code: args.root, ...read }, null, 2));
      else {
        io.out(`Dataset ${read.datasetVersion}; outlook ${read.outlook}; code ${args.root}`);
        io.out(
          `Current law, the end of model month ${TEN_YEARS}: view entry ${TEN_YEARS}, ending ${iso(read.month)}`
        );
        io.out(`completed, very low income: ${read.completed.veryLow}`);
        io.out(`completed, low income: ${read.completed.low}`);
        io.out(`completed, moderate income: ${read.completed.moderate}`);
        io.out(
          `funded homes: ${read.fundedHomes === null ? 'none (no public money)' : read.fundedHomes}`
        );
      }
    } finally {
      engine.close();
    }
    return 0;
  } catch (e) {
    io.err(`ten-year-homes: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`ten-year-homes: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
