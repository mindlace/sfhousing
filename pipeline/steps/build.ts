import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DATASET_VERSION_RE } from '../../src/lib/data/dataset-version';
import { FIXTURE_PROFILE, LIVE_PROFILE, STAGING_ORIGIN, TOOL_VERSIONS } from '../config/publish';
import { FREEWAY_LAND_JSON } from '../config/shared';
import { GROUPS, HANDED_TABLES, SHARED, type GroupName } from '../groups/declare';
import { runMap } from '../groups/map';
import { mergeParts, type MapPart, type SimulationPart } from '../groups/part';
import { fetchPublished } from '../groups/published';
import {
  CHECK_FILES_OF,
  DamagedGroupError,
  groupLockFile,
  saveGroup,
  savedGroup,
  takeGroup,
  type GroupFolders,
  type GroupList
} from '../groups/saved';
import { runShared } from '../groups/shared';
import { checkFunding, runSimulation } from '../groups/simulation';
import { moveIntoPlace } from '../lib/atomic';
import { BuildError } from '../lib/build-error';
import { run, which } from '../lib/exec';
import { buildMode, type BuildMode } from '../lib/build-mode';
import { sharedCache } from '../lib/cache-root';
import { addressFiles, namesUnder } from '../lib/content-address';
import { DECKS_ID, decksLockProblem, decksStaleWarnings } from '../lib/decks/artifact';
import { declaredLock } from '../lib/declared-lock';
import { recordReads, undeclaredReads } from '../lib/file-reads';
import { readFreewayLandSet } from '../lib/freeway-land';
import { frontsLiveProblem, frontsLockProblem, frontsStaleWarnings } from '../lib/fronts/artifact';
import {
  GROUND_ID,
  groundFileOf,
  groundLockProblem,
  groundStaleWarnings
} from '../lib/ground/artifact';
import { fileHashes, groupKey } from '../lib/group-key';
import { treeReader } from '../lib/import-closure';
import { installedPackages, otherVersions } from '../lib/installed-packages';
import type { InvariantResult } from '../lib/invariant-result';
import { keptCodeHash } from '../lib/kept-code';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock';
import { BOXES_ID, boxesLockProblem, boxesStaleWarnings } from '../lib/lidar/artifact';
import { lockSha256, readLock, sortKeys, verifyRaw, type Lock } from '../lib/lock';
import { NEAR_TILES_SAMPLE, NEAR_TILES_WORK_CODE } from '../lib/mesh-tile-work';
import { outlinesStaleWarnings } from '../lib/outlines/artifact';
import { answersNow, outlinesRefusal } from '../lib/outlines/gate';
import { Report } from '../lib/report';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsStaleWarnings
} from '../lib/roofs/artifact';
import {
  SOLIDS_ID,
  solidsFilesOf,
  solidsLiveProblem,
  solidsLockProblem,
  solidsStaleWarnings
} from '../lib/solids/artifact';
import { shapesHashNow } from '../lib/towers/shapes-hash';
import {
  boxesCodeHash,
  datasetVersion as versionOf,
  decksCodeHash,
  frontsCodeHash,
  groundCodeHash,
  outlinesCodeHash,
  roofFitsCodeHash,
  solidsCodeHash
} from '../lib/version';
import { asOfFromLock } from '../project-records/parse';
import { LIDAR_LOCK, readLidarLock, readRasterLock } from '../sources/lidar';
import { overtureReleaseProblem } from '../sources/overture';
import { checkDataset } from './check';
import { comparedWith, differenceProblem, sameAs, type GroupLists } from './compare';
import { GROUND_BIN, TERRAIN_PMTILES } from './ground-files';
import { buildManifest, contentAddress, versionAddress, writeManifest } from './manifest';
import { tippecanoeCheck, type ToolDeps } from './doctor';
import { MESH_TILES_PMTILES } from './mesh-tiles';

