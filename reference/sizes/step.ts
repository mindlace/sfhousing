/**
 * `sizes`: makes the size by use of every building, demolition and job of the history from
 * committed files alone, traces it and writes it under reference/data/sizes/, or checks that what
 * is there is that.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { keyOf } from '../lib/key';
import { DATA_DIR, readJson, unpack, writeJson, type FileEntry, type Prepared } from '../lib/store';
import { questionsLeft } from './all-questions';
import {
  buildingInputs,
  readBuildingSources,
  repeatsOf,
  sizesOfBuildings,
  totalOf
} from './buildings';
import { handId, layOver, readHandSizes, type HandSize } from './by-hand';
import { lotsOf } from './case-of-work';
import { filedOn } from './days';
import { inOrder, sizesOfDemolitions, type DemolitionSources } from './demolitions';
import { energyFar, type EnergyFloor } from './energy';
import { extractBehind } from './extract';
import type { Spreads, ThingSize } from './form';
import type { JobSources } from './job-work';
import { readJobSources, sizesOfJobs } from './jobs';
import { SIZES_MANIFEST, sizesDir, sizesInputs, type SizesInputs } from './key';
import { lotShapes, projectSizes } from './projects';
import type { Sizes } from './read';
import { splitByUse } from './split';
import {
  cleanBuildings,
  comparisonsOf,
  holdersOf,
  measureSpreads,
  yearIn,
  type Clean
} from './spreads';
import { prepareRows, writeBucketsOf } from './store';
import { namedIn, traceAgainst } from './trace';

export interface At {
  repoRoot: string;
  dataDir: string;
}

/** All that the sizes are made from, read once. */
export interface AllSources {
  things: DemolitionSources;
  jobs: JobSources;
}
export function readAllSources(at: At): AllSources {
  const jobs = readJobSources(at);
  const things = readBuildingSources(at, jobs);
  const roomsBefore = new Map([...jobs.rooms].map(([thing, { before }]) => [thing, before]));
  return { things: { ...things, roomsBefore }, jobs };
}

/** The buildings that the spreads are measured on, and the spreads. */
export const cleanOf = ({ things }: AllSources): Clean[] => cleanBuildings(things);
export const spreadsFrom = (from: AllSources, clean = cleanOf(from)): Spreads =>
  measureSpreads(clean, comparisonsOf(from.things, clean));

/**
 * The buildings with a Planning total, each by the next source instead. Planning's columns still
 * say how its uses compare.
 */
function withoutPlanning(
  sizes: ThingSize[],
  from: DemolitionSources,
  spreads: Spreads
): ThingSize[] {
  const inputs = buildingInputs(from, spreads, repeatsOf(from.history.things, from.repeated));
  return sizes.map((size) => {
    if (!size.total?.source.startsWith('planning')) return size;
    const b = inputs.get(size.thing)!;
    const { total, none, flags } = totalOf({ ...b, cases: [], beside: [] }, spreads);
    const own = { thing: size.thing, side: size.side, total, parking: null };
    if (!total) return { ...own, byUse: {}, none, flags };
    const split = splitByUse(b, total, spreads);
    return { ...own, byUse: split.byUse, flags: inOrder([...flags, ...split.flags]) };
  });
}

/**
 * The energy reports that speak of a building: those on its lots where it is finished and alone
 * there, but not those of an older building. The spreads take them so too.
 */
export function reportsBy(from: DemolitionSources): (thing: string) => EnergyFloor[] {
  const { things } = from.history;
  const { alone } = holdersOf(from, repeatsOf(things, from.repeated));
  return (thing) => {
    const s = things.get(thing)!;
    const { kind, state } = s.thing.values;
    if (kind !== 'building' || state !== 'delivered' || !alone(thing)) return [];
    const filed = filedOn(s, 'permit-filed');
    return lotsOf(s)
      .flatMap((lot) => from.energy.get(lot) ?? [])
      .filter((f) => filed === null || (f.yearBuilt ?? Infinity) >= yearIn(filed) - 1);
  };
}
/** Flags each building whose energy reports are far from its size. */
function flagEnergy(sizes: ThingSize[], from: DemolitionSources, spreads: Spreads): void {
  const reportsOf = reportsBy(from);
  for (const size of sizes)
    if (size.total && energyFar(size.total, reportsOf(size.thing), spreads.energy.middle))
      size.flags = inOrder([...size.flags, 'energy-far']);
}

