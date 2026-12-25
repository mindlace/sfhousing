// The simulation group: what the model runs on. The parcel chunks, neighbourhoods, scenario,
// project records, building options, transit, cars, calibration and policy, from the shared tables
// and the sources only the simulation reads.
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import type { Provenance } from '../../src/lib/timelapse/types';
import { FREEWAY_LAND_JSON } from '../config/shared';
import { SIMULATION_PROFILE, SIMULATION_SQL_VARS } from '../config/simulation';
import { parseFixtureParkingFile, parseParkingFile } from '../enrichment/parking-schema';
import type { BuildMode } from '../lib/build-mode';
import { openDuck } from '../lib/duck';
import { freewayLandSet, readFreewayLand } from '../lib/freeway-land';
import { FIXTURE_CAL, LIVE_CAL } from '../lib/fzp-cal/config';
import { shippedStep } from '../lib/fzp-cal/shipped-step';
import { landClipSection } from '../lib/land-report';
import { locationValueByLot } from '../lib/location-value';
import { QUALITY_REPORT_MD, writeQualityReport } from '../lib/quality';
import { Report } from '../lib/report';
import {
  CARS_BIN,
  CAR_ZONES_JSON,
  OPTIONS_BIN,
  PARCELS_BIN,
  POLICY_BIN,
  readParcelsBin
} from '../lib/scenario-files';
import { asOfFromLock } from '../project-records/parse';
import { loadCensus, normaliseCensus } from '../sources/census';
import { loadSimulationSources, normaliseSimulationSources } from '../sources/normalise-simulation';
import { SB79_EXEMPTIONS_CSV } from '../sources/sfbos';
import { readFundingFile, readPermits, writeCalibration } from '../steps/calibration';
import { carsStep } from '../steps/cars';
import { readParcelRecords, writeChunks, writeNeighborhoods, type ChunkOut } from '../steps/chunks';
import { readOptionsBin, writeOptions } from '../steps/options';
import { writePolicy } from '../steps/policy';
import { PERMITS_PARQUET, writeProjectRecords } from '../steps/projects';
import { writeScenario } from '../steps/scenario';
import { lockTransitYears, transitTargetDate, writeTransit } from '../steps/transit';
import { SIMULATION } from './declare/simulation';
import type { GroupInput, SharedPart, SimulationPart } from './part';
import { sqlCounts, takeOver } from './tables';

const PIPELINE_DIR = resolve(import.meta.dirname, '..');
/** An enrichment file: the live one, and the mini fixture's. */
const enrichment = (name: string): Record<BuildMode, string> => ({
  live: join(PIPELINE_DIR, 'enrichment', name),
  fixture: join(PIPELINE_DIR, 'test/fixtures/mini/enrichment', name)
});
/** Curated DA phasing (project-records spec §4.10.1). */
const MULTIPHASE = enrichment('multiphase.json');
/** The hand-transcribed baseline funding (finance-data spec 4.5). */
const FUNDING = enrichment('funding.json');
/**
 * Parking facts for the car model (cars-data.md); the fixture's has an invented tier-4 cost, read
 * only by `parseFixtureParkingFile` (ruling P3).
 */
const PARKING = enrichment('parking.json');
/** SF AMI by year and household size (cars-data.md). */
const AMI = enrichment('ami.json');
/** Curated imagery verdicts (project-records spec §4.6, Ruling C3). */
const CONSTRUCTION_VERIFIED = enrichment('construction-verified.json');
/** The three T11/T4 files whose presence puts `scenarios` in the manifest (spec §4.9). */
const SCENARIO_FILES = ['parcels.bin', 'projects.json', 'calibration.json'];

/**
 * Throws on a bad funding.json, so that a build can stop before any step runs (finance-data spec
 * 4.10); the calibration step reads the same file again.
 */
export function checkFunding(mode: BuildMode): void {
  readFundingFile(FUNDING[mode]);
}

