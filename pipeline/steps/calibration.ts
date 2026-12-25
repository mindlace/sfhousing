// The stage-calibration build step (stage-calibration spec §4.3, §4.10): reads projects.json,
// parcels.bin, transit.json (when the build wrote one), the histories, permits.parquet, the
// scenario_panel table, the market enrichment (pipeline/enrichment/market.json), the funding
// enrichment (pipeline/enrichment/funding.json or the mini fixture's), the locked MOHCD pipeline
// rows and the new fits' enrichment (cost parts, outlooks, bonus law, funding dates and the CTCAC
// awards, each when present), runs the pure core twice (V29), runs the problems hooks over the
// first (V42), records the eight sc.* T14 tallies and the calibration.* counts into the build's
// single counts object, and writes scenarios/fzp/calibration.json and calibration-report.md (the
// latter to the derived cache, not shipped). No network.
import { readCostIndex } from '../sources/dgs';
import { CTCAC_AWARDS_CSV, ctcacLockProblem } from '../sources/ctcac';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { TransitNetwork } from '../../src/lib/data/transit';
import { decodeTransit } from '../../src/lib/data/transit-codec';
import type { CarModel } from '../../src/lib/sim/cars';
import { parseProjectsFile, type InFlightProject } from '../../src/lib/timelapse/projects';
import type { Day, ProjectHistoriesFile, Provenance } from '../../src/lib/timelapse/types';
import { parseFundingFile, type FundingFile } from '../enrichment/funding-schema';
import { parseRoundsFile } from '../enrichment/rounds-schema';
import { parseMarketFile, type MarketFile } from '../enrichment/market-schema';
import { BuildError } from '../lib/build-error';
import type { BuildMode } from '../lib/build-mode';
import { listDay } from '../lib/affordable-records/list-day';
import {
  AFFORDABLE_ENRICHMENT,
  cityListDay,
  readAffordableRaw
} from '../lib/affordable-records/read';
import type { AffordableRaw } from '../lib/affordable-records/types';
import { isoOf } from '../project-records/parse';
import { RECORD_TARGETS_JSON } from '../lib/building-records';
import type { Duck } from '../lib/duck';
import type { Lock } from '../lib/lock';
import { calibrate, type CalInput, type CalOutput } from '../lib/fzp-cal/calibrate';
import { ACCEPTED, ROUNDS_JSON } from '../lib/fzp-cal/rounds';
import { calibrationHookProblems } from '../lib/fzp-cal/invariants';
import { locationValueByLot } from '../lib/location-value';
import { duckPanelSource } from '../lib/fzp-cal/panel';
import {
  CalibrationError,
  SC_RULE_IDS,
  type CalProfile,
  type PermitRow
} from '../lib/fzp-cal/types';
import { recordQuality } from '../lib/quality';
import type { InvariantResult } from '../lib/invariant-result';
import { OPTIONS_BIN, readOptionsBin, readPanelOptions } from './options';
import { HISTORIES_JSON, PERMITS_PARQUET, PROJECTS_JSON, readRows } from './projects';
import { PARCELS_BIN, readParcelsBin } from './scenario';

/** `<outDir>/transit.json` decoded, or null when the build wrote none. */
export function readTransitNetwork(outDir: string): TransitNetwork | null {
  const path = join(outDir, 'transit.json');
  return existsSync(path) ? decodeTransit(readFileSync(path, 'utf8')) : null;
}

export const CALIBRATION_JSON = 'scenarios/fzp/calibration.json';
export const CALIBRATION_REPORT_MD = 'calibration-report.md';
/** The Controller market enrichment (market-baseline spec §4.6): live and fixture builds read it. */
export const MARKET_JSON = resolve(import.meta.dirname, '../enrichment/market.json');
/** The enrichment directory the new fits' files are read from. */
export const ENRICHMENT_DIR = resolve(import.meta.dirname, '../enrichment');

/** The new fits' enrichment, as `CalInput` carries it. */
export type CalEnrichment = Pick<
  CalInput,
  'costParts' | 'outlooks' | 'bonusLaw' | 'fundingDates' | 'ctcacAwards'
>;