export interface MakeOptions {
  /** The sizes read by hand, laid over the others; none when absent. */
  hand?: HandSize[];
  hide?: 'planning';
}
export function sizesFrom(
  from: AllSources,
  spreads: Spreads,
  { hand = [], hide }: MakeOptions = {}
): Sizes {
  const { things: own } = from;
  const buildings = sizesOfBuildings(own, spreads);
  const things = [
    ...(hide === 'planning' ? withoutPlanning(buildings, own, spreads) : buildings),
    ...sizesOfDemolitions(own, spreads)
  ];
  const jobs = sizesOfJobs(from.jobs, spreads);
  layOver(things, jobs, hand);
  flagEnergy(things, own, spreads);
  return {
    things: new Map(things.map((t) => [t.thing, t])),
    jobs,
    projects: new Map(projectSizes(own, spreads).map((p) => [p.project, p])),
    lots: new Map(lotShapes(own.shapes, spreads).map((l) => [l.lot, l])),
    spreads
  };
}

/** The sizes as the committed inputs give them: `hand: false` leaves out those read by hand. */
export function makeSizes(at: At, o: { hand?: boolean; hide?: 'planning' } = {}): Sizes {
  const from = readAllSources(at);
  const hand = o.hand === false ? [] : readHandSizes(at.repoRoot);
  return sizesFrom(from, spreadsFrom(from), { hand, hide: o.hide });
}

const faultsOf = (sizes: Sizes, { things }: AllSources, hand: HandSize[]): string[] =>
  traceAgainst(sizes, things.history, namedIn(things, hand.map(handId)));

/**
 * What fails a size, a line each: an id that is in no input, uses that do not add up, a thing left
 * out, a job counted twice, a floor given out twice.
 */
export const traceSizes = (sizes: Sizes, at: At): string[] =>
  faultsOf(sizes, readAllSources(at), readHandSizes(at.repoRoot));

const FOLDERS = ['things', 'jobs', 'projects', 'lots'] as const;
type Folder = (typeof FOLDERS)[number];
const SPREADS = 'spreads.json';
interface SizesManifest extends Record<Folder, FileEntry[]> {
  form: 1;
  key: string;
  inputs: SizesInputs;
  /** The hash of the spreads. */
  spreads: string;
}
const hashOfSpreads = (spreads: unknown): string =>
  createHash('sha256').update(canonicalJson(spreads)).digest('hex');

function preparedOf(sizes: Sizes): Record<Folder, Prepared[]> {
  return {
    things: prepareRows('things', [...sizes.things.values()], (t) => t.thing),
    jobs: prepareRows('jobs', sizes.jobs, (j) => j.id),
    projects: prepareRows('projects', [...sizes.projects.values()], (p) => p.project),
    lots: prepareRows('lots', [...sizes.lots.values()], (l) => l.lot)
  };
}

/** The hash of a bucket's lines as they are on disk; null where there are none to read. */
function hashOnDisk(dir: string, bucket: string): string | null {
  const path = join(dir, `${bucket}.ndjson.br`);
  if (!existsSync(path)) return null;
  try {
    return createHash('sha256')
      .update(unpack(readFileSync(path), path))
      .digest('hex');
  } catch (e) {
    if (e instanceof CannotRun) return null;
    throw e;
  }
}
/** The files that are not as `want` says, or that only the manifest has. */
function filesApart(
  dir: string,
  want: Record<Folder, FileEntry[]> & { spreads: string },
  held: Record<Folder, FileEntry[]>
): string[] {
  const spreads = readJson<unknown>(join(dir, SPREADS));
  const isSpreads = spreads !== null && hashOfSpreads(spreads) === want.spreads;
  const apart = FOLDERS.flatMap((folder) => {
    const wanted = new Map(want[folder].map((f) => [f.bucket, f.sha256]));
    const said = new Map(held[folder].map((f) => [f.bucket, f.sha256]));
    return [...new Set([...wanted.keys(), ...said.keys()])]
      .filter((bucket) => {
        const sha = wanted.get(bucket);
        return sha !== said.get(bucket) || sha !== hashOnDisk(join(dir, folder), bucket);
      })
      .sort()
      .map((bucket) => `${folder}/${bucket}.ndjson.br`);
  });
  return isSpreads ? apart : [...apart, SPREADS];
}

