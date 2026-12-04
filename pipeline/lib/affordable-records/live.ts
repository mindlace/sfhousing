/**
 * The live records check: R1's builder over the locked City lists, the shared cache's raw pages,
 * the live enrichment files and the newest live build's projects (its `AFF:` projects left out),
 * as the projects step builds them.
 *
 * CLI: npx tsx pipeline/lib/affordable-records/live.ts [--projects <projects.json>]
 *        [--out <records.json>]
 * Prints the report section with the design column, the joins each record took and the M3
 * recount; writes the records when --out is given. Exit 1 on a failure of the check (a BuildError's
 * message, else the stack), 2 when it cannot run.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import {
  parseAffordableLinks,
  type AffordableLink
} from '../../enrichment/affordable-links-schema';
import { parseMohcdReports } from '../../enrichment/mohcd-reports-schema';
import { parseStaffReports, type StaffSource } from '../../enrichment/staff-reports-schema';
import { asOfFromLock } from '../../project-records/parse';
import { BuildError } from '../build-error';
import { sharedCache } from '../cache-root';
import { stateApplicationOf } from '../fzp-cal/rounds';
import { readLock } from '../lock';
import { buildAffordableRecords, mohcdSourceId } from './build';
import { PIPELINE_SOURCE, PORTFOLIO_SOURCE } from './city-lists';
import { AFFORDABLE_ENRICHMENT, cityListDay, readAffordableRaw } from './read';
import { affordableRecordsReport } from './report';
import type { AffordableRecord, AffordableRecordsReport, BuildCtx } from './types';

const ROOT = resolve(import.meta.dirname, '../../..');
const LOCK = join(ROOT, 'pipeline/sources.lock.json');
const OUT = join(ROOT, 'pipeline/out');
const PROJECTS = 'scenarios/fzp/projects.json';
const MOHCD_DATASET = 'mohcd-reports';
const STAFF_DATASET = 'staff-reports';

/** The design's M3 figure: City-backed stacks that carry State housing money. */
const M3_DESIGN = 'about 18 of 31';
/** A staff report source that is State housing money: HCD's, AHSC or MHP (Task 10's reading). */
const STATE_HOUSING = /\b(HCD|AHSC|MHP)\b/i;

/** The newest live build's projects file: a version under pipeline/out that is no fixture. */
export function newestLiveProjects(outDir: string = OUT): string | null {
  if (!existsSync(outDir)) return null;
  const builds = readdirSync(outDir)
    .filter((v) => !v.startsWith('fixture-') && existsSync(join(outDir, v, PROJECTS)))
    .sort(
      (a, b) =>
        statSync(join(outDir, b, PROJECTS)).mtimeMs - statSync(join(outDir, a, PROJECTS)).mtimeMs
    );
  return builds.length ? join(outDir, builds[0], PROJECTS) : null;
}

const stateKey = (application: string): string => `state:${stateApplicationOf(application)}`;

function linked(a: string, b: string, links: readonly AffordableLink[]): boolean {
  return links.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
}

/**
 * Each record's joined sources and how each joined: the City's pipeline row seeds it; a source a
 * link pairs with the record joined by link; a MOHCD source whose page prints the record's own
 * name, where the report lists the record as joined by name, by name; any other by lot or address
 * (the builder does not say which). A MOHCD source names its entry (`mohcdSourceId`), and
 * `entryNames` gives that entry's printed name by source id.
 */
export function joinLines(
  records: readonly AffordableRecord[],
  report: AffordableRecordsReport,
  links: readonly AffordableLink[],
  entryNames: ReadonlyMap<string, string>
): string[] {
  const byName = new Set(report.joinedByName.map((j) => j.id));
  const out: string[] = [];
  for (const r of records) {
    const parts = r.sources.map((s) => {
      if (s.dataset === PIPELINE_SOURCE) return `City pipeline ${s.id} (seed)`;
      if (s.dataset === PORTFOLIO_SOURCE) {
        const label = `portfolio ${s.id}`;
        if (r.id === `AFF:${s.id}`) return `${label} (seed)`;
        return linked(`AFF:${s.id}`, r.id, links) ? `${label} (link)` : `${label} (lot or address)`;
      }
      if (s.dataset === MOHCD_DATASET) {
        const name = entryNames.get(s.id);
        if (name === undefined) return `MOHCD ${s.id} (lot or address)`;
        if (linked(`mohcd:${name}`, r.id, links)) return `MOHCD ${s.id} '${name}' (link)`;
        if (name.trim() === r.name.trim() && byName.has(r.id)) {
          return `MOHCD ${s.id} '${name}' (name)`;
        }
        return `MOHCD ${s.id} '${name}' (lot or address)`;
      }
      const label = `${s.dataset} ${s.id}`;
      return linked(stateKey(s.id), r.id, links) ? `${label} (link)` : `${label} (lot or address)`;
    });
    const projectLink = links.some(
      (l) =>
        (l.a === r.id && l.b.startsWith('project:')) || (l.b === r.id && l.a.startsWith('project:'))
    );
    const inFlight =
      r.inFlightId === null
        ? 'no in-flight project'
        : `in flight ${r.inFlightId}${projectLink ? ' (a project link names one)' : ''}`;
    out.push(`${r.id} ${r.name}: ${inFlight}; ${parts.join('; ')}`);
  }
  return out;
}

