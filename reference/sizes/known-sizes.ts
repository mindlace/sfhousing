/** `sizes known`: the made sizes against what is known of them, with the hand sizes left out. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { downtownPlanCheck, type PlanCheckRow } from '../history/area-check';
import { readLargeJobs, type LargeJobReading } from '../history/large-jobs';
import type { ThingSummary } from '../history/summary';
import { wholeJobs } from '../history/whole-jobs';
import { USES } from '../lib/uses';
import type { Amount, ByUse, JobSize, SizeClass, SizeSource } from './form';
import { keyOf } from './job-work';
import type { Sizes } from './read';
import { classOf } from './spreads';
import { cleanOf, readAllSources, reportsBy, sizesFrom, spreadsFrom, type At } from './step';

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const feet = (n: number): string => Math.round(n).toLocaleString('en-US');
const within = (n: number, { low, high }: Pick<Amount, 'low' | 'high'>): boolean =>
  low <= n && n <= high;

/** Several sizes as one: a plain sum, since those of one job or building err together. */
type Summed = Pick<Amount, 'squareFeet' | 'low' | 'high'>;
const summed = (of: Summed[]): Summed | null =>
  of.length === 0
    ? null
    : {
        squareFeet: sum(of.map((a) => a.squareFeet)),
        low: sum(of.map((a) => a.low)),
        high: sum(of.map((a) => a.high))
      };

const LARGE_BUILDINGS = 'reference/known/large-buildings.json';
const known = z.object({
  use: z.string(),
  squareFeet: z.number(),
  measure: z.string(),
  document: z.string()
});
const largeBuildings = z.object({
  buildings: z.array(
    z.object({
      thing: z.string(),
      usesAfter: z.array(z.string()),
      sizes: z.array(known).min(1)
    })
  )
});
export type LargeBuilding = z.infer<typeof largeBuildings>['buildings'][number];
export const readLargeBuildings = (repoRoot: string): LargeBuilding[] =>
  largeBuildings.parse(JSON.parse(readFileSync(join(repoRoot, LARGE_BUILDINGS), 'utf8'))).buildings;

export interface BuildingKnown {
  thing: string;
  made: Summed | null;
  source: SizeSource[];
  /** The uses that have floor, and those that its documents name. */
  uses: string[];
  usesKnown: string[];
  usesRight: boolean;
  /** The sizes its documents give that `made` is held to, and whether one is in the low and high. */
  known: number[];
  inside: boolean;
}

const usesIn = (of: ByUse): string[] =>
  Object.entries(of).flatMap(([use, a]) => (a.squareFeet > 0 ? [use] : []));
const inOrder = (uses: string[]): string[] =>
  [...USES, 'unknown'].filter((use) => uses.includes(use));

/** What a job makes: floor added, and floor put to another use. */
const madeBy = (job: JobSize): [use: string, amount: Amount][] => [
  ...Object.entries(job.added),
  ...job.moved.flatMap((m): [string, Amount][] => (m.amount ? [[m.to, m.amount]] : []))
];

/**
 * A new building against each size of the whole. An alteration is held to what its documents call
 * net new, where they do, and its uses need only be among those that stand after it.
 */
export function buildingKnown(read: LargeBuilding, sizes: Sizes): BuildingKnown {
  const thing = sizes.things.get(read.thing);
  const own = thing?.sameAs ? sizes.things.get(thing.sameAs) : thing;
  const job = sizes.jobs.find((j) => j.permits.some((id) => keyOf(id) === read.thing));
  const made = job ? madeBy(job) : [];
  const amounts = own ? (own.total ? [own.total] : []) : made.map(([, a]) => a);
  const uses = inOrder(own ? usesIn(own.byUse) : [...new Set(made.map(([use]) => use))]);
  const usesKnown = inOrder(read.usesAfter);
  const isWhole = read.sizes.filter((s) => s.use === 'whole');
  const isNew = read.sizes.filter((s) => s.measure === 'net new');
  const held = !own && isNew.length > 0 ? isNew : isWhole;
  const all = summed(amounts);
  return {
    thing: read.thing,
    made: all,
    source: [...new Set(amounts.map((a) => a.source))],
    uses,
    usesKnown,
    usesRight: own
      ? uses.join() === usesKnown.join()
      : uses.length > 0 && uses.every((use) => usesKnown.includes(use)),
    known: held.map((s) => s.squareFeet),
    inside: all !== null && held.some((s) => within(s.squareFeet, all))
  };
}