export interface BuildOpts {
  lockPath: string;
  rawDir: string;
  /**
   * Built from a lock other than pipeline/sources.lock.json: the manifest says `"scratch": true`
   * and `upload` refuses it except to local R2.
   */
  scratch?: boolean;
  /** Raw files are `<rawDir>/<lock file name>` (fixture) instead of `<rawDir>/<sha256>`. */
  rawByName?: boolean;
  outRoot: string;
  datasetVersion?: string;
  builtAt?: string;
  skipTiles?: boolean;
  /**
   * Pipeline-internal derived cache root (T13 parcel panel and lineage go to
   * `<derivedRoot>/<datasetVersion>/`). Default `<repo>/pipeline/.cache/derived`.
   */
  derivedRoot?: string;
  /** How the installed tools are asked their version (default: the machine's). */
  tools?: ToolDeps;
  /** Groups to run though a finished copy is there; the copy kept here is replaced. */
  force?: GroupName[];
  /** Run both groups, whatever is saved or published. */
  fresh?: boolean;
  /**
   * With `fresh`: hold the built files to each group's saved copy, else its published one, or to a
   * published version. A `BuildError` names each file that differs, and against a group's copy each
   * count, warning, check and list of the decks too; nothing is saved then.
   */
  compare?: true | string;
  /** How the published groups are asked for (default: the network, from staging). */
  fetchImpl?: typeof fetch;
  /** How to wait for another build of the same group. */
  lockDeps?: KeyLockDeps;
  /** Takes what the build says before its results (default: standard output). */
  log?: (line: string) => void;
}

export { BuildError };

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/**
 * The warnings for an artifact whose non-gated inputs, code or config moved since it was derived:
 * the outlines, the boxes, the roof fits, the decks, the ground, the fronts and the solids, as
 * their commands run, against the raster lock at `rasterLockPath`. The roof fits' roofer pin is
 * left out: build may run on a machine with another pin or none. `fixture`: the lock is the
 * mini's, whose outlines go by its own answers and moves.
 */
export async function staleWarnings(
  lock: Lock,
  rasterLockPath: string,
  repoRoot: string,
  fixture = false
): Promise<string[]> {
  const lidarLock = readLidarLock(rasterLockPath);
  return [
    ...outlinesStaleWarnings(
      lock,
      lidarLock,
      answersNow(fixture),
      await outlinesCodeHash(repoRoot)
    ),
    ...boxesStaleWarnings(lock, lidarLock, await boxesCodeHash(repoRoot)),
    ...roofFitsStaleWarnings(lock, await roofFitsCodeHash(repoRoot), {
      rasterLock: readRasterLock(rasterLockPath)
    }),
    ...decksStaleWarnings(lock, lidarLock, await decksCodeHash(repoRoot)),
    ...groundStaleWarnings(lock, lidarLock, await groundCodeHash(repoRoot)),
    ...frontsStaleWarnings(lock, await frontsCodeHash(repoRoot)),
    ...solidsStaleWarnings(lock, lidarLock, await solidsCodeHash(repoRoot), shapesHashNow(fixture))
  ];
}

/**
 * Why the lock's artifacts cannot be built from, or null: the first that was made from another
 * input than the lock's or, for a dataset that ships, is not there or was made without what it
 * needs. Each comes before those made from it, so the message names the command to run first. The
 * outlines are wanted by every build. `byName`: the mini's lock.
 */
function artifactProblem(lock: Lock, isShipped: boolean, byName: boolean): string | null {
  const missing = (id: string, command: string): string | null =>
    isShipped && !lock.sources.some((s) => s.id === id)
      ? `no ${id} in the lock: run npm run pipeline -- ${command}`
      : null;
  return (
    // Everything else stands on the outlines.
    outlinesRefusal(lock, byName) ??
    // Stale boxes would sit on the wrong footprints.
    missing(BOXES_ID, 'boxes') ??
    boxesLockProblem(lock) ??
    // Decks of other roads would leave bridges with none, or stand where the basemap has no bridge.
    missing(DECKS_ID, 'decks') ??
    decksLockProblem(lock) ??
    // Ground made for another basemap would have its shores and lakes in the wrong places, and for
    // other decks its streets.
    missing(GROUND_ID, 'ground') ??
    groundLockProblem(lock) ??
    // Fronts made for other footprints, lots, boxes or ground would not stand on their walls. A
    // dataset that ships has none, as the credit of their photos is gone.
    (isShipped ? frontsLiveProblem(lock) : null) ??
    frontsLockProblem(lock) ??
    // Solids derived from other footprints, parcels or boxes would draw the wrong buildings. Those
    // that ship have the bodies that the LiDAR chose.
    missing(SOLIDS_ID, 'solids') ??
    (isShipped ? solidsLiveProblem(lock) : null) ??
    solidsLockProblem(lock)
  );
}

