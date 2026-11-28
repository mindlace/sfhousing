// Re-file links: two filings of one project tied into one. Candidates are pairs of Planning
// projects on one parcel, the earlier still short of construction; a reviewer labels each pair,
// and a label counts only while the records it was made on are unchanged (`inputHash`).
import { createHash } from 'node:crypto';
import type { RecordedSize } from '../../src/lib/timelapse/projects';
import type { Day } from '../../src/lib/timelapse/time';
import type { RefileReview } from '../enrichment/refiles-schema';
import { PLANNING_START } from '../lib/fzp-cal/window';
import { pathwayOf } from './classify';
import { isoToDay } from './multiphase';
import { isoOf } from './parse';
import { clampStages, rawStages } from './stages';
import { DATASET, type LinkedProject, type Prj } from './types';

export interface RefileCandidate {
  earlier: string;
  later: string;
  inputHash: string;
}

export interface RefileLinks {
  tied: Map<string, string>;
  notProjects: Set<string>;
  unreviewed: RefileCandidate[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function record(p: Prj) {
  return {
    address: p.address,
    openDay: p.openDay === null ? null : isoOf(p.openDay),
    status: p.status,
    units: p.unitsProp,
    description: p.description
  };
}

/** What a review was made on: both Planning records' address, open day, status, units and text. */
export function refileHash(earlier: Prj, later: Prj): string {
  return createHash('sha256')
    .update(JSON.stringify([record(earlier), record(later)]))
    .digest('hex');
}

const WINDOW_START = isoToDay(PLANNING_START);

/**
 * A Planning record or permit of the project states more proposed units than the existing units
 * the same record states, an unstated existing count being 0 (refile-links spec, Candidates).
 */
function proposesHome(proj: LinkedProject): boolean {
  const adds = (proposed: number | null, existing: number | null) =>
    proposed !== null && proposed > (existing ?? 0);
  return (
    [...proj.anchors, ...proj.satellites].some((p) => adds(p.unitsProp, p.unitsExist)) ||
    proj.permits.some((p) => adds(p.proposedUnits, p.existingUnits))
  );
}

/**
 * A project's first recorded day (refile-links spec, Candidates and Tying): the earliest day any
 * of its Planning records and permits carries, in any field; null when none carries a day.
 * Planning records are its PRJs (qvu5-m3a2) and their child records (y673-d69b). Review-time
 * (d4jk), completion (j67f) and development-pipeline rows are other datasets and do not count.
 */
export function firstRecordedDay(proj: LinkedProject): Day | null {
  const days: (Day | null)[] = [];
  for (const p of [...proj.anchors, ...proj.satellites]) {
    days.push(p.openDay, p.closeDay, p.decisionDay);
  }
  for (const c of [...proj.children, ...proj.sourceOnlyChildren]) days.push(c.openDay, c.closeDay);
  for (const p of proj.permits) {
    days.push(
      p.statusDay,
      p.filedDay,
      p.issuedDay,
      p.fcdDay,
      p.completedDateDay,
      p.lastActivityDay
    );
  }
  let first: Day | null = null;
  for (const d of days) if (d !== null && (first === null || d < first)) first = d;
  return first;
}

/**
 * Pairs of projects on one parcel that each propose a home and were each first recorded on or
 * after PLANNING_START, the later first recorded strictly after the earlier, the earlier short of
 * construction (refile-links spec, Candidates).
 */
export function refileCandidates(projects: readonly LinkedProject[]): RefileCandidate[] {
  interface Entry {
    proj: LinkedProject;
    primary: Prj;
    first: Day;
    started: boolean;
  }
  const byParcel = new Map<string, Entry[]>();
  for (const proj of projects) {
    if (proj.primary === null || !proposesHome(proj)) continue;
    const first = firstRecordedDay(proj);
    if (first === null || first < WINDOW_START) continue;
    const entered = clampStages(rawStages(proj, pathwayOf(proj))).entered;
    const entry: Entry = {
      proj,
      primary: proj.primary,
      first,
      started: entered.construction !== undefined || entered.complete !== undefined
    };
    for (const parcel of proj.parcelIds) {
      const list = byParcel.get(parcel);
      if (list) list.push(entry);
      else byParcel.set(parcel, [entry]);
    }
  }
  const found = new Map<string, RefileCandidate>();
  for (const list of byParcel.values()) {
    for (const a of list) {
      for (const b of list) {
        if (a === b || a.primary.recordId === b.primary.recordId) continue;
        if (!(a.first < b.first) || a.started) continue;
        const bAnchors = new Set(b.proj.anchors.map((x) => x.recordId));
        if (a.proj.anchors.some((x) => bAnchors.has(x.recordId))) continue;
        const key = `${a.proj.id}\n${b.proj.id}`;
        if (found.has(key)) continue;
        found.set(key, {
          earlier: a.proj.id,
          later: b.proj.id,
          inputHash: refileHash(a.primary, b.primary)
        });
      }
    }
  }
  return [...found.values()].sort((x, y) => cmp(x.earlier, y.earlier) || cmp(x.later, y.later));
}

/** The reviews whose (earlier, later, inputHash) is a candidate's. */
export function currentReviews(
  candidates: readonly RefileCandidate[],
  reviews: readonly RefileReview[]
): RefileReview[] {
  const keys = new Set(candidates.map((c) => `${c.earlier}\n${c.later}\n${c.inputHash}`));
  return reviews.filter((r) => keys.has(`${r.earlier}\n${r.later}\n${r.inputHash}`));
}

/** Each chain's project ids, oldest filing first; chains sorted by their last id. */
export function refileChains(tied: ReadonlyMap<string, string>): string[][] {
  const laters = new Set(tied.values());
  const chains: string[][] = [];
  for (const start of [...tied.keys()].sort(cmp)) {
    if (laters.has(start)) continue;
    const chain = [start];
    for (let next = tied.get(start); next !== undefined; next = tied.get(next)) {
      chain.push(next);
    }
    chains.push(chain);
  }
  return chains.sort((x, y) => cmp(x[x.length - 1], y[y.length - 1]));
}

/**
 * Sorts the current reviews into links. A `not-a-project` later id is out of the world, and a
 * refile link touching one is refused (a line in `dropped`). A candidate inside one tied chain
 * needs no review of its own. `reviews` must have passed `parseRefiles`, which enforces one
 * refile per earlier and per later; this function does not.
 */
export function refileLinks(
  candidates: readonly RefileCandidate[],
  reviews: readonly RefileReview[]
): RefileLinks & { dropped: string[] } {
  const current = currentReviews(candidates, reviews);
  const notProjects = new Set<string>();
  for (const r of current) if (r.label === 'not-a-project') notProjects.add(r.later);

  const tied = new Map<string, string>();
  const dropped: string[] = [];
  for (const r of current) {
    if (r.label !== 'refile') continue;
    if (notProjects.has(r.earlier) || notProjects.has(r.later)) {
      dropped.push(
        `refiles: dropped refile ${r.earlier} -> ${r.later}: ` +
          `${notProjects.has(r.later) ? r.later : r.earlier} is not a project`
      );
      continue;
    }
    tied.set(r.earlier, r.later);
  }

  const chainOf = new Map<string, number>();
  refileChains(tied).forEach((chain, i) => chain.forEach((id) => chainOf.set(id, i)));
  const reviewed = new Set(current.map((r) => `${r.earlier}\n${r.later}`));
  const unreviewed = candidates.filter((c) => {
    if (reviewed.has(`${c.earlier}\n${c.later}`)) return false;
    const chain = chainOf.get(c.earlier);
    return chain === undefined || chain !== chainOf.get(c.later);
  });
  return { tied, notProjects, unreviewed, dropped };
}

/** One Planning record as the build report lists it beside a candidate (spec, Counts). */
export interface ReportedRecord {
  /** The project id. */
  project: string;
  /** The project's primary Planning record id. */
  record: string;
  address: string | null;
  /** ISO day. */
  openDay: string | null;
  status: string | null;
  units: number | null;
  description: string | null;
}

/** An unreviewed candidate with both records' fields and the hash a review must carry. */
export interface ReportedCandidate {
  earlier: ReportedRecord;
  later: ReportedRecord;
  inputHash: string;
}

const UNREVIEWED = 'refiles: unreviewed ';

export function reportedRecord(projectId: string, primary: Prj): ReportedRecord {
  return {
    project: projectId,
    record: primary.recordId,
    address: primary.address,
    openDay: primary.openDay === null ? null : isoOf(primary.openDay),
    status: primary.status,
    units: primary.unitsProp,
    description: primary.description
  };
}

/** The build report's line for an unreviewed candidate: the prefix, then its JSON on one line. */
export function unreviewedLine(c: ReportedCandidate): string {
  return UNREVIEWED + JSON.stringify(c);
}

const RECORD_KEYS = ['project', 'record', 'address', 'openDay', 'status', 'units', 'description'];

function isReportedRecord(x: unknown): x is ReportedRecord {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  const text = (v: unknown) => v === null || typeof v === 'string';
  return (
    RECORD_KEYS.every((k) => k in r) &&
    typeof r.project === 'string' &&
    typeof r.record === 'string' &&
    text(r.address) &&
    text(r.openDay) &&
    text(r.status) &&
    (r.units === null || typeof r.units === 'number') &&
    text(r.description)
  );
}

/** The candidate an `unreviewedLine` holds; null for any other warning. */
export function parseUnreviewedLine(line: string): ReportedCandidate | null {
  if (!line.startsWith(UNREVIEWED)) return null;
  let x: unknown;
  try {
    x = JSON.parse(line.slice(UNREVIEWED.length));
  } catch {
    return null;
  }
  if (typeof x !== 'object' || x === null) return null;
  const c = x as Record<string, unknown>;
  if (!isReportedRecord(c.earlier) || !isReportedRecord(c.later)) return null;
  if (typeof c.inputHash !== 'string') return null;
  return { earlier: c.earlier, later: c.later, inputHash: c.inputHash };
}

/**
 * One block per unreviewed candidate in `warnings` whose hash no review now carries (a review
 * with the same earlier, later and inputHash), in report order, then a count line.
 */
export function refilesListing(o: {
  warnings: readonly string[];
  reviews: readonly RefileReview[];
}): string[] {
  const reviewed = new Set(o.reviews.map((r) => `${r.earlier}\n${r.later}\n${r.inputHash}`));
  const show = (v: string | number | null) => (v === null ? '-' : String(v));
  const out: string[] = [];
  let count = 0;
  for (const warning of o.warnings) {
    const c = parseUnreviewedLine(warning);
    if (c === null || reviewed.has(`${c.earlier.project}\n${c.later.project}\n${c.inputHash}`)) {
      continue;
    }
    count++;
    out.push(`${c.earlier.project} -> ${c.later.project}`);
    for (const [name, r] of [
      ['earlier', c.earlier],
      ['later', c.later]
    ] as const) {
      out.push(
        `  ${name} ${r.record} | ${show(r.address)} | opened ${show(r.openDay)} | ` +
          `${show(r.status)} | ${show(r.units)} units`
      );
      out.push(`    ${show(r.description)}`);
    }
    out.push(`  hash ${c.inputHash}`, '');
  }
  out.push(`${count} unreviewed re-file candidate${count === 1 ? '' : 's'}`);
  return out;
}

/** The build report's line for a low-confidence review: its label, both ids and addresses. */
export function lowConfidenceLine(
  r: RefileReview,
  earlierAddress: string | null,
  laterAddress: string | null
): string {
  const at = (a: string | null) => a ?? 'no address';
  return (
    `refiles: low confidence ${r.label} ${r.earlier} (${at(earlierAddress)}) -> ` +
    `${r.later} (${at(laterAddress)})`
  );
}

/**
 * A project's earlier sizes (refile-links spec, In flight): one `refiled` entry per filing it
 * replaced and one `resized` entry for its present filing's size before permit, in order of
 * `until` (stable). Each source is a Planning record. A filing with no count above 0 gives none;
 * undefined when none remain.
 */
export function recordedSizes(o: {
  replaced: readonly {
    units: number | null;
    stories: number | null;
    until: Day;
    recordId: string;
  }[];
  resized: { units: number; until: Day; recordId: string } | null;
}): RecordedSize[] | undefined {
  const dataset = DATASET['datasf-planning-projects'];
  const sizes: RecordedSize[] = [];
  for (const r of o.replaced) {
    if (r.units === null || r.units < 1) continue;
    sizes.push({
      units: r.units,
      stories: r.stories,
      until: r.until,
      change: 'refiled',
      source: { dataset, id: r.recordId }
    });
  }
  if (o.resized !== null && o.resized.units >= 1) {
    sizes.push({
      units: o.resized.units,
      stories: null,
      until: o.resized.until,
      change: 'resized',
      source: { dataset, id: o.resized.recordId }
    });
  }
  sizes.sort((a, b) => a.until - b.until);
  return sizes.length === 0 ? undefined : sizes;
}