/**
 * The new fits' enrichment files in `dir`, each undefined when absent: `cost-parts.json`,
 * `outlooks.json`, `bonus-law.json` and `funding-dates.json` parsed (a JSON syntax error is a
 * `BuildError` naming the path; the fits validate the shape), `ctcac-sf-awards.csv` as text.
 */
export function readEnrichment(dir: string): CalEnrichment {
  const json = (name: string): unknown => {
    const path = join(dir, name);
    if (!existsSync(path)) return undefined;
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      throw new BuildError(`${path}: ${(e as Error).message}`);
    }
  };
  const awards = join(dir, 'ctcac-sf-awards.csv');
  return {
    costParts: json('cost-parts.json'),
    outlooks: json('outlooks.json'),
    bonusLaw: json('bonus-law.json'),
    fundingDates: json('funding-dates.json'),
    ctcacAwards: existsSync(awards) ? readFileSync(awards, 'utf8') : undefined
  };
}

/** pipeline/test/fixtures/mini/enrichment/ctcac-sf-awards.csv */
export const FIXTURE_CTCAC_CSV = resolve(
  import.meta.dirname,
  '../test/fixtures/mini/enrichment/ctcac-sf-awards.csv'
);

/**
 * The rounds file, the CTCAC text and the accepted cases of one kind. The accepted cases pair
 * with the kind here: `ACCEPTED.live` with the live transcription, `ACCEPTED.fixture` with the
 * fixture's. A JSON syntax error is a `BuildError` naming the path.
 */
export function readRoundsInput(kind: 'live' | 'fixture'): NonNullable<CalInput['rounds']> {
  const path = ROUNDS_JSON[kind];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new BuildError(`${path}: ${(e as Error).message}`);
  }
  return {
    file: parseRoundsFile(json, path),
    ctcac: readFileSync(kind === 'live' ? CTCAC_AWARDS_CSV : FIXTURE_CTCAC_CSV, 'utf8'),
    accepted: ACCEPTED[kind]
  };
}

/**
 * R1's raw sources of one kind (`readAffordableRaw` over `AFFORDABLE_ENRICHMENT[kind]`), with
 * `projects` less those whose id starts 'AFF:': they are the builder's own output from the
 * projects step, and left in, each record would join itself. A lock without either City list is
 * R1's BuildError naming the fetch to run.
 */
export function affordableRawFor(o: {
  lock: Lock;
  rawDir: string;
  byName: boolean;
  kind: 'live' | 'fixture';
  projects: InFlightProject[];
}): AffordableRaw {
  return readAffordableRaw({
    lock: o.lock,
    rawDir: o.rawDir,
    byName: o.byName,
    enrichmentDir: AFFORDABLE_ENRICHMENT[o.kind],
    projects: o.projects.filter((p) => !p.id.startsWith('AFF:'))
  });
}

/**
 * A live build fails when the committed CTCAC transcription is not the locked workbook's;
 * a fixture build never reads the workbook.
 */
export function checkCtcacLock(lock: Lock, csvText: string, live: boolean): void {
  if (!live) return;
  const problem = ctcacLockProblem(lock, csvText);
  if (problem !== null) throw new BuildError(problem);
}

/** The `permits.parquet` columns, in `PermitRow` order. */
export const PERMIT_ROW_COLUMNS: readonly (keyof PermitRow)[] = [
  'permit_number',
  'project_id',
  'prj_record_id',
  'dva_record_id',
  'prx_case_no',
  'da',
  'parcel_ids',
  'proposed_units',
  'site_permit',
  'status',
  'live',
  'superseded',
  'filed_day',
  'issued_day',
  'construction_day',
  'complete_day',
  'status_day',
  'proposed_stories',
  'valuation',
  'construction_type'
];

const sqlStr = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** Every `permits.parquet` row as a `PermitRow`, ordered by permit number. */
export async function readPermits(db: Duck, file: string): Promise<PermitRow[]> {
  const rows = await db.all<Record<string, unknown>>(
    `SELECT ${PERMIT_ROW_COLUMNS.join(', ')} FROM read_parquet(${sqlStr(file)}) ` +
      'ORDER BY permit_number'
  );
  return rows.map((r) => {
    const o = {} as Record<string, unknown>;
    for (const k of PERMIT_ROW_COLUMNS) o[k] = r[k] ?? null;
    o.parcel_ids = Array.isArray(r.parcel_ids) ? r.parcel_ids.map(String) : [];
    return o as unknown as PermitRow;
  });
}

