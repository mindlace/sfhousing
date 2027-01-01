/** Holds made sizes to what they are made from: nothing invented, left out or given twice. */
import type { z } from 'zod';
import { thingKey } from '../group/things';
import { wholeJobs } from '../history/whole-jobs';
import { lotsOf } from './case-of-work';
import {
  jobSizeSchema,
  lotShapeSchema,
  projectSizeSchema,
  spreadsSchema,
  thingSizeSchema,
  type Amount,
  type JobSize,
  type ThingSize
} from './form';
import { besidePlans, flagsBeside } from './projects';
import type { Sizes } from './read';
import { planningFigures, type SizeSources } from './spreads';

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);

const isSized = (things: SizeSources['history']['things'], key: string): boolean =>
  ['building', 'demolition'].includes(things.get(key)?.thing.values.kind ?? '');

/** What the ids of a size may name. */
export interface Named {
  figures: ReadonlySet<string>;
  lots: ReadonlySet<string>;
  hand: ReadonlySet<string>;
  /** The buildings and demolitions, each of which has a form. */
  sized: ReadonlySet<string>;
}
export function namedIn(
  from: Pick<SizeSources, 'history' | 'rolls' | 'shapes'>,
  hand: string[]
): Named {
  const { things } = from.history;
  return {
    figures: new Set([...things.values()].flatMap((s) => s.figures.map((f) => f.id))),
    lots: new Set([
      ...from.rolls.keys(),
      ...from.shapes.keys(),
      ...[...things.values()].flatMap(lotsOf)
    ]),
    hand: new Set(hand),
    sized: new Set([...things.keys()].filter((key) => isSized(things, key)))
  };
}
function isNamed(id: string, { figures, lots, hand, sized }: Named): boolean {
  if (id.startsWith('lot:')) return lots.has(id.slice('lot:'.length));
  if (id.startsWith('form:')) return sized.has(id.slice('form:'.length));
  return figures.has(id) || hand.has(id);
}

const amountsOfThing = (t: ThingSize): Amount[] =>
  [t.total, t.parking, ...Object.values(t.byUse)].filter((a) => a !== null);
const movedOf = (j: JobSize): Amount[] => j.moved.flatMap((m) => m.amount ?? []);
const amountsOfJob = (j: JobSize): Amount[] => [
  ...Object.values(j.added),
  ...Object.values(j.removed),
  ...movedOf(j)
];

