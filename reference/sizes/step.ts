/**
 * `sizes`: makes the size by use of every building, demolition and job of the history from
 * committed files alone, traces it and writes it under reference/data/sizes/, or checks that what
 * is there is that.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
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
import { inOrder, yearIn } from './common';
import { filedOn } from './days';
import { sizesOfDemolitions, type DemolitionSources } from './demolitions';
import { energyFar, type EnergyFloor } from './energy';
import { extractBehind } from './extract';
import type { Spreads, ThingSize } from './form';
import type { JobSources } from './job-work';
import { readJobSources, sizesOfJobs } from './jobs';
import { SIZES_MANIFEST, sizesDir, sizesInputs, type SizesInputs } from './key';
import { lotShapes, projectSizes } from './projects';
import type { Sizes } from './read';
import { splitByUse } from './split';
import { cleanBuildings, comparisonsOf, holdersOf, measureSpreads, type Clean } from './spreads';
import { hashOf, prepareRows, writeBucketsOf } from './store';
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
  const byThing = new Map(things.map((t) => [t.thing, t]));
  return {
    things: byThing,
    jobs,
    projects: new Map(projectSizes(own, spreads, byThing).kept.map((p) => [p.project, p])),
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

function preparedOf(sizes: Sizes): Record<Folder, Prepared[]> {
  return {
    things: prepareRows('things', [...sizes.things.values()], (t) => t.thing),
    jobs: prepareRows('jobs', sizes.jobs, (j) => j.id),
    projects: prepareRows('projects', [...sizes.projects.values()], (p) => p.project),
    lots: prepareRows('lots', [...sizes.lots.values()], (l) => l.lot)
  };
}

const BUCKET = '.ndjson.br';
/** A bucket as it is on disk; null where there is none to read. */
function entryOnDisk(dir: string, bucket: string): FileEntry | null {
  const path = join(dir, `${bucket}${BUCKET}`);
  if (!existsSync(path)) return null;
  try {
    const lines = unpack(readFileSync(path), path);
    const items = lines.toString('utf8').split('\n').length - 1;
    return { bucket, items, sha256: createHash('sha256').update(lines).digest('hex') };
  } catch (e) {
    if (e instanceof CannotRun) return null;
    throw e;
  }
}
/** The files in a folder of rows that no bucket is written to, but for those that are hidden. */
const straysIn = (dir: string, wanted: { bucket: string }[]): string[] => {
  const own = new Set(wanted.map((f) => `${f.bucket}${BUCKET}`));
  const isStray = (name: string): boolean => !own.has(name) && !name.startsWith('.');
  return existsSync(dir) ? readdirSync(dir).filter(isStray) : [];
};

/**
 * What is not as `want` has it: the files that hold other rows, no row or are missing, and the
 * manifest with its fields. A field that a file or the key tells of is not named again.
 */
function apartFrom(dir: string, want: SizesManifest, held: SizesManifest): string[] {
  const isSame = (a: FileEntry | null | undefined, b: FileEntry | undefined): boolean =>
    a?.sha256 === b?.sha256 && a?.items === b?.items;
  const files = FOLDERS.flatMap((folder) => {
    const [wanted, said] = [want, held].map(
      (m) => new Map((m[folder] ?? []).map((f) => [f.bucket, f]))
    );
    const at = join(dir, folder);
    const buckets = [...new Set([...wanted.keys(), ...said.keys()])].filter((bucket) => {
      const entry = wanted.get(bucket);
      return !isSame(entry, said.get(bucket)) || !isSame(entryOnDisk(at, bucket), entry);
    });
    const names = [...buckets.map((b) => `${b}${BUCKET}`), ...straysIn(at, want[folder])];
    return [...new Set(names)].sort().map((name) => `${folder}/${name}`);
  });
  const spreads = readJson<unknown>(join(dir, SPREADS));
  const isSpreads = spreads !== null && hashOf(spreads) === want.spreads;
  if (!isSpreads) files.push(SPREADS);
  const told: string[] = [
    ...['key', ...FOLDERS],
    ...(isSpreads ? [] : ['spreads']),
    ...(want.key === held.key ? [] : ['inputs'])
  ];
  const [wanted, said]: Record<string, unknown>[] = [{ ...want }, { ...held }];
  const fields = Object.keys({ ...wanted, ...said }).filter(
    (f) => !told.includes(f) && canonicalJson(wanted[f] ?? null) !== canonicalJson(said[f] ?? null)
  );
  if (fields.length > 0) files.push(`${SIZES_MANIFEST}: ${fields.sort().join(', ')}`);
  return files;
}