/** City-backed records with a staff report, and those of them carrying State housing money. */
export function m3Recount(
  records: readonly AffordableRecord[],
  staffSources: ReadonlyMap<string, StaffSource[]>
): { backed: number; withState: number } {
  const isState = (s: StaffSource): boolean =>
    STATE_HOUSING.test(s.name) || STATE_HOUSING.test(s.note ?? '');
  const backed = records.filter((r) => r.cityCapital === true);
  const withState = backed.filter((r) =>
    r.sources
      .filter((s) => s.dataset === STAFF_DATASET)
      .some((s) => (staffSources.get(s.id) ?? []).some(isState))
  );
  return { backed: backed.length, withState: withState.length };
}

/** The arguments: each flag known and given once with a value; no positional argument. */
export function parseArgs(args: readonly string[]): { projects?: string; out?: string } | null {
  const known = new Set(['--projects', '--out']);
  const o: { projects?: string; out?: string } = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!known.has(flag) || value === undefined || value.startsWith('--')) return null;
    const key = flag === '--projects' ? 'projects' : 'out';
    if (o[key] !== undefined) return null;
    o[key] = value;
  }
  return o;
}

/** The live check over the given projects: the printed lines; `--out` writes the records. */
function runLive(projects: InFlightProject[], projectsPath: string, out?: string): string[] {
  const lock = readLock(LOCK);
  const raw = readAffordableRaw({
    lock,
    rawDir: sharedCache().raw,
    byName: false,
    enrichmentDir: AFFORDABLE_ENRICHMENT.live,
    projects
  });
  const ctx: BuildCtx = { asOf: asOfFromLock(lock), listDay: cityListDay(lock), fixture: false };
  const { records, report } = buildAffordableRecords(raw, ctx);
  const links = parseAffordableLinks(raw.links, 'affordable-links.json').links;
  const mohcd = parseMohcdReports(raw.mohcdReports, 'mohcd-reports.json');
  const staff = parseStaffReports(raw.staffReports, 'staff-reports.json');
  const entryNames = new Map(mohcd.entries.map((e) => [mohcdSourceId(e), e.project]));
  const staffSources = new Map(
    staff.entries.map((e) => [e.application, [...e.construction, ...e.permanent]])
  );
  const m3 = m3Recount(records, staffSources);
  if (out !== undefined) writeFileSync(out, JSON.stringify(records, null, 2) + '\n');
  return [
    `Projects: ${projectsPath} (${projects.length} projects, AFF: left out)`,
    '',
    ...affordableRecordsReport(report, ctx),
    '',
    `M3 recount: ${m3.withState} of ${m3.backed} City-backed records with a staff report carry State housing money (HCD, AHSC or MHP) (design ${M3_DESIGN})`,
    '',
    `Joins (${records.length} records)`,
    ...joinLines(records, report, links, entryNames)
  ];
}

/**
 * The CLI: 2 when it cannot run (bad arguments, no live build, an unreadable projects file); 1 on
 * any failure of the check itself, a BuildError with its message, anything else with its stack;
 * else 0. `run` and `outDir` are for tests.
 */
export function main(args: string[], run: typeof runLive = runLive, outDir: string = OUT): number {
  const parsed = parseArgs(args);
  if (parsed === null) {
    console.error('usage: live.ts [--projects <projects.json>] [--out <records.json>]');
    return 2;
  }
  const projectsPath = parsed.projects ?? newestLiveProjects(outDir);
  if (projectsPath === null || !existsSync(projectsPath)) {
    console.error(
      projectsPath === null
        ? `no live build under ${outDir}: run npm run pipeline -- build, or pass --projects`
        : `${projectsPath}: no such file`
    );
    return 2;
  }
  let projects: InFlightProject[];
  try {
    const file = JSON.parse(readFileSync(projectsPath, 'utf8')) as { projects?: unknown };
    if (!Array.isArray(file.projects)) throw new Error('no projects array');
    projects = (file.projects as InFlightProject[]).filter((p) => !p.id.startsWith('AFF:'));
  } catch (e) {
    console.error(`${projectsPath}: ${(e as Error).message}`);
    return 2;
  }
  try {
    console.log(run(projects, projectsPath, parsed.out).join('\n'));
    return 0;
  } catch (e) {
    console.error(e instanceof BuildError ? e.message : ((e as Error).stack ?? String(e)));
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
