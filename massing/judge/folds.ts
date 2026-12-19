import { GROUPS, groupOf } from '../population/sample';
import type { Population, RealBuilding } from '../population/types';
import { freezeBuildings, makeLibrary, type Library } from './library';

/** One hidden group by block, and a library of the other four. */
export interface Fold {
  group: 0 | 1 | 2 | 3 | 4;
  library: Library;
  hidden: readonly RealBuilding[];
}

/** Every id, lot id, outline id and twin id of the buildings: what a library must not reach. */
export function hiddenLotsOf(hidden: readonly RealBuilding[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const b of hidden)
    for (const id of [b.id, b.lot.id, b.lot.outlineId, ...b.twinIds]) ids.add(id);
  return ids;
}

/** Five folds; a building whose group is not its block's throws. Every building is frozen. */
export function foldsOf(pop: Population): Fold[] {
  freezeBuildings(pop.buildings);
  for (const b of pop.buildings)
    if (groupOf(b.lot.block) !== b.group)
      throw new Error(
        `building ${b.id} is in group ${b.group}, its block ${b.lot.block}'s is ${groupOf(b.lot.block)}`
      );
  return Array.from({ length: GROUPS }, (_, group) => {
    const hidden = Object.freeze(pop.buildings.filter((b) => b.group === group));
    return {
      group: group as Fold['group'],
      library: makeLibrary(
        pop.buildings.filter((b) => b.group !== group),
        { hiddenLots: hiddenLotsOf(hidden) }
      ),
      hidden
    };
  });
}
