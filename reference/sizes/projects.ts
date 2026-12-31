/** What Planning gives a project with no building yet, and what the shapes give of each lot. */
import type { ThingSummary } from '../history/summary';
import type { Use } from '../lib/uses';
import { lotsOf, movesFloor } from './case-of-work';
import { cmp } from './common';
import { dayOf, filedOn } from './days';
import { idsOfColumns, isFloor } from './demolitions';
import {
  PROJECT_FLAGS,
  type ByUse,
  type LotShape,
  type ProjectFlag,
  type ProjectSize,
  type ShapePiece,
  type Spreads,
  type ThingSize
} from './form';
import { isOne } from './job-told';
import { amountFrom } from './range';
import {
  classOf,
  columnsOf,
  completedOn,
  footprintOf,
  holdersOf,
  type SizeSources
} from './spreads';

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);

/** Planning's floor before and after, of the uses whose two columns are floor or none; null where none changes. */
function changeOf(
  planningCase: ThingSummary,
  spreads: Spreads
): Pick<ProjectSize, 'after' | 'before'> | null {
  const [before, after] = (['before', 'after'] as const).map((s) => columnsOf(planningCase, s));
  const uses = (Object.keys({ ...before, ...after }) as Use[]).filter(
    (use) => isFloor(before[use] ?? 0) && isFloor(after[use] ?? 0)
  );
  if (uses.every((use) => (before[use] ?? 0) === (after[use] ?? 0))) return null;
  const sized = (side: 'before' | 'after', columns: typeof before): ByUse => {
    const own = uses.filter((use) => (columns[use] ?? 0) > 0);
    return Object.fromEntries(
      own.map((use) => [
        use,
        amountFrom({
          value: columns[use]!,
          source: 'planning',
          class: classOf(own),
          spreads,
          from: idsOfColumns(planningCase, side, [use])
        })
      ])
    );
  };
  return { before: sized('before', before), after: sized('after', after) };
}

/** The square feet of Planning's figure after a case's work. */
const floorAfter = (planningCase: ThingSummary): number =>
  sum(Object.values(columnsOf(planningCase, 'after')).filter(isFloor));
const floorOf = (of: ByUse): number => sum(Object.values(of).map((a) => a.squareFeet));

type Plan = Pick<ProjectSize, 'project' | 'case' | 'after'>;
export interface BesidePlan<P extends Plan> {
  /** The live buildings that are open, or were finished after the plan was filed. */
  buildings: string[];
  /** The plans that come later, and are large enough to come in its place. */
  later: P[];
}
/** A later plan of less than this share of the floor is for a part of it: a lobby, or a shop. */
const LEAST_IN_PLACE = 1 / 4;
/**
 * What else is on a lot of a plan's case, by today's lots. A plan is of the day of its approval, or
 * of its filing where it has none; of one day the later is by its filing, else by its number.
 */
export function besidePlans<P extends Plan>(
  plans: P[],
  things: SizeSources['history']['things']
): (plan: P) => BesidePlan<P> {
  const caseOf = (p: Plan): ThingSummary => things.get(`case:${p.case}`)!;
  const filed = (p: Plan): string => filedOn(caseOf(p), 'application-filed') ?? '';
  const dayOfPlan = (p: Plan): string => dayOf(caseOf(p), 'entitlement-approved') ?? filed(p);
  const order = (a: P, b: P): number =>
    cmp(dayOfPlan(a), dayOfPlan(b)) ||
    cmp(filed(a), filed(b)) ||
    cmp(a.case, b.case) ||
    cmp(a.project, b.project);
  const byLot = new Map<string, { buildings: string[]; plans: P[] }>();
  const on = (lot: string) => {
    const held = byLot.get(lot) ?? { buildings: [], plans: [] };
    byLot.set(lot, held);
    return held;
  };
  for (const [key, s] of things)
    if (s.thing.values.kind === 'building' && s.thing.values.state !== 'ended')
      for (const lot of lotsOf(s)) on(lot).buildings.push(key);
  for (const plan of plans) for (const lot of lotsOf(caseOf(plan))) on(lot).plans.push(plan);

  return (plan) => {
    const held = lotsOf(caseOf(plan)).flatMap((lot) => byLot.get(lot) ?? []);
    const isSince = (key: string): boolean => {
      const s = things.get(key)!;
      return s.thing.values.state === 'open' || (completedOn(s) ?? '9999') > filed(plan);
    };
    return {
      buildings: [...new Set(held.flatMap((h) => h.buildings))].filter(isSince),
      later: [...new Set(held.flatMap((h) => h.plans))].filter(
        (p) => order(p, plan) > 0 && floorOf(p.after) >= LEAST_IN_PLACE * floorOf(plan.after)
      )
    };
  };
}

/** The flags of a plan that something else is on a lot of. */
export const flagsBeside = ({ buildings, later }: BesidePlan<Plan>): ProjectFlag[] =>
  PROJECT_FLAGS.filter((f) => (f === 'built-on-lot' ? buildings : later).length > 0);

const inDoubt = (of: ByUse): ByUse =>
  Object.fromEntries(Object.entries(of).map(([use, a]) => [use, { ...a, low: 0 }]));