const stableCounts = (c: Record<string, number>): string =>
  JSON.stringify(
    Object.keys(c)
      .sort()
      .map((k) => [k, c[k]])
  );

/** V29: the names of the outputs that differ between two in-run computations; [] if none. */
export function sameRuns(a: CalOutput, b: CalOutput): string[] {
  const diffs: string[] = [];
  if (a.json !== b.json) diffs.push('json');
  if (a.reportMd !== b.reportMd) diffs.push('reportMd');
  if (stableCounts(a.counts) !== stableCounts(b.counts)) diffs.push('counts');
  if (JSON.stringify(a.tallies) !== JSON.stringify(b.tallies)) diffs.push('tallies');
  return diffs;
}

/** The MOHCD affordable pipeline source (finance-data spec 4.1): read as rows, not normalised. */
const MOHCD_SOURCE = 'datasf-mohcd-pipeline';

/**
 * `funding.json` at `path`, parsed: a JSON syntax error is a `BuildError` naming the path, as the
 * schema's own failures are (finance-data spec 4.5).
 */
export function readFundingFile(path: string): FundingFile {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new BuildError(`${path}: ${(e as Error).message}`);
  }
  return parseFundingFile(json, path);
}

/**
 * `market.json` at `path`, parsed: a JSON syntax error is a `CalibrationError` with the
 * `market: <path>: ` prefix that the schema's own failures carry (market-baseline spec 4.4,
 * amendment of 2026-11-10). A file that cannot be read is not wrapped: Node's error names it.
 */
export function readMarketFile(path: string): MarketFile {
  const text = readFileSync(path, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new CalibrationError(`market: ${path}: ${(e as Error).message}`);
  }
  return parseMarketFile(json, path);
}

async function ensurePanelTable(db: Duck, derivedDir: string): Promise<void> {
  const [t] = await db.all<{ n: number }>(
    "SELECT count(*)::INTEGER AS n FROM information_schema.tables WHERE table_name = 'scenario_panel'"
  );
  if (t.n > 0) return;
  const file = join(derivedDir, 'parcel-panel.parquet');
  await db.run(`CREATE TABLE scenario_panel AS SELECT * FROM read_parquet(${sqlStr(file)})`);
}

/**
 * The calibration step. `histories` may be passed in memory (the build does); otherwise they are
 * read from `<derivedDir>/project-histories.json`. Throws `CalibrationError` on an `asOf`
 * mismatch and on any core failure (§4.13). Returns the core's warnings and V28, V29, V42.
 */
