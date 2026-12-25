// Scenario build step (scenario-data spec §4.4-§4.8, §4.10; building-choice): runs the scenario
// SQL, generates the candidate building options of every T11 row and panel key (options.ts), writes
// the T13 parcel panel (`scenario_panel`, parcel-panel.parquet) and lineage
// (parcel-lineage.parquet) to the derived cache, and assembles, encodes and writes the T11 file
// `scenarios/fzp/parcels.bin`. A lot hosts where an option at or below its envelope has more
// homes than it has now; its homes at any envelope and cap are its options' (rule A).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { ROAD_LIKE_REASONS, type ParcelRecord } from '../../src/lib/data/parcel';
import { ringsAreaM2 } from '../../src/lib/data/parcel-chunk';
import {
  LAND_USE_CLASSES,
  SCENARIO_FORMAT,
  encodeScenarioPayload,
  scenarioRecordOf,
  type ScenarioParcels
} from '../../src/lib/data/scenario-codec';
import { fnv1a32 } from '../../src/lib/generator';
import { candidatesOf } from '../../src/lib/sim/choice/options';
import type { Day } from '../../src/lib/timelapse/time';
import type { Provenance } from '../../src/lib/timelapse/types';
import { SHARED_SQL_VARS } from '../config/shared';
import {
  BULLETIN_11_URL,
  FZP_EFFECTIVE_DAY,
  UNVERIFIED_DISTRICTS,
  densityCap,
  densityCapRule,
  fzpYieldCapOf,
  isSpecNamedNoCap
} from '../lib/density-caps';
import { clipYieldLoss, clipYieldRow, type ClipYieldRow } from '../lib/land-report';
import type { BuildMode } from '../lib/build-mode';
import { createTableFromRows, type Duck } from '../lib/duck';
import type { HeightDistrict } from '../lib/heights';
import { localProgramEnvelope } from '../lib/local-program';
import { recordQuality, recordSqlQuality } from '../lib/quality';
import type { Report } from '../lib/report';
import { scenarioEligible } from '../lib/scenario-eligibility';
import { freewayLandSet, type FreewayLandFile } from '../lib/freeway-land';
import {
  ROAD_LOTS_CSV,
  readRoadLotReview,
  readRoadLotRows,
  writeRoadLotsCsv
} from '../lib/road-lots';
import { PARCELS_BIN, readParcelsBin } from '../lib/scenario-files';
import { readClippedOriginals } from './chunks';
import {
  candidateRows,
  rowTopHomes,
  sliceRows,
  type CandidateJob,
  type CandidateRows,
  type ScenarioCandidates
} from './options';
import { runScenarioSql } from './scenario-sql';

export { PARCELS_BIN, readParcelsBin };
/** The golden's canonical dump of the decoded T11 payload (spec §4.11). */
export const SCENARIO_DUMP = 'scenarios/fzp/parcels.decoded.json';

/** T11 `baseCap` sentinel for "no cap" (spec §2 internal types). */
const NULL_CAP = 0xffff;
/**
 * Storey height of the no-roll stories fallback, round(height / 3.1) (SHARED_SQL_VARS.floors_m,
 * the codec's FTF_M, tier 3).
 */
const FLOORS_M = SHARED_SQL_VARS.floors_m;
/** u32 column ceiling (codec width, spec §4.8) for the whole-m² floor area. */
const U32_MAX = 0xffffffff;
/** Rent Ordinance year: pre-1979 buildings (spec §4.4, tier 2, I). */
const RENT_CONTROL_BEFORE = 1979;
/**
 * §206.10(b)(9): demolition on a site with more than 2 rent-controlled units (Bulletin 11, tier
 * 1); read from the roll's non-condo units, the exclusion is tier 2 (spec §4.4).
 */
const RENT_CONTROL_MIN_UNITS = 3;
/**
 * T11 `imputed` of a parcel with no latest-year roll row (sd.roll.no-row, RA1 mask convention):
 * bit 4 implies bits 0–3 (every feature imputed), and sd.roll.floor-area-missing sets bit 6
 * because the floor area always comes from the chunk record (spec §4.5 step 5): 0b1011111.
 */
const NO_ROW_MASK = 95;
/** RA1 mask bits counted in scenario.imputed.* on T11 rows (spec §4.5 "Mask bits"). */
const MASK_COUNTS: [bit: number, key: string][] = [
  [0, 'year_built'],
  [1, 'existing_stories'],
  [2, 'improvement_share'],
  [3, 'existing_units'],
  [4, 'no_roll'],
  [5, 'carried'],
  [6, 'floor_area']
];
const OTHER = LAND_USE_CLASSES.indexOf('other');

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const homepage = (id: string) => `https://data.sf.gov/d/${id}`;
const SRC = {
  height: { label: 'DataSF Zoning Map – Height and Bulk Districts', url: homepage('h9wh-cg3m') },
  attrs: { label: 'DataSF Parcels (attributes, active and retired)', url: homepage('acdm-wktn') },
  roll: {
    label: 'DataSF Assessor Historical Secured Property Tax Rolls',
    url: homepage('wv5m-vpq2')
  },
  bulletin: { label: 'Planning Director Bulletin No. 11', url: BULLETIN_11_URL },
  sec261: {
    label: 'San Francisco Planning Code Sec. 261 (height limits in RH districts)',
    url: 'http://sf-ca.elaws.us/code/plco_art2.5_sec261'
  },
  zab5: {
    label: 'SF Planning Zoning Administrator Bulletin No. 5 (buildable area)',
    url: 'https://sfplanning.org/sites/default/files/documents/publications/ZAB_05_Buildable_Area.pdf'
  }
};
const CAP_RULES =
  'Base-zoning density caps from the Planning Code (tier 1, pipeline/lib/density-caps.ts); a ' +
  'split zoning code takes its most permissive component (sd.zoning.split-code) and generic ' +
  'NCD/NCT codes have no cap (sd.zoning.generic-nc), both tier 4, made up; districts not ' +
  `verified against the official Code default to no cap (${UNVERIFIED_DISTRICTS.join(', ')}). ` +
  'C-2 and M-1 take the 1 unit per 800 sf floor of their nearest-R-District rule, an ' +
  'approximation that understates (sd.zoning.c2-floor-approx, sd.zoning.m1-floor-approx, tier ' +
  '4; C-2’s Note 8 no-limit area is not modelled; M-1 allows homes only as a conditional use). ' +
  'RC-4 inside the Van Ness SUD has no density limit, but is capped here because SUD ' +
  "membership isn't in the data (sd.zoning.rc4-vanness-approx, tier 4). " +
  'SALI has a cap of 0 (residential not permitted); its exceptions, qualifying affordable ' +
  'housing projects and ADUs, are not modelled.';

/** One sc_features row: the inputs of the codec's `scenarioRecordFrom` and the base cap. */
interface FeatureRow {
  mapblklot: string;
  existing_units: number;
  /** INTEGER, whole m² (81_scenario_features.sql): the value T11 ships. */
  existing_floor_area_m2: number;
  existing_stories: number;
  base_stories: number;
  base_density_cap: number | null;
}

const sqlStr = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** One distinct panel input: its sc_features key, its eligibility and its option row. */
interface PanelKey {
  row: FeatureRow;
  eligible: boolean;
  optionRow: number;
}

/**
 * The panel's distinct inputs (spec §4.7), streamed one roll year at a time: one key per distinct
 * (mapblklot, units, floor area, stories, base stories, base cap) of sc_features, with the scenario
 * eligibility on that year's units (`eligible`, sd.landuse.none-with-units), and the panel's
 * candidate jobs, one per distinct (mapblklot, units, floor area, stories), in `optionRow` order
 * (`optionRow` is the row of a key's candidate inputs in the options step's panel-options.bin).
 * Also counts the sc_features rows (panel parcel-years) the eligibility rule makes eligible.
 */
