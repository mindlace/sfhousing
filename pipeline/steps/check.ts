import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { decodeCarData, type CarData } from '../../src/lib/data/cars-codec';
import { CAR_LEVELS } from '../../src/lib/sim/cars';
import {
  fileNames,
  manifestFiles,
  parseManifest,
  type GlyphSet,
  type Manifest
} from '../../src/lib/data/manifest';
import type { ParcelId, ParcelRecord } from '../../src/lib/data/parcel';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import { optionsOfRow, topHomesAt } from '../../src/lib/data/envelope-row';
import type { OptionTable } from '../../src/lib/data/option-table';
import { NULL_CAP } from '../../src/lib/data/policy-codec';
import {
  SCENARIO_FORMAT,
  decodeScenarioPayload,
  encodeScenarioPayload,
  type ScenarioParcels
} from '../../src/lib/data/scenario-codec';
import { MESH_TILE_OVERHANG } from '../../src/lib/data/mesh-tile';
import { decodeTransit } from '../../src/lib/data/transit-codec';
import type { DeckPaint } from '../../src/lib/data/decks-codec';
import type { Day } from '../../src/lib/timelapse/time';
import type { Calibration, Pathway, Stage } from '../../src/lib/timelapse/types';
import { BBOX, FONT_STACKS } from '../config/map';
import type { InvariantProfile } from '../config/publish';
import { FRONT_KIT } from '../front-kit-config';
import { FRONTS } from '../fronts-config';
import { buildMode } from '../lib/build-mode';
import { addressFiles, fontNames, isContentUrl } from '../lib/content-address';
import type { InvariantResult } from '../lib/invariant-result';
import { checkQuality } from '../lib/quality';
import { pointStrictlyInside } from '../lib/rings';
import { parseProjectsFile } from '../../src/lib/timelapse/projects';
import { FIXTURE_CAL, LIVE_CAL } from '../lib/fzp-cal/config';
import {
  checkV25,
  checkV26,
  checkV27,
  fundingOutcomes,
  parseCalibrationText
} from '../lib/fzp-cal/invariants';
import { scenarioEligible } from '../lib/scenario-eligibility';
import { checkV20 } from '../project-records/invariants';
import { CALIBRATION_JSON } from './calibration';
import { checkPolicy } from './check-policy';
import { checkOptions } from './check-options';
import { DECK_GROUPS, DECK_OFF_M, EXCUSED_BRIDGES, groupOf, JUDGED_PLACES } from './deck-checks';
import { readOptionsBin } from './options';
import { NOT_DRAWN } from './mesh-tiles';
import { PROJECTS_JSON } from './projects';
import { CARS_BIN, CAR_ZONES_JSON, OPTIONS_BIN, PARCELS_BIN } from '../lib/scenario-files';
import { startTotal, zoneHomes } from '../lib/cars/population';
import { z12TileBytes } from './tiles';

export interface CheckExtras {
  /** report_counts + chunks.* (report.json `counts`). */
  counts: Record<string, number>;
  /** V12 in-run half: the second encode of the chunks was byte-identical. */
  reencodeIdentical?: boolean;
  /** V11 tile budgets are skipped; default: skipped iff buildings.pmtiles is absent. */
  skipTiles?: boolean;
  /** Leave machine-dependent numbers (tile and gzip bytes) out of `detail` (fixture report). */
  stableDetail?: boolean;
  /** V20: the build's snapshot day; V20 fails when it is not given. */
  asOf?: Day;
  /**
   * V21-V24 from the project-records step (they need the in-memory derivation). A standalone
   * `check` carries them from report.json; when absent they fail as not measured.
   */
  projectChecks?: InvariantResult[];
  /**
   * V28 and V29 from the calibration step (they need the in-memory computation). A standalone
   * `check` carries them from report.json; when absent they fail as not measured.
   */
  calibrationChecks?: InvariantResult[];
  /**
   * V17: the freeway-land catalog's parcels (`readFreewayLandSet`), scenario-ineligible while their
   * freeway stands, and never eligible in the parcel chunks (Paint cannot build on them). A
   * standalone `check` reads today's catalog of the version's kind, so an older out dir checked
   * against a newer catalog can fail. Absent: no freeway land.
   */
  freewayLand?: ReadonlySet<ParcelId>;
}

/** The project-records invariants measured in the build, not from the files. */
export const PROJECT_CHECK_IDS = ['V21', 'V22', 'V23', 'V24'] as const;

/**
 * The stage-calibration invariants measured in the build, not from the files; V42 is the
 * calibration's problems hooks.
 */
export const CALIBRATION_CHECK_IDS = ['V28', 'V29', 'V42'] as const;

interface Chunk {
  cellId: string;
  parcelCount: number;
  rawBytes: number;
  gzipBytes: number;
  recs: ParcelRecord[] | null;
  error?: string;
}

/** Transit spec §4.3 size target for transit.json; over it V14 warns but still passes. */
const TRANSIT_TARGET_BYTES = 400e3;
/**
 * Planning's ~780,000 units of net added FZP capacity (tier 1, scenario-data literature §1 [A]):
 * V17's cross-check of `scenario.capacity.fzp_net_total`.
 */
const FZP_NET_CAPACITY = 780e3;
/** V17 warns (still passes) outside [0.25×, 4×] FZP_NET_CAPACITY (spec §4.10, tier 4 band). */
const FZP_NET_BAND = [0.25, 4] as const;
/**
 * V17: at least this share of (scenario-)eligible parcels is hostable (spec §4.10, tier 4 check
 * bound).
 */
const HOSTABLE_MIN = 0.5;
/**
 * V18: `hostable_base` changes by at most this share between consecutive roll years, with no
 * exemptions (partner ruling, option c: a density-cap change such as the 2022-11-27 fourplex
 * ordinance must not flip the at-risk set; tier 4 check bound, made up).
 */
const HOSTABLE_BASE_STEP_MAX = 0.05;
/** V19 warns (still passes) when parcels.bin is larger (spec §4.10, tier 4). */
const SCENARIO_WARN_BYTES = 3.0e6;

/** V44: the tiles of terrain.pmtiles over the whole map area, zoom 8 to 15. */
const GROUND_TILES = 474;
/** V44: the heights the map area can hold, in metres. */
const GROUND_RANGE_M = [-15, 420] as const;
/** V44: how far buildings' stored ground may be off the grid, at the median. */
const GROUND_MEDIAN_DIFF_M = 0.1;
/** V46: the share of the decks' measured length that may be off. */
const DECKS_OFF_SHARE = 0.05;

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const thr = (x: number) => `${Number((x * 100).toFixed(4))}%`;
const ratio = (num: number | undefined, den: number | undefined) =>
  num === undefined || den === undefined || den === 0 ? NaN : num / den;

function readManifest(outDir: string): { m: Manifest | null; error?: string } {
  try {
    return { m: parseManifest(JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))) };
  } catch (e) {
    return { m: null, error: (e as Error).message };
  }
}

function readChunks(outDir: string, m: Manifest): Chunk[] {
  const names = fileNames(m);
  return m.chunks.map((c) => {
    const base = { cellId: c.cellId, parcelCount: c.parcelCount, rawBytes: 0, gzipBytes: 0 };
    try {
      const buf = readFileSync(join(outDir, names.get(c.url)!));
      const recs = decodeParcelChunk(buf.toString('utf8'));
      return {
        ...base,
        rawBytes: buf.length,
        gzipBytes: gzipSync(buf, { level: 9 }).length,
        recs
      };
    } catch (e) {
      return { ...base, recs: null, error: `${c.cellId}: ${(e as Error).message}` };
    }
  });
}

interface Scenario {
  p: ScenarioParcels | null;
  /** The inflated payload, when it inflated. */
  payload?: Uint8Array;
  /** parcels.bin bytes on disk; NaN when unreadable. */
  fileBytes: number;
  error?: string;
}