/** A manifest as it should be where its rows and spreads are what the inputs gave. */
const sound = (m: SizesManifest, inputs: SizesInputs): SizesManifest => ({
  ...{ form: 1, key: keyOf(inputs), inputs, spreads: m.spreads },
  ...{ things: m.things ?? [], jobs: m.jobs ?? [] },
  ...{ projects: m.projects ?? [], lots: m.lots ?? [] }
});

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
 * same and the files are as it says. With `check` nothing is written, and each file and field of
 * the manifest that is not what the inputs give is named. Exit 1 on that, on a fault, and where the
 * rolls or the shapes have moved on; CannotRun while a question has no answer.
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
    // The energy reports are put on the City's lots too.
    const energy = moved.includes(`${DATA_DIR}/lots`) ? `, then ${RUN} sizes fetch` : '';
    o.err(`run ${RUN} sizes lots${energy}, then ${RUN} sizes`);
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
  const unasked = left({ repoRoot, dataDir });
  if (unasked.length > 0) throw new CannotRun(unasked.join('\n'));
  if (
    !o.check &&
    before?.key === key &&
    apartFrom(dir, sound(before, inputs), before).length === 0
  ) {
    o.out(`sizes ${key} current`);
    return 0;
  }

  const { sizes, faults } = make({ repoRoot, dataDir });
  if (faults.length > 0) {
    for (const fault of faults.slice(0, FAULTS_SHOWN)) o.err(fault);
    o.err(`faults ${faults.length}: nothing is written`);
    return 1;
  }
  const prepared = preparedOf(sizes);
  const total = [...sizes.things.values()].filter((t) => t.total !== null).length;
  o.out(`buildings and demolitions ${sizes.things.size} with a size ${total}`);
  o.out(`jobs ${sizes.jobs.length} projects ${sizes.projects.size} lots ${sizes.lots.size}`);
  const head = { form: 1, key, inputs, spreads: hashOf(sizes.spreads) } as const;
  if (o.check) {
    const apart = apartFrom(dir, { ...head, ...prepared }, before!);
    for (const file of apart) o.err(`differs: ${DATA_DIR}/sizes/${file}`);
    if (before!.key !== key) o.err(`the key: ${before!.key} committed, ${key} from the tree`);
    const isSame = apart.length === 0 && before!.key === key;
    if (!isSame) o.err(`run ${RUN} sizes`);
    o.out(`sizes ${key}`);
    return isSame ? 0 : 1;
  }
  const files = Object.fromEntries(
    FOLDERS.map((folder) => {
      const at = join(dir, folder);
      for (const name of straysIn(at, prepared[folder]))
        rmSync(join(at, name), { recursive: true });
      // A bucket whose file is not as the manifest says is written again.
      const held = (before?.[folder] ?? []).filter(
        (f) => f.sha256 === entryOnDisk(at, f.bucket)?.sha256
      );
      return [folder, writeBucketsOf(at, prepared[folder], held)];
    })
  ) as Record<Folder, FileEntry[]>;
  writeJson(join(dir, SPREADS), sizes.spreads);
  writeJson(join(dir, SIZES_MANIFEST), { ...head, ...files } satisfies SizesManifest);
  o.out(`sizes ${key}`);
  return 0;
}
