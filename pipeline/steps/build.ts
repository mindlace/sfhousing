import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs';
import { writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BBOX, FREEWAY_LAND_JSON, TOOL_VERSIONS, type InvariantProfile } from '../config';
import { BuildError } from '../lib/build-error';
import { run } from '../lib/exec';
import { openDuck, type Duck } from '../lib/duck';
import { lockSha256, rawPath, readLock, sortKeys, verifyRaw, type Lock } from '../lib/lock';
import { landClipSection } from '../lib/land-report';
import {
  FRONTS_FILES,
  FRONTS_ID,
  frontsLockProblem,
  frontsStaleWarnings
} from '../lib/fronts/artifact';
import type { FrontsReport } from '../lib/fronts/report';
import {
  GROUND_ID,
  groundFileOf,
  groundLockProblem,
  groundStaleWarnings
} from '../lib/ground/artifact';
import { boxesFilesOf, boxesLockProblem, boxesStaleWarnings } from '../lib/lidar/artifact';
import {
  SOLIDS_ID,
  solidsFilesOf,
  solidsLockProblem,
  solidsStaleWarnings
} from '../lib/solids/artifact';
import { QUALITY_REPORT_MD, createQualityTables, writeQualityReport } from '../lib/quality';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsStaleWarnings
} from '../lib/roofs/artifact';
import { Report } from '../lib/report';
import { loadRoadLotInputs, readRoadLots, ROAD_LOTS_JSON, roadLotProblems } from '../lib/road-lots';
import { runSql } from '../lib/sql';
import {
  CARS_BIN,
  CAR_ZONES_JSON,
  OPTIONS_BIN,
  PARCELS_BIN,
  POLICY_BIN,
  readParcelsBin
} from '../lib/scenario-files';
import {
  boxesCodeHash,
  codeTreeHash,
  computeDatasetVersion,
  frontsCodeHash,
  groundCodeHash,
  roofFitsCodeHash,
  solidsCodeHash
} from '../lib/version';
import { asOfFromLock } from '../project-records/parse';
import { LIDAR_LOCK, readLidarLock, readRasterLock } from '../sources/lidar';
import { loadNormalised, normaliseAll } from '../sources/normalise';
import { overtureReleaseProblem } from '../sources/overture';
import { SB79_EXEMPTIONS_CSV } from '../sources/sfbos';
import { FIXTURE_CAL, LIVE_CAL } from '../lib/fzp-cal/config';
import { parseFixtureParkingFile, parseParkingFile } from '../enrichment/parking-schema';
import { freewayLandSet, readFreewayLand } from '../lib/freeway-land';
import type { Provenance } from '../../src/lib/timelapse/types';
import { shippedStep } from '../lib/fzp-cal/shipped-step';
import { locationValueByLot } from '../lib/location-value';
import { readFundingFile, readPermits, writeCalibration } from './calibration';
import { carsStep } from './cars';
import { checkDataset, type InvariantResult } from './check';
import { readParcelRecords, writeChunks, writeNeighborhoods, type ChunkOut } from './chunks';
import { GROUND_BIN, TERRAIN_PMTILES, writeGroundFiles } from './ground-files';
import { readOptionsBin, writeOptions } from './options';
import { buildManifest, writeManifest } from './manifest';
import { writePolicy } from './policy';
import { PERMITS_PARQUET, writeProjectRecords } from './projects';
import { MESH_TILES_PMTILES, writeMeshTiles, type MeshTilesResult } from './mesh-tiles';
import { writeRenderBoxes } from './render-boxes';
import { writeScenario } from './scenario';
import { installFonts, parcelIdsAtZoom, writeBasemap, writeBuildingsTiles } from './tiles';
import { lockTransitYears, transitTargetDate, writeTransit } from './transit';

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
  profile: InvariantProfile;
  skipTiles?: boolean;
  /**
   * Pipeline-internal derived cache root (T13 parcel panel and lineage go to
   * `<derivedRoot>/<datasetVersion>/`). Default `<repo>/pipeline/.cache/derived`.
   */
  derivedRoot?: string;
}