/** Inflate and decode `scenarios/fzp/parcels.bin` (manifest-independent path). Never throws. */
function readScenario(outDir: string): Scenario {
  let body: Buffer;
  try {
    body = readFileSync(join(outDir, PARCELS_BIN));
  } catch (e) {
    return { p: null, fileBytes: NaN, error: `${PARCELS_BIN} unreadable: ${(e as Error).message}` };
  }
  try {
    const payload = new Uint8Array(inflateRawSync(body));
    return { p: decodeScenarioPayload(payload), payload, fileBytes: body.length };
  } catch (e) {
    const error = `${PARCELS_BIN} does not decode: ${(e as Error).message}`;
    return { p: null, fileBytes: body.length, error };
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function neighborhoodNames(outDir: string, profile: InvariantProfile): string[] {
  if (profile.neighborhoodNames !== 'from-source') return profile.neighborhoodNames;
  const fc = JSON.parse(readFileSync(join(outDir, 'neighborhoods.geojson'), 'utf8')) as {
    features: { properties: { name: string } }[];
  };
  return fc.features.map((f) => f.properties.name);
}

/**
 * V30 (scenario-data spec §4.10, T14): every registered rule reports, no `quality.*` key names an
 * unregistered rule, and with `profile.qualityShares` no share exceeds its rule's failShare (a
 * share above warnShare warns). `check` is the registry's checker; tests pass a crafted one.
 */
export function checkV30(
  counts: Record<string, number>,
  profile: Pick<InvariantProfile, 'qualityShares'>,
  check: typeof checkQuality = checkQuality
): InvariantResult {
  const shares = profile.qualityShares;
  const q = check(counts, { shares });
  const warn = q.warnings.length ? `warn: ${q.warnings.join('; ')}` : '';
  const parts = q.ok
    ? [
        'every registered rule reports',
        shares ? 'no share above failShare' : 'shares not checked on this profile'
      ]
    : q.failures;
  return { id: 'V30', ok: q.ok, detail: [...parts, warn].filter(Boolean).join('; ') };
}

/** Invariant `id`'s result: its problems joined by '; ', or the `ok` text when there are none. */
function verdict(id: InvariantResult['id'], problems: string[], ok: string): InvariantResult {
  return {
    id,
    ok: problems.length === 0,
    detail: problems.length === 0 ? ok : problems.join('; ')
  };
}

/** Whether `outDir` holds a fixture dataset (`fixture-<n>`), by its manifest's datasetVersion. */
function isFixtureDataset(outDir: string): boolean {
  const { m } = readManifest(outDir);
  return m !== null && buildMode(m.datasetVersion) === 'fixture';
}

/**
 * V25–V27 over `scenarios/fzp/calibration.json` and `projects.json` (stage-calibration spec
 * §4.10). A missing or unreadable file fails the invariants that need it. The V27 sample size and
 * tolerance come from the calibration profile that matches the invariant profile.
 */
function checkCalibrationFiles(outDir: string): InvariantResult[] {
  const calFile = join(outDir, CALIBRATION_JSON);
  const projFile = join(outDir, PROJECTS_JSON);
  if (!existsSync(calFile)) {
    const d = `${CALIBRATION_JSON} missing`;
    return (['V25', 'V26', 'V27'] as const).map((id) => ({ id, ok: false, detail: d }));
  }
  const text = readFileSync(calFile, 'utf8');
  const bytes = statSync(calFile).size;

  // T3's asOf and in-flight projects. A projects.json that is missing or invalid is V20's to
  // report: here it only means the asOf or in-flight comparison is not made. (T4d's asOf is
  // checked by the calibration step itself, which throws on a mismatch.)
  let projectsAsOf: Day | undefined;
  let inFlight: { pathway: Pathway; stage: Stage }[] | undefined;
  if (existsSync(projFile)) {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(projFile, 'utf8'));
    } catch {
      json = undefined;
    }
    const asOf = (json as { asOf?: unknown } | undefined)?.asOf;
    if (Number.isInteger(asOf)) projectsAsOf = asOf as Day;
    try {
      inFlight = parseProjectsFile(json).projects;
    } catch {
      inFlight = undefined;
    }
  }

  const live = !isFixtureDataset(outDir);
  const v25 = checkV25(text, bytes, projectsAsOf, undefined, live);
  // V26 reads the cells even when parseCalibration rejects the file (a deleted cell is itself a
  // parse failure); V27 samples only a file that parses. V25's text states the funding outcomes.
  const parsed = parseCalibrationText(text);
  const funding = 'cal' in parsed ? fundingOutcomes(parsed.cal, live).detail : '';
  const out: InvariantResult[] = [
    verdict(
      'V25',
      v25,
      `parses, asOf matches projects.json (T4d asOf checked by the calibration step), ${bytes} B; ${funding}`
    )
  ];

  let raw: Calibration | undefined;
  if ('cal' in parsed) raw = parsed.cal;
  else {
    try {
      raw = JSON.parse(text) as Calibration;
    } catch {
      raw = undefined;
    }
  }
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    const d = `${CALIBRATION_JSON} is not a JSON object (V25)`;
    out.push({ id: 'V26', ok: false, detail: d }, { id: 'V27', ok: false, detail: d });
    return out;
  }
  const v26 = checkV26(raw, inFlight ?? []);
  out.push(
    verdict(
      'V26',
      v26,
      inFlight
        ? `every occupiable pathway x stage cell present (${inFlight.length} in flight)`
        : 'every occupiable pathway x stage cell present (in-flight cells not checked)'
    )
  );
  if ('error' in parsed) {
    out.push({ id: 'V27', ok: false, detail: `${CALIBRATION_JSON} does not parse (V25)` });
    return out;
  }
  // The method constants follow the dataset version (as build.ts's fixtureMode does), not the
  // T14 share flag; a dataset with no readable manifest is judged by the live constants.
  const cal = isFixtureDataset(outDir) ? FIXTURE_CAL : LIVE_CAL;
  out.push(
    verdict(
      'V27',
      checkV27(parsed.cal, cal.v27N, cal.v27Tol),
      `sampling reproduces every table within ${cal.v27Tol} (${cal.v27N} draws per cell)`
    )
  );
  return out;
}

/** The `scenario.panel.hostable_base.<roll year>` counts the scenario step writes (V18). */
const HOSTABLE_BASE_KEY = /^scenario\.panel\.hostable_base\.(\d{4})$/;

/**
 * V18's hostable_base stability input: the panel roll years with a
 * `scenario.panel.hostable_base.<year>` count, ascending, and for each later year y, paired with
 * the previous panel year, the change over the parcels with a row in both,
 * |both − both_prev| / both_prev (`.<y>.both`, `.<y>.both_prev`; 0 when both are 0, Infinity when
 * only the earlier one is). `problem` is 'missing' when a pair count is absent and 'no-overlap'
 * when no parcel has a row in both years (`.<y>.both_rows` = 0), so no pair passes unmeasured.
 */
export function hostableBaseSteps(counts: Record<string, number>): {
  years: number[];
  steps: { from: number; to: number; change: number; problem?: 'missing' | 'no-overlap' }[];
} {
  const years: number[] = [];
  for (const k of Object.keys(counts)) {
    const m = HOSTABLE_BASE_KEY.exec(k);
    if (m) years.push(Number(m[1]));
  }
  years.sort((a, b) => a - b);
  const steps = years.slice(1).map((to, k) => {
    const from = years[k];
    const rows = counts[`scenario.panel.hostable_base.${to}.both_rows`];
    const a = counts[`scenario.panel.hostable_base.${to}.both_prev`];
    const b = counts[`scenario.panel.hostable_base.${to}.both`];
    if (rows === undefined || a === undefined || b === undefined)
      return { from, to, change: NaN, problem: 'missing' as const };
    if (rows === 0) return { from, to, change: NaN, problem: 'no-overlap' as const };
    const change = a === 0 ? (b === 0 ? 0 : Infinity) : Math.abs(b - a) / a;
    return { from, to, change };
  });
  return { years, steps };
}

/** Max without spreading (spread overflows the call stack at ~150k elements). */
export function maxOf(xs: readonly number[]): number {
  return xs.reduce((a, b) => (b > a ? b : a), -Infinity);
}

/**
 * Spec §4.9 invariants V1–V13, transit spec §4.3 V14, scenario-data spec §4.10 V15–V19 and
 * project-records spec §4.9 V20 over a built dataset directory, then V21–V24 from
 * `extras.projectChecks`, V30 (T14) from the counts and V31–V33 (policy.bin), V36 (options.bin),
 * V37 (render boxes), V43 (solids and mesh tiles), V44 (ground), V38 (cars.bin), V39
 * (car-zones.json), V45 (the files the manifest names), V46 (bridge decks), V47 (house fronts) and
 * V48 (building outlines).
 * Never throws.
 */