/** Within this share a made size is the one that was read. */
const NEAR = 0.1;
export interface JobKnown {
  list: LargeJobReading['list'];
  rank: number;
  counted: string;
  /** What the reading settles: square feet, 0 where no source states any, null where it settles none. */
  read: number | null;
  /** Of what the job adds, takes away and puts to another use, the sum nearest to it. */
  made: Summed | null;
  right: boolean;
  /** Whether what was read is in the low and high. */
  inside: boolean;
}
/**
 * A job of the 200 against its reading: the square feet that were found right, or else the ones
 * that the reader gives in their place. `stated` is the largest change that the history has a
 * permit of the job state, which is what the reader was asked of. Where that is right and nothing is
 * stated, a size is right only while it is none that the sizes call stated.
 */
export function jobKnown(read: LargeJobReading, stated: number, sizes: Sizes): JobKnown {
  const job = sizes.jobs.find((j) => j.permits.includes(read.counted));
  const right = read.squareFeet === 'yes' ? stated : read.squareFeetRight;
  const row = { list: read.list, rank: read.rank, counted: read.counted, read: right };
  const [added, removed, moved] = job
    ? [
        Object.values(job.added),
        Object.values(job.removed),
        job.moved.flatMap((m) => m.amount ?? [])
      ]
    : [[], [], []];
  if (right === null) return { ...row, made: null, right: false, inside: false };
  if (right === 0) {
    const isStated = [...added, ...removed, ...moved].some((a) => a.mark === 'stated');
    return { ...row, made: null, right: !isStated, inside: !isStated };
  }
  const sums = [added, removed, moved, [...added, ...moved]].flatMap((of) => summed(of) ?? []);
  const apart = (a: Summed): number => Math.abs(a.squareFeet - right);
  const [made = null] = sums.sort((a, b) => apart(a) - apart(b));
  return {
    ...row,
    made,
    right: made !== null && apart(made) <= NEAR * right,
    inside: made !== null && within(right, made)
  };
}

export interface HeldOut {
  class: SizeClass;
  source: SizeSource;
  /** The buildings that this source sizes with Planning hidden. */
  n: number;
  inside: number;
  /** Of them, those that the spreads were not measured on. */
  apart: number;
  apartInside: number;
}
/**
 * The finished buildings that Planning's own figure sizes, each with its size from the next source:
 * how many of the figures lie in its low and high.
 */
export function heldOut(
  shown: Sizes,
  hidden: Sizes,
  things: ReadonlyMap<string, ThingSummary>,
  measuredOn: ReadonlySet<string>
): { rows: HeldOut[]; unsized: Record<SizeClass, number> } {
  const rows = new Map<string, HeldOut>();
  const unsized: Record<SizeClass, number> = { 'homes-only': 0, other: 0 };
  for (const { thing, side, total } of shown.things.values()) {
    const { state, usesAfter = '' } = things.get(thing)!.thing.values;
    if (side !== 'after' || state !== 'delivered' || total?.source !== 'planning') continue;
    const of = classOf(usesAfter.split(',').filter(Boolean));
    const next = hidden.things.get(thing)!.total;
    if (!next) {
      unsized[of]++;
      continue;
    }
    const name = `${of} ${next.source}`;
    const none = { n: 0, inside: 0, apart: 0, apartInside: 0 };
    const row = rows.get(name) ?? { class: of, source: next.source, ...none };
    const isInside = Number(within(total.squareFeet, next));
    const isApart = Number(!measuredOn.has(thing));
    row.n++;
    row.inside += isInside;
    row.apart += isApart;
    row.apartInside += isApart * isInside;
    rows.set(name, row);
  }
  const names = [...rows.keys()].sort();
  return { rows: names.map((name) => rows.get(name)!), unsized };
}

export interface PlanKnown {
  name: string;
  year: number;
  /** Square feet of offices: the plan's, the history's and the made ones. */
  plan: number;
  history: number | null;
  /** The history has no size of what was built: `history` is what the City approved. */
  approved: boolean;
  made: Summed | null;
}
/** The offices of a row of the Downtown Plan's list, by the records that it is held to. */
export function planKnown(row: PlanCheckRow, sizes: Sizes): PlanKnown {
  const offices = row.things.flatMap(({ thing }): Summed[] => {
    const size = sizes.things.get(thing);
    const own = size?.sameAs ? sizes.things.get(size.sameAs) : size;
    if (own) return [own.byUse.office ?? own.total].filter((a) => a !== null);
    const job = sizes.jobs.find((j) => j.permits.some((id) => keyOf(id) === thing));
    return job ? madeBy(job).flatMap(([use, a]) => (use === 'office' ? [a] : [])) : [];
  });
  return {
    name: row.name,
    year: row.year,
    plan: row.squareFeet,
    history: row.stated,
    approved: row.approved !== null,
    made: summed(offices)
  };
}

export interface KnownReport {
  buildings: BuildingKnown[];
  jobs: JobKnown[];
  heldOut: ReturnType<typeof heldOut>;
  plan: PlanKnown[];
  energy: { thing: string; made: number; reports: number[]; far: boolean }[];
}