/** What the step does before it writes. */
interface Steps {
  behind: (repoRoot: string, dataDir: string) => string[];
  left: (at: At) => string[];
  make: (at: At) => { sizes: Sizes; faults: string[] };
}
const STEPS: Steps = {
  behind: extractBehind,
  left: questionsLeft,
  make: (at) => {
    const from = readAllSources(at);
    const hand = readHandSizes(at.repoRoot);
    const sizes = sizesFrom(from, spreadsFrom(from), { hand });
    return { sizes, faults: faultsOf(sizes, from, hand) };
  }
};

const RUN = 'npx tsx reference/cli.ts';
const FAULTS_SHOWN = 50;

/**
 * Makes the sizes and writes them, the manifest last; nothing is made again while the key is the
 * same and the files are as it says. With `check` nothing is written, and each file that is not
 * what the inputs give is named. Exit 1 on that, on a fault, and where the rolls or the shapes
 * have moved on; CannotRun while a question has no answer.
 */
export function sizesStep(
  o: At & {
    check: boolean;
    out: (l: string) => void;
    err: (l: string) => void;
    /** For tests: what stands in for a step. */
    steps?: Partial<Steps>;
  }
): number {
  const { repoRoot, dataDir } = o;
  const { behind, left, make } = { ...STEPS, ...o.steps };
  const moved = behind(repoRoot, dataDir);
  if (moved.length > 0) {
    for (const name of moved) o.err(`the rolls and shapes are behind on ${name}`);
    o.err(`run ${RUN} sizes lots, then ${RUN} sizes`);
    return 1;
  }
  const dir = sizesDir(dataDir);
  const inputs = sizesInputs(repoRoot, dataDir);
  const key = keyOf(inputs);
  const before = readJson<SizesManifest>(join(dir, SIZES_MANIFEST));
  if (o.check && !before) {
    o.err(`no sizes under ${DATA_DIR}: run ${RUN} sizes`);
    return 1;
  }
  if (!o.check && before?.key === key && filesApart(dir, before, before).length === 0) {
    o.out(`sizes ${key} current`);
    return 0;
  }
  // Of the same key they were asked when it was made.
  const unasked = before?.key === key ? [] : left({ repoRoot, dataDir });
  if (unasked.length > 0) throw new CannotRun(unasked.join('\n'));

  const { sizes, faults } = make({ repoRoot, dataDir });
  if (faults.length > 0) {
    for (const fault of faults.slice(0, FAULTS_SHOWN)) o.err(fault);
    o.err(`faults ${faults.length}: nothing is written`);
    return 1;
  }
  const prepared = preparedOf(sizes);
  const spreads = hashOfSpreads(sizes.spreads);
  const total = [...sizes.things.values()].filter((t) => t.total !== null).length;
  o.out(`buildings and demolitions ${sizes.things.size} with a size ${total}`);
  o.out(`jobs ${sizes.jobs.length} projects ${sizes.projects.size} lots ${sizes.lots.size}`);
  if (o.check) {
    const apart = filesApart(dir, { ...prepared, spreads }, before!);
    for (const file of apart) o.err(`differs: ${DATA_DIR}/sizes/${file}`);
    if (before!.key !== key) o.err(`the key: ${before!.key} committed, ${key} from the tree`);
    const isSame = apart.length === 0 && before!.key === key;
    if (!isSame) o.err(`run ${RUN} sizes`);
    o.out(`sizes ${key}`);
    return isSame ? 0 : 1;
  }
  // A bucket whose file is not as the manifest says is written again.
  const isAsSaid = (folder: Folder, f: FileEntry): boolean =>
    f.sha256 === hashOnDisk(join(dir, folder), f.bucket);
  const files = Object.fromEntries(
    FOLDERS.map((folder) => {
      const held = (before?.[folder] ?? []).filter((f) => isAsSaid(folder, f));
      return [folder, writeBucketsOf(join(dir, folder), prepared[folder], held)];
    })
  ) as Record<Folder, FileEntry[]>;
  writeJson(join(dir, SPREADS), sizes.spreads);
  const manifest: SizesManifest = { form: 1, key, inputs, spreads, ...files };
  writeJson(join(dir, SIZES_MANIFEST), manifest);
  o.out(`sizes ${key}`);
  return 0;
}