export async function checkDataset(
  outDir: string,
  profile: InvariantProfile,
  extras: CheckExtras
): Promise<InvariantResult[]> {
  const c = extras.counts;
  const out: InvariantResult[] = [];
  const add = (id: InvariantResult['id'], ok: boolean, detail: string) =>
    out.push({ id, ok, detail });

  const { m, error: manifestError } = readManifest(outDir);
  const chunks = m ? readChunks(outDir, m) : [];
  const decodeErrors = chunks.filter((k) => k.error).map((k) => k.error!);
  const recs = chunks.flatMap((k) => k.recs ?? []);
  const decodeNote = decodeErrors.length
    ? `; ${decodeErrors.length} chunk(s) failed to decode`
    : '';

  // V1 units.
  const units = recs.reduce((s, r) => s + r.existingUnits, 0);
  const dev = (units - profile.unitsTarget) / profile.unitsTarget;
  add(
    'V1',
    decodeErrors.length === 0 &&
      Math.abs(units - profile.unitsTarget) <= profile.unitsTol * profile.unitsTarget,
    `Σ units ${units} vs ${profile.unitsTarget} (${(dev * 100).toFixed(2)}%, tolerance ±${thr(profile.unitsTol)})${decodeNote}`
  );

  // V2 parcels emitted = distinct active non-null ids, within range.
  const emitted = c['parcels.emitted'];
  const distinct = c['parcels.distinct_active_ids'];
  const [lo, hi] = profile.parcelRange;
  add(
    'V2',
    emitted !== undefined && emitted === distinct && emitted >= lo && emitted <= hi,
    `parcels emitted ${emitted} vs distinct active ids ${distinct}, range [${lo}, ${hi}]`
  );

  // V3 land-use match.
  const lu = ratio(c['landuse.matched_parcels'], emitted);
  add(
    'V3',
    lu >= profile.landUseMatchMin,
    `land-use match ${pct(lu)} ${lu >= profile.landUseMatchMin ? '≥' : '<'} ${thr(profile.landUseMatchMin)}`
  );

  // V4 landuse values ⊆ known.
  const unknown = c['landuse.unknown_values'];
  add('V4', unknown === 0, `unknown landuse values: ${unknown}`);

  // V5 height coverage (hs ≠ 3).
  const kept = c['buildings.kept'];
  const cov = ratio(kept - c['buildings.hs3'], kept);
  add(
    'V5',
    cov >= profile.heightCoverageMin,
    cov >= profile.heightCoverageMin
      ? `height coverage ${pct(cov)} ≥ ${thr(profile.heightCoverageMin)}`
      : `height coverage ${(cov * 100).toFixed(1)}% < ${thr(profile.heightCoverageMin)}: set config.renderSource='datasf'`
  );

  // V6 building piece area carrying a parcelId.
  const pa = ratio(c['pieces.area_with_parcel_m2'], c['pieces.area_total_m2']);
  add(
    'V6',
    pa >= profile.pieceAreaParcelMin,
    `piece area with parcelId ${pct(pa)} ${pa >= profile.pieceAreaParcelMin ? '≥' : '<'} ${thr(profile.pieceAreaParcelMin)}`
  );

  // V7 neighborhood names and label point strictly inside its polygon.
  {
    let names: string[] = [];
    let nbError = '';
    try {
      names = neighborhoodNames(outDir, profile);
    } catch (e) {
      nbError = `neighborhoods unreadable: ${(e as Error).message}`;
    }
    const nameSet = new Set(names);
    const badNb = recs.filter((r) => !nameSet.has(r.neighborhood)).length;
    const empty = recs.filter((r) => r.polygon.length === 0).length;
    const inside = recs.filter((r) => pointStrictlyInside([0, 0], r.polygon)).length;
    const rate = recs.length ? inside / recs.length : 0;
    const countOk =
      profile.neighborhoodCount === null || names.length === profile.neighborhoodCount;
    const problems = [
      nbError,
      countOk ? '' : `${names.length} neighborhoods, want ${profile.neighborhoodCount}`,
      badNb ? `${badNb} parcel(s) with an unknown neighborhood` : '',
      empty ? `${empty} empty polygon(s)` : '',
      rate < profile.labelInsideMin
        ? `label inside ${pct(rate)} < ${thr(profile.labelInsideMin)}`
        : ''
    ].filter(Boolean);
    add(
      'V7',
      problems.length === 0 && recs.length > 0 && decodeErrors.length === 0,
      problems.length
        ? problems.join('; ')
        : `${names.length} neighborhoods; label inside ${inside}/${recs.length}${decodeNote}`
    );
  }

  // V8 each parcel in exactly one chunk; Σ parcelCount = V2; unique cellIds; chunks decode.
  {
    const seen = new Map<string, number>();
    for (const r of recs) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
    const dupes = [...seen.values()].filter((n) => n > 1).length;
    const sumCount = chunks.reduce((s, k) => s + k.parcelCount, 0);
    const cellIds = new Set(chunks.map((k) => k.cellId));
    const countMismatch = chunks.filter((k) => k.recs && k.recs.length !== k.parcelCount);
    const problems = [
      manifestError ? `manifest: ${manifestError}` : '',
      ...decodeErrors,
      dupes ? `${dupes} parcel id(s) in more than one chunk` : '',
      seen.size !== distinct ? `${seen.size} distinct ids ≠ V2 ${distinct}` : '',
      sumCount !== distinct ? `Σ parcelCount ${sumCount} ≠ V2 ${distinct}` : '',
      cellIds.size !== chunks.length ? 'duplicate cellId' : '',
      ...countMismatch.map((k) => `${k.cellId}: parcelCount ${k.parcelCount} ≠ ${k.recs!.length}`)
    ].filter(Boolean);
    add(
      'V8',
      problems.length === 0,
      problems.length
        ? problems.join('; ')
        : `${seen.size} parcels in ${chunks.length} chunk(s), each exactly once`
    );
  }

  // V9 per-chunk size limits.
  {
    const maxP = Math.max(0, ...chunks.map((k) => k.recs?.length ?? k.parcelCount));
    const maxRaw = Math.max(0, ...chunks.map((k) => k.rawBytes));
    const maxGz = Math.max(0, ...chunks.map((k) => k.gzipBytes));
    const ok =
      maxP <= profile.maxChunkParcels &&
      maxRaw <= profile.maxChunkRaw &&
      maxGz <= profile.maxChunkGzip;
    const gz = extras.stableDetail ? '' : `, ${maxGz}/${profile.maxChunkGzip} B gzip-9`;
    add(
      'V9',
      ok,
      `largest chunk: ${maxP}/${profile.maxChunkParcels} parcels, ${maxRaw}/${profile.maxChunkRaw} B raw${gz}`
    );
  }

  // V10 max existingHeightM over the parcels.
  {
    const maxH = recs.length ? maxOf(recs.map((r) => r.existingHeightM)) : NaN;
    const [hlo, hhi] = profile.maxHeightRange;
    add('V10', maxH >= hlo && maxH <= hhi, `max existingHeightM ${maxH} m, range [${hlo}, ${hhi}]`);
  }

  // V11 first-paint budgets.
  {
    const size = (f: string) =>
      existsSync(join(outDir, f)) ? statSync(join(outDir, f)).size : NaN;
    const mb = size('manifest.json');
    const nb = size('neighborhoods.geojson');
    const parts = [
      `manifest ${mb}/${profile.manifestMax} B`,
      `neighborhoods ${nb}/${profile.neighborhoodsMax} B`
    ];
    let ok = mb <= profile.manifestMax && nb <= profile.neighborhoodsMax;
    const skip = extras.skipTiles ?? !existsSync(join(outDir, 'buildings.pmtiles'));
    let tiles = 'tiles skipped';
    if (!skip) {
      try {
        const b = await z12TileBytes(join(outDir, 'buildings.pmtiles'), BBOX);
        const bm = await z12TileBytes(join(outDir, 'basemap.pmtiles'), BBOX);
        const tilesOk = b <= profile.z12BuildingsMax && bm <= profile.z12BasemapMax;
        ok &&= tilesOk;
        tiles = extras.stableDetail
          ? tilesOk
            ? ''
            : 'z12 tiles over budget'
          : `z12 buildings ${b}/${profile.z12BuildingsMax} B, basemap ${bm}/${profile.z12BasemapMax} B`;
      } catch (e) {
        ok = false;
        tiles = `z12 tile bytes unavailable: ${(e as Error).message}`;
      }
    } else if (extras.stableDetail) tiles = '';
    if (tiles) parts.push(tiles);
    add('V11', ok, parts.join('; '));
  }

  // V12 in-run determinism (the cross-run half is the golden test + CI).
  add(
    'V12',
    extras.reencodeIdentical === true,
    extras.reencodeIdentical === undefined
      ? 'in-run re-encode not measured'
      : extras.reencodeIdentical
        ? 'chunks re-encode byte-identical'
        : 'chunks re-encode differs'
  );

  // V13 published versions are immutable: enforced by `upload`.
  add('V13', true, 'enforced at upload');

  // V14 transit network (transit spec §4.3).
  {
    const problems: string[] = [];
    let detail = '';
    if (!m?.transit) problems.push('manifest has no transit');
    else {
      try {
        const buf = readFileSync(join(outDir, fileNames(m).get(m.transit)!));
        const net = decodeTransit(buf.toString('utf8'));
        if (net.stops.length < profile.transitMinStops)
          problems.push(`${net.stops.length} stops < ${profile.transitMinStops}`);
        const heavy = new Set<number>();
        for (const p of net.patterns)
          if (p.mode === 'heavy-rail') for (const s of p.stops) if (s.tph > 0) heavy.add(s.stop);
        const missing = profile.transitHeavyRailStations.filter(
          (name) =>
            ![...heavy].some((i) => net.stops[i].name.toLowerCase().includes(name.toLowerCase()))
        );
        if (missing.length) problems.push(`no heavy-rail service at ${missing.join(', ')}`);
        detail = `${net.stops.length} stops, ${net.patterns.length} patterns, ${heavy.size} heavy-rail stops`;
        if (buf.length > TRANSIT_TARGET_BYTES)
          detail += `; warn: transit.json ${buf.length} B > ${TRANSIT_TARGET_BYTES} B target`;
      } catch (e) {
        problems.push(`transit.json: ${(e as Error).message}`);
      }
    }
    add('V14', problems.length === 0, problems.length ? problems.join('; ') : detail);
  }

  // V15–V19 scenario file (scenario-data spec §4.10).
  const sc = readScenario(outDir);
  const p = sc.p;
  // V16-V18 count eligibility as the scenario does: parcels.bin's flags bit 5 (the chunk record's
  // `eligible`, or no land-use row with latest-roll units, sd.landuse.none-with-units), the value
  // its options and hostable flags used. V17 checks the flag against the chunk records.
  const eligibleRows: number[] = [];
  if (p) for (let i = 0; i < p.count; i++) if (p.eligible[i]) eligibleRows.push(i);
  const eligibleN = eligibleRows.length;
  const recById = new Map(recs.map((r) => [r.id, r]));
  const fileProblem = sc.error ?? '';
  const addProblems = (id: InvariantResult['id'], problems: string[], okDetail: string) => {
    const ps = problems.filter(Boolean);
    add(id, ps.length === 0, ps.length ? ps.join('; ') : okDetail);
  };

  // V15 decodes; header matches; count = V2; ids in exactly one chunk, in that chunk's cell;
  // re-encoding the decoded payload is byte-identical.
  {
    const problems = [fileProblem];
    if (p) {
      if (p.format !== SCENARIO_FORMAT) problems.push(`format ${p.format} ≠ ${SCENARIO_FORMAT}`);
      if (!m) problems.push('no manifest to compare datasetVersion');
      else if (p.datasetVersion !== null && p.datasetVersion !== m.datasetVersion)
        problems.push(`datasetVersion ${p.datasetVersion} ≠ ${m.datasetVersion}`);
      if (p.scenario !== 'fzp') problems.push(`scenario ${p.scenario} ≠ fzp`);
      if (p.count !== emitted) problems.push(`count ${p.count} ≠ parcels.emitted ${emitted}`);
      if (recs.length !== p.count) problems.push(`${recs.length} chunk records ≠ count ${p.count}`);
      const cellsOf = new Map<string, string[]>();
      for (const k of chunks)
        for (const r of k.recs ?? []) cellsOf.set(r.id, [...(cellsOf.get(r.id) ?? []), k.cellId]);
      let missing = 0;
      let multi = 0;
      let wrongCell = 0;
      p.id.forEach((id, i) => {
        const cs = cellsOf.get(id);
        if (!cs) missing++;
        else if (cs.length > 1) multi++;
        else if (p.cells[p.cell[i]]?.cellId !== cs[0]) wrongCell++;
      });
      if (missing) problems.push(`${missing} id(s) in no chunk`);
      if (multi) problems.push(`${multi} id(s) in more than one chunk`);
      if (wrongCell) problems.push(`${wrongCell} id(s) whose cell ≠ their chunk's cellId`);
      if (decodeErrors.length) problems.push(`${decodeErrors.length} chunk(s) failed to decode`);
      try {
        if (!sameBytes(encodeScenarioPayload(p), sc.payload!))
          problems.push('re-encoding the decoded payload differs');
      } catch (e) {
        problems.push(`re-encoding the decoded payload fails: ${(e as Error).message}`);
      }
    }
    addProblems(
      'V15',
      problems,
      `${p?.count} parcels decode, each in its chunk's cell; re-encode byte-identical`
    );
  }

  // V16 height strings parse; eligible parcels have a district.
  {
    const parseFail = c['scenario.height.parse_fail'];
    const withDistrict = p
      ? eligibleRows.filter((i) => p.districts[p.district[i]] !== '').length
      : 0;
    const share = ratio(withDistrict, eligibleN);
    addProblems(
      'V16',
      [
        fileProblem,
        parseFail === 0 ? '' : `scenario.height.parse_fail ${parseFail} ≠ 0`,
        p && !(share >= profile.heightJoinMin)
          ? `eligible with a district ${pct(share)} < ${thr(profile.heightJoinMin)}`
          : ''
      ],
      `0 parse failures; eligible with a district ${withDistrict}/${eligibleN} ≥ ${thr(profile.heightJoinMin)}`
    );
  }

  // V17 eligibility, the hostable flags against options.bin, the FZP cap, the hostable share;
  // warn on the FZP net capacity cross-check. A lot hosts when it is eligible, its envelope has at
  // least one story and an option of its options.bin row at or below the envelope has more homes
  // than it has now, before the cap (partner ruling, option c); options.bin's pruning keeps every
  // row's best option, so the flags can be recomputed exactly. The step's counts of flags that
  // disagree with its own candidates must be 0 too. Eligibility is flags bit 5, which must equal
  // the chunk record's `eligible` or sd.landuse.none-with-units on the row's latest-roll units,
  // and is 0 on freeway land (`extras.freewayLand`), whose chunk records are never eligible. A
  // Local Program lot has no FZP cap.
  {
    const zero = (k: string) => (c[k] === 0 ? '' : `${k} ${c[k]} ≠ 0`);
    const problems = [
      fileProblem,
      zero('scenario.hostable_mismatch'),
      zero('scenario.hostable_base_mismatch')
    ];
    let hostable = 0;
    if (p) {
      let options: OptionTable | null = null;
      try {
        options = readOptionsBin(join(outDir, OPTIONS_BIN));
        if (options.count !== p.count)
          throw new Error(`${options.count} option rows ≠ ${p.count} parcels`);
      } catch (e) {
        options = null;
        problems.push(`options.bin: ${(e as Error).message}`);
      }
      const topAt = (i: number, stories: number) =>
        options ? topHomesAt(optionsOfRow(options, i), stories, null, 0) : 0;
      let badH = 0;
      let badB = 0;
      let badE = 0;
      let badCap = 0;
      for (let i = 0; i < p.count; i++) {
        const rec = recById.get(p.id[i]);
        if (
          (p.eligible[i] === 1) !==
          (rec !== undefined &&
            scenarioEligible(rec, p.existingUnits[i], extras.freewayLand?.has(p.id[i]) ?? false))
        )
          badE++;
        const elig = p.eligible[i] === 1;
        const units = p.existingUnits[i];
        const mustH = elig && p.envelopeStories[i] >= 1 && topAt(i, p.envelopeStories[i]) > units;
        const mustB = elig && p.baseStories[i] >= 1 && topAt(i, p.baseStories[i]) > units;
        if (options && p.hostable[i] !== (mustH ? 1 : 0)) badH++;
        if (options && p.hostableBase[i] !== (mustB ? 1 : 0)) badB++;
        if (p.localProgram[i] === 1 && p.fzpCap[i] !== NULL_CAP) badCap++;
        hostable += p.hostable[i];
      }
      const chunkEligible = [...(extras.freewayLand ?? [])].filter(
        (id) => recById.get(id)?.eligible === true
      );
      if (chunkEligible.length > 0)
        problems.push(
          `freeway-land lot(s) ${chunkEligible.slice(0, 5).join(', ')}${chunkEligible.length > 5 ? ', …' : ''} are eligible in the chunks`
        );
      if (badH) problems.push(`${badH} hostable flag(s) disagree with eligibility and options`);
      if (badB) problems.push(`${badB} hostableBase flag(s) disagree with eligibility and options`);
      if (badE)
        problems.push(
          `${badE} eligible flag(s) disagree with the chunk record and sd.landuse.none-with-units`
        );
      if (badCap) problems.push(`${badCap} Local Program lot(s) with an FZP cap`);
      const share = ratio(hostable, eligibleN);
      if (!(share >= HOSTABLE_MIN))
        problems.push(`hostable ${pct(share)} of eligible < ${thr(HOSTABLE_MIN)}`);
    }
    const net = c['scenario.capacity.fzp_net_total'];
    const [lo, hi] = FZP_NET_BAND.map((x) => x * FZP_NET_CAPACITY);
    const warn =
      net >= lo && net <= hi
        ? ''
        : `; warn: FZP net capacity ${net} outside [${lo}, ${hi}] (Planning ~${FZP_NET_CAPACITY}, tier 1)`;
    addProblems('V17', problems, `hostable ${hostable}/${eligibleN} eligible${warn}`);
  }

  // V18 panel covers every roll year; latest-year roll join; Σ units; panel = T11 features;
  // hostable_base stable year on year.
  {
    const panelYears = c['scenario.panel.years'];
    const rollYears = c['scenario.roll.years'];
    const matched = c['scenario.roll.latest_eligible_matched'];
    const unitsTotal = c['scenario.units.total'];
    const mismatch = c['scenario.panel.feature_mismatch'];
    // Coordinator ruling 2026-10-18: parcels whose panel and T11 base caps differ by period (each
    // correct for its own date), reported here by code. No compared value reads the cap.
    const capDiffers = c['scenario.v18.cap_period_differs'];
    const capPrefix = 'scenario.v18.cap_period_differs.';
    const capByCode = Object.entries(c)
      .filter(([k]) => k.startsWith(capPrefix))
      .map(([k, n]): [string, number] => [k.slice(capPrefix.length), n])
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    const capSum = capByCode.reduce((s, [, n]) => s + n, 0);
    // Ord. 292-24 changed only the RM and RC maxima, so a cap-period difference on any other code
    // (a split code counts when one of its components is RM or RC) means the exclusion hides a
    // real mismatch.
    const inFamily = (code: string) =>
      code.split('|').some((z) => /^(?:RM-[1-4]|RC-[34])$/.test(z.trim()));
    const outside = capByCode.filter(([k, n]) => n > 0 && !inFamily(k)).map(([k]) => k);
    const baseCapMismatch = c['scenario.v18.basecap_mismatch'];
    const capDetail =
      capDiffers > 0
        ? `; base cap differs by period on ${capDiffers} parcels ` +
          `(${capByCode.map(([k, n]) => `${k} ${n}`).join(', ')})`
        : '; base cap differs by period on 0 parcels';
    const share = ratio(matched, eligibleN);
    const [ulo, uhi] = profile.scenarioUnitsRange;
    const { years: hbYears, steps } = hostableBaseSteps(c);
    const maxStep = steps.length ? maxOf(steps.map((s) => s.change)) : 0;
    const stepProblem = (s: (typeof steps)[number]) =>
      s.problem === 'missing'
        ? `hostable_base ${s.from} → ${s.to} has no both-years counts`
        : s.problem === 'no-overlap'
          ? `hostable_base ${s.from} → ${s.to}: no parcel has a row in both years`
          : `hostable_base ${s.from} → ${s.to} changes by ${pct(s.change)} > ${thr(HOSTABLE_BASE_STEP_MAX)}`;
    addProblems(
      'V18',
      [
        fileProblem,
        rollYears > 0 && panelYears === rollYears
          ? ''
          : `panel years ${panelYears} ≠ roll years ${rollYears}`,
        share >= profile.rollJoinMin
          ? ''
          : `eligible with a latest-year roll row ${pct(share)} < ${thr(profile.rollJoinMin)}`,
        unitsTotal >= ulo && unitsTotal <= uhi
          ? ''
          : `scenario.units.total ${unitsTotal} outside [${ulo}, ${uhi}]`,
        mismatch === 0 ? '' : `scenario.panel.feature_mismatch ${mismatch} ≠ 0`,
        Number.isInteger(capDiffers) && capDiffers === capSum
          ? ''
          : `scenario.v18.cap_period_differs ${capDiffers} ≠ Σ by code ${capSum}`,
        outside.length === 0
          ? ''
          : `cap-period difference outside the RM and RC families (Ord. 292-24): ${outside.join(', ')}`,
        baseCapMismatch === 0
          ? ''
          : `scenario.v18.basecap_mismatch ${baseCapMismatch} ≠ 0 (T11 baseCap differs from ` +
            'sc_parcel.cap_prefzp)',
        hbYears.length === panelYears
          ? ''
          : `hostable_base counted for ${hbYears.length} roll years ≠ ${panelYears}`,
        ...steps.filter((s) => !(s.change <= HOSTABLE_BASE_STEP_MAX)).map(stepProblem)
      ],
      `${panelYears} roll years; eligible with a latest-year roll row ${matched}/${eligibleN}; Σ units ${unitsTotal} in [${ulo}, ${uhi}]; hostable_base year-on-year change (parcels in both years) ≤ ${thr(maxStep)} ≤ ${thr(HOSTABLE_BASE_STEP_MAX)}${capDetail}`
    );
  }

  // V19 file size budget; warn over SCENARIO_WARN_BYTES.
  {
    const b = sc.fileBytes;
    const max = profile.scenarioMaxBytes;
    const ok = b <= max;
    const warn = b > SCENARIO_WARN_BYTES ? `; warn: over ${SCENARIO_WARN_BYTES / 1e6} MB` : '';
    const detail = Number.isNaN(b)
      ? fileProblem
      : extras.stableDetail
        ? `parcels.bin ${ok ? 'within' : 'over'} budget${warn}`
        : `parcels.bin ${b}/${max} B${warn}`;
    add('V19', ok, detail);
  }

  // V20 projects.json (project-records spec §4.9): the T3 validator against the chunk parcels.
  {
    const file = join(outDir, PROJECTS_JSON);
    if (extras.asOf === undefined) add('V20', false, 'snapshot day (asOf) not given');
    else if (!existsSync(file)) add('V20', false, `${PROJECTS_JSON} is missing`);
    else {
      out.push(
        checkV20(readFileSync(file), {
          asOf: extras.asOf,
          parcelIds: new Set(recs.map((r) => r.id)),
          maxBytes: profile.projectsMaxBytes,
          warnBytes: profile.projectsWarnBytes
        })
      );
    }
  }

  // V21–V24: measured by the project-records step.
  for (const id of PROJECT_CHECK_IDS) {
    const r = extras.projectChecks?.find((x) => x.id === id);
    out.push(r ? { id, ok: r.ok, detail: r.detail } : { id, ok: false, detail: 'not measured' });
  }

  // V25–V27 calibration.json (stage-calibration spec §4.10), from the files; then V28, V29 and
  // V42 from the calibration step.
  out.push(...checkCalibrationFiles(outDir));
  for (const id of CALIBRATION_CHECK_IDS) {
    const r = extras.calibrationChecks?.find((x) => x.id === id);
    out.push(r ? { id, ok: r.ok, detail: r.detail } : { id, ok: false, detail: 'not measured' });
  }

  // V30 data-quality registry (T14): every rule reports; live shares within failShare.
  out.push(checkV30(c, profile));

  // V31–V33 policy.bin (sim data layers), against the decoded parcels.bin.
  out.push(...checkPolicy(outDir, profile, c, p, m, extras.stableDetail ?? false));

  // V36, V40 and V41 options.bin, against parcels.bin and the decoded chunk records.
  const stable = extras.stableDetail ?? false;
  const [v36, v40, v41] = checkOptions(outDir, m, p, recById, stable);
  out.push(v36);

  // V37 the render boxes, when the build had a building-boxes artifact.
  const tilesSkipped = extras.skipTiles ?? !existsSync(join(outDir, 'buildings.pmtiles'));
  out.push(checkV37(c, tilesSkipped));

  // V43 the solids and their mesh tiles, when the build had a building-solids artifact.
  out.push(checkV43(c, tilesSkipped));

  // V44 terrain.pmtiles and ground.bin, when the build had a ground-surface artifact.
  out.push(checkV44(c, tilesSkipped));

  // V38 cars.bin and V39 car-zones.json, when the build had Census data.
  out.push(...checkCars(outDir, m, p));

  // V40 type story ranges and V41 location values (options.bin), measured with V36 above.
  out.push(v40, v41);

  // V45 the files the manifest names.
  out.push(await checkFiles(outDir, m, tilesSkipped));

  // V46 decks.bin: every bridge has a deck, where the LiDAR saw it.
  out.push(checkV46(c, tilesSkipped));

  // V47 the house fronts in the zoom 15 mesh tiles, when the artifact has any.
  out.push(checkV47(c, tilesSkipped));

  // V48 the chosen building outlines.
  out.push(checkV48(c));
  return out;
}

