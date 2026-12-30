import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { rawPath, readLock, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import { buildIndex, thingKey } from '../group/things';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import type { Claim, DerivedItem, When } from '../lib/claim';
import { csvCannotRun, streamCsv } from '../lib/csv';
import { allClaims } from '../lib/evidence';
import { readBucket, type FileEntry } from '../lib/store';
import { parseAreaFigure, WORK_USES } from '../lib/uses';
import { readLotRows } from '../lots/file';
import { LOT_SOURCES } from '../lots/key';
import { lotFile, mapLot } from '../lots/map';
import { readLots } from '../lots/run';
import { readDowntownPlan, readOfficeAllocations } from '../readers/office-lists';
import { readHandFile } from './hand-file';
import { projectsDir, type ProjectsFolder } from './output';
import { readAllSummaries } from './projects-step';
import { readProjectsManifest, readThingsManifest } from './store';
import type { ThingSummary } from './summary';
import { wholeJobs, type WholeJob } from './whole-jobs';

/**
 * Outside checks of the history's floor area: the Downtown Plan's office buildings, the largest
 * jobs, and buildings that stand with no completed day. Each only reports: nothing is written into
 * the record.
 */

/** The report's years and sizes that are checked. */
const PLAN_YEARS = [2005, 2009];
const PLAN_SQUARE_FEET = 100_000;
/** How far from the report's size the history's may be. */
const WITHIN = 0.25;
/** The jobs ranked are those with an event of this year or later. */
const JOBS_SINCE = 2005;
/** What is written by hand of each plan row checked. No key covers it. */
export const PLAN_CHECK_PATH = 'reference/known/downtown-plan-check.json';
const ROLL_SOURCE = 'datasf-assessor-roll';
/** What says a building was finished. */
const FINISHED = ['permit-completed', 'certificate', 'first-certificate', 'final-certificate'];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const yearOfWhen = (w: When): number => ('day' in w ? Number(w.day.slice(0, 4)) : w.year);

const summariesOf = (dataDir: string): Map<string, ThingSummary> =>
  readAllSummaries(dataDir, readThingsManifest(dataDir).files);

function projectFolder(dataDir: string, folder: ProjectsFolder): DerivedItem[] {
  const files: FileEntry[] = readProjectsManifest(dataDir).files[folder];
  const dir = join(projectsDir(dataDir), folder);
  return files.flatMap((entry) => readBucket(dir, entry) as DerivedItem[]);
}

/** The claims about the things named, by one pass of the evidence. */
function claimsAbout(dataDir: string, keys: ReadonlySet<string>): Claim[] {
  const out: Claim[] = [];
  if (keys.size === 0) return out;
  for (const c of allClaims(dataDir)) if (keys.has(thingKey(c.about))) out.push(c);
  return out;
}

/** The address of each thing named, chosen as the grouping chooses it; '' for none. */
export function addressesOf(dataDir: string, keys: ReadonlySet<string>): Map<string, string> {
  const { things } = buildIndex(claimsAbout(dataDir, keys), readLots(dataDir));
  return new Map([...keys].map((key) => [key, things.get(key)?.address ?? '']));
}

/** What one record named for a plan row states of the size the report gives. */
export interface PlanPart {
  thing: string;
  /** Whether the history holds it. */
  held: boolean;
  stated: number | null;
  /** Which floor area that is; null with no size. */
  basis: 'office added or converted' | 'office after' | 'whole after' | null;
}

/**
 * The size of a row's case: what was approved for it, which no record of the building shows built.
 */
export interface ApprovedSize {
  case: string;
  squareFeet: number;
  record: 'the office allocation' | "Planning's floor area";
}

export interface PlanCheckRow {
  name: string;
  year: number;
  squareFeet: number;
  things: PlanPart[];
  /** Read where no part states a size; null otherwise, and where the case states none. */
  approved: ApprovedSize | null;
  /** The parts' sizes together, else the approved size; null with neither. */
  stated: number | null;
  /** Only when every part states a size, or the case's is read. */
  within: boolean;
  why: string | null;
}

/**
 * The office floor area the work of an alteration adds or converts to offices, never what stays
 * nor what it converts from offices, which has a side of its own.
 * Two sources may word one area, one as added and one as converted: of the sources' own sums the
 * largest counts. null where none states any.
 */
function officeMade(s: ThingSummary): number | null {
  const bySource = new Map<string, number>();
  for (const f of s.figures) {
    const area = parseAreaFigure(f.values.figure);
    if (area?.use !== 'office' || (area.side !== 'added' && area.side !== 'converted')) continue;
    const claimed = JSON.parse(f.values.claimed ?? '[]') as { claim: string }[];
    const sources = new Set(claimed.map((c) => c.claim.split('#')[0]));
    for (const source of sources.size > 0 ? sources : [''])
      bySource.set(source, (bySource.get(source) ?? 0) + f.figures.value);
  }
  return Math.max(0, ...bySource.values()) || null;
}

/**
 * The size of a new building: its offices after the work where stated, else the whole, parking
 * left out, as the sum of its uses or the size with no use given, whichever is more.
 */
function newSize(s: ThingSummary): Pick<PlanPart, 'stated' | 'basis'> {
  let [office, known, unknown] = [0, 0, 0];
  for (const f of s.figures) {
    const area = parseAreaFigure(f.values.figure);
    if (area?.side !== 'after' || area.use === 'parking') continue;
    if (area.use === 'office') office += f.figures.value;
    if (area.use === 'unknown') unknown += f.figures.value;
    else known += f.figures.value;
  }
  if (office > 0) return { stated: office, basis: 'office after' };
  const whole = Math.max(known, unknown);
  return whole > 0 ? { stated: whole, basis: 'whole after' } : { stated: null, basis: null };
}

/** A record's part of a row's size, judged by its kind. */
function planPart(thing: string, s: ThingSummary | undefined): PlanPart {
  if (!s) return { thing, held: false, stated: null, basis: null };
  const { kind } = s.thing.values;
  if (kind !== 'alteration' && kind !== 'space-alteration')
    return { thing, held: true, ...newSize(s) };
  const stated = officeMade(s);
  return { thing, held: true, stated, basis: stated ? 'office added or converted' : null };
}

/**
 * The offices a case holds: its entries on the City's list of the office limit together, else
 * Planning's floor area after the work.
 */
function approvedSize(id: string, s: ThingSummary | undefined): ApprovedSize | null {
  const of = (figure: string): number[] =>
    (s?.figures ?? []).filter((f) => f.values.figure === figure).map((f) => f.figures.value);
  const allocated = of('officeAllocated').reduce((sum, n) => sum + n, 0);
  if (allocated > 0) return { case: id, squareFeet: allocated, record: 'the office allocation' };
  const planned = Math.max(0, ...of('floorAreaAfter:office'));
  return planned > 0 ? { case: id, squareFeet: planned, record: "Planning's floor area" } : null;
}

const planEntry = z.strictObject({
  /** The row's address and year, as the plan prints them. */
  address: z.string().min(1),
  year: z.number().int(),
  /**
   * The permits or buildings that put its offices up (`permit:<id>`), whose sizes are added up, so
   * each once; none where the City has no permit.
   */
  things: z.array(z.string().min(1)).superRefine((things, ctx) => {
    for (const thing of new Set(things.filter((t, i) => things.indexOf(t) < i)))
      ctx.addIssue({ code: 'custom', message: `${thing}: named twice` });
  }),
  /** The planning case that approved it, read where no record states a size; null for none. */
  case: z.string().startsWith('case:').nullable(),
  /** Why the history's size is not within a quarter of the report's. */
  why: z.string().min(1).nullable()
});

const rowName = (r: { address: string; year: number }): string => `${r.address}, ${r.year}`;

/** The hand-written entry of each row, by its name; CannotRun unless they match one to one. */
function planEntries(
  repoRoot: string,
  rows: { address: string; year: number }[]
): Map<string, z.infer<typeof planEntry>> {
  const entries = readHandFile(repoRoot, PLAN_CHECK_PATH, 'rows', planEntry, rowName);
  const out = new Map(entries.map((e) => [rowName(e), e]));
  const names = new Set(rows.map(rowName));
  const faults = [
    ...[...names].filter((n) => !out.has(n)).map((n) => `no entry for ${n}`),
    ...[...out.keys()]
      .filter((n) => !names.has(n))
      .map((n) => `${n} is no row of the plan that is checked`)
  ];
  if (faults.length > 0) throw new CannotRun(`${PLAN_CHECK_PATH}: ${faults.join('; ')}`);
  return out;
}

/**
 * Every office building of 100,000 square feet or more the report completes in 2005 to 2009.
 * `things` is the history's things where the caller has read them.
 */
export function downtownPlanCheck(
  repoRoot: string,
  dataDir: string,
  things: ReadonlyMap<string, ThingSummary> = summariesOf(dataDir)
): PlanCheckRow[] {
  const rows = readDowntownPlan(repoRoot).offices.filter(
    (r) => r.year >= PLAN_YEARS[0] && r.year <= PLAN_YEARS[1] && r.squareFeet >= PLAN_SQUARE_FEET
  );
  const entries = planEntries(repoRoot, rows);
  return rows.map((row) => {
    const { project, year, squareFeet } = row;
    const entry = entries.get(rowName(row))!;
    const parts = entry.things.map((t) => planPart(t, things.get(t)));
    const sized = parts.filter((p) => p.stated !== null);
    const built = sized.length > 0 ? sized.reduce((sum, p) => sum + p.stated!, 0) : null;
    const approved =
      built === null && entry.case !== null
        ? approvedSize(entry.case, things.get(entry.case))
        : null;
    const stated = built ?? approved?.squareFeet ?? null;
    return {
      name: project,
      year,
      squareFeet,
      things: parts,
      approved,
      stated,
      within:
        stated !== null &&
        (approved !== null || sized.length === parts.length) &&
        Math.abs(stated - squareFeet) <= WITHIN * squareFeet,
      why: entry.why
    };
  });
}

export interface LargeJob {
  projects: string[];
  permits: string[];
  counted: string;
  state: string;
  /** The largest change of floor area any of its permits states; null when none states one. */
  squareFeet: number | null;
  /** The largest cost any of its permits gives, revised before estimated; never a sum. */
  cost: number | null;
  /** What each of its permits states, as `wholeJobs` gives it. */
  areas: WholeJob['areas'];
}

/** The cost each claim of a permit gives, at its largest, by thing key. */
function costsOf(claims: Claim[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of claims) {
    const cost = c.figures.revisedCost || c.figures.estimatedCost;
    const key = thingKey(c.about);
    if (cost && cost > (out.get(key) ?? 0)) out.set(key, cost);
  }
  return out;
}

export interface LargestJobs {
  /** Those that state a change of floor area, the largest first, then by cost. */
  largest: LargeJob[];
  /** Those that state none, the costliest first. */
  unsized: LargeJob[];
  /** The jobs since 2005 in neither list. */
  neither: number;
  /** The jobs none of whose permits has a dated event, so of no known year. */
  undated: number;
}

/**
 * The jobs of floor area and use since 2005: the `top` by stated change, then by cost, and the
 * `top` costliest of those that state no change.
 */
export function largestJobs(dataDir: string, top: number): LargestJobs {
  const things = summariesOf(dataDir);
  const yearsOf = (id: string): number[] =>
    things
      .get(`permit:${id}`)!
      .events.flatMap((e) => (e.when === null ? [] : [yearOfWhen(e.when)]));
  const all = wholeJobs(projectFolder(dataDir, 'projects'), things).map((job) => ({
    job,
    years: job.permits.flatMap(yearsOf)
  }));
  const jobs = all.filter((j) => j.years.some((y) => y >= JOBS_SINCE)).map((j) => j.job);
  const keys = new Set(jobs.flatMap((j) => j.permits.map((id) => `permit:${id}`)));
  const costs = costsOf(claimsAbout(dataDir, keys));
  const ranked = jobs
    .map(({ projects, permits, counted, state, areas }) => ({
      projects,
      permits,
      counted,
      state,
      squareFeet: Math.max(0, ...areas.map((a) => a.changed)) || null,
      cost: Math.max(0, ...permits.map((id) => costs.get(`permit:${id}`) ?? 0)) || null,
      areas
    }))
    .sort(
      (a, b) =>
        (b.squareFeet ?? 0) - (a.squareFeet ?? 0) ||
        (b.cost ?? 0) - (a.cost ?? 0) ||
        cmp(a.permits[0], b.permits[0])
    );
  const largest = ranked.filter((j) => j.squareFeet !== null).slice(0, top);
  const unsized = ranked.filter((j) => j.squareFeet === null).slice(0, top);
  return {
    largest,
    unsized,
    neither: ranked.length - largest.length - unsized.length,
    undated: all.filter((j) => j.years.length === 0).length
  };
}

export interface MissingCompletion {
  thing: string;
  address: string;
  /**
   * The strongest that holds: a row of the office list names the record; the roll has its floor;
   * or a row names only a case, whose project the record is in, which may be of another building.
   */
  why: 'office-list-complete' | 'on-the-roll' | 'office-list-by-case';
  /** The year the source shows it standing from. */
  since: number;
  rollSquareFeet: number | null;
  /** Its lots today: two records on one lot share the roll's square feet. */
  lots: string[];
  /** Lot -> its square feet on the roll, for each of them that has any. */
  floors: Record<string, number>;
  /** The finished buildings on its lots, whose floor the source may mean. */
  delivered: { thing: string; completed: number | null }[];
  /** Another record listed on one of its lots replaced it, as the history tells it. */
  replaced: boolean;
}

/** What could not be judged: the buildings by reason, and the office rows. */
export interface Unjudged {
  noDay: number;
  noLot: number;
  noRollRow: number;
  noYearBuilt: number;
  /** The office list's complete rows that reach no record the history holds. */
  rowsWithNoRecord: number;
}

interface Open {
  key: string;
  lots: string[];
  /** The year it was first heard of, by its permit's filing where it has one. */
  filed: number;
}

const hasWorkSpace = (s: ThingSummary): boolean =>
  (s.thing.values.usesAfter ?? '').split(',').some((u) => (WORK_USES as string[]).includes(u)) ||
  s.figures.some((f) => {
    const area = parseAreaFigure(f.values.figure);
    return (
      area?.side === 'after' &&
      (WORK_USES as readonly string[]).includes(area.use) &&
      f.figures.value > 0
    );
  });

const isFinished = (s: ThingSummary): boolean =>
  s.events.some((e) => FINISHED.includes(e.values.event));
const lotsOf = (s: ThingSummary): string[] =>
  s.thing.values.lots ? s.thing.values.lots.split(',') : [];

/**
 * Open buildings with work space and no completed day or certificate, and how many of them have no
 * dated event, so that no source can be held against them.
 */
function openBuildings(things: ReadonlyMap<string, ThingSummary>): {
  open: Open[];
  noDay: number;
} {
  const out: Open[] = [];
  let noDay = 0;
  for (const [key, s] of things) {
    const { kind, state } = s.thing.values;
    if (kind !== 'building' || state !== 'open' || !hasWorkSpace(s)) continue;
    if (isFinished(s)) continue;
    const filedFirst = s.events.filter((e) => e.values.event === 'permit-filed');
    const years = (filedFirst.length > 0 ? filedFirst : s.events).flatMap((e) =>
      e.when ? [yearOfWhen(e.when)] : []
    );
    if (years.length === 0) noDay++;
    else out.push({ key, lots: lotsOf(s), filed: Math.min(...years) });
  }
  return { open: out, noDay };
}

/** Lot -> the finished buildings on it, by key. */
function deliveredByLot(
  things: ReadonlyMap<string, ThingSummary>
): Map<string, MissingCompletion['delivered']> {
  const out = new Map<string, MissingCompletion['delivered']>();
  for (const [thing, s] of things) {
    const { kind, state } = s.thing.values;
    if (kind !== 'building' || !(state === 'delivered' || isFinished(s))) continue;
    const years = s.events.flatMap((e) =>
      FINISHED.includes(e.values.event) && e.when ? [yearOfWhen(e.when)] : []
    );
    const completed = years.length > 0 ? Math.max(...years) : null;
    for (const lot of lotsOf(s)) out.set(lot, [...(out.get(lot) ?? []), { thing, completed }]);
  }
  return out;
}

/**
 * Thing key -> the year the office limit's list calls it complete, of the records its rows name by
 * permit, and apart of every record in the project of a case, where a row names no permit. A row
 * with no year of completion stands at the year the list was updated.
 */
function officeListComplete(
  repoRoot: string,
  dataDir: string,
  things: ReadonlyMap<string, ThingSummary>
): { named: Map<string, number>; byCase: Map<string, number>; noRecord: number } {
  const projectOf = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const { about, link } of projectFolder(dataDir, 'members')) {
    const key = thingKey(about);
    projectOf.set(key, link!.id);
    members.set(link!.id, [...(members.get(link!.id) ?? []), key]);
  }
  const { document, statuses } = readOfficeAllocations(repoRoot);
  const [named, byCase] = [new Map<string, number>(), new Map<string, number>()];
  let noRecord = 0;
  for (const s of statuses) {
    if (s.status !== 'complete') continue;
    const year =
      s.completed.length > 0 ? Math.max(...s.completed) : Number(document.updated.slice(0, 4));
    const caseKey = s.caseId === null ? null : thingKey({ type: 'case', id: s.caseId });
    const keys =
      s.permits.length > 0
        ? s.permits.map((id) => thingKey({ type: 'permit', id }))
        : (members.get(projectOf.get(caseKey ?? '') ?? '') ?? []);
    if (!keys.some((key) => things.has(key))) noRecord++;
    const out = s.permits.length > 0 ? named : byCase;
    for (const key of keys) out.set(key, Math.max(year, out.get(key) ?? 0));
  }
  return { named, byCase, noRecord };
}