/**
 * The refusal of a building-roof-fits entry from a sample run in a build that is not scratch, or
 * null: sample fits are for scratch locks only, whatever path the lock was reached by. A malformed
 * entry is the solids gate's to report.
 */
export function roofFitsSampleProblem(lock: Lock, scratch: boolean): string | null {
  const entry = lock.sources.find((s) => s.id === ROOF_FITS_ID);
  if (!entry || scratch) return null;
  let sample: boolean;
  try {
    sample = parseRoofFitsUpstreamVersion(entry.upstreamVersion).sample;
  } catch {
    return null;
  }
  return sample
    ? `${ROOF_FITS_ID} is a sample run: build it only from a scratch lock (--lock <path>)`
    : null;
}

/**
 * Why the map's tiles cannot be made here, or null: its key names the pinned tippecanoe, so tiles
 * made with another would pass for the pinned one's.
 */
export async function toolProblem(
  tools: ToolDeps = { run, which },
  skipTiles = false
): Promise<string | null> {
  if (skipTiles) return null;
  const { ok, found, hint } = await tippecanoeCheck(tools);
  if (ok) return null;
  return `the map's tiles need the pinned tippecanoe: found ${found ?? 'no tippecanoe'}: ${hint}`;
}

/** SF housing stock (2023 Housing Inventory, Table 1); spec §4.9 V1. */
const HOUSING_STOCK = { end2022: 413208, end2023: 415803 };
const DERIVED_ROOT = join(REPO_ROOT, 'pipeline/.cache/derived');
/** Spec §4.12: derivative databases of ODbL data are offered under ODbL-1.0 (share-alike). */
const DERIVED_LICENSE = {
  derivedData: 'ODbL-1.0',
  artifacts: [
    'basemap.pmtiles',
    'buildings.pmtiles',
    'decks.bin',
    'ground.bin',
    'mesh-tiles.pmtiles',
    'parcels/*',
    'terrain.pmtiles'
  ],
  notice:
    'Derived data files under /data/ that incorporate OpenStreetMap or Overture data are made available under the ODbL 1.0.'
};

/** What DuckDB and the guards on queries and sources say, to which `runPart` adds the part. */
const UNDECLARED = /Table with name .* does not exist|^a query or program names /;

const GROUP_NAMES: readonly GroupName[] = ['simulation', 'map'];

/** What the command line of `build` asks for. */
export interface BuildChoices {
  force: GroupName[];
  fresh: boolean;
  compare?: true | string;
  skipTiles: boolean;
  /** The path of a scratch lock. */
  lock?: string;
  /** Of `all`, for its fetch. */
  release?: string;
  basemapDate?: string;
}

const BUILD_OPTIONS = ['--force', '--fresh', '--compare', '--skip-tiles', '--lock'];
const FETCH_OPTIONS = ['--release', '--basemap-date'];

/**
 * What the options `argv` of `build`, or of `all`, ask for, each as `--name value` or
 * `--name=value`. Throws, with what is wrong, on anything that would otherwise be ignored: an
 * option or a value the command does not take, one that is missing, and one given twice.
 */
