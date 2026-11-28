// The expiry measurement (money-limited spec, sec-design-expiry-measure): current law run twice,
// with the waiting expiry on and off, and the four figures of each printed. A report: exit 0 once
// it ran, 2 with one stderr line when it could not.
//   npx tsx scripts/expiry-measure.ts <datasetDir>
import { pathToFileURL } from 'node:url';
import { DEFAULT_POLICY4 } from '../src/lib/timeline/policy4';
import { WAIT_EXPIRY_MONTHS } from '../src/lib/sim/finance/instruments';
import { createFundingSystem } from '../src/lib/sim/world/funding';
import { fundOf, waitingAt } from '../src/lib/sim/world/funding/columns';
import { END_COMPLETE, NO_DAY, type World } from '../src/lib/sim/world/types';
import { withFunding } from '../src/lib/sim/world/world';
import * as timeModule from '../src/lib/timelapse/time';
import { openWorlds } from './record-check';

const { MONTH_DAYS } = timeModule;

export interface ExpiryReading {
  /** Affordable funded homes completed in the run, per year. */
  completionsPerYear: number;
  /** The largest `waitingAt` over months 0..world.month. */
  peakWaiting: number;
  /** The largest (first entered day - applied) / MONTH_DAYS over funded rows. */
  longestWaitMonths: number;
  expiries: number;
}

/** The reading of `world` after `months` model months. */
export function readingOf(world: World, months: number): ExpiryReading {
  const p = world.projects;
  let homes = 0;
  let longest = 0;
  for (let i = 0; i < p.n; i++) {
    if (p.funded[i] !== 1) continue;
    if (p.kind[i] === 1 && p.endKind[i] === END_COMPLETE) homes += p.units[i];
    let first = NO_DAY;
    for (let s = 0; s < 7; s++) {
      const d = p.entered[i * 7 + s];
      if (d !== NO_DAY && (first === NO_DAY || d < first)) first = d;
    }
    if (first === NO_DAY || p.applied[i] === NO_DAY) continue;
    longest = Math.max(longest, (first - p.applied[i]) / MONTH_DAYS);
  }
  let peak = 0;
  for (let m = 0; m <= world.month; m++) peak = Math.max(peak, waitingAt(world, m));
  return {
    completionsPerYear: months > 0 ? homes / (months / 12) : 0,
    peakWaiting: peak,
    longestWaitMonths: longest,
    expiries: fundOf(world).line.expiries
  };
}

const fixed = (n: number) => n.toFixed(1);

function lineOf(label: string, r: ExpiryReading): string {
  return (
    `${label} ${fixed(r.completionsPerYear)} homes a year, peak waiting ${Math.round(r.peakWaiting)}, ` +
    `longest wait ${fixed(r.longestWaitMonths)} months, ${r.expiries} expiries`
  );
}

export function expiryLines(r: {
  datasetVersion: string;
  on: ExpiryReading;
  off: ExpiryReading;
}): string[] {
  return [
    `Dataset ${r.datasetVersion}`,
    lineOf(`Expiry on (${WAIT_EXPIRY_MONTHS.value} months):`, r.on),
    lineOf('Expiry off:', r.off)
  ];
}

/** Current law on the dataset in `dir`, expiry on then off. */
export async function runExpiry(
  dir: string
): Promise<{ datasetVersion: string; on: ExpiryReading; off: ExpiryReading }> {
  const worlds = await openWorlds(dir);
  const on = worlds.run(DEFAULT_POLICY4);
  const onReading = readingOf(on.world, on.world.month);
  const core = worlds.ds.core;
  worlds.ds.core = withFunding(createFundingSystem({ expiry: false }), worlds.ds.cars);
  try {
    const off = worlds.run(DEFAULT_POLICY4);
    return {
      datasetVersion: worlds.datasetVersion,
      on: onReading,
      off: readingOf(off.world, off.world.month)
    };
  } finally {
    worlds.ds.core = core;
  }
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function main(argv: string[]): Promise<number> {
  if (argv.length !== 1) {
    console.error('usage: expiry-measure <datasetDir>');
    return 2;
  }
  try {
    for (const line of expiryLines(await runExpiry(argv[0]))) console.log(line);
    return 0;
  } catch (e) {
    console.error(`expiry-measure: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`expiry-measure: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
