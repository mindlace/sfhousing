/**
 * Today's engine, src/lib/sim, started on another day: the start state, the projects under way and
 * the recorded market put into the form it reads, and its runs read back. Nothing in it is changed.
 */

import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { DataSource } from '../../scripts/lib/engine-runner';
import { dirSource, versionSource } from '../../scripts/lib/dataset-files';
import { openWorlds } from '../../scripts/record-check';
import { CannotRun } from '../../reference/lib/cannot-run';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import type { SimInput } from '../../src/lib/sim/world/input/types';
import { monthLastDay } from '../../src/lib/sim/world/months';
import { compileTimeline } from '../../src/lib/sim/world/policy/compile';
import type { Dataset } from '../../src/lib/sim/world/runner/dataset';
import { staticsOf } from '../../src/lib/sim/world/statics';
import type { Calibration } from '../../src/lib/timelapse/types';
import { DEFAULT_POLICY4 } from '../../src/lib/timeline/policy4';
import { reconcilePolicy4 } from '../../src/lib/timeline/reconcile4';
import type { AskedData, ListedEngine } from '../engines/listed';
import { monthAt, yearOf } from '../lib/days';
import { readData } from '../lib/files';
import type { Conditions, EngineState, Market, ReplayedHistory } from '../lib/form';
import type { LotChange } from '../lots/facts';
import { cityOf, type City } from './city';
import { dayOf, isoOf } from './days';
import { historyOfRun } from './history';
import { movedMoney } from './money';
import { optionsFor, withEligible, withHostable } from './options';
import { priceSteps } from './prices';
import { projectsOf, type UnderWayRows } from './projects';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** Where a version's files are published first. */
const ORIGIN = 'https://sfhousing-staging.mindlace.net';

/** The dataset asked for; by default the version of this tree. */
export function sourceOf({ dir, version }: AskedData): DataSource {
  if (dir !== undefined) return { dir };
  // As the repository's own command prints it.
  const tree = () =>
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/dataset-version.ts'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    }).trim();
  return { version: version ?? tree(), origin: ORIGIN };
}

/** Every lot's record, from the dataset's chunks. */
export async function recordsOf(source: DataSource, { manifest }: Dataset) {
  const { fetch } =
    'dir' in source
      ? dirSource(source.dir, manifest)
      : versionSource(source.version, source.origin);
  const records = new Map<string, ParcelRecord>();
  await Promise.all(
    manifest.chunks.map(async ({ cellId, url }) => {
      const answer = await fetch(url);
      if (!answer.ok) throw new Error(`no lots of ${cellId} in ${manifest.datasetVersion}`);
      for (const record of decodeParcelChunk(await answer.json())) records.set(record.id, record);
    })
  );
  return records;
}

/** What the engine is given of one start, the same for every seed. */
export interface Given {
  city: City;
  underWay: UnderWayRows;
  /** Without the prices, which are the market's. */
  input: SimInput;
}

export function givenOf(
  start: EngineState,
  today: SimInput,
  changes: LotChange[],
  records: ReadonlyMap<string, ParcelRecord>
): Given {
  const asOf = dayOf(start.day) - 1;
  const years = yearOf(isoOf(asOf)) - yearOf(isoOf(today.asOf));
  const read = cityOf(start, today.parcels, changes);
  const lots = withEligible(read.parcels, read.changed, records);
  const options = optionsFor(read.changed, lots, today.options, records);
  const city = { ...read, parcels: withHostable(lots, options, read.changed) };
  const underWay = projectsOf(start, city);
  const { market: _market, finance, ...rest } = today;
  const { heightTime } = today.calibration;
  const calibration: Calibration = {
    ...today.calibration,
    asOf,
    ...(heightTime
      ? { heightTime: { ...heightTime, steps: [{ ...heightTime.steps[0], from: asOf }] } }
      : {})
  };
  return {
    city,
    underWay,
    input: {
      ...rest,
      asOf,
      parcels: city.parcels,
      options,
      projects: underWay.projects,
      calibration,
      ...(finance ? { finance: movedMoney(finance, years, asOf) } : {})
    }
  };
}

/** `given` with the prices of a market read whole, month by month, before the run. */
export function pricedInput(given: Given, conditions: Conditions[]): SimInput {
  const { calibration, asOf } = given.input;
  const { choice } = calibration;
  if (!choice) throw new Error('the dataset has no prices');
  const prices = priceSteps(choice.prices[0].value, choice.parts.shares, conditions, asOf);
  return { ...given.input, calibration: { ...calibration, choice: { ...choice, prices } } };
}

/** Every month of it, in order. */
export function readMarket(market: Market, start: EngineState, months: number): Conditions[] {
  const built = { homesAuthorised: 0, homesCompleted: 0, homesRemoved: 0 };
  return Array.from({ length: months }, (_, i) =>
    market.month(monthAt(start.day.slice(0, 7), i), built)
  );
}