export function buildChoices(
  argv: readonly string[],
  command: 'build' | 'all' = 'build'
): BuildChoices {
  const known = command === 'all' ? [...BUILD_OPTIONS, ...FETCH_OPTIONS] : BUILD_OPTIONS;
  const force: GroupName[] = [];
  /** The value of each option but --force, undefined for one without. */
  const given = new Map<string, string | undefined>();
  for (let i = 0; i < argv.length; i++) {
    const [, option, inline] = /^(--[^=]*)(?:=([^]*))?$/.exec(argv[i]) ?? [];
    if (option === undefined || !known.includes(option))
      throw new Error(`${command} does not take ${argv[i]}: its options are ${known.join(', ')}`);
    let value: string | undefined = inline;
    if (value === undefined && argv[i + 1]?.startsWith('--') === false) value = argv[++i];
    if (option === '--force') {
      const group = GROUP_NAMES.find((name) => name === value);
      if (!group) {
        throw new Error(
          `--force needs a group, ${GROUP_NAMES.join(' or ')}` + (value ? `, not ${value}` : '')
        );
      }
      force.push(group);
    } else if (given.has(option)) throw new Error(`${option} is given twice`);
    else given.set(option, value);
  }
  const flag = (option: string): boolean => {
    const value = given.get(option);
    if (value !== undefined) throw new Error(`${option} takes no value, not ${value || '='}`);
    return given.has(option);
  };
  const valueOf = (option: string): string | undefined => {
    const value = given.get(option);
    if (given.has(option) && !value) throw new Error(`${option} needs a value`);
    return value;
  };
  const fresh = flag('--fresh');
  const skipTiles = flag('--skip-tiles');
  const compare = given.has('--compare') ? (given.get('--compare') ?? true) : undefined;
  if (
    typeof compare === 'string' &&
    (!DATASET_VERSION_RE.test(compare) || buildMode(compare) !== 'live')
  )
    throw new Error(`--compare takes a published dataset version, not ${compare || 'nothing'}`);
  if (compare !== undefined && !fresh)
    throw new Error('--compare needs --fresh: a build that reuses a group has nothing to compare');
  if (compare !== undefined && skipTiles)
    throw new Error('--compare needs the tiles: leave out --skip-tiles');
  const values = {
    compare,
    lock: valueOf('--lock'),
    release: valueOf('--release'),
    basemapDate: valueOf('--basemap-date')
  };
  return {
    force,
    fresh,
    skipTiles,
    ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
  };
}

type PartName = 'shared' | GroupName;
const PART_NAMES: readonly PartName[] = ['shared', 'simulation', 'map'];

/** The folders of one part under the build's temp folder `work`, which no other part may read. */
function partFolders(work: string, name: PartName) {
  const own = join(work, name);
  return {
    own,
    /** A group's published files. */
    outDir: join(own, 'files'),
    /** A group's working files. */
    workingDir: join(own, 'working'),
    scratch: join(own, 'scratch')
  };
}

/** Why a part that read the files `undeclared` may not go on. */
function undeclaredProblem(name: PartName, undeclared: readonly string[]): string {
  // A path of the repository is relative to it; what another part or build wrote is absolute.
  const written = undeclared.filter((file) => isAbsolute(file));
  const own = undeclared.filter((file) => !isAbsolute(file));
  const problems: string[] = [];
  if (own.length > 0) {
    problems.push(
      `${name} read ${own.join(', ')}, which it does not declare: ` +
        `add what it needs to files in pipeline/groups/declare/${name}.ts`
    );
  }
  if (written.length > 0) {
    problems.push(
      `${name} read ${written.join(', ')}, which another part or build wrote: ` +
        'take it from a shared table or a source it declares'
    );
  }
  return problems.join('; ');
}

/**
 * Runs one part of the build on what it declares: its sources of the lock, the tables handed to
 * it, and `files`. It stops, naming the part, on any other table or source as it is read, and on
 * other files of the repository, or files another part or an earlier build wrote, once the part
 * has run or failed, with all of them in one message.
 */
async function runPart<T>(
  a: {
    name: PartName;
    lock: Lock;
    sources: readonly string[];
    files: readonly string[];
    mode: BuildMode;
    rawDir: string;
    /** The build's temp folder. */
    work: string;
    /** The folders finished builds are put in. */
    built: readonly string[];
  },
  run: (lock: Lock, folders: ReturnType<typeof partFolders>) => Promise<T>
): Promise<T> {
  const { name, mode } = a;
  const folders = partFolders(a.work, name);
  const others = PART_NAMES.filter((n) => n !== name).map((n) => partFolders(a.work, n).own);
  const { value: ended, read } = await recordReads(
    { root: REPO_ROOT, ignore: [a.rawDir, folders.own], others: [...others, ...a.built] },
    async () => {
      try {
        return { part: await run(declaredLock(a.lock, name, a.sources), folders) };
      } catch (error) {
        return { error };
      }
    }
  );
  const undeclared = undeclaredReads(read, a.files, mode);
  if (undeclared.length > 0) {
    const problem = undeclaredProblem(name, undeclared);
    if (!('error' in ended)) throw new BuildError(problem);
    const { error } = ended;
    const why = error instanceof Error ? error.message : String(error);
    throw new BuildError(`${problem}; and it failed: ${why}`, { cause: error });
  }
  if ('error' in ended) {
    const { error } = ended;
    if (!(error instanceof Error) || !UNDECLARED.test(error.message)) throw error;
    throw new BuildError(`${name}: ${error.message}`, { cause: error });
  }
  return ended.part;
}