export { BuildError };

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/**
 * The warnings for an artifact whose non-gated inputs, code or config moved since it was derived:
 * the boxes, the solids, the roof fits, the ground and the fronts, against the raster lock at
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
    ...groundStaleWarnings(lock, lidarLock, await groundCodeHash(repoRoot)),
    ...(lock.sources.some((s) => s.id === FRONTS_ID)
      ? frontsStaleWarnings(lock, await frontsCodeHash(repoRoot))
      : [
          `no ${FRONTS_ID} artifact: no house has a front (run npm run pipeline -- fronts, then solids)`
        ])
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
 * What V45 holds of the locked fronts' own report: how well a hidden type was guessed, and how far
 * the drawn mix of types is from the read one. {} without a building-fronts entry; a report without
 * either number is a BuildError, or V45 would take the build for a fixture's and hold it to
 * neither.
 */
export function frontsReportCounts(
  lock: Lock,
  rawDir: string,
  byName: boolean
): Record<string, number> {
  const entry = lock.sources.find((s) => s.id === FRONTS_ID);
  if (!entry) return {};
  const file = entry.files.find((f) => f.name === FRONTS_FILES.report);
  if (!file) throw new BuildError(`the ${FRONTS_ID} lock entry lists no ${FRONTS_FILES.report}`);
  const report = JSON.parse(readFileSync(rawPath(rawDir, file, byName), 'utf8')) as FrontsReport;
  const { heldOutTypePct, worstMixPoints } = report;
  for (const [name, value] of Object.entries({ heldOutTypePct, worstMixPoints }))
    if (!Number.isFinite(value))
      throw new BuildError(`${FRONTS_FILES.report} has no ${name}: run npm run pipeline -- fronts`);
  return {
    'fronts.held_out_type_pct': heldOutTypePct,
    'fronts.worst_mix_points': worstMixPoints
  };
}

/**
 * How many houses have a record in the locked fronts, to which V45 holds the houses of the solids.
 * {} without a building-fronts entry.
 */
export function frontsRecordCounts(lock: Lock): Record<string, number> {
  const entry = lock.sources.find((s) => s.id === FRONTS_ID);
  return entry ? { 'fronts.records': entry.rowCount } : {};
}

/** SF housing stock (2023 Housing Inventory, Table 1); spec §4.9 V1. */
const HOUSING_STOCK = { end2022: 413208, end2023: 415803 };
const FIXTURE_RE = /^fixture-\d+$/;
const DERIVED_ROOT = join(REPO_ROOT, 'pipeline/.cache/derived');
/** Curated DA phasing (project-records spec §4.10.1): live, and the mini fixture's. */
const MULTIPHASE = {
  live: join(REPO_ROOT, 'pipeline/enrichment/multiphase.json'),
  fixture: join(REPO_ROOT, 'pipeline/test/fixtures/mini/enrichment/multiphase.json')
};
/** The hand-transcribed baseline funding (finance-data spec 4.5): live, and the mini fixture's. */
const FUNDING = {
  live: join(REPO_ROOT, 'pipeline/enrichment/funding.json'),
  fixture: join(REPO_ROOT, 'pipeline/test/fixtures/mini/enrichment/funding.json')
};
/**
 * Parking facts for the car model (cars-data.md): live, and the mini fixture's (an invented tier-4
 * cost, read only by `parseFixtureParkingFile`; ruling P3).
 */
const PARKING = {
  live: join(REPO_ROOT, 'pipeline/enrichment/parking.json'),
  fixture: join(REPO_ROOT, 'pipeline/test/fixtures/mini/enrichment/parking.json')
};
/** SF AMI by year and household size (cars-data.md): live, and the mini fixture's. */
const AMI = {
  live: join(REPO_ROOT, 'pipeline/enrichment/ami.json'),
  fixture: join(REPO_ROOT, 'pipeline/test/fixtures/mini/enrichment/ami.json')
};
/** Curated imagery verdicts (project-records spec §4.6, Ruling C3): live, and the mini fixture's. */
const CONSTRUCTION_VERIFIED = {
  live: join(REPO_ROOT, 'pipeline/enrichment/construction-verified.json'),
  fixture: join(REPO_ROOT, 'pipeline/test/fixtures/mini/enrichment/construction-verified.json')
};
/** The three T11/T4 files whose presence puts `scenarios` in the manifest (spec §4.9). */
const SCENARIO_FILES = ['parcels.bin', 'projects.json', 'calibration.json'];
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