/** The first range of each font: a stack that has it is there. */
const GLYPHS: GlyphSet = { stacks: Object.values(FONT_STACKS), ranges: ['0-255'] };

/**
 * V45: every file the manifest names is under `outDir` at its readable name (buildings.pmtiles may
 * be absent when tiles were skipped), and one named by content has the bytes its address promises:
 * a file its own, the fonts their whole folder's. A live build names every file it has by content.
 * Never throws.
 */
async function checkFiles(
  outDir: string,
  m: Manifest | null,
  tilesSkipped: boolean
): Promise<InvariantResult> {
  if (!m) return { id: 'V45', ok: false, detail: 'no manifest to compare' };
  const files = manifestFiles(m, GLYPHS).filter((f) => !f.optional);
  const there = files.filter((f) => existsSync(join(outDir, f.name)));
  const problems = files
    .filter((f) => !there.includes(f) && !(tilesSkipped && f.key === 'buildingsTiles'))
    .map((f) => `${f.name} is missing`);
  const byContent = there.filter((f) => isContentUrl(f.url));
  if (buildMode(m.datasetVersion) === 'live')
    for (const f of there)
      if (!byContent.includes(f)) problems.push(`${f.name} is not named by its content`);
  try {
    const fonts = byContent.some((f) => f.key === 'glyphs') ? fontNames(outDir) : [];
    const names = byContent.filter((f) => f.key !== 'glyphs').map((f) => f.name);
    const addressed = await addressFiles(outDir, [...names, ...fonts]);
    const urlOf = new Map(addressed.map((f) => [f.name, f.url]));
    const wrong = byContent
      .filter((f) => urlOf.get(f.name) !== f.url)
      .map((f) => (f.key === 'glyphs' ? 'fonts/' : f.name));
    for (const name of new Set(wrong))
      problems.push(`${name} does not have the bytes its address promises`);
  } catch (e) {
    problems.push((e as Error).message);
  }
  return verdict(
    'V45',
    problems,
    `${there.length} files are there, ${byContent.length} with the bytes their addresses promise`
  );
}

