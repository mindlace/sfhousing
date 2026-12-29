// Items written out as the flat list of solids that the rest of the code reads.
import type { FromItems, Shape, ShapeSolid } from '../shape.js';
import { MOST_SOLIDS, type Described, type Item } from './types.js';

/** What an item hands down to those in it. */
interface Outer extends FromItems {
  items: string[];
}

/** How many solids the items come to. */
const solidsIn = (items: readonly Item[]): number =>
  items.reduce((sum, item) => sum + ('group' in item ? solidsIn(item.group) : 1), 0);

/** The item's solids, in the order of the file. */
function solidsOf(item: Item, outer: Outer): ShapeSolid[] {
  const { name, label = outer.label, basis = outer.basis, ...kind } = item;
  const items = [...outer.items, name];
  const from: Outer = { items, ...(label && { label }), ...(basis && { basis }) };
  if ('group' in kind) return kind.group.flatMap((inner) => solidsOf(inner, from));
  // the numbers are as written: whoever reads the file checks each solid
  return [{ name: items.join(' / '), ...from, ...kind } as ShapeSolid];
}

/** The solids of a well-formed shape, or none and why, each problem led by its item's path. */
export function writeOut({ solids }: Described): { shape: Shape; problems: string[] } {
  const count = solidsIn(solids);
  if (count > MOST_SOLIDS)
    return {
      shape: { solids: [] },
      problems: [`comes to ${count} solids, ${MOST_SOLIDS} at most`]
    };
  return {
    shape: { solids: solids.flatMap((item) => solidsOf(item, { items: [] })) },
    problems: []
  };
}
