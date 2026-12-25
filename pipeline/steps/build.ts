import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { FIXTURE_PROFILE, LIVE_PROFILE, TOOL_VERSIONS } from '../config/publish';
import { FREEWAY_LAND_JSON } from '../config/shared';
import { GROUPS, HANDED_TABLES, SHARED, type GroupName } from '../groups/declare';
import { runMap } from '../groups/map';
import { mergeParts } from '../groups/part';
import { runShared } from '../groups/shared';
import { checkFunding, runSimulation } from '../groups/simulation';
import { BuildError } from '../lib/build-error';
import { run, which } from '../lib/exec';
import { buildMode, type BuildMode } from '../lib/build-mode';
import { namesUnder } from '../lib/content-address';
import { copyFile } from '../lib/copy-file';
import { declaredLock } from '../lib/declared-lock';
import { recordReads, undeclaredReads } from '../lib/file-reads';
import { readFreewayLandSet } from '../lib/freeway-land';
import {
  GROUND_ID,
  groundFileOf,
  groundLockProblem,
  groundStaleWarnings
} from '../lib/ground/artifact';
import { groupFiles } from '../lib/group-key';
import { treeReader } from '../lib/import-closure';
import type { InvariantResult } from '../lib/invariant-result';
import { boxesLockProblem, boxesStaleWarnings } from '../lib/lidar/artifact';
import { lockSha256, readLock, sortKeys, verifyRaw, type Lock } from '../lib/lock';
import { Report } from '../lib/report';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsStaleWarnings
} from '../lib/roofs/artifact';
import {
  SOLIDS_ID,
  solidsFilesOf,
  solidsLockProblem,
  solidsStaleWarnings
} from '../lib/solids/artifact';
import {
  boxesCodeHash,
  datasetVersion as versionOf,
  groundCodeHash,
  roofFitsCodeHash,
  solidsCodeHash
} from '../lib/version';
import { asOfFromLock } from '../project-records/parse';
import { LIDAR_LOCK, readLidarLock, readRasterLock } from '../sources/lidar';
import { overtureReleaseProblem } from '../sources/overture';
import { checkDataset } from './check';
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
}

export { BuildError };

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/**
 * The warnings for an artifact whose non-gated inputs, code or config moved since it was derived:
 * the boxes, the solids, the roof fits and the ground, against the raster lock at
 * `rasterLockPath`. The roof fits' roofer pin is left out: build may run on a machine with another
 * pin or none.
 */
export async function staleWarnings(
  lock: Lock,
  rasterLockPath: string,
  repoRoot: string
): Promise<string[]> {
  const lidarLock = readLidarLock(rasterLockPath);
  return [
    ...boxesStaleWarnings(lock, lidarLock, await boxesCodeHash(repoRoot)),
    ...solidsStaleWarnings(lock, lidarLock, await solidsCodeHash(repoRoot)),
    ...roofFitsStaleWarnings(lock, await roofFitsCodeHash(repoRoot), {
      rasterLock: readRasterLock(rasterLockPath)
    }),
    ...groundStaleWarnings(lock, lidarLock, await groundCodeHash(repoRoot))
  ];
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
 * Puts the files of the groups' folders `from` together in `to`, which is emptied first. A file
 * two of them hold is a `BuildError`: it could not be told whose it is.
 */
function putTogether(from: readonly string[], to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const dir of from) {
    for (const name of namesUnder(dir)) {
      if (existsSync(join(to, name))) throw new BuildError(`both groups wrote ${name}`);
      copyFile(join(dir, name), join(to, name));
    }
  }
}

/**
 * Spec §4.2 `build`: verify the lock and gate the locked artifacts, then make the shared tables
 * (pipeline/groups/shared.ts) and from them, each in a database of its own, the simulation's files
 * (pipeline/groups/simulation.ts) and the map's (pipeline/groups/map.ts), each into folders of its
 * own; put them together in `<outRoot>/<datasetVersion>/` and the derived cache; then the manifest,
 * the invariants and report.json. Throws BuildError when a raw file does not match the lock, and when a part reads
 * what it does not declare.
 */