async function panelKeys(
  db: Duck,
  recById: Map<string, ParcelRecord>
): Promise<{ keys: PanelKey[]; noneWithUnits: number; panelJobs: CandidateJob[] }> {
  const years = await db.all<{ y: number }>(
    'SELECT DISTINCT roll_year y FROM sc_features ORDER BY y'
  );
  const seen = new Set<string>();
  const keys: PanelKey[] = [];
  const optionRow = new Map<string, number>();
  const panelJobs: CandidateJob[] = [];
  let noneWithUnits = 0;
  for (const { y } of years) {
    const rows = await db.all<FeatureRow>(
      `SELECT mapblklot, existing_units, existing_floor_area_m2, existing_stories, base_stories,
              base_density_cap
       FROM sc_features WHERE roll_year = ${y} ORDER BY mapblklot`
    );
    for (const r of rows) {
      // Every input is an integer (or null), so equal keys mean equal inputs.
      const key = [
        r.mapblklot,
        r.existing_units,
        r.existing_floor_area_m2,
        r.existing_stories,
        r.base_stories,
        r.base_density_cap
      ].join('|');
      const rec = recById.get(r.mapblklot);
      if (!rec) throw new Error(`scenario: panel parcel ${r.mapblklot} has no chunk record`);
      const eligible = scenarioEligible(rec, r.existing_units);
      if (eligible && !rec.eligible) noneWithUnits++;
      if (seen.has(key)) continue;
      seen.add(key);
      const jobKey = [
        r.mapblklot,
        r.existing_units,
        r.existing_floor_area_m2,
        r.existing_stories
      ].join('|');
      let row = optionRow.get(jobKey);
      if (row === undefined) {
        row = panelJobs.length;
        optionRow.set(jobKey, row);
        panelJobs.push({
          id: r.mapblklot,
          existingUnits: r.existing_units,
          existingFloorAreaM2: r.existing_floor_area_m2,
          existingStories: r.existing_stories,
          eligible,
          prune: true
        });
      }
      keys.push({ row: r, eligible, optionRow: row });
    }
  }
  return { keys, noneWithUnits, panelJobs };
}

/**
 * sc_base_yield, one row per panel key (`panelKeys`): `base_yield` is the most homes among the
 * key's options at or below `base_stories` after `base_density_cap` (rule A; 0 with no envelope),
 * and `hostable_base` is the key's eligibility, a base envelope of at least one story and an
 * option there with more homes than the parcel has now, before the cap: the density cap shapes
 * `base_yield` but never the at-risk set (partner ruling, option c).
 */
async function writeBaseYields(db: Duck, keys: PanelKey[], panel: CandidateRows): Promise<void> {
  await createTableFromRows(
    db,
    'sc_base_yield',
    [
      ['mapblklot', 'VARCHAR'],
      ['existing_units', 'INTEGER'],
      ['existing_floor_area_m2', 'INTEGER'],
      ['existing_stories', 'INTEGER'],
      ['base_stories', 'INTEGER'],
      ['base_density_cap', 'INTEGER'],
      ['base_yield', 'INTEGER'],
      ['hostable_base', 'BOOLEAN'],
      ['option_row', 'INTEGER']
    ],
    keys.map(({ row: r, eligible, optionRow }) => {
      const s = r.base_stories;
      const units = r.existing_units;
      return [
        r.mapblklot,
        units,
        r.existing_floor_area_m2,
        r.existing_stories,
        s,
        r.base_density_cap,
        s === 0 ? 0 : rowTopHomes(panel, optionRow, s, r.base_density_cap, units),
        eligible && s >= 1 && rowTopHomes(panel, optionRow, s, null, 0) > units,
        optionRow
      ];
    })
  );
}

/**
 * T13 panel, spec §4.6: the T13 row's contract columns, in its order, sorted by (mapblklot,
 * roll_year). base_yield and hostable_base are sc_base_yield's (`writeBaseYields`): the density
 * cap shapes base_yield but never the at-risk set. option_row is the parcel-year's row in
 * panel-options.bin: the calibration takes potentialRatio, storiesGap and choiceMargin from the
 * choice on it.
 */
const PANEL_SQL = `
CREATE OR REPLACE TABLE scenario_panel AS
SELECT f.mapblklot, f.roll_year, f.lien_day,
       f.existing_units, f.existing_stories, f.year_built, f.land_value, f.improvement_value,
       f.use_code, f.land_use_class::INTEGER AS land_use_class, f.zoning_code,
       f.base_stories, f.base_density_cap, y.base_yield,
       f.lot_area_m2, f.improvement_share, f.rent_control_likely, f.imputed,
       y.hostable_base, y.option_row
FROM sc_features f
JOIN sc_base_yield y
  ON y.mapblklot = f.mapblklot AND y.existing_units = f.existing_units
 AND y.existing_floor_area_m2 = f.existing_floor_area_m2
 AND y.existing_stories = f.existing_stories AND y.base_stories = f.base_stories
 AND y.base_density_cap IS NOT DISTINCT FROM f.base_density_cap
ORDER BY f.mapblklot, f.roll_year`;

/** The latest-year panel values V18 compares with T11 (spec §4.10). */
export interface V18Row {
  existing_units: number;
  existing_floor_area_m2: number;
  existing_stories: number;
  lot_area_m2: number;
  year_built: number;
  improvement_share: number;
  rent_control_likely: boolean;
  land_use_class: number;
  imputed: number;
  base_density_cap: number | null;
  hostable_base: boolean;
}

/** The decoded T11 columns V18 compares with the latest panel row. */
export type V18Panel = Pick<
  ScenarioParcels,
  | 'existingUnits'
  | 'existingFloorAreaM2'
  | 'existingStories'
  | 'lotAreaM2'
  | 'yearBuilt'
  | 'improvementShare'
  | 'rentControlLikely'
  | 'landUseClass'
  | 'imputed'
  | 'baseCap'
  | 'hostableBase'
>;

/**
 * V18's per-parcel comparison of T11 row `i` with the parcel's latest-year panel row (coordinator
 * ruling 2026-10-18): every feature, the floor area, the mask and `hostableBase`. The panel's base
 * cap is the cap on its lien day (2025-01-01 for the 2025 roll) and T11's on 2026-01-11 (spec
 * §4.4); between them Ord. 292-24 (2025-01-19) changed the RM/RC maximum, so the two caps can
 * differ, each correct for its own date (`capPeriodDiffers`, counted). No compared value reads
 * the cap (`hostableBase` is cap-free), so they are compared on every parcel. On freeway land
 * (`freewayLand`, the curated catalog) T11 applies the rule and the panel does not (calibration
 * describes the past market), so T11's `hostableBase` must be 0 instead.
 */
export function v18Compare(
  t: V18Panel,
  i: number,
  r: V18Row,
  freewayLand = false
): { capPeriodDiffers: boolean; mismatch: boolean } {
  const t11Cap = t.baseCap[i] === NULL_CAP ? null : t.baseCap[i];
  const capPeriodDiffers = t11Cap !== r.base_density_cap;
  const same =
    t.existingUnits[i] === r.existing_units &&
    t.existingFloorAreaM2[i] === r.existing_floor_area_m2 &&
    t.existingStories[i] === r.existing_stories &&
    t.lotAreaM2[i] === r.lot_area_m2 &&
    t.yearBuilt[i] === r.year_built &&
    t.improvementShare[i] === r.improvement_share &&
    t.rentControlLikely[i] === (r.rent_control_likely ? 1 : 0) &&
    t.landUseClass[i] === r.land_use_class &&
    t.imputed[i] === r.imputed &&
    t.hostableBase[i] === (freewayLand ? 0 : r.hostable_base ? 1 : 0);
  return { capPeriodDiffers, mismatch: !same };
}

/** The latest-year sc_features row of a parcel with the exclusion inputs. */
interface LatestRow {
  mapblklot: string;
  existing_units: number;
  existing_floor_area_m2: number;
  existing_stories: number;
  lot_area_m2: number;
  year_built: number;
  improvement_share: number;
  rent_control_likely: boolean;
  land_use_class: number;
  imputed: number;
  zoning_code: string | null;
  noncondo_units: number;
  hotel: boolean;
  status_n: boolean;
}