/**
 * Moves the files of the groups' folders `from` together to `to`, which is emptied first. A file
 * two of them hold is a `BuildError`: it could not be told whose it is.
 */
function putTogether(from: readonly string[], to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const dir of from) {
    for (const name of namesUnder(dir)) {
      if (existsSync(join(to, name))) throw new BuildError(`both groups wrote ${name}`);
      mkdirSync(dirname(join(to, name)), { recursive: true });
      moveIntoPlace(join(dir, name), join(to, name));
    }
  }
}

/** A group's files in its folders, from a finished copy. */
interface Taken {
  from: 'saved' | 'published';
  list: GroupList;
  hasWorkingFiles: boolean;
}

/** Why a group's files, made from its key's `files`, do not belong to `key` any more, or null. */
function movedProblem(
  group: GroupName,
  lock: Lock,
  was: { key: string; hashes: [string, string | null][] }
): string | null {
  const read = treeReader(REPO_ROOT);
  if (groupKey(REPO_ROOT, group, lock, read).key === was.key) return null;
  const now = fileHashes(
    was.hashes.map(([file]) => file),
    read
  );
  const edited = was.hashes.filter(([, hash], i) => hash !== now[i][1]).map(([file]) => file);
  return (
    `${group} is not saved: ${edited.join(', ') || 'what its key covers'} ` +
    'changed while the build ran. Build again'
  );
}

/**
 * Spec §4.2 `build`: verify the lock and gate the locked artifacts; then, for the simulation and
 * for the map, take the finished copy kept here under the group's key, else the published one, else
 * run the group. A group that runs starts from the shared tables (pipeline/groups/shared.ts),
 * works in a database and folders of its own (pipeline/groups/simulation.ts, map.ts), and is kept
 * once its guards have passed. The groups' files are put together in `<outRoot>/<datasetVersion>/`
 * and the derived cache; then come the manifest, the invariants, always all of them, and
 * report.json. A fixture build neither takes nor keeps a group, and one without tiles not the map.
 * Throws BuildError when a raw file does not match the lock, and when a part reads what it does
 * not declare.
 */