export async function build(
  opts: BuildOpts
): Promise<{ outDir: string; datasetVersion: string; results: InvariantResult[] }> {
  const report = new Report();
  const lock = readLock(opts.lockPath);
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
  // Stale boxes would sit on the wrong footprints: stop before anything is written.
  const boxesProblem = boxesLockProblem(lock);
  if (boxesProblem) throw new BuildError(boxesProblem);
  // Solids derived from other footprints, parcels or boxes would draw the wrong buildings.
  const solidsProblem = solidsLockProblem(lock);
  if (solidsProblem) throw new BuildError(solidsProblem);
  // Ground made for another basemap would have its shores and lakes in the wrong places.
  const groundProblem = groundLockProblem(lock);
  if (groundProblem) throw new BuildError(groundProblem);
  const installed = await toolProblem(opts.tools, opts.skipTiles);
  if (installed) throw new BuildError(installed);
  const datasetVersion = opts.datasetVersion ?? versionOf(REPO_ROOT, lock);
  const mode = buildMode(datasetVersion);
  const fixtureMode = mode === 'fixture';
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
  // funding.json failures come before any step runs (finance-data spec 4.10).
  checkFunding(mode);
  const builtAt = opts.builtAt ?? new Date().toISOString();
  const outDir = join(opts.outRoot, datasetVersion);
  const workingDir = join(opts.derivedRoot ?? DERIVED_ROOT, datasetVersion);
  // A build that stops leaves no finished one behind that it was to replace.
  rmSync(outDir, { recursive: true, force: true });
  const work = mkdtempSync(join(tmpdir(), 'sfh-build-'));

  try {
    const input = {
      lock,
      rawDir: opts.rawDir,
      byName,
      mode,
      tablesFile: join(work, 'shared.duckdb'),
      skipTiles: opts.skipTiles ?? false
    };
    const read = treeReader(REPO_ROOT);
    const files = {
      simulation: groupFiles(REPO_ROOT, 'simulation', read),
      map: groupFiles(REPO_ROOT, 'map', read)
    };
    const built = [opts.outRoot, opts.derivedRoot ?? DERIVED_ROOT];
    const guard = { lock, mode, rawDir: opts.rawDir, work, built };
    const shared = await runPart(
      {
        ...guard,
        name: 'shared',
        sources: SHARED.sources,
        // What it reads goes into both groups' files, so it may read only what is in both keys.
        files: files.simulation.filter((f) => files.map.includes(f))
      },
      (declared, { scratch }) =>
        runShared({ ...input, lock: declared, scratch, tables: HANDED_TABLES })
    );
    const simulation = await runPart(
      {
        ...guard,
        name: 'simulation',
        sources: GROUPS.simulation.sources,
        files: files.simulation
      },
      (declared, folders) => runSimulation({ ...input, ...folders, lock: declared }, shared)
    );
    const map = await runPart(
      { ...guard, name: 'map', sources: GROUPS.map.sources, files: files.map },
      (declared, folders) => runMap({ ...input, ...folders, lock: declared }, shared)
    );
    const groups = [partFolders(work, 'simulation'), partFolders(work, 'map')];
    putTogether(
      groups.map((g) => g.outDir),
      outDir
    );
    putTogether(
      groups.map((g) => g.workingDir),
      workingDir
    );
    const merged = mergeParts(simulation, map);
    const { counts } = merged;
    report.warnings.push(...merged.warnings);
    Object.assign(report.timings, shared.timings, merged.timings);
    const address = fixtureMode
      ? versionAddress(datasetVersion)
      : await report.time('address', () => contentAddress(outDir, datasetVersion));
    const manifest = buildManifest({
      datasetVersion,
      address,
      builtAt,
      lock,
      chunks: simulation.chunks,
      overtureContrib: map.overtureContrib,
      ...simulation.wrote,
      ...map.wrote,
      warn: (w) => report.warnings.push(w)
    });
    counts['manifest.bytes'] = writeManifest(outDir, manifest, { scratch: opts.scratch });
    const results = await report.time('check', () =>
      checkDataset(outDir, fixtureMode ? FIXTURE_PROFILE : LIVE_PROFILE, {
        counts,
        reencodeIdentical: simulation.reencodeIdentical,
        skipTiles: opts.skipTiles ?? false,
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
      tilesSkipped: opts.skipTiles ?? false
    };
    // Fixture reports stay byte-stable: no wall-clock timings.
    if (!fixtureMode) body.timings = report.timings;
    writeFileSync(join(outDir, 'report.json'), JSON.stringify(sortKeys(body), null, 2) + '\n');
    return { outDir, datasetVersion, results };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Print invariant results; returns the exit code (1 on any failure). */
export function printResults(results: InvariantResult[]): number {
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.id}  ${r.detail}`);
  return results.every((r) => r.ok) ? 0 : 1;
}