interface DistrictRow {
  id: string;
  district: string;
  kind: string;
  base_ft: number | null;
  lp_ft: number | null;
  r4: boolean;
  split: boolean;
  zoning_code: string | null;
  lot_area_m2: number;
}

function provenance(capDay: Day, rollYear: number): ScenarioParcels['provenance'] {
  const capDate = new Date(capDay * 86400000).toISOString().slice(0, 10);
  const preFzp = new Date((FZP_EFFECTIVE_DAY - 1) * 86400000).toISOString().slice(0, 10);
  const p = (
    tier: Provenance['tier'],
    label: string,
    sources: Provenance['sources'],
    method: string
  ): Provenance => ({ tier, label, sources, method });
  return {
    envelope: p(
      3,
      'FZP envelope in stories',
      [SRC.height, SRC.sec261, SRC.zab5],
      'Stories = min(80, floor(height ft / 10)) (orchestrator rule, tier 3) on the adopted FZP ' +
        'height string of the district with the largest overlap: the Local Program height on ' +
        'Local Program parcels, else the base side. The base height is the current string’s ' +
        'left side, used as the height in force for every roll year (no pre-FZP height map ' +
        'exists, tier 3), and at most 35 ft on RH-1, RH-1(D) and RH-1(S) lots (Planning Code ' +
        'Sec. 261(b)(1), tier 1; Planning ZAB No. 5; its slope exceptions and the 30 ft front ' +
        'envelope are not modelled).'
    ),
    localProgram: p(
      2,
      'Local Program eligibility',
      [SRC.height, SRC.roll, SRC.bulletin],
      'R-4 bulk from h9wh-cg3m; exclusions approximated from wv5m-vpq2; register listings not ' +
        'modelled (assumed eligible, tier 4). Rent control: ≥ 3 non-condo units built before 1979 ' +
        'on the latest roll; hotels: hotel property classes (motels eligible). Lots of 8,000 sf ' +
        'or more get at least 65 ft (§206.10(d)(1)(C)); corner lots are not modelled, so they ' +
        'are understated.'
    ),
    features: p(
      0,
      'Redevelopment features (assessor roll)',
      [SRC.roll, SRC.attrs],
      `Per parcel from the ${rollYear} secured roll (lien date 1 January), roll rows mapped to ` +
        'current parcels through acdm-wktn (retired lots by centroid). Data-quality rules ' +
        '(pipeline/lib/quality-rules/sd.ts, tiers as rule / value, imputed bit in brackets): ' +
        'rows without a roll year (4 / —) or a current parcel (2 / —) are dropped; a year built ' +
        'before 1850 or after the roll year is treated as missing (4 / 2) [bit 0, also set when ' +
        'one of the parcel-year’s rows had its year nulled, even if another row supplies one]; a ' +
        'missing year built or improvement share takes the median of the same land-use class and ' +
        'roll year over observed rows (2 / 2) [bits 0, 2], falling back to the year-wide median, ' +
        'then 0, when the class has none (4 / 4); roll stories above 80 are missing (4 / 2) and ' +
        'missing stories come from the building height (2 / 3) [bit 1]; the units rules of the ' +
        'existing homes (see existingUnits) [bit 3]: units missing on every row of a parcel-year ' +
        'are 0 (4 / 4), units beyond the lot’s capacity are replaced (4 / 2), and a bracketed ' +
        'implausible run is replaced (4 / 2); a roll year missing between two observed years ' +
        'copies the latest earlier year (2 / 2) [bit 5]; a parcel-year without a roll floor area ' +
        'takes the map parcel record’s, rounded to whole m² (2 / 3) [bit 6]. A parcel without a ' +
        'latest-year roll row takes the no-row defaults (4 / 4) [bits 0–4 and 6, imputed 95]: 0 ' +
        'homes, stories from the building height (else 0), land-use class other, the latest ' +
        'year’s "other" medians for year built and improvement share, no rent control, and the ' +
        'map parcel record’s floor area. Assessed values reflect the Prop 13 acquisition basis, ' +
        `not market value. ${CAP_RULES}`
    ),
    existingUnits: p(
      0,
      'Existing homes (assessor)',
      [SRC.roll],
      `Σ number_of_units over the parcel’s roll rows in the latest roll year (${rollYear}); no ` +
        'general LUDB fallback. Units rules (tiers as rule / value, imputed bit 3), in order: a ' +
        'parcel-year whose rows all lack a unit count has 0 (4 / 4); units that would leave under ' +
        '10 m² of lot area × stories per home take the units of the nearest plausible roll year, ' +
        'else the city land-use (LUDB) count if plausible, else the most homes that fit (4 / 2); ' +
        'a bracketed run of implausible units (≥ 100 and over 10× the neighbouring years) takes ' +
        'the previous year’s value (4 / 2). A roll year missing between two observed years ' +
        'copies the latest earlier year, its bit 3 included (2 / 2, bit 5). A parcel without a ' +
        'latest-year row has 0 (the no-row default, 4 / 4, imputed 95).'
    ),
    cap: p(
      3,
      'Unit caps and hostable lots',
      [SRC.height, SRC.roll, SRC.attrs],
      'A lot’s homes at an envelope are those of its building options (src/lib/sim/choice/' +
        'options.ts on the lot’s record, seed fnv1a32(id)) at or below the envelope’s stories, ' +
        'each clipped by the unit cap; a cap at or below the existing homes allows none. The FZP ' +
        `cap is none on Local Program parcels and the cap on ${capDate} elsewhere; the base cap ` +
        `is the pre-FZP cap (${preFzp}). A lot is hostable when it is eligible, its envelope has ` +
        'at least one story and an option there has more homes than the lot has now, before the ' +
        'cap. Ineligible parcels (open space, or no city ' +
        'land-use record and no homes on the roll) have no option: a parcel without a land-use record ' +
        'is eligible when the roll shows homes on it (sd.landuse.none-with-units, 4 / 4), in ' +
        `the panel on each roll year's homes. Freeway land ` +
        '(pipeline/enrichment/freeway-land.json: vacant or public parcels under or ' +
        'fronting a freeway, curated) is ineligible while its freeway stands. ' +
        'Road-like lots (public lots that are street remnants, medians, slopes or strips ' +
        'beside freeways; pipeline/sql/55_road_lots.sql, overrides in ' +
        'pipeline/enrichment/road-lots.json) are never eligible. ' +
        CAP_RULES
    )
  };
}

/** Canonical JSON form of a decoded T11 payload: plain arrays, no `index`, fixed key order. */
export function scenarioDump(p: ScenarioParcels): unknown {
  const a = (x: ArrayLike<number>) => Array.from(x);
  const prov = (v: Provenance) => ({
    tier: v.tier,
    label: v.label,
    sources: v.sources.map((s) => ({ label: s.label, url: s.url })),
    method: v.method,
    ...(v.n === undefined ? {} : { n: v.n }),
    ...(v.window === undefined ? {} : { window: [...v.window] })
  });
  return {
    format: p.format,
    datasetVersion: p.datasetVersion,
    scenario: p.scenario,
    rollYear: p.rollYear,
    count: p.count,
    cells: p.cells.map((c) => ({ cellId: c.cellId, start: c.start, count: c.count })),
    districts: [...p.districts],
    provenance: {
      envelope: prov(p.provenance.envelope),
      localProgram: prov(p.provenance.localProgram),
      features: prov(p.provenance.features),
      existingUnits: prov(p.provenance.existingUnits),
      cap: prov(p.provenance.cap)
    },
    id: [...p.id],
    labelPoint: a(p.labelPoint),
    cell: a(p.cell),
    district: a(p.district),
    envelopeStories: a(p.envelopeStories),
    baseStories: a(p.baseStories),
    localProgram: a(p.localProgram),
    hostable: a(p.hostable),
    eligible: a(p.eligible),
    split: a(p.split),
    imputed: a(p.imputed),
    baseCap: a(p.baseCap),
    existingUnits: a(p.existingUnits),
    existingFloorAreaM2: a(p.existingFloorAreaM2),
    existingStories: a(p.existingStories),
    lotAreaM2: a(p.lotAreaM2),
    yearBuilt: a(p.yearBuilt),
    improvementShare: a(p.improvementShare),
    rentControlLikely: a(p.rentControlLikely),
    landUseClass: a(p.landUseClass),
    hostableBase: a(p.hostableBase),
    fzpCap: a(p.fzpCap)
  };
}

