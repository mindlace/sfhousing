import type { Fold } from './folds';

const isNumberPair = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'number' &&
  typeof value[1] === 'number';

/** An array of numbers or of points holds no id, so a walk need not read it. */
const holdsNoId = (items: readonly unknown[]): boolean =>
  items.length > 0 && (typeof items[0] === 'number' || isNumberPair(items[0]));

/**
 * Strings and objects reachable from a value; arrays of numbers and arrays of points are not
 * walked (they hold no id), so a library walk stays small. It cannot see into closures (the
 * floor-per-home draws keep their buildings in one): "refits floor per home when the library
 * changes" covers those, by planting extreme hidden buildings.
 */
export function reachable(root: unknown): { strings: Set<string>; objects: Set<object> } {
  const strings = new Set<string>();
  const objects = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') strings.add(value);
    if (typeof value !== 'object' || value === null || objects.has(value)) continue;
    objects.add(value);
    if (ArrayBuffer.isView(value)) continue;
    if (Array.isArray(value)) {
      if (!holdsNoId(value)) stack.push(...value);
    } else if (value instanceof Set) stack.push(...value);
    else if (value instanceof Map) stack.push(...value.keys(), ...value.values());
    else stack.push(...Object.values(value));
  }
  return { strings, objects };
}

/** The hidden ids, and hidden objects, a fold's library reaches; both empty when it is sealed. */
export function hiddenReached(fold: Fold): { ids: string[]; objects: number } {
  const hiddenIds = new Set<string>();
  const hiddenObjects = new Set<object>();
  for (const b of fold.hidden) {
    for (const id of [b.id, b.lot.id, b.lot.outlineId, ...b.twinIds]) hiddenIds.add(id);
    for (const o of [b, b.lot, b.massing, b.lot.neighbours]) hiddenObjects.add(o);
  }
  const { strings, objects } = reachable(fold.library);
  return {
    ids: [...strings].filter((s) => hiddenIds.has(s)),
    objects: [...hiddenObjects].filter((o) => objects.has(o)).length
  };
}
