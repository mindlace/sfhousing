// `npx tsx scripts/band-projects.ts <datasetDir> [--stories <4|7|12|20|999>] [--json]` (ruling
// closing-26): the record's projects of one height band by kind, 100% affordable and other, with
// each kind's count and median homes. The band's projects are the ones the record check's line
// `homes per project ≤ N stories` takes its target from (`recordTargets`,
// pipeline/lib/building-records.ts): new-construction permits of `permits.parquet` issued in the
// targets' window, not superseded, of 10 or more homes, their proposed stories in the band.
//
// A project is 100% affordable when its primary Planning record proposes affordable homes for at
// least 95% of its homes (the pipeline's affordable cohort, `startCohort`), or when one of its lots
// is a lot of a new-construction record on the City's or the State's list of 100% affordable
// projects (`buildAffordableRecords`, over the shared cache's locked City lists, as
// pipeline/lib/affordable-records/live.ts builds them). Every other project is `other`; `by`
// says which source classed it, `no count` where there is no Planning count of its homes.
//
// Reads the dataset's derived cache (`pipeline/.cache/derived/<version>/`: permits.parquet,
// project-histories.json, record-targets.json) and its projects.json. Exit 1 when the band's count
// or median differs from record-targets.json's (the script and the line disagree), 2 when it
// cannot run. Changes nothing.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCohort, type StartCohort } from '../pipeline/lib/affordable-cohort';
import { buildAffordableRecords } from '../pipeline/lib/affordable-records/build';
import {
  AFFORDABLE_ENRICHMENT,
  cityListDay,
  readAffordableRaw
} from '../pipeline/lib/affordable-records/read';
import {
  PROJECT_MIN_HOMES,
  RECORD_TARGETS_JSON,
  type RecordTargets
} from '../pipeline/lib/building-records';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { HEIGHT_BANDS, bandIndex } from '../pipeline/lib/fzp-cal/height-time';
import type { PermitRow } from '../pipeline/lib/fzp-cal/types';
import { readLock } from '../pipeline/lib/lock';
import { isoToDay, median } from '../pipeline/project-records/multiphase';
import { asOfFromLock } from '../pipeline/project-records/parse';
import { readPermits } from '../pipeline/steps/calibration';
import type { InFlightProject } from '../src/lib/timelapse/projects';
import type { Day, ProjectHistory, ProjectHistoriesFile } from '../src/lib/timelapse/types';

const ROOT = resolve(import.meta.dirname, '..');
const PERMITS_PARQUET = 'permits.parquet';

export type BandKind = 'affordable' | 'other';
/** What classed a row: its Planning count, the affordable list, both, or neither. */
export type ClassedBy = 'planning' | 'list' | 'both' | 'no count';

export interface BandRow {
  permit: string;
  project: string | null;
  stories: number;
  homes: number;
  kind: BandKind;
  by: ClassedBy;
  /** The pipeline's cohort of the project's primary Planning record. */
  planning: StartCohort;
}

export interface KindCount {
  n: number;
  /** Median homes; null with no row. */
  median: number | null;
}

export interface BandProjects {
  /** The band's stories, lowest and highest (the highest band's 999 is any). */
  stories: [number, number];
  rows: BandRow[];
  all: KindCount;
  affordable: KindCount;
  other: KindCount;
}

const countOf = (homes: number[]): KindCount => ({ n: homes.length, median: median(homes) });

/**
 * The band ending at `upTo` stories (a `HEIGHT_BANDS` edge): the permits issued in `window`, not
 * superseded, of `PROJECT_MIN_HOMES` or more homes with their proposed stories in the band, each
 * classed by its project's primary Planning record (`histories`, by id) and by whether a lot of it
 * is in `affordableLots`. Rows in permit order as given.
 */
export function bandProjects(
  permits: readonly PermitRow[],
  histories: readonly ProjectHistory[],
  affordableLots: ReadonlySet<string>,
  [from, to]: [Day, Day],
  upTo: number
): BandProjects {
  const band = HEIGHT_BANDS.indexOf(upTo as (typeof HEIGHT_BANDS)[number]);
  if (band < 0) throw new Error(`band-projects: ${upTo} is no height band's edge`);
  const byId = new Map(histories.map((h) => [h.id, h]));
  const rows: BandRow[] = [];
  for (const p of permits) {
    if (p.superseded === true || p.issued_day === null) continue;
    if (p.issued_day < from || p.issued_day > to) continue;
    if (p.proposed_stories === null || p.proposed_stories < 1) continue;
    if (p.proposed_units === null || p.proposed_units < PROJECT_MIN_HOMES) continue;
    if (bandIndex(HEIGHT_BANDS, p.proposed_stories) !== band) continue;
    const h = p.project_id === null ? undefined : byId.get(p.project_id);
    const planning = startCohort(h?.planningProposed ?? null);
    const listed = p.parcel_ids.some((l) => affordableLots.has(l));
    const counted = planning === 'affordable' || planning === 'private';
    const affordable = planning === 'affordable' || listed;
    const by: ClassedBy =
      planning === 'affordable' && listed
        ? 'both'
        : listed
          ? 'list'
          : counted
            ? 'planning'
            : 'no count';
    rows.push({
      permit: p.permit_number ?? '',
      project: p.project_id,
      stories: p.proposed_stories,
      homes: p.proposed_units,
      kind: affordable ? 'affordable' : 'other',
      by,
      planning
    });
  }
  const homes = (k?: BandKind) =>
    rows.filter((r) => k === undefined || r.kind === k).map((r) => r.homes);
  return {
    stories: [band === 0 ? 1 : HEIGHT_BANDS[band - 1] + 1, upTo],
    rows,
    all: countOf(homes()),
    affordable: countOf(homes('affordable')),
    other: countOf(homes('other'))
  };
}