export async function build(
  opts: BuildOpts
): Promise<{ outDir: string; datasetVersion: string; results: InvariantResult[] }> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const report = new Report();
  const lock = readLock(opts.lockPath);
  // The keys are read first, close to when this process loaded the code they cover.
  const read = treeReader(REPO_ROOT);
  const keyOf = (group: GroupName) => {
    const { key, files } = groupKey(REPO_ROOT, group, lock, read);
    return { key, files, hashes: fileHashes(files, read) };
  };
  const keys = { simulation: keyOf('simulation'), map: keyOf('map') };
  const datasetVersion = opts.datasetVersion ?? versionOf(REPO_ROOT, lock, read);
  const mode = buildMode(datasetVersion);
  const fixtureMode = mode === 'fixture';
  const skipTiles = opts.skipTiles ?? false;
  if (opts.compare !== undefined && (!opts.fresh || skipTiles || fixtureMode))
    throw new BuildError('only a live build of both groups from nothing (--fresh) is compared');
  const byName = opts.rawByName ?? false;
  const mismatches = await report.time('verify', () => verifyRaw(lock, opts.rawDir, { byName }));
  if (mismatches.length > 0) {
    throw new BuildError(`raw files do not match the lock:\n  ${mismatches.join('\n  ')}`);
  }
  const releaseProblem = overtureReleaseProblem(lock);
  if (releaseProblem) throw new BuildError(releaseProblem);
  // Sample fits would ship a dataset fitted on the sample areas only.
  const sampleProblem = roofFitsSampleProblem(lock, opts.scratch ?? false);
  if (sampleProblem) throw new BuildError(sampleProblem);
  // Before anything is written.
  const problem = artifactProblem(lock, !fixtureMode && !opts.scratch, byName);
  if (problem) throw new BuildError(problem);
  // The non-gated inputs, code and config only warn, and only off fixture builds (plan Decisions:
  // the golden report stays stable; a test re-deriving the mini artifact catches drift there).
  if (!fixtureMode)
    report.warnings.push(...(await staleWarnings(lock, LIDAR_LOCK.live, REPO_ROOT)));
  if (!solidsFilesOf(lock, opts.rawDir, byName))
    report.warnings.push(
      `no ${SOLIDS_ID} artifact: ${MESH_TILES_PMTILES} not written (run npm run pipeline -- solids)`
    );
  if (!groundFileOf(lock, opts.rawDir, byName))
    report.warnings.push(
      `no ${GROUND_ID} artifact: ${TERRAIN_PMTILES} and ${GROUND_BIN} not written ` +
        '(run npm run pipeline -- ground)'
    );
  // Said again on the console at the end: nothing else of the report's warnings is read there.
  const staleArtifacts = fixtureMode ? [] : [...report.warnings];
  // funding.json failures come before any step runs (finance-data spec 4.10).
  checkFunding(mode);
  const builtAt = opts.builtAt ?? new Date().toISOString();
  const outDir = join(opts.outRoot, datasetVersion);
  const workingDir = join(opts.derivedRoot ?? DERIVED_ROOT, datasetVersion);
  const site = { origin: STAGING_ORIGIN, fetchImpl: opts.fetchImpl ?? fetch };
  const work = mkdtempSync(join(tmpdir(), 'sfh-build-'));
  const folders = { simulation: partFolders(work, 'simulation'), map: partFolders(work, 'map') };
  /** Whether a finished copy of the group may be taken and kept. */
  const keeps = (group: GroupName) => !fixtureMode && !(group === 'map' && skipTiles);
  const said = new Set<string>();
  const sayOnce = (line: string) => {
    if (!said.has(line)) log(line);
    said.add(line);
  };

  /** Puts the copy kept here in the group's folders at once: another build may replace it. */
  const takeSaved = async (group: GroupName): Promise<Taken | null> => {
    try {
      const saved = await takeGroup(group, keys[group].key, folders[group]);
      return saved && { from: 'saved', list: saved.list, hasWorkingFiles: saved.hasWorkingFiles };
    } catch (e) {
      rmSync(folders[group].own, { recursive: true, force: true });
      if (!(e instanceof DamagedGroupError)) throw e;
      sayOnce(`${e.message}. ${e.moved ? 'Looking again' : 'It is not used'}`);
      return null;
    }
  };
  /** Downloads the published copy to the group's folders, and keeps it here. */
  const takePublished = async (group: GroupName): Promise<Taken | null> => {
    const { key } = keys[group];
    let list: GroupList | null;
    try {
      list = await fetchPublished(group, key, { ...site, dir: folders[group].own });
    } catch (e) {
      log(`${group} ${key}: the published copy cannot be used: ${(e as Error).message}`);
      return null;
    }
    if (!list) return null;
    await saveGroup(list, { ...folders[group], hasWorkingFiles: false });
    return { from: 'published', list, hasWorkingFiles: false };
  };
  /**
   * Calls `use` with the finished copies of `names`, null for a group that has to run. Its lock is
   * held then until `use` ends, so that a second build of the key waits for the result. Every build
   * takes the locks in the order of GROUP_NAMES, so two never wait for each other.
   */
  const withGroups = async <T>(
    [group, ...rest]: readonly GroupName[],
    use: (taken: Record<GroupName, Taken | null>) => Promise<T>
  ): Promise<T> => {
    if (group === undefined) return use({ simulation: null, map: null });
    const next = (own: Taken | null) =>
      withGroups(rest, (taken) => use({ ...taken, [group]: own }));
    if (!keeps(group)) return next(null);
    const { key } = keys[group];
    const run = opts.fresh || (opts.force ?? []).includes(group);
    const saved = run ? null : await takeSaved(group);
    if (saved) return next(saved);
    return withKeyLock(
      groupLockFile(group, key),
      async () => next(run ? null : ((await takeSaved(group)) ?? (await takePublished(group)))),
      {
        ...opts.lockDeps,
        onWait: (holder) => {
          log(`${group} ${key}: waiting for pid ${holder.pid} on ${holder.host}, which makes it`);
          opts.lockDeps?.onWait?.(holder);
        }
      }
    );
  };

  /** What makes the group here that its key does not cover. */
  const madeWith = (group: GroupName): Record<string, string> => ({
    ...installedPackages(REPO_ROOT, keys[group].files, read),
    node: process.versions.node,
    platform: `${process.platform}-${process.arch}`
  });

  /** Says what is taken and what will run, and what to know about a copy that is taken. */
  const announce = (taken: Record<GroupName, Taken | null>) => {
    for (const group of GROUP_NAMES)
      log(`${group} ${keys[group].key}: ${taken[group]?.from ?? 'will run'}`);
    log(`dataset ${datasetVersion}`);
    for (const group of GROUP_NAMES) {
      const copy = taken[group];
      if (!copy) continue;
      const { key } = keys[group];
      if (!copy.hasWorkingFiles)
        log(
          `${group} ${key}: a published copy has no working files but those of the record check: ` +
            `build --force ${group} makes them`
        );
      const { tippecanoe: _, ...packages } = copy.list.packages;
      const others = otherVersions(packages, madeWith(group));
      if (others.length > 0)
        log(
          `${group} ${key}: built with ${others.join(', ')}: ` +
            'build --fresh --compare shows whether its files are still the same'
        );
    }
  };

  /** What a group that ran made, as it is kept. */
  const listOf = async (
    group: GroupName,
    part: SimulationPart | MapPart,
    from: GroupFolders
  ): Promise<GroupList> => {
    const { key } = keys[group];
    const moved = movedProblem(group, lock, keys[group]);
    if (moved) throw new BuildError(moved);
    const packages = madeWith(group);
    // The build has refused any tippecanoe but the pinned one.
    if (group === 'map' && !skipTiles) packages.tippecanoe = TOOL_VERSIONS.tippecanoe;
    return {
      schema: 1,
      group,
      key,
      files: await addressFiles(from.outDir, namesUnder(from.outDir)),
      checkFiles: await addressFiles(from.workingDir, [...CHECK_FILES_OF[group]]),
      part,
      packages
    };
  };

  try {
    return await withGroups(GROUP_NAMES, async (taken) => {
      announce(taken);
      if (!taken.map) {
        const installed = await toolProblem(opts.tools, skipTiles);
        if (installed) throw new BuildError(installed);
      }
      const other =
        opts.compare === undefined
          ? null
          : await comparedWith(
              opts.compare,
              { simulation: keys.simulation.key, map: keys.map.key },
              { ...site, log }
            );
      // A build that stops leaves no finished one behind that it was to replace.
      rmSync(outDir, { recursive: true, force: true });

      const input = {
        lock,
        rawDir: opts.rawDir,
        byName,
        mode,
        tablesFile: join(work, 'shared.duckdb'),
        skipTiles
      };
      const built = [opts.outRoot, opts.derivedRoot ?? DERIVED_ROOT];
      const guard = { lock, mode, rawDir: opts.rawDir, work, built };
      const lists: Partial<GroupLists> = {
        simulation: taken.simulation?.list,
        map: taken.map?.list
      };
      /** Keeps a group that ran; a compared one waits for the comparison. */
      const finish = async (group: GroupName, part: SimulationPart | MapPart) => {
        if (fixtureMode) return;
        const list = await listOf(group, part, folders[group]);
        lists[group] = list;
        if (keeps(group) && !other) await saveGroup(list, folders[group]);
      };

      const shared =
        taken.simulation && taken.map
          ? null
          : await runPart(
              {
                ...guard,
                name: 'shared',
                sources: SHARED.sources,
                // What it reads goes into both groups' files, so it may read only what is in both
                // keys.
                files: keys.simulation.files.filter((f) => keys.map.files.includes(f))
              },
              (declared, { scratch }) =>
                runShared({ ...input, lock: declared, scratch, tables: HANDED_TABLES })
            );
      let simulation = taken.simulation?.list.part as SimulationPart | undefined;
      if (!simulation) {
        simulation = await runPart(
          {
            ...guard,
            name: 'simulation',
            sources: GROUPS.simulation.sources,
            files: keys.simulation.files
          },
          (declared, own) => runSimulation({ ...input, ...own, lock: declared }, shared!)
        );
        await finish('simulation', simulation);
      }
      let map = taken.map?.list.part as MapPart | undefined;
      if (!map) {
        // Its hash is of files that the map's key covers; taken here, where no read is recorded.
        const near = keeps('map')
          ? {
              keeper: {
                dir: sharedCache().kept,
                force: opts.fresh || (opts.force ?? []).includes('map'),
                sample: NEAR_TILES_SAMPLE,
                out: log
              },
              code: keptCodeHash(REPO_ROOT, NEAR_TILES_WORK_CODE)
            }
          : undefined;
        map = await runPart(
          { ...guard, name: 'map', sources: GROUPS.map.sources, files: keys.map.files },
          (declared, own) => runMap({ ...input, ...own, lock: declared, near }, shared!)
        );
        await finish('map', map);
      }

      const problem = other && differenceProblem(lists as GroupLists, other, outDir);
      if (other && !problem) {
        log(sameAs(other));
        // The copies it was compared with stay as they are.
        for (const group of GROUP_NAMES)
          if (!(await isSaved(group, keys[group].key)))
            await saveGroup((lists as GroupLists)[group], folders[group]);
      }

      const own = GROUP_NAMES.map((group) => folders[group]);
      putTogether(
        own.map((f) => f.outDir),
        outDir
      );
      putTogether(
        own.map((f) => f.workingDir),
        workingDir
      );
      // Without a manifest and a report the folder can be looked at, and not uploaded.
      if (problem) throw new BuildError(problem);

      const merged = mergeParts(simulation, map);
      const { counts } = merged;
      report.warnings.push(...merged.warnings);
      // Only of what ran: a reused group's say how long another build took.
      Object.assign(
        report.timings,
        shared?.timings,
        taken.simulation ? {} : simulation.timings,
        taken.map ? {} : map.timings
      );
      const address = fixtureMode
        ? versionAddress(datasetVersion)
        : await report.time('address', () => contentAddress(outDir, datasetVersion));
      for (const list of Object.values(lists)) {
        const file = list?.files.find((f) => address(f.name) !== f.url);
        if (file) throw new BuildError(`${file.name} changed while the groups were put together`);
      }
      // A fixture's files are its version's own, in no group that is kept.
      const groups = fixtureMode
        ? undefined
        : { simulation: keys.simulation.key, map: keys.map.key };
      const manifest = buildManifest({
        datasetVersion,
        address,
        builtAt,
        lock,
        chunks: simulation.chunks,
        overtureContrib: map.overtureContrib,
        ...simulation.wrote,
        ...map.wrote,
        decks: map.decks?.bounds ?? null,
        groups,
        warn: (w) => report.warnings.push(w)
      });
      counts['manifest.bytes'] = writeManifest(outDir, manifest, { scratch: opts.scratch });
      const results = await report.time('check', () =>
        checkDataset(outDir, fixtureMode ? FIXTURE_PROFILE : LIVE_PROFILE, {
          counts,
          reencodeIdentical: simulation.reencodeIdentical,
          skipTiles: skipTiles,
          stableDetail: fixtureMode,
          asOf: asOfFromLock(lock),
          projectChecks: simulation.checks,
          calibrationChecks: simulation.checks,
          freewayLand: readFreewayLandSet(FREEWAY_LAND_JSON[mode])
        })
      );
      const body: Record<string, unknown> = {
        datasetVersion,
        counts,
        warnings: report.warnings,
        toolVersions: TOOL_VERSIONS,
        housingStock: HOUSING_STOCK,
        license: DERIVED_LICENSE,
        invariants: results,
        // `upload` refuses unless the current lock hashes to this and tiles were built.
        lockSha256: lockSha256(lock),
        tilesSkipped: skipTiles
      };
      // What V46 cannot judge of the decks, to look at.
      if (map.decks) body.decks = map.decks.lists;
      // Fixture reports stay byte-stable: no wall-clock timings. A fixture always runs both groups.
      if (!fixtureMode) {
        body.groups = groups;
        body.timings = report.timings;
        body.groupsFrom = {
          simulation: taken.simulation?.from ?? 'ran',
          map: taken.map?.from ?? 'ran'
        };
      }
      writeFileSync(join(outDir, 'report.json'), JSON.stringify(sortKeys(body), null, 2) + '\n');
      for (const warning of staleArtifacts) log(`warning: ${warning}`);
      return { outDir, datasetVersion, results };
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Whether a whole copy of the group is kept here. */
async function isSaved(group: GroupName, key: string): Promise<boolean> {
  try {
    return (await savedGroup(group, key)) !== null;
  } catch (e) {
    if (e instanceof DamagedGroupError) return false;
    throw e;
  }
}

/** Print invariant results; returns the exit code (1 on any failure). */
export function printResults(results: InvariantResult[]): number {
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.id}  ${r.detail}`);
  return results.every((r) => r.ok) ? 0 : 1;
}