/**
 * V38 and V39, the car model's files (docs/dev/pipeline.md, Car zones). Without cars.bin,
 * car-zones.json and their manifest keys both pass as `no car data`. V38: the manifest names
 * cars.bin whenever the file exists and vice versa; it inflates and decodes
 * against parcels.bin's row count (so `lotZone` aligns); every zone holds round(occupied x homes)
 * households, homes the existingUnits of its lots; a file with no zones, or with no households
 * while its zones hold homes, fails. V39: the manifest names car-zones.json; it is
 * a FeatureCollection with one feature per cars.bin zone, feature z having property `z` = z.
 * Never throws.
 */
export function checkCars(
  outDir: string,
  m: Manifest | null,
  p: ScenarioParcels | null
): InvariantResult[] {
  const fzp = m?.scenarios?.fzp;
  const names = m && fileNames(m);
  const named = (key: 'cars' | 'carZones', file: string, problems: string[]) => {
    const present = existsSync(join(outDir, file));
    const url = fzp?.[key];
    if (present && url === undefined) problems.push(`${file} is not named in the manifest`);
    else if (!present && url !== undefined) problems.push(`the manifest names ${file}, missing`);
    else if (url !== undefined && names?.get(url) !== file)
      problems.push(`manifest ${key} ${url} is not ${file}`);
    return present;
  };
  const verdict38 = (problems: string[], ok: string): InvariantResult => ({
    id: 'V38',
    ok: problems.length === 0,
    detail: problems.length === 0 ? ok : problems.join('; ')
  });
  const p38: string[] = [];
  const hasBin = named('cars', CARS_BIN, p38);
  const p39: string[] = [];
  const hasZones = named('carZones', CAR_ZONES_JSON, p39);
  if (!hasBin && !hasZones && p38.length === 0 && p39.length === 0)
    return [
      { id: 'V38', ok: true, detail: 'no car data' },
      { id: 'V39', ok: true, detail: 'no car data' }
    ];

  let d: CarData | null = null;
  let ok38 = '';
  if (!hasBin) p38.push(`${CARS_BIN} is missing`);
  else if (!p) p38.push(`no parcels.bin to align ${CARS_BIN} with`);
  else {
    try {
      const payload = new Uint8Array(inflateRawSync(readFileSync(join(outDir, CARS_BIN))));
      d = decodeCarData(payload, p.count);
    } catch (e) {
      p38.push(`${CARS_BIN} does not decode: ${(e as Error).message}`);
    }
  }
  if (d && p) {
    const Z = d.zones.length;
    const cells = d.types * CAR_LEVELS;
    const homes = zoneHomes(d.lotZone, p.existingUnits, Z);
    let bad = 0;
    let first = '';
    let total = 0;
    for (let z = 0; z < Z; z++) {
      let sum = 0;
      for (let j = 0; j < cells; j++) sum += d.households[z * cells + j];
      total += sum;
      const want = startTotal(d.occupied[z], homes[z]);
      if (sum !== want) {
        if (bad++ === 0) first = `zone ${z} (${d.zones[z]}) has ${sum} households, want ${want}`;
      }
    }
    if (bad > 0) p38.push(`${bad} zone(s) off round(occupied x homes): ${first}`);
    if (Z === 0) p38.push(`${CARS_BIN} has no zones`);
    let homesTotal = 0;
    for (let z = 0; z < Z; z++) homesTotal += homes[z];
    if (homesTotal > 0 && total === 0) p38.push(`0 households on ${homesTotal} homes`);
    let noZone = 0;
    for (const z of d.lotZone) if (z < 0) noZone++;
    ok38 = `${Z} zones, ${total} households, ${noZone} lots in no zone`;
  }

  let ok39 = '';
  if (!hasZones) p39.push(`${CAR_ZONES_JSON} is missing`);
  else {
    try {
      const fc = JSON.parse(readFileSync(join(outDir, CAR_ZONES_JSON), 'utf8')) as {
        type?: unknown;
        features?: { properties?: { z?: unknown } }[];
      };
      if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features))
        p39.push(`${CAR_ZONES_JSON} is not a FeatureCollection`);
      else {
        const n = fc.features.length;
        if (d && n !== d.zones.length)
          p39.push(`${CAR_ZONES_JSON} has ${n} features, want ${d.zones.length}`);
        const wrong = fc.features.findIndex((f, z) => f?.properties?.z !== z);
        if (wrong >= 0)
          p39.push(`feature ${wrong} has z ${String(fc.features[wrong]?.properties?.z)}`);
        if (!d && hasBin) p39.push(`no decoded ${CARS_BIN} to count zones against`);
        ok39 = `${n} features`;
      }
    } catch (e) {
      p39.push(`${CAR_ZONES_JSON} is not JSON: ${(e as Error).message}`);
    }
  }
  return [
    verdict38(p38, ok38),
    { id: 'V39', ok: p39.length === 0, detail: p39.length === 0 ? ok39 : p39.join('; ') }
  ];
}