/** The dump as the golden file stores it. */
export function formatScenarioDump(p: ScenarioParcels): string {
  return JSON.stringify(scenarioDump(p), null, 2) + '\n';
}

/**
 * The scenario build step. Needs runSql's tables and the records writeChunks encoded
 * (readParcelRecords). Writes the DuckDB tables scenario_panel and parcel_lineage (kept for
 * later steps of the same build), `<derivedDir>/parcel-panel.parquet`,
 * `<derivedDir>/parcel-lineage.parquet` and `<outDir>/scenarios/fzp/parcels.bin`. `capDay` is
 * "today" for the FZP cap (the build's snapshot day). `buildCounts` is the build's single report
 * `counts` object (T14): every scenario-data rule records its `quality.*` counts into it exactly
 * once, after the T11 rows (the SQL tallies via recordSqlQuality, the TS rules via
 * recordQuality), never into a step-local object. Returns every scenario.* count (the SQL
 * stage's included) and warnings. Throws when the written file does not decode.
 *
 * `freewayLand` is the freeway-land catalog (absent or null: no rule): its parcels are
 * scenario-ineligible on T11 (never on the T13 panel), counted in `scenario.freeway_land.*`. A
 * catalog parcel with existing homes throws (freeway land holds none); one not in the records is
 * warned about.
 *
 * Road-like lots (road_lots, 55_road_lots.sql; the chunk record's `roadLike`) are ineligible on
 * T11 and the panel alike, through the record. Counted in `scenario.road_like.*` (always present):
 * `lots`, `unhostable` (rows the rule turned unhostable) and `net_removed` (over those rows,
 * max(0, capped FZP full-fill yield − existing homes), as freeway land's), each also by reason,
 * and `with_roll_units` (road-like rows whose latest roll shows homes; warned about by id). Writes
 * the review list `<derivedDir>/road-lots.csv` (writeRoadLotsCsv).
 */
