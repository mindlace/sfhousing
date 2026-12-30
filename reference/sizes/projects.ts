/** What Planning gives a project with no building yet, and what the shapes give of each lot. */
import type { ThingSummary } from '../history/summary';
import type { Use } from '../lib/uses';
import { movesFloor } from './case-of-work';
import { dayOf } from './days';
import { idsOfColumns, isFloor } from './demolitions';
import type { ByUse, LotShape, ProjectSize, ShapePiece, Spreads } from './form';
import { amountFrom } from './range';
import { classOf, columnsOf, footprintOf, holdersOf, type SizeSources } from './spreads';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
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

/**
 * The open projects with no building yet: no live building or change of floor is in them, nor one
 * elsewhere that their case is of. The case approved last goes first; a project whose cases change
 * no floor is left out. Where the old building has a demolition its floor is there, and `before` is
 * empty.
 */
export function projectSizes(from: SizeSources, spreads: Spreads): ProjectSize[] {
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
  return projects
    .flatMap(({ about: { id }, values }): ProjectSize[] => {
      const cases = casesOf.get(id) ?? [];
      const work = [...(workOf.get(id) ?? []), ...cases.flatMap((c) => byCase.get(c) ?? [])];
      const isDemolition = (key: string): boolean =>
        things.get(key)!.thing.values.kind === 'demolition';
      if (values.state !== 'open' || !work.every(isDemolition)) return [];
      for (const key of cases.sort((a, b) => cmp(approved(b), approved(a)) || cmp(a, b))) {
        const change = changeOf(things.get(key)!, spreads);
        if (!change) continue;
        const before = work.length > 0 ? {} : change.before;
        const { id: name } = things.get(key)!.thing.about;
        return [{ project: id, case: name, after: change.after, before }];
      }
      return [];
    })
    .sort((a, b) => cmp(a.project, b.project));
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
