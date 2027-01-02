import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gate, workers } from '@mindlace/chreode/gate';
import { FIXTURE_PROFILE, FREEWAY_LAND_JSON, LIVE_PROFILE, STAGING_ORIGIN } from './config';
import { localCacheNotice, sharedCache } from './lib/cache-root';
import { dispatch, HEAVY, type Command, type ParsedArgs } from './lib/command';
import { versionCommand } from './lib/dataset-check';
import { exitWhenWritten } from './lib/exit-when-written';
import type { InvariantResult } from './lib/invariant-result';
import { build, buildChoices, printResults, type BuildChoices } from './steps/build';
import { CALIBRATION_CHECK_IDS, PROJECT_CHECK_IDS, checkDataset } from './steps/check';
import { boxesCommand } from './steps/boxes';
import { runChecks } from './steps/checks';
import { runShown, runTowerChecks } from './steps/tower-checks';
import { boxesReusing } from './steps/boxes-reuse';
import { cacheImport } from './steps/cache-import';
import { cacheKept } from './steps/cache-kept';
import { run as runProgram } from './lib/exec';
import { ROOFER_PROBE_CWD, ensureRoofer, readRooferPin, rooferPlatform } from './lib/roofs/roofer';
import { decksReusing } from './steps/decks-reuse';
import { decksFixtureCommand } from './steps/decks';
import { frontsReusing } from './steps/fronts-reuse';
import { groundFixtureCommand } from './steps/ground';
import { groundReusing } from './steps/ground-reuse';
import { solidsReusing } from './steps/solids-reuse';
import { outlinesReusing } from './steps/outlines-reuse';
import { roofsReusing } from './steps/roofs-reuse';
import { roofsGrade } from './steps/roofs-grade';
import { roofsFixtureCommand } from './steps/roofs';
import { doctor, reportDoctor } from './steps/doctor';
import { fetchAll } from './steps/fetch';
import { fixture } from './steps/fixture';
import { upload } from './steps/upload';
import { verify } from './steps/verify';
import { isCommittedLock, readLock } from './lib/lock';
import { parseRefiles, REFILES_JSON } from './enrichment/refiles-schema';
import { refilesListing } from './project-records/refile';
import { treeDatasetVersion } from './lib/version';
import { LIDAR_LOCK, parseTiles, readRasterLock } from './sources/lidar';
import { readFreewayLandSet } from './lib/freeway-land';
import { replaceQualityDocSection } from './lib/quality';
import { wranglerTarget } from './lib/r2';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'pipeline/out');
const LOCK = join(ROOT, 'pipeline/sources.lock.json');
/** The shared raw cache, resolved when a command runs. */
const raw = (): string => sharedCache().raw;
const PIPELINE_MD = join(ROOT, 'docs/dev/pipeline.md');
const MINI = join(ROOT, 'pipeline/test/fixtures/mini');