/**
 * Of the records listed, those that another listed one on a shared lot replaced: by the order of
 * their projects, or, within one project, the earlier first heard of day of a pair the grouping
 * calls replaced.
 */
function replacedOf(
  dataDir: string,
  things: ReadonlyMap<string, ThingSummary>,
  listed: { thing: string; lots: string[] }[]
): Set<string> {
  const projectOf = new Map(
    projectFolder(dataDir, 'members').map((m) => [thingKey(m.about), m.link!.id])
  );
  const projects = new Map(projectFolder(dataDir, 'projects').map((p) => [p.about.id, p.values]));
  /** The day it was first heard of; '' with no day. */
  const dayOf = (key: string): string =>
    /\d{4}-\d{2}-\d{2}$/.exec(things.get(key)!.thing.values.firstHeardOf ?? '')?.[0] ?? '';
  const replaces = (later: string, earlier: string): boolean => {
    const [a, b] = [projectOf.get(earlier), projectOf.get(later)];
    if (a === undefined || b === undefined) return false;
    if (a !== b) return (JSON.parse(projects.get(a)?.replacedBy ?? '[]') as string[]).includes(b);
    const within = JSON.parse(projects.get(a)?.replacedWithin ?? '[]') as string[][];
    const [from, to] = [dayOf(earlier), dayOf(later)];
    return (
      from !== '' &&
      to !== '' &&
      from < to &&
      within.some((pair) => pair.includes(earlier) && pair.includes(later))
    );
  };
  return new Set(
    listed
      .filter((m) =>
        listed.some((o) => o.lots.some((l) => m.lots.includes(l)) && replaces(o.thing, m.thing))
      )
      .map((m) => m.thing)
  );
}