export async function writeCalibration(o: {
  db: Duck;
  outDir: string;
  derivedDir: string;
  mode: BuildMode;
  asOf: Day;
  histories?: ProjectHistoriesFile;
  cal: CalProfile;
  counts: Record<string, number>;
  /** defaults to MARKET_JSON */
  marketPath?: string;
  /** `pipeline/enrichment/funding.json`, or the mini fixture's on a fixture build */
  fundingPath: string;
  /** the build's lock and raw pages, for the MOHCD pipeline rows */
  lock: Lock;
  rawDir: string;
  byName: boolean;
  /** The location value's provenance; read again from the database when absent. */
  locationValue?: Provenance;
  /** The car step's model (written as `cars`; null until it is complete) */
  cars?: CarModel | null;
  /** The car step's report lines: section 14 (none, no section) */
  carsReport?: string[];
  /** The car back-cast's report lines: section 15 (none, no section) */
  carsBackcast?: string[];
  /** The new fits' enrichment directory; defaults to ENRICHMENT_DIR. */
  enrichmentDir?: string;
}): Promise<{ warnings: string[]; checks: InvariantResult[] }> {
  const marketPath = o.marketPath ?? MARKET_JSON;
  const market = {
    file: readMarketFile(marketPath),
    path: marketPath
  };
  if (!o.lock.sources.some((s) => s.id === MOHCD_SOURCE)) {
    throw new BuildError(`lock has no ${MOHCD_SOURCE} entry (run fetch --only ${MOHCD_SOURCE})`);
  }
  const mohcd = readRows(o.lock, o.rawDir, o.byName, MOHCD_SOURCE);
  const funding = readFundingFile(o.fundingPath);
  const enrichment = readEnrichment(o.enrichmentDir ?? ENRICHMENT_DIR);
  if (enrichment.ctcacAwards !== undefined) {
    checkCtcacLock(o.lock, enrichment.ctcacAwards, o.cal.backcastGate);
  }
  const projects = parseProjectsFile(
    JSON.parse(readFileSync(join(o.outDir, PROJECTS_JSON), 'utf8'))
  );
  const kind = o.cal.name;
  const affordableRaw = affordableRawFor({
    lock: o.lock,
    rawDir: o.rawDir,
    byName: o.byName,
    kind,
    projects: projects.projects
  });
  const rounds = readRoundsInput(kind);
  const parcels = readParcelsBin(join(o.outDir, PARCELS_BIN));
  const histories =
    o.histories ??
    (JSON.parse(readFileSync(join(o.derivedDir, HISTORIES_JSON), 'utf8')) as ProjectHistoriesFile);
  if (histories.asOf !== o.asOf || projects.asOf !== o.asOf) {
    throw new CalibrationError(
      `asOf mismatch: build ${o.asOf}, projects.json ${projects.asOf}, histories ${histories.asOf}`
    );
  }
  const panelOptions = readPanelOptions(o.derivedDir);
  const permits = await readPermits(o.db, join(o.derivedDir, PERMITS_PARQUET));
  await ensurePanelTable(o.db, o.derivedDir);
  const input: CalInput = {
    asOf: o.asOf,
    histories: histories.histories,
    permits,
    panel: await duckPanelSource(o.db),
    parcels,
    inFlight: projects.projects,
    options: readOptionsBin(join(o.outDir, OPTIONS_BIN)),
    panelOptions,
    locationValue: o.locationValue ?? (await locationValueByLot(o.db)).provenance,
    mode: o.mode,
    market,
    funding,
    mohcd,
    mohcdDay: isoOf(listDay(o.lock.sources.find((s) => s.id === MOHCD_SOURCE)!)),
    listDay: cityListDay(o.lock),
    phaseRecords: o.counts['projects.affordable.onPhase'],
    costIndex: readCostIndex(o.lock, o.rawDir, o.byName),
    cars: { model: o.cars ?? null, report: o.carsReport ?? [], backcast: o.carsBackcast ?? [] },
    transit: readTransitNetwork(o.outDir),
    ...enrichment,
    affordableRaw,
    rounds
  };
  const a = await calibrate(input, o.cal);
  const b = await calibrate(input, o.cal);
  const diffs = sameRuns(a, b);

  // Counts from the first computation (spec §4.4a), straight into the build's counts.
  for (const id of SC_RULE_IDS) recordQuality(o.counts, id, a.tallies[id]);
  for (const [k, v] of Object.entries(a.counts)) o.counts[k] = v;
  o.counts['calibration.bytes'] = Buffer.byteLength(a.json);

  const jsonPath = join(o.outDir, CALIBRATION_JSON);
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, a.json);
  mkdirSync(o.derivedDir, { recursive: true });
  writeFileSync(join(o.derivedDir, CALIBRATION_REPORT_MD), a.reportMd);
  // The record check's targets (building-choice spec, Acceptance): `upload` publishes them by
  // their content, named by the simulation's list.
  writeFileSync(join(o.derivedDir, RECORD_TARGETS_JSON), JSON.stringify(a.targets, null, 2) + '\n');

  const v28: InvariantResult = o.cal.backcastGate
    ? { id: 'V28', ...a.backcast }
    : { id: 'V28', ok: true, detail: 'fixture: back-cast gate is live-only' };
  const v29: InvariantResult = {
    id: 'V29',
    ok: diffs.length === 0,
    detail:
      diffs.length === 0
        ? 'two in-run computations are byte-identical'
        : `two in-run computations differ in ${diffs.join(', ')}`
  };
  const problems = calibrationHookProblems(a);
  const v42: InvariantResult = {
    id: 'V42',
    ok: problems.length === 0,
    detail: problems.length === 0 ? 'calibration hooks find no problem' : problems.join(' ')
  };
  return { warnings: a.warnings, checks: [v28, v29, v42] };
}