export interface BandArgs {
  dir: string;
  upTo: number;
  json: boolean;
}

/** The arguments: one dataset directory, `--stories` a height band's edge, `--json`. */
export function parseArgs(argv: readonly string[]): BandArgs | null {
  let dir: string | undefined;
  let upTo = 12;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--stories') {
      const v = Number(argv[++i]);
      if (!HEIGHT_BANDS.includes(v as (typeof HEIGHT_BANDS)[number])) return null;
      upTo = v;
    } else if (a.startsWith('--') || dir !== undefined) return null;
    else dir = a;
  }
  return dir === undefined ? null : { dir, upTo, json };
}

/** The lots of the new-construction records on the City's and the State's affordable lists. */
function affordableListLots(datasetDir: string): Set<string> {
  const file = JSON.parse(
    readFileSync(join(datasetDir, 'scenarios/fzp/projects.json'), 'utf8')
  ) as { projects: InFlightProject[] };
  const lock = readLock(join(ROOT, 'pipeline/sources.lock.json'));
  const raw = readAffordableRaw({
    lock,
    rawDir: sharedCache().raw,
    byName: false,
    enrichmentDir: AFFORDABLE_ENRICHMENT.live,
    projects: file.projects.filter((p) => !p.id.startsWith('AFF:'))
  });
  const { records } = buildAffordableRecords(raw, {
    asOf: asOfFromLock(lock),
    listDay: cityListDay(lock),
    fixture: false
  });
  return new Set(records.filter((r) => r.newConstruction !== false).flatMap((r) => r.lots));
}

const fmt = (c: KindCount): string => `${c.n}, median ${c.median ?? '—'} homes`;

export async function main(argv: string[]): Promise<0 | 1 | 2> {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(
      'usage: npx tsx scripts/band-projects.ts <datasetDir> [--stories <4|7|12|20|999>] [--json]'
    );
    return 2;
  }
  let b: BandProjects;
  let target: RecordTargets['homesPerProject'][number] | undefined;
  let version: string;
  try {
    version = (
      JSON.parse(readFileSync(join(args.dir, 'manifest.json'), 'utf8')) as {
        datasetVersion: string;
      }
    ).datasetVersion;
    const derived = join(ROOT, 'pipeline/.cache/derived', version);
    const targets = JSON.parse(
      readFileSync(join(derived, RECORD_TARGETS_JSON), 'utf8')
    ) as RecordTargets;
    const hf = JSON.parse(
      readFileSync(join(derived, 'project-histories.json'), 'utf8')
    ) as ProjectHistoriesFile;
    const db = await openDuck();
    let permits: PermitRow[];
    try {
      permits = await readPermits(db, join(derived, PERMITS_PARQUET));
    } finally {
      db.close();
    }
    const window: [Day, Day] = [isoToDay(targets.window[0]), isoToDay(targets.window[1])];
    b = bandProjects(permits, hf.histories, affordableListLots(args.dir), window, args.upTo);
    target = targets.homesPerProject.find((t) => t.upTo === args.upTo);
  } catch (e) {
    console.error(`band-projects: ${(e as Error).message}`);
    return 2;
  }
  const agrees = target !== undefined && target.n === b.all.n && target.stat === b.all.median;
  if (args.json) {
    console.log(JSON.stringify({ datasetVersion: version, target, ...b }, null, 2));
  } else {
    console.log(`Dataset ${version}; permits of ${b.stories[0]} to ${b.stories[1]} stories`);
    for (const r of b.rows) {
      console.log(
        `${r.permit}\t${r.project ?? '—'}\t${r.stories} stories\t${r.homes} homes\t${r.kind}\t${r.by}`
      );
    }
    console.log(`all: ${fmt(b.all)}`);
    console.log(`100% affordable: ${fmt(b.affordable)}`);
    const noCount = b.rows.filter((r) => r.kind === 'other' && r.by === 'no count').length;
    console.log(`other: ${fmt(b.other)} (${noCount} with no Planning count of homes)`);
    console.log(
      target === undefined
        ? 'record-targets.json has no such band'
        : `record-targets.json: ${target.n}, median ${target.stat} homes (${agrees ? 'agrees' : 'differs'})`
    );
  }
  return agrees ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`band-projects: ${(e as Error).message}`);
      process.exitCode = 2;
    }
  );
}