/** One lot on the latest roll that has it. */
interface RollLot {
  roll: number;
  floor: number;
  /** The latest year built of its parcels with floor area; 0 when the roll gives none. */
  built: number;
}

function lockedSource(lock: Lock, id: string, rawDir: string): LockEntry {
  const entry = lock.sources.find((s) => s.id === id);
  if (!entry || entry.files.some((f) => !existsSync(rawPath(rawDir, f))))
    throw new CannotRun(`${id}: not in the raw cache; run npm run pipeline -- fetch --restore`);
  return entry;
}

const ROLL_COLUMNS = ['closed_roll_year', 'parcel_number', 'year_property_built', 'property_area'];

/** The assessor's roll of the lots named, a condominium's parcels summed onto its land lot. */
async function rollOf(
  repoRoot: string,
  rawDir: string,
  lots: ReadonlySet<string>
): Promise<Map<string, RollLot>> {
  const lock = readLock(join(repoRoot, BUILD_LOCK_PATH));
  const roll = lockedSource(lock, ROLL_SOURCE, rawDir);
  const parcels = lockedSource(lock, LOT_SOURCES.rows, rawDir);
  const file = lotFile(await readLotRows(parcels, rawDir), []);
  const currentOf = new Map<string, string>();
  const out = new Map<string, RollLot>();
  for (const f of roll.files) {
    let at: number[] | null = null;
    await streamCsv(rawPath(rawDir, f), (fields, i) => {
      if (i === 0) {
        at = ROLL_COLUMNS.map((c) => fields.indexOf(c));
        if (at.includes(-1)) throw new CannotRun(`${roll.id}: ${f.name} lacks a column`);
        return;
      }
      const [year, parcel, built, area] = at!.map((k) => fields[k] ?? '');
      if (parcel === '') return;
      let lot = currentOf.get(parcel);
      if (lot === undefined) currentOf.set(parcel, (lot = mapLot(parcel, file).current));
      if (!lots.has(lot)) return;
      let held = out.get(lot);
      if (held && held.roll > Number(year)) return;
      if (!held || held.roll < Number(year))
        out.set(lot, (held = { roll: Number(year), floor: 0, built: 0 }));
      const floor = Number(area);
      if (!(floor > 0)) return;
      held.floor += floor;
      held.built = Math.max(held.built, Number(built));
    }).catch(csvCannotRun(roll.id, f.name));
  }
  return out;
}