export async function writeScenario(a: {
  db: Duck;
  outDir: string;
  derivedDir: string;
  mode: BuildMode;
  records: { rec: ParcelRecord; cellId: string }[];
  capDay: Day;
  report: Report;
  buildCounts: Record<string, number>;
  freewayLand?: FreewayLandFile | null;
  /**
   * Generate the candidate options (options.ts `candidateRows`) of every parcels.bin row and panel
   * key on `workers` threads (0: this thread) from the chunks under `outDir/parcels/`. Absent:
   * in this thread on `records` (no chunks need be written). The hostable flags, the panel's
   * base_yield and hostable_base, and the options step all read them.
   */
  candidates?: { workers: number; batch?: number };
}): Promise<{
  counts: Record<string, number>;
  warnings: string[];
  candidates: ScenarioCandidates;
}> {
  const { db, report } = a;
  const warnings: string[] = [];
  const { parseFailures } = await report.time('scenario.sql', () => runScenarioSql(db, a.records));
  if (parseFailures.length > 0) {
    warnings.push(`scenario: height strings that do not parse: ${parseFailures.join(' | ')}`);
  }
  const recById = new Map(a.records.map(({ rec }) => [rec.id, rec]));

  // ---- Panel keys (the panel is written once the candidates are in) ----
  const {
    keys: panelKeyRows,
    noneWithUnits: panelNoneWithUnits,
    panelJobs
  } = await report.time('scenario.panel_keys', () => panelKeys(db, recById));
  const [{ latest }] = await db.all<{ latest: number | null }>(
    'SELECT max(roll_year) AS latest FROM sc_features'
  );

  // ---- T11 rows ----
  const t0 = performance.now();
  const t11 = await (async () => {
    const rollYear = latest ?? 0;
    const latestRows = await db.all<LatestRow>(
      `SELECT mapblklot, existing_units, existing_stories, year_built, lot_area_m2,
              improvement_share, rent_control_likely, land_use_class::INTEGER AS land_use_class,
              imputed, zoning_code, existing_floor_area_m2, noncondo_units, hotel, status_n
       FROM sc_features WHERE roll_year = ${rollYear} ORDER BY mapblklot`
    );
    const latestById = new Map(latestRows.map((r) => [r.mapblklot, r]));
    const districts = await db.all<DistrictRow>(
      `SELECT d.id, d.district, d.kind, d.base_ft, d.lp_ft, d.r4, d.split, z.zoning_code,
              s.lot_area_m2
       FROM sc_district d JOIN sc_zoning z USING (id) JOIN sc_parcel s USING (id) ORDER BY d.id`
    );
    const districtById = new Map(districts.map((d) => [d.id, d]));
    // No-roll parcels take the latest year's 'other' medians (operator ruling).
    const [med] = await db.all<{ year_built: number; improvement_share: number }>(
      `SELECT year_built, improvement_share FROM sc_medians
       WHERE roll_year = ${rollYear} AND land_use_class = ${OTHER}`
    );
    return {
      rollYear,
      latestById,
      districtById,
      med: med ?? { year_built: 0, improvement_share: 0 }
    };
  })();

  const rows = [...a.records].sort((x, y) => cmp(x.cellId, y.cellId) || cmp(x.rec.id, y.rec.id));
  const n = rows.length;
  const districtOf = (id: string): DistrictRow => {
    const d = t11.districtById.get(id);
    if (!d) throw new Error(`scenario: parcel ${id} has no district row`);
    return d;
  };
  const districtNames = [...new Set(rows.map(({ rec }) => districtOf(rec.id).district))].sort(cmp);
  const districtIdx = new Map(districtNames.map((d, i) => [d, i]));
  const cells: ScenarioParcels['cells'] = [];
  const p: ScenarioParcels = {
    format: SCENARIO_FORMAT,
    datasetVersion: null,
    scenario: 'fzp',
    rollYear: t11.rollYear,
    count: n,
    cells,
    districts: districtNames,
    provenance: provenance(a.capDay, t11.rollYear),
    id: rows.map(({ rec }) => rec.id),
    index: new Map(rows.map(({ rec }, i) => [rec.id, i])),
    labelPoint: new Float64Array(2 * n),
    cell: new Uint16Array(n),
    district: new Uint16Array(n),
    envelopeStories: new Uint8Array(n),
    baseStories: new Uint8Array(n),
    localProgram: new Uint8Array(n),
    hostable: new Uint8Array(n),
    eligible: new Uint8Array(n),
    split: new Uint8Array(n),
    imputed: new Uint8Array(n),
    baseCap: new Uint16Array(n),
    fzpCap: new Uint16Array(n),
    existingUnits: new Uint16Array(n),
    existingFloorAreaM2: new Uint32Array(n),
    existingStories: new Uint8Array(n),
    lotAreaM2: new Uint32Array(n),
    yearBuilt: new Uint16Array(n),
    improvementShare: new Float32Array(n),
    rentControlLikely: new Uint8Array(n),
    landUseClass: new Uint8Array(n),
    hostableBase: new Uint8Array(n)
  };

  const c: Record<string, number> = {};
  const inc = (k: string, by = 1) => (c[`scenario.${k}`] = (c[`scenario.${k}`] ?? 0) + by);
  for (const k of [
    'eligible',
    'hostable',
    'local_program',
    'excluded.rent_control',
    'excluded.hotel',
    'large_lot_65',
    'roll.gov_zero_units',
    'roll.gov_zero_units_ludb_units',
    'roll.latest_eligible_matched',
    'density_cap.none',
    'density_cap.fzp_differs',
    'density_cap.rule.unlisted',
    ...MASK_COUNTS.map(([, key]) => `imputed.${key}`),
    'units.total',
    'capacity.fzp_net_total',
    'freeway_land.lots',
    'freeway_land.net_removed',
    'road_like.lots',
    'road_like.unhostable',
    'road_like.net_removed',
    'road_like.with_roll_units',
    ...ROAD_LIKE_REASONS.flatMap((r) => [
      `road_like.lots.${r}`,
      `road_like.unhostable.${r}`,
      `road_like.net_removed.${r}`
    ])
  ])
    inc(k, 0);
  // Road-like lots (55_road_lots.sql): ineligible through the chunk record's `roadLike`.
  // `eligibleWithout` is the lot's chunk eligibility without the rule, for the counts.
  const roadLots = await readRoadLotRows(db);
  const roadLikeRecs = a.records.filter(({ rec }) => rec.roadLike).length;
  for (const { rec } of a.records) {
    if ((rec.roadLike ?? null) !== (roadLots.get(rec.id)?.reason ?? null)) {
      throw new Error(
        `scenario: parcel ${rec.id} roadLike ${rec.roadLike ?? 'unset'} disagrees with road_lots`
      );
    }
  }
  if (roadLikeRecs !== roadLots.size) {
    throw new Error(
      `scenario: ${roadLots.size} road_lots rows but ${roadLikeRecs} road-like records`
    );
  }
  /** The review list's lots (road-lots.csv), and each one's net homes the rule takes away. */
  const roadReview = await readRoadLotReview(db);
  const roadReviewNet = new Map(roadReview.map((r) => [r.id, 0]));
  const roadWithUnits: string[] = [];
  // Freeway land: catalog parcels are unbuildable while their freeway stands.
  // `net_removed` is the static net capacity the rule takes away: over catalog rows the rule turns
  // unhostable, max(0, FZP full-fill yield − existing homes), the measure of /sim's netCapacity.
  const freewayLand = freewayLandSet(a.freewayLand);
  /** Catalog parcel → its segment's freeway, lower-cased (the count key). */
  const freewayOf = new Map<string, string>();
  for (const seg of a.freewayLand?.segments ?? []) {
    const key = seg.freeway.toLowerCase();
    inc(`freeway_land.net_removed.${key}`, 0);
    for (const id of seg.parcels) freewayOf.set(id, key);
  }
  /** Lower-cased freeway → the catalog's spelling, for the warning line. */
  const freewayLabel = new Map(
    (a.freewayLand?.segments ?? []).map((seg) => [seg.freeway.toLowerCase(), seg.freeway])
  );
  // Affected parcel ids of the TS-side T14 rules (spec §4.12), reported after the T11 rows.
  const noRow: string[] = [];
  /** sd.landuse.none-with-units: no land-use row, latest-roll units > 0, so eligible. */
  const noneWithUnits: string[] = [];
  const zoning = {
    split: [] as string[],
    genericNc: [] as string[],
    missing: [] as string[],
    unlisted: [] as string[],
    namedNoCap: [] as string[],
    c2Floor: [] as string[],
    m1Floor: [] as string[],
    rc4VanNess: [] as string[]
  };
  /** Parcels per tier-4 cap rule, hostable or not, for the unverified-districts warning. */
  const capRuleAll = { split: 0, genericNc: 0 };
  /** Per row, what the hostable pass after the candidates reads. */
  const rowState: {
    eligible: boolean;
    onFreeway: boolean;
    road: ReturnType<typeof roadLots.get>;
    d: DistrictRow;
    lotAreaM2: number;
    existingUnits: number;
    env: ReturnType<typeof localProgramEnvelope>;
    baseCap: number | null;
    fzpYieldCap: number | null;
    /** The candidate job of the row as if eligible (freeway land, the road-lots review), or -1. */
    unruledJob: number;
  }[] = [];
  /** Extra candidate jobs: freeway-land and road-review rows as if eligible (`netWithout`). */
  const unruledJobs: CandidateJob[] = [];

  rows.forEach(({ rec, cellId }, i) => {
    // Typed arrays wrap silently, so every integer column is range-checked before it is stored.
    const fit = (col: string, v: number, max: number): number => {
      if (!Number.isInteger(v) || v < 0 || v > max) {
        throw new Error(`scenario: parcel ${rec.id} ${col} = ${v} does not fit 0..${max}`);
      }
      return v;
    };
    const last = cells[cells.length - 1];
    if (last?.cellId === cellId) last.count++;
    else cells.push({ cellId, start: i, count: 1 });
    p.cell[i] = fit('cell', cells.length - 1, 0xffff);
    p.labelPoint[2 * i] = rec.labelPoint[0];
    p.labelPoint[2 * i + 1] = rec.labelPoint[1];

    const d = districtOf(rec.id);
    p.district[i] = fit('district', districtIdx.get(d.district)!, 0xffff);
    p.split[i] = d.split ? 1 : 0;

    // Features: the latest-year panel row, else the no-roll defaults (spec §4.5, rulings).
    const lat = t11.latestById.get(rec.id);
    const lotAreaM2 = lat ? lat.lot_area_m2 : d.lot_area_m2;
    p.lotAreaM2[i] = fit('lotAreaM2', lotAreaM2, 0xffffffff);
    let existingUnits: number;
    let existingStories: number;
    let floorArea: number;
    if (lat) {
      existingUnits = lat.existing_units;
      existingStories = lat.existing_stories;
      floorArea = lat.existing_floor_area_m2;
      p.yearBuilt[i] = fit('yearBuilt', lat.year_built, 0xffff);
      p.improvementShare[i] = lat.improvement_share;
      p.rentControlLikely[i] = lat.rent_control_likely ? 1 : 0;
      p.landUseClass[i] = fit('landUseClass', lat.land_use_class, LAND_USE_CLASSES.length - 1);
      p.imputed[i] = lat.imputed;
    } else {
      // sd.roll.no-row (tier 4 / 4; spec §4.5 step 5): the no-row defaults.
      noRow.push(rec.id);
      existingUnits = 0;
      // Same fallback as 81_scenario_features.sql: round(height / 3.1), at least 1, else 0.
      existingStories =
        rec.existingHeightM > 0 ? Math.max(1, Math.round(rec.existingHeightM / FLOORS_M)) : 0;
      // Whole m², as 81_scenario_features.sql rounds the chunk-record fallback
      // (sd.roll.floor-area-missing, which writeScenario also counts for this parcel below).
      floorArea = Math.round(rec.existingFloorAreaM2);
      p.yearBuilt[i] = fit('yearBuilt', t11.med.year_built, 0xffff);
      p.improvementShare[i] = t11.med.improvement_share;
      p.rentControlLikely[i] = 0;
      p.landUseClass[i] = OTHER;
      p.imputed[i] = NO_ROW_MASK;
    }
    p.existingUnits[i] = fit('existingUnits', existingUnits, 0xffff);
    p.existingFloorAreaM2[i] = fit('existingFloorAreaM2', floorArea, U32_MAX);
    p.existingStories[i] = fit('existingStories', existingStories, 0xff);
    // Scenario eligibility (flags bit 5) on the latest roll's units, before the yields: the
    // generator reads it through scenarioRecordOf (sd.landuse.none-with-units). Freeway land is
    // never eligible, and never holds homes (the build refuses one that does).
    const onFreeway = freewayLand.has(rec.id);
    if (onFreeway) {
      if (existingUnits > 0) {
        throw new Error(
          `scenario: freeway-land parcel ${rec.id} has ${existingUnits} existing homes`
        );
      }
      inc('freeway_land.lots');
    }
    const road = roadLots.get(rec.id);
    if (road) {
      inc('road_like.lots');
      inc(`road_like.lots.${road.reason}`);
      if (existingUnits > 0) {
        inc('road_like.with_roll_units');
        roadWithUnits.push(rec.id);
      }
    }
    const eligible = scenarioEligible(rec, existingUnits, onFreeway);
    p.eligible[i] = eligible ? 1 : 0;
    if (eligible) inc('eligible');
    if (eligible && !rec.eligible) noneWithUnits.push(rec.id);
    if (lat && eligible) inc('roll.latest_eligible_matched');
    inc('units.total', existingUnits);
    if (lat?.status_n && lat.existing_units === 0 && rec.existingUnits > 0) {
      inc('roll.gov_zero_units');
      inc('roll.gov_zero_units_ludb_units', rec.existingUnits);
    }
    for (const [bit, key] of MASK_COUNTS) if (p.imputed[i] & (1 << bit)) inc(`imputed.${key}`);

    // Local Program and envelope (spec §4.4). Exclusions read the latest roll year.
    const rentControl =
      lat !== undefined &&
      lat.noncondo_units >= RENT_CONTROL_MIN_UNITS &&
      lat.year_built < RENT_CONTROL_BEFORE;
    const hotel = lat?.hotel ?? false;
    const district: HeightDistrict =
      d.kind === 'height' && d.base_ft !== null
        ? { kind: 'height', baseFt: d.base_ft, lpFt: d.lp_ft, r4: d.r4, normalised: d.district }
        : { kind: 'none' };
    const env = localProgramEnvelope({
      district,
      lotAreaM2,
      excluded: rentControl || hotel,
      zoningCode: d.zoning_code
    });
    if (d.r4 && rentControl) inc('excluded.rent_control');
    if (d.r4 && hotel) inc('excluded.hotel');
    if (env.largeLot65) inc('large_lot_65');
    if (env.localProgram) inc('local_program');
    p.envelopeStories[i] = fit('envelopeStories', env.envelopeStories, 0xff);
    p.baseStories[i] = fit('baseStories', env.baseStories, 0xff);
    p.localProgram[i] = env.localProgram ? 1 : 0;

    // Caps (main ruling C2): base = the pre-FZP cap (old zoning); FZP = the cap on capDay.
    const baseCap = densityCap(d.zoning_code, lotAreaM2, d.r4, FZP_EFFECTIVE_DAY - 1);
    const fzpCap = densityCap(d.zoning_code, lotAreaM2, d.r4, a.capDay);
    p.baseCap[i] = baseCap === null ? NULL_CAP : fit('baseCap', baseCap, NULL_CAP - 1);
    if (baseCap === null) inc('density_cap.none');
    else inc(`density_cap.${d.zoning_code}`);
    if (baseCap !== fzpCap) inc('density_cap.fzp_differs');

    const fzpYieldCap = fzpYieldCapOf(d.zoning_code, lotAreaM2, d.r4, env.localProgram, a.capDay);
    p.fzpCap[i] = fzpYieldCap === null ? NULL_CAP : fit('fzpCap', fzpYieldCap, NULL_CAP - 1);
    // Freeway land and the road-lots review: the row as if eligible, for `netWithout`.
    let unruledJob = -1;
    if (onFreeway || roadReviewNet.has(rec.id)) {
      unruledJob = unruledJobs.length;
      unruledJobs.push({
        id: rec.id,
        existingUnits,
        existingFloorAreaM2: floorArea,
        existingStories,
        eligible: true
      });
    }
    rowState.push({
      eligible,
      onFreeway,
      road,
      d,
      lotAreaM2,
      existingUnits,
      env,
      baseCap,
      fzpYieldCap,
      unruledJob
    });
  });

  // ---- Candidate options: every row, panel key and unruled row (options.ts) ----
  const lotJobs: CandidateJob[] = p.id.map((id, i) => ({
    id,
    existingUnits: p.existingUnits[i],
    existingFloorAreaM2: p.existingFloorAreaM2[i],
    existingStories: p.existingStories[i],
    eligible: p.eligible[i] === 1
  }));
  const pool = a.candidates ?? { workers: 0 };
  const all = await report.time('scenario.candidates', () =>
    candidateRows(a.outDir, [...lotJobs, ...panelJobs, ...unruledJobs], pool.workers, {
      batch: pool.batch,
      records: a.candidates ? undefined : recById
    })
  );
  const P = panelJobs.length;
  const candidates: ScenarioCandidates = {
    lotIds: [...p.id],
    lots: sliceRows(all, 0, n),
    panel: sliceRows(all, n, n + P),
    panelKeys: panelJobs
  };
  const unruled = sliceRows(all, n + P, n + P + unruledJobs.length);

  // ---- T13 panel and lineage ----
  await report.time('scenario.base_yield', () =>
    writeBaseYields(db, panelKeyRows, candidates.panel)
  );
  await db.run(PANEL_SQL);
  const [{ panel, feat, years }] = await db.all<{
    panel: number;
    feat: number;
    years: number;
  }>(
    `SELECT (SELECT count(*) FROM scenario_panel) AS panel, (SELECT count(*) FROM sc_features) AS feat,
            (SELECT count(DISTINCT roll_year) FROM scenario_panel) AS years`
  );
  if (panel !== feat) throw new Error(`scenario: ${panel} panel rows but ${feat} feature rows`);
  mkdirSync(a.derivedDir, { recursive: true });
  const panelFile = join(a.derivedDir, 'parcel-panel.parquet');
  const lineageFile = join(a.derivedDir, 'parcel-lineage.parquet');
  for (const f of [panelFile, lineageFile]) rmSync(f, { force: true });
  await db.run(
    `COPY (SELECT * FROM scenario_panel ORDER BY mapblklot, roll_year)
     TO ${sqlStr(panelFile)} (FORMAT parquet)`
  );
  await db.run(
    `COPY (SELECT * FROM parcel_lineage ORDER BY blklot, retired_mapblklot, date_rec_drop)
     TO ${sqlStr(lineageFile)} (FORMAT parquet)`
  );

  // ---- T11 hostable flags and the counts that read them ----
  /** Per row, the most homes at or below the envelope before any cap (the hostable test). */
  const grossTop = new Uint32Array(n);
  const grossBaseTop = new Uint32Array(n);
  rows.forEach(({ rec }, i) => {
    const s = rowState[i];
    const { eligible, env, existingUnits, d, lotAreaM2, baseCap, fzpYieldCap, road } = s;
    // Hostable flags before the caps (partner ruling, option c): the density cap shapes the homes
    // but never which parcels may host a project, so a cap change (the 2022-11-27 fourplex
    // ordinance) cannot flip them. The run time applies the cap (rule A).
    const lots = candidates.lots;
    grossTop[i] =
      env.envelopeStories === 0 ? 0 : rowTopHomes(lots, i, env.envelopeStories, null, 0);
    grossBaseTop[i] = env.baseStories === 0 ? 0 : rowTopHomes(lots, i, env.baseStories, null, 0);
    p.hostable[i] = eligible && env.envelopeStories >= 1 && grossTop[i] > existingUnits ? 1 : 0;
    p.hostableBase[i] = eligible && env.baseStories >= 1 && grossBaseTop[i] > existingUnits ? 1 : 0;
    if (p.hostable[i]) inc('hostable');
    // What the row would host without a rule (the hostable test above, on `eligibleWithout`): null
    // when it would not be hostable, else its static net capacity by rule A, max(0, the most homes
    // after the FZP cap − existing homes).
    const netWithout = (eligibleWithout: boolean): number | null => {
      if (!eligibleWithout || env.envelopeStories < 1 || s.unruledJob < 0) return null;
      const g = rowTopHomes(unruled, s.unruledJob, env.envelopeStories, null, 0);
      if (g <= existingUnits) return null;
      const top = rowTopHomes(
        unruled,
        s.unruledJob,
        env.envelopeStories,
        fzpYieldCap,
        existingUnits
      );
      return Math.max(0, top - existingUnits);
    };
    // Freeway land: scenarioEligible without the flag.
    if (s.onFreeway) {
      const net = netWithout(scenarioEligible(rec, existingUnits));
      if (net !== null) {
        inc('freeway_land.net_removed', net);
        inc(`freeway_land.net_removed.${freewayOf.get(rec.id)!}`, net);
      }
    }
    // Road-like lots: scenarioEligible on the chunk eligibility without the rule, and no reason.
    // A kept lot of the review list: what the rule would take away, on its own eligibility.
    if (roadReviewNet.has(rec.id)) {
      const net = road
        ? netWithout(
            scenarioEligible(
              { ...rec, eligible: road.eligibleWithout, roadLike: undefined },
              existingUnits,
              s.onFreeway
            )
          )
        : netWithout(eligible);
      roadReviewNet.set(rec.id, net ?? 0);
      if (road && net !== null) {
        inc('road_like.unhostable');
        inc(`road_like.unhostable.${road.reason}`);
        inc('road_like.net_removed', net);
        inc(`road_like.net_removed.${road.reason}`, net);
      }
    }
    if (p.hostable[i] && env.localProgram) {
      const top = rowTopHomes(lots, i, env.envelopeStories, fzpYieldCap, existingUnits);
      inc('capacity.fzp_net_total', Math.max(0, top - existingUnits));
    }

    // The tier-4 cap rules (main ruling 4c): sd.zoning.split-code and sd.zoning.generic-nc fire
    // on hostable parcels (their denominator, RA1); unlisted districts keep their scenario count.
    // sd.zoning.missing (observation) counts hostable parcels with no zoning code (rule 'none').
    // An unlisted code fires exactly one of two rules on a hostable parcel (F9): codes in a family
    // spec §4.4's catch-all row names (isSpecNamedNoCap) fire sd.zoning.named-no-cap, counted by
    // code in `density_cap.named_no_cap.<code>`; every other unlisted code fires sd.zoning.unlisted,
    // counted by code in `density_cap.unlisted.<code>`. `density_cap.rule.unlisted` counts both
    // groups on all parcels.
    // sd.zoning.c2-floor-approx / m1-floor-approx / rc4-vanness-approx (tier 4, partner rulings
    // 2026-10-18): hostable parcels with a non-null base cap set by a C-2 (M-1, RC-4) component.
    // On a split code the component must set the cap: its own cap equals the split's chosen one
    // (review minor, 2026-10-18), so C-2|RM-4 with the larger RM-4 cap does not fire.
    if (p.hostable[i] && baseCap !== null) {
      const parts = (d.zoning_code ?? '').split('|').map((z) => z.trim());
      const sets = (code: string) =>
        parts.includes(code) &&
        densityCap(code, lotAreaM2, d.r4, FZP_EFFECTIVE_DAY - 1) === baseCap;
      if (sets('C-2')) zoning.c2Floor.push(rec.id);
      if (sets('M-1')) zoning.m1Floor.push(rec.id);
      if (sets('RC-4')) zoning.rc4VanNess.push(rec.id);
    }
    const rule = densityCapRule(d.zoning_code);
    if (rule === 'unlisted') {
      inc('density_cap.rule.unlisted');
      if (p.hostable[i]) {
        if (isSpecNamedNoCap(d.zoning_code)) {
          zoning.namedNoCap.push(rec.id);
          inc(`density_cap.named_no_cap.${d.zoning_code}`);
        } else {
          zoning.unlisted.push(rec.id);
          inc(`density_cap.unlisted.${d.zoning_code}`);
        }
      }
    } else if (rule === 'none') {
      if (p.hostable[i]) zoning.missing.push(rec.id);
    } else if (rule === 'split' || rule === 'generic-nc') {
      const key = rule === 'split' ? 'split' : 'genericNc';
      capRuleAll[key]++;
      if (p.hostable[i]) zoning[key].push(rec.id);
    }
  });
  if (a.freewayLand) {
    const missing = [...freewayLand].filter((id) => !p.index.has(id)).sort(cmp);
    if (missing.length > 0) {
      warnings.push(
        `scenario: freeway-land parcel(s) ${missing.join(', ')} are not in parcels.bin`
      );
    }
    const byFreeway = [...freewayLabel]
      .sort(([x], [y]) => cmp(x, y))
      .map(([key, label]) => `${label} ${c[`scenario.freeway_land.net_removed.${key}`]}`);
    warnings.push(
      `scenario: freeway land makes ${c['scenario.freeway_land.lots']} lots unbuildable, ` +
        `${c['scenario.freeway_land.net_removed']} net homes of static capacity ` +
        `(${byFreeway.join(', ')})`
    );
  }
  const byReason = ROAD_LIKE_REASONS.map((r) => `${r} ${c[`scenario.road_like.net_removed.${r}`]}`);
  warnings.push(
    `scenario: road-like lots make ${c['scenario.road_like.unhostable']} lots unbuildable, ` +
      `${c['scenario.road_like.net_removed']} net homes of static capacity ` +
      `(${byReason.join(', ')})`
  );
  if (roadWithUnits.length > 0) {
    warnings.push(
      `scenario: road-like lot(s) ${roadWithUnits.sort(cmp).join(', ')} have homes on the ` +
        'latest roll; they keep them and stay ineligible'
    );
  }
  writeRoadLotsCsv(
    join(a.derivedDir, ROAD_LOTS_CSV),
    roadReview.map((r) => {
      const rec = recById.get(r.id);
      if (!rec) throw new Error(`scenario: road-lots review lot ${r.id} has no chunk record`);
      const [lng, lat] = rec.labelPoint;
      return { ...r, netHomes: roadReviewNet.get(r.id)!, lng, lat };
    })
  );
  c['scenario.parcels'] = n;
  c['scenario.panel.years'] = years;
  c['scenario.panel.base_yield_memo'] = panelKeyRows.length;
  // sd.landuse.none-with-units on the panel: parcel-years eligible by the rule (reported here; the
  // rule's fired/of is on T11).
  c['scenario.panel.landuse_none_with_units'] = panelNoneWithUnits;

  // ---- File: encode, deflate, write, then decode what was written ----
  const payload = encodeScenarioPayload(p);
  const file = join(a.outDir, PARCELS_BIN);
  mkdirSync(dirname(file), { recursive: true });
  const body = deflateRawSync(payload, { level: 9 });
  writeFileSync(file, body);
  c['scenario.bytes.payload'] = payload.length;
  // Deflate bytes may differ across zlib builds (spec §4.8), so fixture reports omit them.
  if (a.mode === 'live') c['scenario.bytes.file'] = body.length;
  const decoded = readParcelsBin(file);
  report.timings['scenario.t11'] = Math.round(performance.now() - t0);

  // V18: the decoded T11 features, floor area, mask and hostableBase equal the latest-year panel
  // row (v18Compare). Parcels whose caps differ by period are counted, in all and by zoning code.
  const v18Rows = await db.all<V18Row & { mapblklot: string; zoning_code: string | null }>(
    `SELECT p.mapblklot, p.existing_units, p.existing_stories, p.year_built, p.lot_area_m2,
            p.improvement_share, p.rent_control_likely, p.land_use_class, p.imputed,
            p.base_density_cap, p.hostable_base, p.zoning_code, f.existing_floor_area_m2
     FROM scenario_panel p JOIN sc_features f USING (mapblklot, roll_year)
     WHERE p.roll_year = ${t11.rollYear} ORDER BY p.mapblklot`
  );
  let mismatch = 0;
  c['scenario.v18.cap_period_differs'] = 0;
  for (const r of v18Rows) {
    const i = decoded.index.get(r.mapblklot);
    if (i === undefined) {
      mismatch++;
      continue;
    }
    const v = v18Compare(decoded, i, r, freewayLand.has(r.mapblklot));
    if (v.mismatch) mismatch++;
    if (v.capPeriodDiffers) {
      c['scenario.v18.cap_period_differs']++;
      inc(`v18.cap_period_differs.${r.zoning_code ?? 'none'}`);
    }
  }
  c['scenario.panel.feature_mismatch'] = mismatch;
  // V18 guard on the exclusion (coordinator, 2026-10-18): T11's baseCap must be each parcel's own
  // pre-FZP cap, sc_parcel.cap_prefzp (the cap at FZP_EFFECTIVE_DAY - 1), so a cap-period
  // difference can only come from the panel's lien-day cap, never from T11.
  const preFzp = await db.all<{ id: string; cap: number | null }>(
    'SELECT id, cap_prefzp AS cap FROM sc_parcel'
  );
  let baseCapMismatch = 0;
  for (const r of preFzp) {
    const i = decoded.index.get(r.id);
    const cap =
      i === undefined ? undefined : decoded.baseCap[i] === NULL_CAP ? null : decoded.baseCap[i];
    if (cap !== r.cap) baseCapMismatch++;
  }
  if (preFzp.length !== decoded.count) baseCapMismatch += Math.abs(decoded.count - preFzp.length);
  c['scenario.v18.basecap_mismatch'] = baseCapMismatch;

  // V17: the decoded hostable flags against this step's own option tops before the caps, which the
  // payload does not carry.
  let hostableMismatch = 0;
  let hostableBaseMismatch = 0;
  for (let i = 0; i < n; i++) {
    const ok = decoded.eligible[i] === 1;
    const units = decoded.existingUnits[i];
    const h = ok && decoded.envelopeStories[i] >= 1 && grossTop[i] > units;
    const hb = ok && decoded.baseStories[i] >= 1 && grossBaseTop[i] > units;
    if (decoded.hostable[i] !== (h ? 1 : 0)) hostableMismatch++;
    if (decoded.hostableBase[i] !== (hb ? 1 : 0)) hostableBaseMismatch++;
  }
  c['scenario.hostable_mismatch'] = hostableMismatch;
  c['scenario.hostable_base_mismatch'] = hostableBaseMismatch;

  // V18: hostable_base per panel roll year (`.<y>`), and for each panel year y after the first,
  // paired with the previous *panel* year p (so a missing roll year is spanned, never skipped):
  // the parcels with a row in both p and y (`.<y>.both_rows`), and their hostable_base count in p
  // (`.<y>.both_prev`) and in y (`.<y>.both`). The year-on-year stability bound compares the
  // latter two, so parcels entering or leaving the panel (mini's lots with 2024 and 2025 rows
  // only) do not count as flips; V18 fails a pair with no shared parcel.
  const hostableByYear = await db.all<{ y: number; n: number }>(
    `SELECT roll_year y, count(*) FILTER (WHERE hostable_base)::INTEGER n FROM scenario_panel
     GROUP BY roll_year ORDER BY roll_year`
  );
  for (const r of hostableByYear) c[`scenario.panel.hostable_base.${r.y}`] = r.n;
  const hostableBoth = await db.all<{ y: number; rows: number; prev: number; cur: number }>(
    `WITH yrs AS (
       SELECT roll_year y, lag(roll_year) OVER (ORDER BY roll_year) p
       FROM (SELECT DISTINCT roll_year FROM scenario_panel)
     )
     SELECT yrs.y, count(*)::INTEGER AS rows,
            count(*) FILTER (WHERE a.hostable_base)::INTEGER AS prev,
            count(*) FILTER (WHERE b.hostable_base)::INTEGER AS cur
     FROM yrs
     JOIN scenario_panel b ON b.roll_year = yrs.y
     JOIN scenario_panel a ON a.mapblklot = b.mapblklot AND a.roll_year = yrs.p
     GROUP BY yrs.y ORDER BY yrs.y`
  );
  const both = new Map(hostableBoth.map((r) => [r.y, r]));
  for (const { y } of hostableByYear.slice(1)) {
    c[`scenario.panel.hostable_base.${y}.both_rows`] = both.get(y)?.rows ?? 0;
    c[`scenario.panel.hostable_base.${y}.both_prev`] = both.get(y)?.prev ?? 0;
    c[`scenario.panel.hostable_base.${y}.both`] = both.get(y)?.cur ?? 0;
  }

  // The hostable shares of the cap rules are V30's (quality.sd.zoning.*), which replace the old
  // ad hoc 10% warning (spec §4.10; RA1: the 10% fail share generalises ruling A9).
  warnings.push(
    `scenario: density caps unverified for ${UNVERIFIED_DISTRICTS.join(', ')} (no cap); ` +
      `tier-4 cap rules cover split ${capRuleAll.split} parcels (${zoning.split.length} ` +
      `hostable), generic NC ${capRuleAll.genericNc} (${zoning.genericNc.length} hostable), ` +
      `unlisted ${c['scenario.density_cap.rule.unlisted']}`
  );

  // ---- T14: report every scenario-data rule once, after the T11 rows (spec §4.12) ----
  // sd.roll.floor-area-missing also fires on each no-row parcel (spec §4.5 step 5), which has no
  // panel row: add them to the rule's single SQL tally row (fired and of each + n), with their
  // `<mapblklot>` sample ids, before the SQL tallies are reported.
  if (noRow.length > 0) {
    await db.run(
      `UPDATE quality_tally SET fired = fired + ${noRow.length}, "of" = "of" + ${noRow.length}
       WHERE rule_id = 'sd.roll.floor-area-missing'`
    );
    await db.run(
      `INSERT INTO quality_sample VALUES ${noRow
        .map((id) => `('sd.roll.floor-area-missing', ${sqlStr(id)})`)
        .join(', ')}`
    );
  }
  // sd.parcels.clip-yield-loss: a clipped lot that keeps nearly all its area should keep its
  // homes. The most homes of its options at or below the envelope (before the cap) on the original
  // outline come from the same record, with the original rings and their area.
  const clipRows: ClipYieldRow[] = [];
  for (const [id, o] of await readClippedOriginals(db)) {
    const i = p.index.get(id);
    if (i === undefined) continue;
    const view = scenarioRecordOf(p, i, rows[i].rec);
    const env = p.envelopeStories[i];
    clipRows.push(
      clipYieldRow({
        id,
        keptShare: o.keptShare,
        clippedTop: grossTop[i],
        envelopeStories: env,
        originalTopAt: () => {
          const opts = candidatesOf(
            { ...view, polygon: o.polygon, areaM2: ringsAreaM2(o.polygon) },
            fnv1a32(id)
          );
          let top = 0;
          for (const op of opts) if (op.stories <= env) top = Math.max(top, op.homes);
          return top;
        }
      })
    );
  }
  recordQuality(a.buildCounts, 'sd.parcels.clip-yield-loss', clipYieldLoss(clipRows));
  await recordSqlQuality(db, 'scenario-data', a.buildCounts);
  recordQuality(a.buildCounts, 'sd.roll.no-row', { fired: noRow.length, of: n, sample: noRow });
  recordQuality(a.buildCounts, 'sd.landuse.none-with-units', {
    fired: noneWithUnits.length,
    of: n,
    sample: noneWithUnits
  });
  const hostable = c['scenario.hostable'];
  recordQuality(a.buildCounts, 'sd.zoning.split-code', {
    fired: zoning.split.length,
    of: hostable,
    sample: zoning.split
  });
  recordQuality(a.buildCounts, 'sd.zoning.generic-nc', {
    fired: zoning.genericNc.length,
    of: hostable,
    sample: zoning.genericNc
  });
  recordQuality(a.buildCounts, 'sd.zoning.named-no-cap', {
    fired: zoning.namedNoCap.length,
    of: hostable,
    sample: zoning.namedNoCap
  });
  recordQuality(a.buildCounts, 'sd.zoning.unlisted', {
    fired: zoning.unlisted.length,
    of: hostable,
    sample: zoning.unlisted
  });
  recordQuality(a.buildCounts, 'sd.zoning.c2-floor-approx', {
    fired: zoning.c2Floor.length,
    of: hostable,
    sample: zoning.c2Floor
  });
  recordQuality(a.buildCounts, 'sd.zoning.m1-floor-approx', {
    fired: zoning.m1Floor.length,
    of: hostable,
    sample: zoning.m1Floor
  });
  recordQuality(a.buildCounts, 'sd.zoning.rc4-vanness-approx', {
    fired: zoning.rc4VanNess.length,
    of: hostable,
    sample: zoning.rc4VanNess
  });
  recordQuality(a.buildCounts, 'sd.zoning.missing', {
    fired: zoning.missing.length,
    of: hostable,
    sample: zoning.missing
  });

  const sqlCounts = await db.all<{ key: string; value: number }>(
    `SELECT key, value FROM report_counts WHERE key LIKE 'scenario.%' ORDER BY key`
  );
  const counts = Object.fromEntries([
    ...sqlCounts.map((r): [string, number] => [r.key, r.value]),
    ...Object.entries(c).sort(([x], [y]) => cmp(x, y))
  ]);
  return { counts, warnings, candidates };
}