/**
 * V37 render boxes (docs/dev/building-boxes.md), from the counts. Without the artifact (no
 * `boxes.missing_buildings`, which the render-boxes step always writes) OK with `no boxes
 * artifact`. Otherwise it passes iff `boxes.outside_footprint` and `boxes.missing_buildings` are 0,
 * `boxes.step.over_cap` (buildings with more steps than their own cap: 4, or 32 once sliced) is 0
 * and, unless tiles were skipped, `tiles.buildings.drops_z14plus` is 0 (measured). The detail
 * summarises src counts, the fallback share of buildings and the fit share of registration
 * clusters, or `at the survey` when the outlines already stood there, after any problems.
 */
export function checkV37(c: Record<string, number>, tilesSkipped: boolean): InvariantResult {
  if (c['boxes.missing_buildings'] === undefined)
    return { id: 'V37', ok: true, detail: 'no boxes artifact' };
  const n = (k: string) => c[k] ?? 0;
  const problems: string[] = [];
  if (n('boxes.outside_footprint') !== 0)
    problems.push(`boxes outside their footprint ${n('boxes.outside_footprint')}`);
  if (n('boxes.missing_buildings') !== 0)
    problems.push(`buildings without a box ${n('boxes.missing_buildings')}`);
  if (n('boxes.step.over_cap') > 0)
    problems.push(`steps over their building's cap ${n('boxes.step.over_cap')}`);
  if (!tilesSkipped) {
    const drops = c['tiles.buildings.drops_z14plus'];
    if (drops === undefined) problems.push('z14+ tile drops not measured');
    else if (drops !== 0) problems.push(`z14+ tile drop reports ${drops}`);
  }
  const srcs = ['box', 'base', 'front', 'step', 'part'];
  const fallback = ['no_lidar', 'new_building', 'unreliable', 'elevated'].reduce(
    (s, f) => s + n(`boxes.fallback.${f}`),
    0
  );
  const placed =
    n('boxes.reg.survey') > 0
      ? 'at the survey'
      : `reg fit ${pct(ratio(c['boxes.reg.fit'], c['boxes.reg.clusters']))}`;
  const summary =
    `src ${srcs.join('/')} ${srcs.map((s) => n(`boxes.src.${s}`)).join('/')}; ` +
    `fallback ${pct(ratio(fallback, c['boxes.buildings']))}; ${placed}`;
  return { id: 'V37', ok: problems.length === 0, detail: [...problems, summary].join('; ') };
}

/**
 * V43 solids and mesh tiles (docs/dev/pipeline.md), from the counts. With `mesh_tiles.skipped`
 * (build ran with --skip-tiles and the artifact is there) OK with `mesh tiles skipped`; without the
 * artifact (no `solids.buildings`) OK with `no solids artifact`. Otherwise it passes iff every
 * building with a render piece has a piece with a mesh (`solids.buildings.no_pieces`; a collapsed
 * piece accounts for its building), no piece that kept its mesh is open or over the triangle cap
 * (a fallback piece's own prisms being either, `solids.pieces.fallback_open` and
 * `solids.pieces.fallback_over_cap`, is quoted in the detail, never a failure: they are today's
 * drawing), no piece is outside its lot, no piece reaches past its tile by more than
 * MESH_TILE_OVERHANG (`mesh_tiles.over_overhang`), every render building is in the artifact
 * (`solids.audit.missing`), no decoded tile piece's triangles differ from the artifact's
 * (`mesh_tiles.pieces.mismatched`), no piece that kept a mesh lost every triangle to the drops
 * (`mesh_tiles.pieces.emptied`) and, unless tiles were skipped, no mesh tile is over its byte
 * cap (`mesh_tiles.over_cap`, measured); a piece drawn from its roof fit is held to the same
 * checks. A hand-made tower must be drawn unless its review says `worse` or it is no closer to the
 * points than today's shape (`solids.modelled.not_drawn.<reason>.<file>`, each named in the detail;
 * those two reasons are not among them). It must also be closed (`solids.modelled.open`) and within its triangle
 * limit (`solids.modelled.over_limit`), be whole at every zoom, z12 to z15, in the towers' parts on
 * each of its lots (`mesh_tiles.towers.not_whole`), and keep its lots and its height on the far
 * grids (`mesh_tiles.far.collapsed`); the z12 and z13 tiles hold every building of its lots
 * (`mesh_tiles.far.missing`), no other lot (`mesh_tiles.far.extra`), and name each of them wherever
 * the buildings tile has a polygon of it (`mesh_tiles.far.unnamed`), and neither that tile nor its
 * input has the old box of a tower, or of a building it replaces, on no lot
 * (`mesh_tiles.far.no_lot_kept`): a reader could not leave it out. Every lot row must be its
 * buildings', and every piece's ground the artifact's (`mesh_tiles.lots.row_differs`). A building a
 * tower replaces, and a tower's piece where its model has no part, draw nothing and are no fault.
 * The detail begins with the buildings by method (`solids.buildings.prisms`, `.parts`, `.fitted`,
 * `.modelled`, `.fit_fell_back`: fitted buildings none of whose pieces drew from the fit, and
 * `.replaced`) and the pieces drawn from fits (`solids.pieces.fitted`), then quotes the towers, the
 * far lots and tiles (`mesh_tiles.towers`, `mesh_tiles.far.lots`, `mesh_tiles.far.tiles`), the z15
 * welded vertices, the parts with 32-bit indices, the zero-area triangles dropped and the triangles
 * whose normal from positions is more than 3° off the artifact's (`mesh_tiles.vertices`,
 * `mesh_tiles.parts_32bit`, `mesh_tiles.triangles_degenerate`,
 * `mesh_tiles.triangles.normal_differs`; never a failure), and ends with
 * `mesh_tiles.triangles_no_ground` of `mesh_tiles.prism_triangles_no_ground`: more mesh triangles
 * than today's prisms is judged by a person, never a failure.
 */