/**
 * Buildings with work space and no completed day or certificate that another source shows
 * standing: the office limit's list calls it or its case complete, or the assessor's roll has
 * floor area on its lots, built in or after the year it was filed. Those no source could be held
 * against are counted.
 */
export async function missingCompletions(o: {
  dataDir: string;
  repoRoot: string;
  rawDir: string;
}): Promise<{ missing: MissingCompletion[]; unjudged: Unjudged }> {
  const things = summariesOf(o.dataDir);
  const { open, noDay } = openBuildings(things);
  const listed = officeListComplete(o.repoRoot, o.dataDir, things);
  const roll =
    open.length > 0
      ? await rollOf(o.repoRoot, o.rawDir, new Set(open.flatMap((b) => b.lots)))
      : new Map<string, RollLot>();
  const delivered = deliveredByLot(things);
  const unjudged = {
    noDay,
    noLot: 0,
    noRollRow: 0,
    noYearBuilt: 0,
    rowsWithNoRecord: listed.noRecord
  };

  const found: Omit<MissingCompletion, 'address' | 'replaced'>[] = [];
  for (const { key, lots, filed } of open) {
    const rows = lots.flatMap((lot) => roll.get(lot) ?? []);
    const floor = rows.reduce((sum, r) => sum + r.floor, 0);
    const built = Math.max(0, ...rows.map((r) => r.built));
    const shown: [MissingCompletion['why'], number | undefined][] = [
      ['office-list-complete', listed.named.get(key)],
      ['on-the-roll', floor > 0 ? built : undefined],
      ['office-list-by-case', listed.byCase.get(key)]
    ];
    const source = shown.find(([, year]) => year !== undefined && year >= filed);
    if (!source) {
      if (lots.length === 0) unjudged.noLot++;
      else if (rows.length === 0) unjudged.noRollRow++;
      else if (floor > 0 && built === 0) unjudged.noYearBuilt++;
      continue;
    }
    const floors = Object.fromEntries(
      lots.flatMap((lot) => {
        const held = roll.get(lot)?.floor ?? 0;
        return held > 0 ? [[lot, Math.round(held)]] : [];
      })
    );
    const beside = new Map(
      lots.flatMap((lot) => delivered.get(lot) ?? []).map((d) => [d.thing, d])
    );
    found.push({
      thing: key,
      why: source[0],
      since: source[1]!,
      rollSquareFeet: floor > 0 ? Math.round(floor) : null,
      lots,
      floors,
      delivered: [...beside.values()].sort((a, b) => cmp(a.thing, b.thing))
    });
  }
  const addresses = addressesOf(o.dataDir, new Set(found.map((m) => m.thing)));
  const replaced = replacedOf(o.dataDir, things, found);
  const missing = found
    .map(({ thing, ...rest }) => ({
      thing,
      address: addresses.get(thing)!,
      ...rest,
      replaced: replaced.has(thing)
    }))
    .sort((a, b) => (b.rollSquareFeet ?? 0) - (a.rollSquareFeet ?? 0) || cmp(a.thing, b.thing));
  return { missing, unjudged };
}