/** The engine at work on one start under one market: a run for each seed asked for. */
export function runsFrom(
  ds: Pick<Dataset, 'core' | 'loaded'>,
  given: Given,
  input: SimInput,
  start: EngineState,
  months: number
): (seed: number) => ReplayedHistory {
  const { asOf, calibration, parcels, options } = input;
  const until = isoOf(dayOf(`${monthAt(start.day.slice(0, 7), months)}-01`) - 1);
  // The engine's months are all of one length: enough of them to reach the last day.
  let steps = months;
  while (monthLastDay(asOf, steps) < dayOf(until)) steps += 1;

  const { doc } = reconcilePolicy4(DEFAULT_POLICY4, calibration, asOf);
  const layers = { parcels, policy: ds.loaded.policy, options };
  const compile = compileTimeline(doc, {}, { input, layers, windowMonths: steps }, 'preFzp');
  compile.step(Infinity);
  const timeline = compile.result();
  const statics = staticsOf(input);
  const sink = { event() {} };
  return (seed) => {
    const world = ds.core.createWorld(statics, timeline, seed, sink);
    const due = ds.core.planDue(world, statics, timeline, seed, steps);
    for (let m = 1; m <= steps; m++) ds.core.step(world, due, statics, timeline, seed, sink);
    return historyOfRun({
      world,
      parcels,
      before: given.city.before,
      rowsOn: given.city.rowsOn,
      projects: input.projects,
      loaded: given.underWay.loaded,
      asOf,
      from: start.day,
      until
    });
  };
}

const count = (value: number) => value.toLocaleString('en-US');

/** What the engine is helped by, held back by and does not read, as the report prints it. */
function notesOf(version: string, { city, underWay }: Given): NonNullable<ListedEngine['notes']> {
  const buildings = [...underWay.loaded.values()].filter((l) => l.building !== null).length;
  const cases = underWay.projects.length - buildings;
  const all = Object.values(underWay.leftOut).reduce((sum, l) => sum + l.buildings, buildings);
  const out = Object.entries(underWay.leftOut).map(
    ([reason, { rows, buildings: of, homes }]) =>
      `${reason}, ${count(of)} buildings and ${count(rows - of)} Planning cases` +
      (homes > 0 ? ` (${count(homes)} homes)` : '')
  );
  return {
    concessions: [
      `Its rules, rates and lots are those of dataset ${version}.`,
      "Its limits on height and homes are those of today's law before the Family Zoning Plan, in " +
        'force from the first day.',
      'Its choice among buildings, the density bonus and car ownership are those of today.',
      'Its public money is that of today, the same funds and rounds in the same amounts, moved ' +
        'back by whole years to the start: as shipped, none is dated before December 2026.',
      'It reads the whole market before the run, one step a year, each January.',
      'It has no use for rent, interest, jobs or income.',
      "Its shift for today's slow market is off.",
      'The day it begins construction is taken as the day a building is authorised.',
      "It runs on today's lots, with the homes and buildings the start had on them.",
      ...city.notes,
      `Projects under way that went in: ${count(buildings)} of ${count(all)} buildings, and ` +
        `${count(cases)} Planning cases with no building yet. Left out: ${out.join('; ')}.`,
      `${count(underWay.besideHomes)} of those that went in have fewer homes than stand on their lots: ` +
        'they are built beside those homes, and none is torn down for them.',
      'An affordable project under way goes on as any other: the start does not say what public ' +
        'money it has.'
    ],
    setToMatchPace: [
      'its rate of starts, fitted by lot on the filings of 2007 to 2025',
      'its times, endings and changes of size at each stage, from the records of 2015 to 2026'
    ],
    eventsGiven: ['the events up to the start day of the projects under way that went in']
  };
}

export async function todayEngine(source: DataSource): Promise<ListedEngine> {
  const { ds } = await openWorlds(source).catch((e: unknown) => {
    throw new CannotRun(`today's engine has no data: ${e instanceof Error ? e.message : e}`);
  });
  const records = await recordsOf(source, ds);
  const changes = readData<LotChange>(join(REPO_ROOT, 'replay/data/lots'), 'changes');
  // Kept from seed to seed: the start is one, and so is the market.
  let held: { start: EngineState; given: Given } | null = null;
  let ready: { prices: string; run: (seed: number) => ReplayedHistory } | null = null;

  return {
    id: 'today',
    reads: { start: 'city', market: 'home price and construction cost, one step a year' },
    // Its counts are of the start it was last run from.
    get notes() {
      return held ? notesOf(ds.manifest.datasetVersion, held.given) : undefined;
    },
    run(start, market, months, seed) {
      if (held?.start !== start) {
        held = { start, given: givenOf(start, ds.loaded.fzp, changes, records) };
        ready = null;
      }
      const input = pricedInput(held.given, readMarket(market, start, months));
      const prices = JSON.stringify(input.calibration.choice!.prices);
      if (ready?.prices !== prices)
        ready = { prices, run: runsFrom(ds, held.given, input, start, months) };
      return ready.run(seed);
    }
  };
}