export function checkV43(c: Record<string, number>, tilesSkipped: boolean): InvariantResult {
  if (c['mesh_tiles.skipped'] === 1) return { id: 'V43', ok: true, detail: 'mesh tiles skipped' };
  if (c['solids.buildings'] === undefined)
    return { id: 'V43', ok: true, detail: 'no solids artifact' };
  const n = (k: string) => c[k] ?? 0;
  const problems: string[] = [];
  const zero: [string, string][] = [
    ['solids.buildings.no_pieces', 'buildings without a mesh piece'],
    ['solids.audit.missing', 'render buildings missing from the artifact'],
    ['solids.pieces.open', 'open pieces'],
    ['solids.pieces.outside', 'pieces outside their lot'],
    ['solids.pieces.over_cap', 'pieces over the triangle cap'],
    ['mesh_tiles.pieces.mismatched', 'pieces whose tile triangles differ from the artifact'],
    ['mesh_tiles.pieces.emptied', 'pieces with no triangle left to draw'],
    ['mesh_tiles.lots.row_differs', "lot rows that are not their buildings'"],
    ['solids.modelled.open', 'open tower pieces'],
    ['solids.modelled.over_limit', 'towers over the triangle limit'],
    ['mesh_tiles.towers.not_whole', 'lots of towers not whole in a tile'],
    ['mesh_tiles.far.missing', 'pieces of tower lots missing from the far tiles'],
    ['mesh_tiles.far.extra', 'far lots with no tower'],
    ['mesh_tiles.far.collapsed', 'tower pieces lost or towers cut short in a far tile'],
    ['mesh_tiles.far.unnamed', 'tower lots a far tile does not name'],
    [
      'mesh_tiles.far.no_lot_kept',
      'old boxes of towers on no lot in the buildings tiles or their input'
    ]
  ];
  for (const [k, what] of zero) if (n(k) !== 0) problems.push(`${what} ${n(k)}`);
  const notDrawn = Object.keys(c)
    .filter((k) => k.startsWith(NOT_DRAWN))
    .map((k) => {
      const [reason, ...file] = k.slice(NOT_DRAWN.length).split('.');
      return `${file.join('.')} (${reason})`;
    });
  if (notDrawn.length) problems.push(`hand-made towers not drawn: ${notDrawn.join(', ')}`);
  if (n('mesh_tiles.over_overhang') !== 0)
    problems.push(
      `pieces past the overhang bound of ${MESH_TILE_OVERHANG} grid steps ` +
        `${n('mesh_tiles.over_overhang')}`
    );
  if (!tilesSkipped) {
    const over = c['mesh_tiles.over_cap'];
    if (over === undefined) problems.push('mesh tile sizes not measured');
    else if (over !== 0) problems.push(`mesh tiles over the byte cap ${over}`);
  }
  const collapsed = n('mesh_tiles.pieces.collapsed');
  const summary =
    `buildings prisms/parts/fitted/modelled ${n('solids.buildings.prisms')}/` +
    `${n('solids.buildings.parts')}/${n('solids.buildings.fitted')}/` +
    `${n('solids.buildings.modelled')} ` +
    `(fit fell back ${n('solids.buildings.fit_fell_back')}, ` +
    `replaced ${n('solids.buildings.replaced')}); ` +
    `pieces ${n('solids.pieces')} (from fits ${n('solids.pieces.fitted')}), ` +
    `fallback ${n('solids.pieces.fallback') - collapsed} ` +
    `(open ${n('solids.pieces.fallback_open')}, ` +
    `over the cap ${n('solids.pieces.fallback_over_cap')}), collapsed ${collapsed}; ` +
    `towers ${n('mesh_tiles.towers')}, far lots ${n('mesh_tiles.far.lots')} ` +
    `in ${n('mesh_tiles.far.tiles')} tiles; ` +
    `vertices ${n('mesh_tiles.vertices')}, 32-bit parts ${n('mesh_tiles.parts_32bit')}, ` +
    `degenerate ${n('mesh_tiles.triangles_degenerate')}, ` +
    `normals off ${n('mesh_tiles.triangles.normal_differs')}; ` +
    `triangles ${n('mesh_tiles.triangles_no_ground')} of ` +
    `${n('mesh_tiles.prism_triangles_no_ground')}`;
  return { id: 'V43', ok: problems.length === 0, detail: [...problems, summary].join('; ') };
}

/**
 * V44 ground (terrain.pmtiles and ground.bin), from the counts `writeGroundFiles` measured. With
 * `ground.skipped` (build ran with --skip-tiles and the artifact is there) OK with `ground
 * skipped`; without the artifact (no `ground.tiles`) OK with `no ground artifact`. Otherwise it
 * passes iff the lowest and highest ground are within GROUND_RANGE_M, every z15 sample read back
 * from the archive is ground.bin's (`ground.terrain_differs`, measured unless tiles were skipped)
 * and buildings' stored ground is within GROUND_MEDIAN_DIFF_M of the grid at the median. A live
 * build, the only one that measures `ground.uncovered` and `ground.probes_off`, must also have
 * GROUND_TILES tiles, every corner of BBOX on the grid, every probe of ground-probes.ts right and
 * a building compared, unless it had no boxes artifact (no `ground.buildings.compared`). A count
 * it needs that is absent is a failure. The detail quotes the rest, never a failure.
 */
export function checkV44(c: Record<string, number>, tilesSkipped: boolean): InvariantResult {
  if (c['ground.skipped'] === 1) return { id: 'V44', ok: true, detail: 'ground skipped' };
  if (c['ground.tiles'] === undefined) return { id: 'V44', ok: true, detail: 'no ground artifact' };
  const n = (k: string) => c[k] ?? 0;
  const live = c['ground.uncovered'] !== undefined || c['ground.probes_off'] !== undefined;
  const compared = n('ground.buildings.compared');
  const [lowest, highest] = GROUND_RANGE_M;
  const medianDiff = n('ground.buildings.median_diff_m');
  const needed = ['ground.min_m', 'ground.max_m'];
  if (live) needed.push('ground.uncovered', 'ground.probes_off');
  if (compared > 0) needed.push('ground.buildings.median_diff_m');
  const problems = needed.filter((k) => c[k] === undefined).map((k) => `${k} not measured`);
  if (live && n('ground.tiles') !== GROUND_TILES)
    problems.push(`terrain tiles ${n('ground.tiles')}, not ${GROUND_TILES}`);
  if (n('ground.min_m') < lowest)
    problems.push(`lowest ground ${n('ground.min_m')} m, under ${lowest}`);
  if (n('ground.max_m') > highest)
    problems.push(`highest ground ${n('ground.max_m')} m, over ${highest}`);
  if (n('ground.uncovered') !== 0)
    problems.push(`corners of the map area off the grid ${n('ground.uncovered')}`);
  if (c['ground.terrain_differs'] === undefined) {
    if (!tilesSkipped) problems.push('terrain tiles not read back');
  } else if (n('ground.terrain_differs') !== 0)
    problems.push(`terrain samples that differ from ground.bin ${n('ground.terrain_differs')}`);
  if (live && c['ground.buildings.compared'] === 0) problems.push('buildings compared 0');
  if (Math.abs(medianDiff) > GROUND_MEDIAN_DIFF_M)
    problems.push(`median building difference ${medianDiff} m, over ${GROUND_MEDIAN_DIFF_M}`);
  if (n('ground.probes_off') !== 0) problems.push(`ground probes off ${n('ground.probes_off')}`);
  const terrainBytes = c['ground.terrain_bytes'];
  const summary =
    `tiles ${n('ground.tiles')}, ` +
    (terrainBytes === undefined ? '' : `terrain ${terrainBytes} B, `) +
    `ground.bin ${n('ground.bytes')} B; ` +
    `${c['ground.min_m'] ?? '?'} to ${c['ground.max_m'] ?? '?'} m; ` +
    (compared === 0
      ? 'no buildings compared'
      : `buildings ${compared}, median difference ${medianDiff} m, ` +
        `over 1 m ${n('ground.buildings.over_1m')}`);
  return { id: 'V44', ok: problems.length === 0, detail: [...problems, summary].join('; ') };
}

const NO_DECK = 'decks.no_deck.';
const EXCUSED = 'decks.excused.';
const MOVED = 'decks.moved.';

/**
 * V46 bridge decks (decks.bin), from the counts `writeDeckFiles` measured. With `decks.skipped`
 * (build ran with --skip-tiles and the artifact is there) or tiles skipped OK with `decks skipped`.
 * Without decks.bin (no `decks.count`) a live build, which counts `decks.absent`, fails, and any
 * other is OK with `no deck artifact`. Otherwise it passes iff every bridge of the basemap has a
 * deck of its group within 2 m (`decks.no_deck.<paint>.<place>`, each named), every entry of
 * EXCUSED_BRIDGES is still needed (`decks.excused.<name>`, each quoted with its place and reason),
 * in each group at most DECKS_OFF_SHARE of the length the LiDAR saw is more than DECK_OFF_M from
 * its deck, and no deck is that far off on over half of its own measured places
 * (`decks.moved.<paint>.<place>.<id>`, each named). A live build (`decks.bytes`) must have looked
 * at a bridge, measured every group and had every basemap tile of the ground grid
 * (`decks.basemap_tiles_missing`). Decks with under JUDGED_PLACES places are not judged one by one,
 * and are counted in the detail: lower decks, and slabs the LiDAR did not mark as bridge, which the
 * report's `decks` lists show.
 */