export function knownSizes(at: At): KnownReport {
  const from = readAllSources(at);
  const clean = cleanOf(from);
  const spreads = spreadsFrom(from, clean);
  const { things, projects } = from.things.history;
  const shown = sizesFrom(from, spreads);
  const hidden = sizesFrom(from, spreads, { hide: 'planning' });
  const reportsOf = reportsBy(from.things);
  const stated = new Map(
    wholeJobs(projects, things).flatMap((j) => {
      const most = Math.max(0, ...j.areas.map((a) => a.changed));
      return j.permits.map((id) => [id, most] as const);
    })
  );
  return {
    buildings: readLargeBuildings(at.repoRoot).map((b) => buildingKnown(b, shown)),
    jobs: readLargeJobs(at.repoRoot).map((j) => jobKnown(j, stated.get(j.counted) ?? 0, shown)),
    heldOut: heldOut(shown, hidden, things, new Set(clean.map((c) => c.thing))),
    plan: downtownPlanCheck(at.repoRoot, at.dataDir, things).map((r) => planKnown(r, shown)),
    energy: [...shown.things.values()].flatMap((t) => {
      const reports = t.total ? reportsOf(t.thing).map((f) => f.squareFeet) : [];
      if (reports.length === 0) return [];
      const far = t.flags.includes('energy-far');
      return [{ thing: t.thing, made: t.total!.squareFeet, reports, far }];
    })
  };
}

const rangeText = (a: Summed | null): string =>
  a === null ? 'none' : `${feet(a.squareFeet)} (${feet(a.low)} to ${feet(a.high)})`;
const share = (part: number, all: number): string =>
  all === 0 ? '-' : `${((100 * part) / all).toFixed(1)}%`;
const offBy = (made: number | null, plan: number): string =>
  made === null ? '-' : share(Math.abs(made - plan), plan);

export function linesOfKnown({ buildings, jobs, heldOut, plan, energy }: KnownReport): string[] {
  const settled = jobs.filter((j) => j.read !== null);
  const count = <T>(of: T[], is: (x: T) => boolean): number => of.filter(is).length;
  const classes = ['homes-only', 'other'] as const;
  return [
    `large buildings ${buildings.length}: uses right ${count(buildings, (b) => b.usesRight)},` +
      ` a known size inside the low and high ${count(buildings, (b) => b.inside)}`,
    ...buildings.map(
      (b) =>
        `  ${b.thing} ${b.inside ? 'inside' : 'MISS'}: ${rangeText(b.made)} by ` +
        `${b.source.join(', ') || '-'}, known ${b.known.map(feet).join(', ')}; uses ` +
        (b.usesRight ? b.uses.join() : `${b.uses.join() || 'none'}, known ${b.usesKnown.join()}`)
    ),
    `jobs read ${jobs.length}: settled by the reading ${settled.length}, right` +
      ` ${count(settled, (j) => j.right)}, inside the low and high ${count(settled, (j) => j.inside)}`,
    ...settled
      .filter((j) => !j.right)
      .map(
        (j) =>
          `  ${j.list} ${j.rank} permit:${j.counted}${j.inside ? ' inside' : ''}: ` +
          `${rangeText(j.made)}, read ${feet(j.read!)}`
      ),
    'with Planning hidden, its figures inside the low and high:',
    ...classes.flatMap((of) => {
      const own = heldOut.rows.filter((r) => r.class === of);
      const line = (name: string, rows: HeldOut[]): string => {
        const all = (key: 'n' | 'inside' | 'apart' | 'apartInside'): number =>
          sum(rows.map((r) => r[key]));
        return (
          `  ${of} ${name}: ${all('inside')} of ${all('n')} ${share(all('inside'), all('n'))};` +
          ` of those not measured on ${all('apartInside')} of ${all('apart')}` +
          ` ${share(all('apartInside'), all('apart'))}`
        );
      };
      return [
        line('all', own),
        ...own.map((r) => line(`by ${r.source}`, [r])),
        `  ${of} with no other source: ${heldOut.unsized[of]}`
      ];
    }),
    `the Downtown Plan's offices ${plan.length}:`,
    ...plan.map(
      (p) =>
        `  ${p.year} ${p.name}: plan ${feet(p.plan)}; sizes ${rangeText(p.made)}, off ` +
        `${offBy(p.made?.squareFeet ?? null, p.plan)}; history ` +
        `${p.history === null ? 'none' : feet(p.history)}${p.approved ? ' as approved' : ''}, ` +
        `off ${offBy(p.history, p.plan)}`
    ),
    `buildings with an energy report ${energy.length}: far from it ${count(energy, (e) => e.far)}`,
    ...energy
      .filter((e) => e.far)
      .sort((a, b) => b.made - a.made)
      .map((e) => `  ${e.thing}: ${feet(e.made)}, reports ${e.reports.map(feet).join(', ')}`)
  ];
}