/** The faults of a row against its form, a line each. */
function formFaults<T>(id: string, row: T, schema: z.ZodType<T>): string[] {
  const parsed = schema.safeParse(row);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${id}: ${i.message}`);
}
const strangers = (id: string, amounts: Amount[], named: Named): string[] =>
  [...new Set(amounts.flatMap((a) => a.from))]
    .filter((from) => !isNamed(from, named))
    .map((from) => `${id}: is from ${from}, which no input holds`);

/** Every building and demolition once, and nothing else. */
function thingFaults(sizes: Sizes, { things }: SizeSources['history']): string[] {
  const missing = [...things.keys()].filter(
    (key) => isSized(things, key) && !sizes.things.has(key)
  );
  const rows = [...sizes.things.values()];
  return [
    ...missing.map((key) => `${key}: left out`),
    ...rows.flatMap(({ thing, sameAs }) => {
      if (!isSized(things, thing)) return [`${thing}: no building or demolition of the history`];
      if (sameAs === undefined) return [];
      const other = sizes.things.get(sameAs);
      return other && other.sameAs === undefined
        ? []
        : [`${thing}: repeats ${sameAs}, which has no size of its own`];
    })
  ];
}

/** Every permit of every job in one size, and nothing else. */
function jobFaults(sizes: Sizes, { things, projects }: SizeSources['history']): string[] {
  const wanted = new Set(wholeJobs(projects, things).flatMap((j) => j.permits));
  const held = new Map<string, string>();
  const faults = sizes.jobs.flatMap(({ id, permits }) => [
    ...(permits.includes(id) ? [] : [`${id}: not a permit of its job`]),
    ...permits.flatMap((permit) => {
      const other = held.get(permit);
      held.set(permit, id);
      if (!wanted.has(permit)) return [`${permit}: in no job of the history`];
      return other === undefined ? [] : [`${permit}: in two jobs, ${other} and ${id}`];
    })
  ]);
  const missing = [...wanted].filter((permit) => !held.has(permit));
  return [...faults, ...missing.map((permit) => `permit:${permit}: its job is left out`)];
}

const isPlannings = ({ source, basis = source }: Amount): boolean => basis.startsWith('planning');

/**
 * No case gives out more than its figure, before or after the work, over its live buildings, jobs
 * and demolitions and its project. A plan given up is no part of what others get.
 */
function caseFaults(sizes: Sizes, { things }: SizeSources['history']): string[] {
  const caseOf = new Map<string, string>();
  for (const s of things.values())
    if (s.thing.values.kind === 'planning-case')
      for (const f of s.figures) caseOf.set(f.id, thingKey(s.thing.about));
  const given = { before: new Map<string, number[]>(), after: new Map<string, number[]>() };
  const give = (side: 'before' | 'after', amounts: Amount[]): void => {
    for (const a of amounts.filter(isPlannings)) {
      const name = caseOf.get(a.from[0]);
      if (name !== undefined)
        given[side].set(name, [...(given[side].get(name) ?? []), a.squareFeet]);
    }
  };
  for (const t of sizes.things.values())
    if (t.total && things.get(t.thing)?.thing.values.state !== 'ended') give(t.side, [t.total]);
  for (const j of sizes.jobs.filter(({ notCounted }) => notCounted === undefined)) {
    give('after', [...Object.values(j.added), ...movedOf(j)]);
    give('before', Object.values(j.removed));
  }
  for (const p of sizes.projects.values()) {
    give('after', Object.values(p.after));
    give('before', Object.values(p.before));
  }
  return (['before', 'after'] as const).flatMap((side) =>
    [...given[side]].flatMap(([name, amounts]) => {
      const own = planningFigures(things.get(name)!, side).filter((f) => f.use !== 'parking');
      const [whole, out] = [sum(own.map((f) => f.squareFeet)), sum(amounts)];
      // 1 square foot of rounding a size.
      return out > whole + amounts.length
        ? [`${name}: ${Math.round(out)} given out of its ${whole} square feet ${side} the work`]
        : [];
    })
  );
}

/** No lot's floor on the roll or by its shape is two live buildings' whole. */
function lotFaults(sizes: Sizes, { things }: SizeSources['history']): string[] {
  const held = new Map<string, string>();
  return [...sizes.things.values()].flatMap(({ thing, side, total }) => {
    const isWhole =
      side === 'after' &&
      (total?.source === 'roll' || total?.source === 'shape') &&
      things.get(thing)?.thing.values.state !== 'ended';
    if (!isWhole) return [];
    return total.from.flatMap((lot) => {
      const other = held.get(lot);
      held.set(lot, thing);
      return other === undefined ? [] : [`${lot}: its floor is given to ${other} and ${thing}`];
    });
  });
}

/** Each plan says so where a building since, or a later plan of the sizes, is on a lot of it. */
function planFaults(sizes: Sizes, { things }: SizeSources['history']): string[] {
  const rows = [...sizes.projects.values()].filter((p) => things.has(`case:${p.case}`));
  const beside = besidePlans(rows, things);
  return rows.flatMap((row) => {
    const { buildings, later } = beside(row);
    return flagsBeside({ buildings, later })
      .filter((flag) => !row.flags.includes(flag))
      .map((flag) => {
        const other = flag === 'built-on-lot' ? buildings[0] : `the later ${later[0].project}`;
        return `${row.project}: ${other} is on its lot too, and it has no flag of it`;
      });
  });
}

/** What is wrong with the sizes, a line each; none when all is right. */
export function traceAgainst(
  sizes: Sizes,
  history: SizeSources['history'],
  named: Named
): string[] {
  const things = [...sizes.things.values()];
  const projects = [...sizes.projects.values()];
  return [
    ...things.flatMap((t) => formFaults(t.thing, t, thingSizeSchema)),
    ...sizes.jobs.flatMap((j) => formFaults(`permit:${j.id}`, j, jobSizeSchema)),
    ...projects.flatMap((p) => formFaults(p.project, p, projectSizeSchema)),
    ...[...sizes.lots.values()].flatMap((l) => formFaults(`lot:${l.lot}`, l, lotShapeSchema)),
    ...formFaults('spreads', sizes.spreads, spreadsSchema),
    ...things.flatMap((t) => strangers(t.thing, amountsOfThing(t), named)),
    ...sizes.jobs.flatMap((j) => strangers(`permit:${j.id}`, amountsOfJob(j), named)),
    ...projects.flatMap((p) =>
      strangers(p.project, [...Object.values(p.after), ...Object.values(p.before)], named)
    ),
    ...thingFaults(sizes, history),
    ...jobFaults(sizes, history),
    ...caseFaults(sizes, history),
    ...lotFaults(sizes, history),
    ...planFaults(sizes, history)
  ];
}