/** True when every file in dir a has a byte-identical twin in dir b and vice versa. */
function sameFiles(a: string, b: string): boolean {
  const la = readdirSync(a).sort();
  const lb = readdirSync(b).sort();
  if (la.join('\n') !== lb.join('\n')) return false;
  return la.every((f) => readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
}

/**
 * Lay the font sources out as `<dir>/<Stack Name>/<range>.pbf` + `OFL.txt` for installFonts.
 * The fixture lists the files individually (`protomaps-fonts/<path>`); the live lock has one
 * `protomaps-fonts.tar.gz` (basemaps-assets at the pinned commit) whose `fonts/` is extracted.
 */
export async function materialiseFonts(
  lock: Lock,
  rawDir: string,
  byName: boolean,
  dir: string
): Promise<void> {
  const entry = lock.sources.find((s) => s.id === 'protomaps-fonts');
  if (!entry) throw new BuildError('lock has no protomaps-fonts entry');
  const tarball = entry.files.find((f) => f.name.endsWith('.tar.gz'));
  if (tarball) {
    const extract = join(dir, '.extract');
    mkdirSync(extract, { recursive: true });
    const r = await run('tar', ['-xzf', rawPath(rawDir, tarball, byName), '-C', extract]);
    if (r.code !== 0) throw new BuildError(`tar extraction of ${tarball.name} failed: ${r.stderr}`);
    const [root] = readdirSync(extract);
    const fonts = root ? join(extract, root, 'fonts') : '';
    if (!root || !existsSync(fonts))
      throw new BuildError(`${tarball.name} has no fonts/ directory`);
    cpSync(fonts, dir, { recursive: true });
    rmSync(extract, { recursive: true, force: true });
    return;
  }
  for (const f of entry.files) {
    const dst = join(dir, f.name.replace(/^protomaps-fonts\//, ''));
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(rawPath(rawDir, f, byName), dst);
  }
}

async function sqlCounts(db: Duck): Promise<Record<string, number>> {
  const rows = await db.all<{ key: string; value: number }>(
    'SELECT key, value FROM report_counts ORDER BY key'
  );
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function chunkCounts(chunks: ChunkOut[]): Record<string, number> {
  return {
    'chunks.max_parcels': Math.max(0, ...chunks.map((c) => c.parcelCount)),
    'chunks.max_raw_bytes': Math.max(0, ...chunks.map((c) => c.rawBytes)),
    'chunks.total_raw_bytes': chunks.reduce((s, c) => s + c.rawBytes, 0)
  };
}

/**
 * Spec §4.2 `build`: verify the lock, normalise, SQL, chunks (+ in-run re-encode), the scenario
 * step (scenarios/fzp/parcels.bin; the T13 panel and lineage into the derived cache), the gross
 * table (scenarios/fzp/gross.bin), the project
 * records (scenarios/fzp/projects.json; histories and permits.parquet into the derived cache),
 * neighborhoods, transit, the car step (scenarios/fzp/cars.bin and car-zones.json, with Census
 * data), the calibration (scenarios/fzp/calibration.json; calibration-report.md into the derived
 * cache), the policy step (scenarios/fzp/policy.bin), the T14 quality report
 * (quality-report.md into the derived cache), tiles, the ground files (ground.bin, terrain.pmtiles),
 * basemap, fonts, manifest, invariants and report.json into `<outRoot>/<datasetVersion>/`.
 * Throws BuildError when a raw file does not match the lock.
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
  // Each artifact before those made from it, so the message names the command to run first.
  // Ground made for another basemap would have its shores and lakes in the wrong places.
  const groundProblem = groundLockProblem(lock);
  if (groundProblem) throw new BuildError(groundProblem);
  // Fronts made for other footprints, lots, boxes or ground would not stand on their walls.
  const frontsProblem = frontsLockProblem(lock);
  if (frontsProblem) throw new BuildError(frontsProblem);
  // Solids derived from other footprints, parcels or boxes would draw the wrong buildings.
  const solidsProblem = solidsLockProblem(lock);
  if (solidsProblem) throw new BuildError(solidsProblem);
  const datasetVersion =
    opts.datasetVersion ??
    computeDatasetVersion({
      lock,
      codeHash: await codeTreeHash(REPO_ROOT),
      toolVersions: TOOL_VERSIONS
    });
  const fixtureMode = FIXTURE_RE.test(datasetVersion);
  // The non-gated inputs, code and config only warn, and only off fixture builds (plan Decisions:
  // the golden report stays stable; a test re-deriving the mini artifact catches drift there).
  if (!fixtureMode)
    report.warnings.push(...(await staleWarnings(lock, LIDAR_LOCK.live, REPO_ROOT)));
  const solidsFiles = solidsFilesOf(lock, opts.rawDir, byName);
  if (!solidsFiles)
    report.warnings.push(
      `no ${SOLIDS_ID} artifact: ${MESH_TILES_PMTILES} not written (run npm run pipeline -- solids)`
    );
  const groundFile = groundFileOf(lock, opts.rawDir, byName);
  if (!groundFile)
    report.warnings.push(
      `no ${GROUND_ID} artifact: ${TERRAIN_PMTILES} and ${GROUND_BIN} not written ` +
        '(run npm run pipeline -- ground)'
    );
  // funding.json failures come before any step runs (finance-data spec 4.10); the calibration
  // step reads the same file again.
  const fundingPath = fixtureMode ? FUNDING.fixture : FUNDING.live;
  readFundingFile(fundingPath);
  const builtAt = opts.builtAt ?? new Date().toISOString();
  const outDir = join(opts.outRoot, datasetVersion);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'sfh-build-'));

  const db = await openDuck();
  try {
    await report.time('normalise', async () => {
      await normaliseAll(db, lock, opts.rawDir, join(work, 'norm'), {
        byName,
        exemptionsCsv: SB79_EXEMPTIONS_CSV[fixtureMode ? 'fixture' : 'live']
      });
      await loadNormalised(db, join(work, 'norm'));
    });
    // T14 (scenario-data spec §4.12): SQL rules insert into these, so they precede the first file.
    await createQualityTables(db);
    // Freeway land: the catalog marks its parcels ineligible (the scenario step), and
    // 55_road_lots.sql reads it too: catalog land is never road-like.
    const freewayLand = readFreewayLand(FREEWAY_LAND_JSON[fixtureMode ? 'fixture' : 'live']);
    await loadRoadLotInputs(
      db,
      freewayLandSet(freewayLand),
      readRoadLots(ROAD_LOTS_JSON[fixtureMode ? 'fixture' : 'live'])
    );
    await report.time('sql', () => runSql(db));
    // The override file is checked against the raw rule's output of this build.
    const roadProblems = await roadLotProblems(db);
    if (roadProblems.length > 0) throw new BuildError(`road lots: ${roadProblems.join('; ')}`);
    const derivedDir = join(opts.derivedRoot ?? DERIVED_ROOT, datasetVersion);
    // The render-only boxes (docs/dev/pipeline.md, Building boxes in build): beside pieces, which
    // they never touch. Without a building-boxes entry nothing is created (`written` false) and
    // the tiles carry today's single boxes.
    const renderBoxes = await report.time('render-boxes', () =>
      writeRenderBoxes({ db, files: boxesFilesOf(lock, opts.rawDir, byName), derivedDir })
    );
    const chunks = await report.time('chunks', () =>
      writeChunks(db, outDir, datasetVersion, report, freewayLandSet(freewayLand))
    );
    const reencodeIdentical = await report.time('reencode', async () => {
      await writeChunks(
        db,
        join(work, 'reencode'),
        datasetVersion,
        new Report(),
        freewayLandSet(freewayLand)
      );
      return sameFiles(join(outDir, 'parcels'), join(work, 'reencode', 'parcels'));
    });
    // Two dates, each from its own named sources (docs/dev/pipeline.md, Lock and datasetVersion);
    // the datasetVersion date alone is whole-lock. `asOf` is the newest fetch day of the as-of
    // sources (`AS_OF_SOURCE_IDS`, the project-record event sources): the scenario step's "today"
    // for the FZP density cap and the project records' `asOf` (project-records spec §4.9
    // Determinism). The transit target date (transit spec §4.2 step 1) is the newest fetch day of
    // the GTFS feeds (`TRANSIT_DATE_SOURCE_IDS`). A policy-only source moves neither.
    const transitDate = transitTargetDate(lock);
    const asOf = asOfFromLock(lock);
    // The build's single report `counts` (T14): every owner records its `recordQuality` counts
    // into this object, and `writeQualityReport` and V30 read it. The project-records step writes
    // all its counts into it; the other counts join it below.
    const counts: Record<string, number> = {};
    // The scenario and policy steps share the chunk records (same rows, same order), except that
    // the chunks write freeway-land catalog lots with `eligible` false and these keep parcel_out's.
    const records = await readParcelRecords(db);
    const scenario = await report.time('scenario', async () =>
      writeScenario({
        db,
        outDir,
        derivedDir,
        datasetVersion,
        records,
        capDay: asOf,
        report,
        buildCounts: counts,
        freewayLand,
        // The candidate options of every row and panel key, for the hostable flags, the panel and
        // the options step below (in parallel off fixture builds).
        candidates: { workers: fixtureMode ? 0 : Math.max(1, availableParallelism() - 1) }
      })
    );
    report.warnings.push(...scenario.warnings);
    // Project-records spec §4.9: after the scenario step (it reads parcel_lineage and
    // scenario_panel), before the manifest and the invariants.
    const projects = await report.time('projects', () =>
      writeProjectRecords({
        db,
        lock,
        rawDir: opts.rawDir,
        byName,
        outDir,
        derivedDir,
        multiphasePath: fixtureMode ? MULTIPHASE.fixture : MULTIPHASE.live,
        constructionVerifiedPath: fixtureMode
          ? CONSTRUCTION_VERIFIED.fixture
          : CONSTRUCTION_VERIFIED.live,
        profile: opts.profile,
        asOf,
        counts
      })
    );
    report.warnings.push(...projects.warnings);
    // The options step: after the scenario step (its candidates) and the projects step (the
    // permits and histories the shipped price and height-time step is fitted on).
    let lvProvenance: Provenance | undefined;
    const options = await report.time('options', async () => {
      const candidates = scenario.candidates;
      const lv = await locationValueByLot(db);
      lvProvenance = lv.provenance;
      const step = shippedStep({
        histories: projects.histories,
        permits: await readPermits(db, join(derivedDir, PERMITS_PARQUET)),
        asOf,
        cal: fixtureMode ? FIXTURE_CAL : LIVE_CAL
      });
      return writeOptions({
        outDir,
        derivedDir,
        datasetVersion,
        candidates,
        step,
        locationValue: lv.locationValue
      });
    });
    report.warnings.push(...options.warnings);
    // Neighbourhoods and transit come before the car step (it reads the network's access grid);
    // transit needs neighborhoods.geojson for its clip.
    const neighborhoodsBytes = await writeNeighborhoods(db, outDir);
    const transit = await report.time('transit', async () =>
      writeTransit({
        lock,
        rawDir: opts.rawDir,
        byName,
        outDir,
        targetDate: transitDate,
        // The mini fixture's feeds carry only a few lines; assignment checks are live-only.
        strict: !fixtureMode
      })
    );
    // Car zones and the start households (docs/dev/pipeline.md, Car zones): after the scenario
    // step (parcels.bin) and transit, before calibration. Without the Census entries it writes
    // nothing and returns nulls.
    const cars = await report.time('cars', () =>
      carsStep(db, {
        outDir,
        lock,
        transit: transit.network,
        parcels: readParcelsBin(join(outDir, PARCELS_BIN)),
        parkingPath: fixtureMode ? PARKING.fixture : PARKING.live,
        parseParking: fixtureMode ? parseFixtureParkingFile : parseParkingFile,
        amiPath: fixtureMode ? AMI.fixture : AMI.live,
        // The back-cast (section 15): homes by month from the records, access by year.
        histories: projects.histories,
        transitYears: lockTransitYears({
          lock,
          rawDir: opts.rawDir,
          byName,
          outDir,
          targetDate: transitDate,
          network: transit.network
        })
      })
    );
    report.warnings.push(...cars.warnings);
    // Stage-calibration spec §4.3: after the scenario and projects steps (it reads parcels.bin,
    // projects.json, permits.parquet and scenario_panel), before the manifest. Its sc.* tallies
    // and calibration.* counts go into the same counts. A CalibrationError aborts the build.
    const calibration = await report.time('calibration', () =>
      writeCalibration({
        db,
        outDir,
        derivedDir,
        datasetVersion,
        asOf,
        histories: { schema: 1, asOf, histories: projects.histories },
        cal: fixtureMode ? FIXTURE_CAL : LIVE_CAL,
        counts,
        fundingPath,
        lock,
        rawDir: opts.rawDir,
        byName,
        locationValue: lvProvenance,
        cars: cars.model,
        carsReport: cars.report,
        carsBackcast: cars.backcast
      })
    );
    report.warnings.push(...calibration.warnings);
    // The transit warnings keep their place in the report, after the calibration's.
    report.warnings.push(...transit.warnings);
    // Sim data layers: after the scenario step (it reads parcels.bin, sc_zoning and sc_district)
    // and transit, before the quality report. Its T14 rules go into the same counts.
    const policy = await report.time('policy', () =>
      writePolicy({
        db,
        outDir,
        datasetVersion,
        records,
        capDay: asOf,
        buildCounts: counts,
        // the options step's file, written above
        options: readOptionsBin(join(outDir, OPTIONS_BIN))
      })
    );
    report.warnings.push(...policy.warnings);
    // The basemap archive's raw path: the build copies it to basemap.pmtiles.
    const basemap = lock.sources.find((s) => s.id === 'protomaps-basemap')?.files[0];
    if (!basemap) throw new BuildError('lock has no protomaps-basemap file');
    const basemapRaw = rawPath(opts.rawDir, basemap, byName);
    // After the last step that records T14 counts (spec §4.10), so the report covers every owner.
    writeQualityReport(join(derivedDir, QUALITY_REPORT_MD), datasetVersion, counts, [
      await landClipSection(db)
    ]);
    let meshTiles: MeshTilesResult = { written: false, counts: {}, warnings: [] };
    if (!opts.skipTiles) {
      // With the building-boxes artifact, z14+ carry the render boxes (docs/dev/building-boxes.md);
      // without it the archive is today's, byte for byte, and the report gains no drop count. The
      // solids' towers are drawn at z12 and z13 too, so their old boxes on no lot are left out there.
      const tiles = await report.time('tiles', () =>
        writeBuildingsTiles(db, outDir, work, {
          split: renderBoxes.written,
          solidPieces: solidsFiles?.pieces
        })
      );
      if (renderBoxes.written) {
        counts['tiles.buildings.drops_z14plus'] = tiles.dropsAtSplit;
        const archive = join(outDir, 'buildings.pmtiles');
        counts['tiles.buildings.z12_parcels'] = await parcelIdsAtZoom(archive, 12, BBOX);
        counts['tiles.buildings.z13_parcels'] = await parcelIdsAtZoom(archive, 13, BBOX);
      }
      // tippecanoe's bytes vary by platform: live builds only, so the fixture report stays stable.
      if (!fixtureMode) {
        counts['tiles.buildings.bytes'] = statSync(join(outDir, 'buildings.pmtiles')).size;
      }
      // The prebuilt mesh tiles z14 and z15 draw from (docs/dev/pipeline.md); checked against
      // render_pieces first. Without the building-solids artifact nothing is written.
      meshTiles = await report.time('mesh-tiles', () =>
        writeMeshTiles({
          db,
          files: solidsFiles,
          groundFile,
          outDir,
          profile: opts.profile,
          fixture: fixtureMode
        })
      );
      if (solidsFiles) Object.assign(meshTiles.counts, frontsRecordCounts(lock));
      if (!fixtureMode && 'solids.fronts' in meshTiles.counts)
        Object.assign(meshTiles.counts, frontsReportCounts(lock, opts.rawDir, byName));
    } else if (solidsFiles) {
      // the invariant reads this: the tiles were skipped, the artifact is there
      meshTiles = { written: false, counts: { 'mesh_tiles.skipped': 1 }, warnings: [] };
    }
    report.warnings.push(...meshTiles.warnings);
    // The locked ground and the elevation tiles drawn from it, checked by V44. Without the
    // ground-surface artifact, or without tiles, neither file nor manifest key is written.
    const ground = opts.skipTiles
      ? { written: false, counts: groundFile ? { 'ground.skipped': 1 } : {}, warnings: [] }
      : await report.time('ground', () =>
          writeGroundFiles({
            db,
            groundFile,
            outDir,
            boxes: renderBoxes.written,
            live: !fixtureMode
          })
        );
    report.warnings.push(...ground.warnings);
    // The locked protomaps extract, copied byte for byte.
    writeBasemap(basemapRaw, outDir);
    await materialiseFonts(lock, opts.rawDir, byName, join(work, 'fonts'));
    installFonts(join(work, 'fonts'), outDir);

    const overtureContrib = await db.all<{ dataset: string; n: number }>(
      'SELECT dataset, n FROM overture_contrib ORDER BY dataset'
    );
    const manifest = buildManifest({
      datasetVersion,
      builtAt,
      lock,
      chunks,
      overtureContrib,
      meshTiles: meshTiles.written,
      ground: ground.written,
      transit: true,
      scenarios: SCENARIO_FILES.every((f) => existsSync(join(outDir, 'scenarios/fzp', f))),
      policy: existsSync(join(outDir, POLICY_BIN)),
      options: existsSync(join(outDir, OPTIONS_BIN)),
      cars: existsSync(join(outDir, CARS_BIN)) && existsSync(join(outDir, CAR_ZONES_JSON)),
      warn: (w) => report.warnings.push(w)
    });
    const manifestBytes = writeManifest(outDir, manifest, { scratch: opts.scratch });
    const [totals] = await db.all<{ units: number; hmax: number }>(
      'SELECT coalesce(sum(units), 0)::BIGINT AS units, coalesce(max(height_m), 0) AS hmax FROM parcel_out'
    );
    Object.assign(counts, {
      ...(await sqlCounts(db)),
      ...report.counts,
      ...chunkCounts(chunks),
      ...transit.counts,
      ...cars.counts,
      ...scenario.counts,
      ...options.counts,
      ...policy.counts,
      ...renderBoxes.counts,
      ...meshTiles.counts,
      ...ground.counts,
      ...Object.fromEntries(overtureContrib.map((o) => [`overture.contrib.${o.dataset}`, o.n])),
      'units.total': totals.units,
      'parcels.height_max_m': totals.hmax,
      'manifest.bytes': manifestBytes,
      'neighborhoods.bytes': neighborhoodsBytes
    });
    const results = await report.time('check', () =>
      checkDataset(outDir, opts.profile, {
        counts,
        reencodeIdentical,
        skipTiles: opts.skipTiles ?? false,
        stableDetail: fixtureMode,
        asOf,
        projectChecks: projects.checks,
        calibrationChecks: calibration.checks,
        freewayLand: freewayLandSet(freewayLand)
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
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}

/** Print invariant results; returns the exit code (1 on any failure). */
export function printResults(results: InvariantResult[]): number {
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.id}  ${r.detail}`);
  return results.every((r) => r.ok) ? 0 : 1;
}