/** True when every file in dir a has a byte-identical twin in dir b and vice versa. */
function sameFiles(a: string, b: string): boolean {
  const la = readdirSync(a).sort();
  const lb = readdirSync(b).sort();
  if (la.join('\n') !== lb.join('\n')) return false;
  return la.every((f) => readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
}

function chunkCounts(chunks: ChunkOut[]): Record<string, number> {
  return {
    'chunks.max_parcels': Math.max(0, ...chunks.map((c) => c.parcelCount)),
    'chunks.max_raw_bytes': Math.max(0, ...chunks.map((c) => c.rawBytes)),
    'chunks.total_raw_bytes': chunks.reduce((s, c) => s + c.rawBytes, 0)
  };
}

export async function runSimulation(i: GroupInput, shared: SharedPart): Promise<SimulationPart> {
  const { lock, rawDir, byName, mode, outDir, workingDir } = i;
  const fixtureMode = mode === 'fixture';
  const cal = fixtureMode ? FIXTURE_CAL : LIVE_CAL;
  // Two dates, each from its own named sources (docs/dev/pipeline.md, Lock and datasetVersion);
  // the datasetVersion date alone is whole-lock. `asOf` is the newest fetch day of the as-of
  // sources (`AS_OF_SOURCE_IDS`, the project-record event sources): the scenario step's "today"
  // for the FZP density cap and the project records' `asOf` (project-records spec §4.9
  // Determinism). The transit target date (transit spec §4.2 step 1) is the newest fetch day of
  // the GTFS feeds (`TRANSIT_DATE_SOURCE_IDS`). A policy-only source moves neither.
  const transitDate = transitTargetDate(lock);
  const asOf = asOfFromLock(lock);
  const freewayLand = readFreewayLand(FREEWAY_LAND_JSON[mode]);
  const freewayParcels = freewayLandSet(freewayLand);
  const report = new Report();
  const warnings = [...shared.warnings];
  for (const dir of [outDir, workingDir, i.scratch]) mkdirSync(dir, { recursive: true });
  const db = await openDuck({ vars: SIMULATION_SQL_VARS });
  try {
    await takeOver(db, i.tablesFile, SIMULATION.tables);
    await report.time('normalise-simulation', async () => {
      const norm = join(i.scratch, 'norm');
      mkdirSync(norm, { recursive: true });
      await normaliseSimulationSources(db, lock, rawDir, norm, {
        byName,
        exemptionsCsv: SB79_EXEMPTIONS_CSV[mode]
      });
      await loadSimulationSources(db, norm);
      await normaliseCensus(db, lock, rawDir, norm, byName);
      await loadCensus(db, norm);
    });
    const chunks = await report.time('chunks', () =>
      writeChunks(db, outDir, report, freewayParcels)
    );
    const reencodeIdentical = await report.time('reencode', async () => {
      const again = join(i.scratch, 'reencode');
      await writeChunks(db, again, new Report(), freewayParcels);
      return sameFiles(join(outDir, 'parcels'), join(again, 'parcels'));
    });
    // The report's single `counts` (T14): every owner records its `recordQuality` counts into this
    // object, and `writeQualityReport` and V30 read it. The project-records step writes all its
    // counts into it; the other counts join it below.
    const counts: Record<string, number> = { ...shared.counts };
    // The scenario and policy steps share the chunk records (same rows, same order), except that
    // the chunks write freeway-land catalog lots with `eligible` false and these keep parcel_out's.
    const records = await readParcelRecords(db);
    const scenario = await report.time('scenario', async () =>
      writeScenario({
        db,
        outDir,
        derivedDir: workingDir,
        mode,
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
    warnings.push(...scenario.warnings);
    // Project-records spec §4.9: after the scenario step (it reads parcel_lineage and
    // scenario_panel), before the manifest and the invariants.
    const projects = await report.time('projects', () =>
      writeProjectRecords({
        db,
        lock,
        rawDir,
        byName,
        outDir,
        derivedDir: workingDir,
        multiphasePath: MULTIPHASE[mode],
        constructionVerifiedPath: CONSTRUCTION_VERIFIED[mode],
        profile: SIMULATION_PROFILE[mode],
        asOf,
        counts
      })
    );
    warnings.push(...projects.warnings);
    // The options step: after the scenario step (its candidates) and the projects step (the
    // permits and histories the shipped price and height-time step is fitted on).
    let lvProvenance: Provenance | undefined;
    const options = await report.time('options', async () => {
      const candidates = scenario.candidates;
      const lv = await locationValueByLot(db);
      lvProvenance = lv.provenance;
      const step = shippedStep({
        histories: projects.histories,
        permits: await readPermits(db, join(workingDir, PERMITS_PARQUET)),
        asOf,
        cal
      });
      return writeOptions({
        outDir,
        derivedDir: workingDir,
        mode,
        candidates,
        step,
        locationValue: lv.locationValue
      });
    });
    warnings.push(...options.warnings);
    // Neighbourhoods and transit come before the car step (it reads the network's access grid);
    // transit needs neighborhoods.geojson for its clip.
    const neighborhoodsBytes = await writeNeighborhoods(db, outDir);
    const transit = await report.time('transit', async () =>
      writeTransit({
        lock,
        rawDir,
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
        parkingPath: PARKING[mode],
        parseParking: fixtureMode ? parseFixtureParkingFile : parseParkingFile,
        amiPath: AMI[mode],
        // The back-cast (section 15): homes by month from the records, access by year.
        histories: projects.histories,
        transitYears: lockTransitYears({
          lock,
          rawDir,
          byName,
          outDir,
          targetDate: transitDate,
          network: transit.network
        })
      })
    );
    warnings.push(...cars.warnings);
    // Stage-calibration spec §4.3: after the scenario and projects steps (it reads parcels.bin,
    // projects.json, permits.parquet and scenario_panel), before the manifest. Its sc.* tallies
    // and calibration.* counts go into the same counts. A CalibrationError aborts the build.
    const calibration = await report.time('calibration', () =>
      writeCalibration({
        db,
        outDir,
        derivedDir: workingDir,
        mode,
        asOf,
        histories: { schema: 1, asOf, histories: projects.histories },
        cal,
        counts,
        fundingPath: FUNDING[mode],
        lock,
        rawDir,
        byName,
        locationValue: lvProvenance,
        cars: cars.model,
        carsReport: cars.report,
        carsBackcast: cars.backcast
      })
    );
    warnings.push(...calibration.warnings);
    // The transit warnings keep their place in the report, after the calibration's.
    warnings.push(...transit.warnings);
    // Sim data layers: after the scenario step (it reads parcels.bin, sc_zoning and sc_district)
    // and transit, before the quality report. Its T14 rules go into the same counts.
    const policy = await report.time('policy', () =>
      writePolicy({
        db,
        outDir,
        mode,
        records,
        capDay: asOf,
        buildCounts: counts,
        // the options step's file, written above
        options: readOptionsBin(join(outDir, OPTIONS_BIN))
      })
    );
    warnings.push(...policy.warnings);
    // After the last step that records T14 counts (spec §4.10), so the report covers every owner.
    writeQualityReport(join(workingDir, QUALITY_REPORT_MD), counts, [await landClipSection(db)]);
    const [totals] = await db.all<{ units: number; hmax: number }>(
      `SELECT coalesce(sum(units), 0)::BIGINT AS units, coalesce(max(height_m), 0) AS hmax
       FROM parcel_out`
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
      'units.total': totals.units,
      'parcels.height_max_m': totals.hmax,
      'neighborhoods.bytes': neighborhoodsBytes
    });
    const wrote = (file: string) => existsSync(join(outDir, file));
    return {
      counts,
      warnings,
      sharedWarnings: shared.warnings.length,
      timings: report.timings,
      chunks,
      reencodeIdentical,
      checks: [...projects.checks, ...calibration.checks],
      wrote: {
        transit: true,
        scenarios: SCENARIO_FILES.every((f) => wrote(join('scenarios/fzp', f))),
        policy: wrote(POLICY_BIN),
        options: wrote(OPTIONS_BIN),
        cars: wrote(CARS_BIN) && wrote(CAR_ZONES_JSON)
      }
    };
  } finally {
    db.close();
  }
}