export function checkV46(c: Record<string, number>, tilesSkipped: boolean): InvariantResult {
  if (tilesSkipped || c['decks.skipped'] === 1)
    return { id: 'V46', ok: true, detail: 'decks skipped' };
  if (c['decks.count'] === undefined)
    return c['decks.absent'] === 1
      ? { id: 'V46', ok: false, detail: 'no decks.bin on a live build' }
      : { id: 'V46', ok: true, detail: 'no deck artifact' };
  const n = (k: string) => c[k] ?? 0;
  const live = c['decks.bytes'] !== undefined;
  const namesOf = (prefix: string) =>
    Object.keys(c)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  const problems: string[] = [];
  for (const name of namesOf(NO_DECK)) {
    const dot = name.indexOf('.');
    problems.push(
      `no deck on ${n(NO_DECK + name)} m of ${name.slice(0, dot)} at ${name.slice(dot + 1)}`
    );
  }
  if (live && n('decks.bridges') === 0) problems.push('no bridge looked at');
  const tilesMissing = n('decks.basemap_tiles_missing');
  if (live && tilesMissing > 0)
    problems.push(`basemap tiles missing under the ground grid ${tilesMissing}`);
  const excused: string[] = [];
  for (const name of namesOf(EXCUSED)) {
    const metres = n(EXCUSED + name);
    if (metres === 0) {
      problems.push(`excused and no longer needed: ${name}`);
      continue;
    }
    const entry = EXCUSED_BRIDGES.find((e) => e.name === name);
    const place = entry ? ` at ${entry.line[0].join(', ')} (${entry.why})` : '';
    excused.push(`${name} ${metres} m${place}`);
  }
  const measured: string[] = [];
  for (const group of DECK_GROUPS) {
    const metres = n(`decks.measured_m.${group}`);
    if (metres === 0) {
      if (live) problems.push(`no ${group} deck measured`);
      continue;
    }
    const off = n(`decks.measured_off_m.${group}`);
    const bound = DECK_OFF_M[group];
    if (off > DECKS_OFF_SHARE * metres)
      problems.push(
        `${group} decks more than ${bound} m from the LiDAR on ${off} of ${metres} m, ` +
          `over ${thr(DECKS_OFF_SHARE)}`
      );
    measured.push(`${group} ${off} of ${metres} m more than ${bound} m off`);
  }
  for (const name of namesOf(MOVED)) {
    // An id may hold dots and commas, so it is last.
    const [, paint, place, id] = /^(\w+)\.(-?\d+\.\d+,-?\d+\.\d+)\.(.+)$/.exec(name)!;
    const bound = DECK_OFF_M[groupOf(paint as DeckPaint)];
    problems.push(
      `${paint} deck ${id} at ${place} more than ${bound} m from the LiDAR on ${n(MOVED + name)} m`
    );
  }
  const unjudged = c['decks.unjudged'];
  const summary = [
    `decks ${n('decks.count')}`,
    `bridges ${n('decks.bridges')}, ${n('decks.bridges_m')} m`,
    ...(excused.length ? [`no deck by ruling: ${excused.join(', ')}`] : []),
    ...(measured.length ? measured : ['no deck measured']),
    ...(unjudged
      ? [
          `not judged one by one, with under ${JUDGED_PLACES} measured places: ` +
            `decks ${unjudged}, ${n('decks.unjudged_m')} m`
        ]
      : [])
  ];
  return { id: 'V46', ok: problems.length === 0, detail: [...problems, ...summary].join('; ') };
}

/**
 * V47 house fronts, from the counts. OK with `mesh tiles skipped` as V43. The houses the solids
 * hold with a record, with a front or as today, must be as many as the locked fronts have records
 * for (`fronts.records`): fewer where `solids` lost rows. With none of either it is OK with `no
 * house fronts`. Otherwise it passes iff the zoom 15 tiles' fronts, as `FrontChecks`
 * (front-tile-checks.ts) reads them back, have no fault (`mesh_tiles.fronts.*`: `open`,
 * `off_pavement`, `in_neighbour`, `bare`, `over_limit`, `mismatched`, `lots_missing`), the houses
 * it saw (`.houses`) are all those with a front, and no house's front failed with an error
 * (`solids.fronts.fallback.failed`). A house that keeps today's shape for any other reason is
 * quoted, never a failure. What the tiles drop for having no area is quoted too. A live build must
 * also have guessed at least FRONTS.bars' share of hidden types right (`fronts.held_out_type_pct`)
 * and drawn no type's share further off than its points (`fronts.worst_mix_points`); a fixture
 * build measures neither. A count it needs that is absent is a failure.
 */
export function checkV47(c: Record<string, number>, tilesSkipped: boolean): InvariantResult {
  if (c['mesh_tiles.skipped'] === 1) return { id: 'V47', ok: true, detail: 'mesh tiles skipped' };
  const n = (k: string) => c[k] ?? 0;
  const FALLBACK = 'solids.fronts.fallback.';
  const fallbacks = Object.keys(c).filter((k) => k.startsWith(FALLBACK) && c[k] > 0);
  const kept = fallbacks.reduce((sum, k) => sum + c[k], 0);
  const drawn = n('solids.fronts');
  const recorded = c['fronts.records'];
  // rows that `solids` lost would otherwise pass as houses that never had a record
  const lost =
    recorded !== undefined && recorded !== drawn + kept
      ? `houses in the solids ${drawn + kept} (${drawn} with a front, ${kept} as today), ` +
        `not the ${recorded} with a record: npm run pipeline -- fronts, then solids`
      : null;
  if (c['solids.fronts'] === undefined)
    return { id: 'V47', ok: lost === null, detail: lost ?? 'no house fronts' };
  const { heldOutTypePct, mixPoints } = FRONTS.bars;
  const zero: [string, string][] = [
    ['mesh_tiles.fronts.open', 'house pieces that do not close'],
    ['mesh_tiles.fronts.off_pavement', 'doors, garages and stairs off the pavement'],
    ['mesh_tiles.fronts.in_neighbour', "fronts in a neighbour's building"],
    ['mesh_tiles.fronts.bare', 'fronts with no house behind them'],
    ['mesh_tiles.fronts.over_limit', `fronts over ${FRONT_KIT.join.mostTriangles} added triangles`],
    ['mesh_tiles.fronts.mismatched', 'fronts that differ from the artifact'],
    ['mesh_tiles.fronts.lots_missing', 'pieces whose lot no zoom 15 part holds']
  ];
  const [guessed, mix] = [c['fronts.held_out_type_pct'], c['fronts.worst_mix_points']];
  const isLive = guessed !== undefined || mix !== undefined;
  const needed = tilesSkipped ? [] : [...zero.map(([k]) => k), 'mesh_tiles.fronts.houses'];
  needed.push('fronts.records');
  if (isLive) needed.push('fronts.held_out_type_pct', 'fronts.worst_mix_points');
  const problems = needed.filter((k) => c[k] === undefined).map((k) => `${k} not measured`);
  for (const [k, what] of zero) if (n(k) !== 0) problems.push(`${what} ${n(k)}`);
  const seen = c['mesh_tiles.fronts.houses'];
  if (seen !== undefined && seen !== n('solids.fronts'))
    problems.push(`houses with a front in the zoom 15 tiles ${seen}, not ${n('solids.fronts')}`);
  if (lost) problems.push(lost);
  const failed = n('solids.fronts.fallback.failed');
  if (failed !== 0) problems.push(`houses whose front failed ${failed}`);
  if (guessed !== undefined && guessed < heldOutTypePct)
    problems.push(`types guessed right ${guessed}%, under ${heldOutTypePct}%`);
  if (mix !== undefined && mix > mixPoints)
    problems.push(`a type's share ${mix} points off, over ${mixPoints}`);
  const asToday = fallbacks.map((k) => `${k.slice(FALLBACK.length)} ${c[k]}`);
  const summary =
    `houses with a front ${n('solids.fronts')} (read ${n('solids.fronts.read')}, ` +
    `guessed ${n('solids.fronts.guessed')}), in ${n('mesh_tiles.fronts.pieces')} pieces; ` +
    `triangles ${n('mesh_tiles.fronts.triangles')}; ` +
    `with no area, fronts ${n('mesh_tiles.fronts.triangles_degenerate')}, ` +
    `bodies ${n('mesh_tiles.fronts.body_degenerate')}; ` +
    `bodies with nothing left ${n('mesh_tiles.fronts.bodies_emptied')}; ` +
    `neighbours with no polygon ${n('mesh_tiles.fronts.not_polygons')}` +
    (asToday.length ? `; as today: ${asToday.join(', ')}` : '') +
    (isLive ? `; types guessed right ${guessed}%, worst mix ${mix} points` : '');
  return { id: 'V47', ok: problems.length === 0, detail: [...problems, summary].join('; ') };
}

/**
 * V48: every building of the city has an outline, and no two stand on more of the same ground than
 * SHARED_SQL_VARS.overlap_max_m2 (`outlines.missing` and `outlines.overlaps`, 35_outlines.sql),
 * except two Overture outlines that already shared more than that as mapped. How many roofs outside
 * every outline nobody has answered for is quoted, never a failure. A count that is absent is one.
 */
export function checkV48(c: Record<string, number>): InvariantResult {
  const n = (k: string) => c[`outlines.${k}`] ?? 0;
  const problems = ['missing', 'overlaps', 'roofs_unanswered']
    .filter((k) => c[`outlines.${k}`] === undefined)
    .map((k) => `outlines.${k} not measured`);
  if (n('missing') !== 0) problems.push(`${n('missing')} buildings with no outline`);
  if (n('overlaps') !== 0) problems.push(`${n('overlaps')} pairs of buildings on the same ground`);
  const found = problems.length > 0 ? problems : ['every building has its own outline'];
  return {
    id: 'V48',
    ok: problems.length === 0,
    detail: `${found.join('; ')}; ${n('roofs_unanswered')} roofs with no answer`
  };
}