/** The projects' plans, and those whose floor is a building's or a later plan's: each says whose. */
export interface ProjectSizes {
  kept: ProjectSize[];
  leftOut: ProjectSize[];
}
/**
 * A plan with the floor of a building on one of its lots, by that building's size or its own case's
 * figure, or with that of a later plan there, is that floor and is left out. Beside any other the
 * plan may still be none of the floor to come: nothing says whether the site has room for both.
 */
function withoutRepeats(
  rows: ProjectSize[],
  { history: { things }, cases }: Pick<SizeSources, 'history' | 'cases'>,
  sizes: ReadonlyMap<string, ThingSize>
): ProjectSizes {
  const beside = besidePlans(rows, things);
  const floorsOf = (key: string): number[] => {
    const size = sizes.get(key);
    const own = size?.sameAs === undefined ? size : sizes.get(size.sameAs);
    const [name] = cases.get(key) ?? [];
    return [own?.total?.squareFeet ?? 0, name === undefined ? 0 : floorAfter(things.get(name)!)];
  };
  const out: ProjectSizes = { kept: [], leftOut: [] };
  for (const row of rows) {
    const { buildings, later } = beside(row);
    const own = floorOf(row.after);
    const isSame = (floor: number): boolean => own > 0 && floor > 0 && isOne(own, floor);
    const same = flagsBeside({
      buildings: buildings.filter((key) => floorsOf(key).some(isSame)),
      later: later.filter((p) => isSame(floorOf(p.after)))
    });
    const flags = flagsBeside({ buildings, later });
    if (same.length > 0) out.leftOut.push({ ...row, flags: same });
    else if (flags.length === 0) out.kept.push(row);
    else out.kept.push({ ...row, after: inDoubt(row.after), before: inDoubt(row.before), flags });
  }
  return out;
}

/**
 * The open projects with no building yet: no live building or change of floor is in them, nor one
 * elsewhere that their case is of. The case approved last goes first; a project whose cases change
 * no floor is left out. Where a demolition of the old building has floor it is there, and
 * `before` is empty. `sizes` are those of the buildings and the demolitions.
 */
export function projectSizes(
  from: SizeSources,
  spreads: Spreads,
  sizes: ReadonlyMap<string, ThingSize>
): ProjectSizes {
  const { things, projects, projectOf } = from.history;
  const { byCase } = holdersOf(from);
  const workOf = new Map<string, string[]>();
  const casesOf = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, project: string, key: string): void => {
    to.set(project, [...(to.get(project) ?? []), key]);
  };
  for (const [key, s] of things) {
    const project = projectOf.get(key);
    if (project === undefined || s.thing.values.state === 'ended') continue;
    if (s.thing.values.kind === 'planning-case') add(casesOf, project, key);
    else if (movesFloor(s)) add(workOf, project, key);
  }
  const approved = (key: string): string => dayOf(things.get(key)!, 'entitlement-approved') ?? '';
  const rows = projects.flatMap(({ about: { id }, values }): ProjectSize[] => {
    const cases = casesOf.get(id) ?? [];
    const work = [...(workOf.get(id) ?? []), ...cases.flatMap((c) => byCase.get(c) ?? [])];
    const isDemolition = (key: string): boolean =>
      things.get(key)!.thing.values.kind === 'demolition';
    if (values.state !== 'open' || !work.every(isDemolition)) return [];
    for (const key of cases.sort((a, b) => cmp(approved(b), approved(a)) || cmp(a, b))) {
      const change = changeOf(things.get(key)!, spreads);
      if (!change) continue;
      // A garage's total is 0: it says nothing of the floor that the plan replaces.
      const hasFloor = (k: string): boolean => (sizes.get(k)?.total?.squareFeet ?? 0) > 0;
      const before = work.some(hasFloor) ? {} : change.before;
      const { id: name } = things.get(key)!.thing.about;
      return [{ project: id, case: name, after: change.after, before, flags: [] }];
    }
    return [];
  });
  return withoutRepeats(
    rows.sort((a, b) => cmp(a.project, b.project)),
    from,
    sizes
  );
}

/**
 * The floor of what stood on each lot when it was flown over in 2023, by its shape. A building on
 * lots that share its one outline is on the first of them alone, so that no floor is there twice.
 * The height is that of the buildings that are not homes only: it is their lots that have no floor
 * on the roll.
 */
export function lotShapes(shapes: SizeSources['shapes'], spreads: Spreads): LotShape[] {
  const byLot = new Map<string, ShapePiece[]>();
  for (const piece of [...shapes.values()].flat()) {
    if (piece.afterFlight || piece.sameAs !== undefined) continue;
    const held = byLot.get(piece.lot);
    if (held) held.push(piece);
    else byLot.set(piece.lot, [piece]);
  }
  return [...byLot]
    .flatMap(([lot, pieces]): LotShape[] => {
      const value = sum(pieces.map((p) => p.volume));
      if (value <= 0 || footprintOf(sum(pieces.map((p) => p.footprint))) === null) return [];
      const { squareFeet, low, high } = amountFrom({
        value,
        source: 'shape',
        class: 'other',
        spreads,
        from: [`lot:${lot}`]
      });
      return [{ lot, squareFeet, low, high }];
    })
    .sort((a, b) => cmp(a.lot, b.lot));
}