const str = (v: string | true | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

/** The options of `build` or `all` on the command line, or null after saying what is wrong. */
function chosen(command: 'build' | 'all'): BuildChoices | null {
  try {
    // From the whole line: `parseArgs` keeps one value a flag and takes any flag.
    return buildChoices(process.argv.slice(3), command);
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
}

/** `--jobs`, where given, is a positive integer; the fixture's runs take no notice of it. */
function refuseJobs({ flags }: ParsedArgs): number | null {
  const { jobs, fixture } = flags;
  if (fixture === true || jobs === undefined) return null;
  if (typeof jobs === 'string' && /^[1-9]\d*$/.test(jobs)) return null;
  console.error('--jobs wants a positive integer');
  return 2;
}

/** `--lock`, where given, has a path; the step says when nothing is there. */
function refuseLock({ flags }: ParsedArgs): number | null {
  if (flags.lock !== true) return null;
  console.error('--lock needs a path: --lock <path>');
  return 1;
}

async function runBuild({ lock, force, fresh, compare, skipTiles }: BuildChoices): Promise<number> {
  const lockPath = lock ? resolve(lock) : LOCK;
  if (!existsSync(lockPath)) {
    console.error(`no ${lockPath}: run \`npm run pipeline -- fetch\` first`);
    return 1;
  }
  const { outDir, results } = await build({
    force,
    fresh,
    compare,
    skipTiles,
    lockPath,
    // Any other lock (a sample's scratch lock) builds a dataset only local R2 takes; a symlink to
    // the committed lock is the committed lock.
    scratch: !isCommittedLock(lockPath, ROOT),
    rawDir: raw(),
    outRoot: OUT
  });
  console.log(`wrote ${outDir}`);
  return printResults(results);
}

/** Newest dataset directory under pipeline/out (by mtime). */
function latestOut(): string | undefined {
  if (!existsSync(OUT)) return undefined;
  return readdirSync(OUT)
    .filter((d) => existsSync(join(OUT, d, 'report.json')))
    .sort((a, b) => statSync(join(OUT, b)).mtimeMs - statSync(join(OUT, a)).mtimeMs)[0];
}

const steps: Record<string, Command> = {
  version: {
    help: 'print the datasetVersion this tree computes [--check [<origin>]: fail unless <origin> serves it]',
    run: (args) =>
      versionCommand({
        repoRoot: ROOT,
        check: args.flags.check === true ? STAGING_ORIGIN : str(args.flags.check),
        out: console.log,
        err: console.error
      })
  },
  doctor: {
    help: 'check required tools and DuckDB extensions (uv and the LiDAR Python are optional)',
    run: async () => reportDoctor(await doctor(), console.log)
  },
  boxes: {
    help: 'derive the building boxes from the locked outlines, Overture parts and LiDAR tiles and lock the building-boxes artifact; reuses an earlier run with the same code, config and inputs, and else the result of each building that did not change [--force: run in full] [--lock <path>: a scratch lock] [--fixture: the mini fixture] [--probe <bid,bid,…|@file>: derive only those buildings, print per-part verdicts as JSON lines, write nothing]',
    refuse: ({ flags }) => {
      if (flags.probe === undefined || str(flags.probe)) return null;
      console.error('--probe needs building ids: --probe <bid,bid,…> or --probe @file');
      return 1;
    },
    run: async (args) => {
      const fixture = args.flags.fixture === true;
      const probe = str(args.flags.probe);
      const lock = str(args.flags.lock);
      const cmd = {
        lockPath: fixture ? join(MINI, 'sources.lock.json') : lock ? resolve(lock) : LOCK,
        lidarLockPath: fixture ? LIDAR_LOCK.fixture : LIDAR_LOCK.live,
        rawDir: fixture ? join(MINI, 'raw') : raw(),
        byName: fixture,
        repoRoot: ROOT,
        fixture,
        keptDir: fixture ? null : sharedCache().kept
      };
      // A probe writes nothing: never through the reuse path, which rewrites the lock on a hit.
      if (probe) return boxesCommand({ ...cmd, probe: probe.split(',').filter((b) => b !== '') });
      return boxesReusing({
        ...cmd,
        indexDir: fixture ? null : sharedCache().boxesIndex,
        force: args.flags.force === true
      });
    }
  },
  outlines: {
    help: "choose each building's outline, the City's or Overture's, by the LiDAR and the committed answers (pipeline/outlines/answers.tsv), place it at the survey or where a reader says (moves.tsv beside it) and lock the building-outlines artifact; writes what it did and what to look at to pipeline/.cache/outlines/report.json; reuses an earlier run with the same code, answers, moves and inputs, and else the place, the match and the ground of each group that did not change [--force: run in full] [--lock <path>: a scratch lock] [--fixture: the mini fixture]",
    run: async (args) => {
      const fixture = args.flags.fixture === true;
      const lock = str(args.flags.lock);
      return outlinesReusing({
        lockPath: fixture ? join(MINI, 'sources.lock.json') : lock ? resolve(lock) : LOCK,
        lidarLockPath: fixture ? LIDAR_LOCK.fixture : LIDAR_LOCK.live,
        rawDir: fixture ? join(MINI, 'raw') : raw(),
        byName: fixture,
        repoRoot: ROOT,
        reportPath: join(ROOT, 'pipeline/.cache/outlines/report.json'),
        fixture,
        keptDir: fixture ? null : sharedCache().kept,
        indexDir: fixture ? null : sharedCache().outlinesIndex,
        force: args.flags.force === true
      });
    }
  },
  solids: {
    help: 'mesh every building on each lot from the locked building boxes, from its accepted roof fit where the lock has building-roof-fits, or from its hand-made shape (pipeline/towers: drawn when it is closer to the LiDAR than the plain shape, or the owner said draw, and never when its review says worse; its comparison must be in date), carve the front of each house where the lock has building-fronts, and lock the building-solids artifact; reuses an earlier run with the same code, config, shapes and inputs, and else the plain shape of each building and each model that did not change [--force: run in full] [--fixture: the mini fixture] [--lock <path>: a scratch lock]',
    refuse: refuseLock,
    run: async (args) => {
      const fixture = args.flags.fixture === true;
      const lock = str(args.flags.lock);
      return solidsReusing({
        lockPath: fixture ? join(MINI, 'sources.lock.json') : lock ? resolve(lock) : LOCK,
        rawDir: fixture ? join(MINI, 'raw') : raw(),
        byName: fixture,
        repoRoot: ROOT,
        fixture,
        keptDir: fixture ? null : sharedCache().kept,
        indexDir: fixture ? null : sharedCache().solidsIndex,
        force: args.flags.force === true
      });
    }
  },
  roofs: {
    help: 'fit a roof to every candidate building with roofer (needs roofer-install, uv and the LiDAR) and lock the building-roof-fits artifact; resumes: rerun until it prints roofs: complete; reuses an earlier run with the same code, config and inputs [--sample: the sample areas only, needs --lock] [--lock <path>: a scratch lock] [--force: run in full] [--fixture: the mini fixture from its hand-made fits, pipeline/test/fixtures/mini/roof-fits.json; runs no roofer]. `roofs grade [--json]`: grade the near-infrared tree filter on the sample against the three bars (reads the committed lock, writes no lock; resumes: rerun until it prints roofs grade: complete)',
    run: async (args) => {
      if (args.positional[0] === 'grade')
        return roofsGrade({
          lockPath: LOCK,
          rawDir: raw(),
          byName: false,
          repoRoot: ROOT,
          json: args.flags.json === true
        });
      if (args.flags.fixture === true)
        return roofsFixtureCommand({
          lockPath: join(MINI, 'sources.lock.json'),
          rawDir: join(MINI, 'raw'),
          repoRoot: ROOT,
          fitsJson: join(MINI, 'roof-fits.json'),
          lidarLockPath: LIDAR_LOCK.fixture
        });
      const lock = str(args.flags.lock);
      return roofsReusing({
        lockPath: lock ? resolve(lock) : LOCK,
        rawDir: raw(),
        byName: false,
        repoRoot: ROOT,
        sample: args.flags.sample === true,
        force: args.flags.force === true,
        indexDir: sharedCache().roofsIndex
      });
    }
  },
  decks: {
    refuse: (args) => refuseJobs(args) ?? refuseLock(args),
    help: 'find the bridges of the map area in the locked roads and basemap, read their heights and widths from the LiDAR and lock the bridge-decks artifact (needs uv and the network, or the points already in the shared cache); reuses an earlier run with the same code, config and inputs [--force: run in full] [--jobs <n>: processes, default up to 8] [--lock <path>: a scratch lock] [--fixture: the mini fixture from its hand-made lines, pipeline/test/fixtures/mini/decks.json; runs no Python]',
    run: async (args) => {
      if (args.flags.fixture === true)
        return decksFixtureCommand({
          lockPath: join(MINI, 'sources.lock.json'),
          rawDir: join(MINI, 'raw'),
          linesFile: join(MINI, 'decks.json')
        });
      // Read here, after the turn: the allowance comes with it. The bytes do not depend on it.
      const jobs = str(args.flags.jobs);
      const lock = str(args.flags.lock);
      const cache = sharedCache();
      return decksReusing({
        lockPath: lock ? resolve(lock) : LOCK,
        lidarLockPath: LIDAR_LOCK.live,
        rawDir: cache.raw,
        byName: false,
        eptDir: cache.ept,
        jobs: jobs ? Number(jobs) : workers(8),
        now: new Date().toISOString(),
        indexDir: cache.decksIndex,
        force: args.flags.force === true
      });
    }
  },
  ground: {
    refuse: (args) => refuseJobs(args) ?? refuseLock(args),
    help: 'compose the ground surface of the map area from the LiDAR, the USGS elevation and the basemap and lock the ground-surface artifact (needs uv and the network, or the points already in the shared cache); reuses an earlier run with the same code, config and inputs [--force: run in full] [--jobs <n>: processes, default up to 12] [--lock <path>: a scratch lock] [--fixture: the mini fixture from its grid file, pipeline/test/fixtures/mini/ground.bin; runs no Python]',
    run: async (args) => {
      if (args.flags.fixture === true)
        return groundFixtureCommand({
          lockPath: join(MINI, 'sources.lock.json'),
          rawDir: join(MINI, 'raw'),
          gridFile: join(MINI, 'ground.bin')
        });
      // Read here, after the turn: the allowance comes with it. The bytes do not depend on it.
      const jobs = str(args.flags.jobs);
      const lock = str(args.flags.lock);
      const cache = sharedCache();
      return groundReusing({
        lockPath: lock ? resolve(lock) : LOCK,
        lidarLockPath: LIDAR_LOCK.live,
        rawDir: cache.raw,
        byName: false,
        eptDir: cache.ept,
        jobs: jobs ? Number(jobs) : workers(12),
        now: new Date().toISOString(),
        indexDir: cache.groundIndex,
        force: args.flags.force === true
      });
    }
  },
  fronts: {
    help: "give every house one street front from its photo reading (pipeline/fronts) or a guess of the fitted model there (needs uv), find every building's street sides, and lock the building-fronts artifact; needs current building-boxes and ground-surface entries; reuses an earlier run with the same code, config and inputs [--refit: fit the guess model anew to the readings and write pipeline/fronts/guess-model.json, or neither that nor the artifact when the guesses miss a bar] [--force: run in full] [--lock <path>: a scratch lock] [--hide <block,…>: take those blocks' readings as unread, guessing from a model fitted without them and not kept, needs --lock] [--fixture: the mini fixture from its own readings and guesses, pipeline/test/fixtures/mini/fronts; runs no Python]",
    refuse: refuseLock,
    run: async (args) => {
      const fixture = args.flags.fixture === true;
      const lock = str(args.flags.lock);
      const hide = str(args.flags.hide);
      if (args.flags.hide !== undefined && !hide) {
        console.error('--hide needs blocks: --hide <block,…>');
        return 1;
      }
      return frontsReusing({
        lockPath: fixture ? join(MINI, 'sources.lock.json') : lock ? resolve(lock) : LOCK,
        rawDir: fixture ? join(MINI, 'raw') : raw(),
        byName: fixture,
        repoRoot: ROOT,
        fixture,
        refit: args.flags.refit === true,
        hide: hide?.split(',').filter((b) => b !== ''),
        indexDir: fixture ? null : sharedCache().frontsIndex,
        force: args.flags.force === true
      });
    }
  },
  refiles: {
    help: "print the re-file candidates with no current review, from the build report of this tree's dataset version; changes nothing",
    run: async () => {
      if (!existsSync(LOCK)) {
        console.error(`no ${LOCK}: run \`npm run pipeline -- fetch\` first`);
        return 1;
      }
      const v = await treeDatasetVersion(ROOT);
      const reportPath = join(OUT, v, 'report.json');
      if (!existsSync(reportPath)) {
        console.error(`no build report for ${v}: run \`npm run pipeline -- build\` first`);
        return 2;
      }
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { warnings?: string[] };
      const reviews = parseRefiles(JSON.parse(readFileSync(join(ROOT, REFILES_JSON), 'utf8')));
      for (const line of refilesListing({ warnings: report.warnings ?? [], reviews })) {
        console.log(line);
      }
      return 0;
    }
  },
  build: {
    help: 'verify the lock, build out/<v>/ and run the invariants; a group whose key did not move is taken from the shared cache or from staging, else run [--force <group>: run simulation or map again] [--fresh: run both] [--fresh --compare [<v>]: also fail on any file, count, warning, check or list of the decks that differs from the saved or published groups, or from the published version <v>] [--skip-tiles] [--lock <path>: a scratch lock; the manifest says scratch and only upload --local takes it]',
    refuse: () => (chosen('build') ? null : 2),
    run: async () => runBuild(chosen('build')!)
  },
  check: {
    help: 're-run the invariants on out/<v>/ (default: newest) [<v>]',
    run: async (args) => {
      const v = args.positional[0] ?? latestOut();
      const dir = v ? join(OUT, v) : undefined;
      if (!v || !dir || !existsSync(join(dir, 'report.json'))) {
        console.error(`no built dataset${v ? ` ${v}` : ''} under ${OUT}`);
        return 1;
      }
      const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
        counts: Record<string, number>;
        invariants?: InvariantResult[];
      };
      const fixtureV = v.startsWith('fixture-');
      const results = await checkDataset(dir, fixtureV ? FIXTURE_PROFILE : LIVE_PROFILE, {
        counts: report.counts,
        reencodeIdentical: report.invariants?.find((r) => r.id === 'V12')?.ok,
        skipTiles: fixtureV ? undefined : false,
        // V20 against the build's snapshot day; V21-V24 need the build's in-memory derivation.
        asOf: report.counts['projects.asOf'],
        projectChecks: report.invariants?.filter((r) =>
          (PROJECT_CHECK_IDS as readonly string[]).includes(r.id)
        ),
        // V28 and V29 likewise come from the calibration step's in-memory computation.
        calibrationChecks: report.invariants?.filter((r) =>
          (CALIBRATION_CHECK_IDS as readonly string[]).includes(r.id)
        ),
        // V17 reads today's freeway-land catalog of the version's kind (docs/dev/pipeline.md).
        freewayLand: readFreewayLandSet(FREEWAY_LAND_JSON[fixtureV ? 'fixture' : 'live'])
      });
      return printResults(results);
    }
  },
  checks: {
    help: 'run the record check, the effect audit and the reach check together on out/<v>/, and with them the tests of every tower (`towers`), and record that they passed, which upload asks for; does not run the three when their pass is recorded for the same files of the simulation and the same code, nor the towers when theirs is; exit 1 when one does not pass, 2 when one could not run <v>',
    refuse: ({ positional, flags }) => {
      if (positional.length === 1 && Object.keys(flags).length === 0) return null;
      console.error('usage: checks <datasetVersion>');
      return 2;
    },
    run: (args) => runChecks({ version: args.positional[0], run: runProgram })
  },
  towers: {
    help: 'run the tests of every hand-made tower (npm run test:towers) and record that they passed, which upload asks for; runs nothing when a pass is recorded for the same towers, code and lock, and records none without the raw files; exit 1 when a tower does not pass, 2 when the tests could not run',
    refuse: ({ positional, flags }) => {
      if (positional.length === 0 && Object.keys(flags).length === 0) return null;
      console.error('usage: towers (for chosen files: npm run test:towers -- <files>)');
      return 2;
    },
    run: () => runTowerChecks({ run: runShown })
  },
  'roofer-install': {
    help: 'download the pinned roofer into the shared cache (checked by sha256; only for roofs) and print its folder and version',
    run: async () => {
      const platform = rooferPlatform();
      if (!platform) {
        const pinned = Object.keys(readRooferPin().platforms).join(' and ');
        console.error(
          `roofer is pinned for ${pinned} only; this machine is ${process.platform}-${process.arch}`
        );
        return 1;
      }
      const { bin, env } = await ensureRoofer(sharedCache());
      const v = await runProgram(bin, ['--version'], { env, cwd: ROOFER_PROBE_CWD });
      console.log(dirname(dirname(bin)));
      console.log(v.stdout.trim() || v.stderr.trim());
      return v.code;
    }
  },
  cache: {
    help: "import <dir> [--lock <path>]: move an old pipeline/.cache's raw, ept and lidar-work into the shared cache and index its boxes artifact | kept [--clean]: print what each step keeps of its results; --clean removes those not used for 30 days",
    run: async ({ positional: [what, dir], flags }) => {
      const { root } = sharedCache();
      const { clean, ...others } = flags;
      const known = Object.keys(others).length === 0 && (clean === undefined || clean === true);
      if (what === 'kept' && dir === undefined && known) {
        return cacheKept({ root, clean: clean === true, out: (line) => console.log(line) });
      }
      if (what !== 'import' || !dir) {
        console.error(
          `usage: cache import <dir> [--lock <sources.lock.json>] | cache kept [--clean] (shared cache: ${root})`
        );
        return 2;
      }
      const lock = str(flags.lock);
      const { code } = await cacheImport({
        from: resolve(dir),
        lockPath: lock ? resolve(lock) : undefined
      });
      return code;
    }
  },
  fixture: {
    help: 'build the mini fixture into e2e/fixtures/data/fixture-0 [--update-golden] [--out <dir> --version fixture-<n>] [--skip-tiles]',
    run: (args) =>
      fixture({
        outDir: str(args.flags.out),
        version: str(args.flags.version),
        skipTiles: args.flags['skip-tiles'] === true,
        updateGolden: args.flags['update-golden'] === true
      })
  },
  fetch: {
    help: 'fetch live sources into the shared raw cache and write the lock [--only <id,...>] [--release <rel>] [--basemap-date YYYYMMDD] | --only overture-roads --release <rel> | --restore [--lidar] [--local]; --only usgs-lidar-sf [--tiles a_b,...] [--jobs n] [--dry-run] (needs uv; locks pipeline/lidar.lock.json); --only sf-irg-2023 [--tiles a_b,...] [--jobs n] (the City infrared photos, resumes: rerun until it prints complete)',
    run: async (args) => {
      const tiles = str(args.flags.tiles);
      const jobs = str(args.flags.jobs);
      let parsed: [number, number][] | undefined;
      try {
        parsed = tiles ? parseTiles(tiles) : undefined;
      } catch (e) {
        console.error((e as Error).message);
        return 2;
      }
      if (jobs !== undefined && !/^[1-9]\d*$/.test(jobs)) {
        console.error('--jobs wants a positive integer');
        return 2;
      }
      return fetchAll({
        tiles: parsed,
        jobs: jobs ? Number(jobs) : undefined,
        dryRun: args.flags['dry-run'] === true,
        lidar: args.flags.lidar === true,
        only: str(args.flags.only),
        release: str(args.flags.release),
        basemapDate: str(args.flags['basemap-date']),
        restore: args.flags.restore === true,
        local: args.flags.local === true
      });
    }
  },
  upload: {
    help: "publish out/<v>/ to R2, only the groups that are not published and of them only the files it does not hold, manifest last; of a version that is published only the lock's files the archive lacks, which needs no build; refused for a live version whose checks and towers are not recorded as passed, unless --local [--local] [--lock <path>: the scratch lock a build --lock used; refused unless --local]",
    run: async (args) => {
      const v = args.positional[0];
      if (!v) {
        console.error('usage: upload <datasetVersion> [--local] [--lock <path>]');
        return 2;
      }
      const outDir = join(OUT, v);
      const scratchLock = str(args.flags.lock);
      // With no build a published version's lock is still archived: the committed lock's only.
      const needsBuild = args.flags.local === true || scratchLock || v.startsWith('fixture-');
      if (needsBuild && !existsSync(join(outDir, 'manifest.json'))) {
        console.error(`no built dataset ${v} under ${OUT}`);
        return 1;
      }
      const lockPath = v.startsWith('fixture-')
        ? undefined
        : scratchLock
          ? resolve(scratchLock)
          : LOCK;
      if (lockPath && !existsSync(lockPath)) {
        console.error(`no ${lockPath}: run \`npm run pipeline -- fetch\` first`);
        return 1;
      }
      return upload({
        outDir,
        datasetVersion: v,
        // Fixture datasets have no raw archives to publish (and skip the lockSha256 check).
        lock: lockPath ? readLock(lockPath) : { sources: [] },
        // Fixture versions archive nothing, the LiDAR tiles included.
        lidarLock: lockPath ? readRasterLock(LIDAR_LOCK.live) : null,
        rawDir: raw(),
        target: wranglerTarget({ local: args.flags.local === true }),
        repoRoot: ROOT,
        local: args.flags.local === true
      });
    }
  },
  verify: {
    help: "check a published version through a running origin, sizes against its groups' published lists (an older version's against out/<v>/ when it is there) <v> --origin <url>",
    run: async (args) => {
      const v = args.positional[0];
      const origin = str(args.flags.origin);
      if (!v || !origin) {
        console.error('usage: verify <datasetVersion> --origin <url>');
        return 2;
      }
      const r = await verify({ datasetVersion: v, origin, outDir: join(OUT, v) });
      for (const f of r.failures) console.error(`FAIL ${f}`);
      console.log(
        r.ok ? `OK   ${v} verified against ${origin}` : `${r.failures.length} failure(s)`
      );
      return r.ok ? 0 : 1;
    }
  },
  'quality-doc': {
    help: 'rewrite the generated Data quality section of docs/dev/pipeline.md from QUALITY_RULES',
    run: async () => {
      const doc = readFileSync(PIPELINE_MD, 'utf8');
      const next = replaceQualityDocSection(doc);
      if (next !== doc) writeFileSync(PIPELINE_MD, next);
      console.log(`${next === doc ? 'unchanged' : 'wrote'} ${PIPELINE_MD}`);
      return 0;
    }
  },
  all: {
    help: 'fetch (when the lock is missing) then build with the live profile; never uploads [--release <rel>] [--basemap-date YYYYMMDD: for the fetch] and the options of build',
    refuse: () => (chosen('all') ? null : 2),
    run: async () => {
      const choices = chosen('all')!;
      if (!existsSync(LOCK)) {
        const code = await fetchAll({
          release: choices.release,
          basemapDate: choices.basemapDate
        });
        if (code !== 0) return code;
      }
      return runBuild(choices);
    }
  }
};

/** Says what is left of a cache folder in this checkout, for every command but the one that moves it. */
function before(name: string): void {
  const notice = name === 'cache' ? null : localCacheNotice();
  if (notice) console.log(notice);
}

const weighed = Object.fromEntries(
  Object.entries(steps).map(([name, c]) => [name, { ...c, heavy: HEAVY[name] }])
);

void exitWhenWritten(
  dispatch(process.argv.slice(2), weighed, {
    before,
    turn: (label) => gate({ label }),
    out: console.log,
    err: console.error
  })
);
