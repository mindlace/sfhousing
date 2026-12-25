// The lock as one part of the build sees it.
import { BuildError } from './build-error';
import type { Lock, LockEntry } from './lock';

/**
 * An entry that gives its id and throws on anything else. What is not its own is asked of a
 * prototype that refuses. Spreading, cloning and posting ask only for its own properties, so one of
 * them refuses too; a proxy in the entry's place could not be cloned at all, and the error would
 * name neither the part nor the source. Listing its keys gives no field of the source.
 */
function undeclared(name: string, id: string): LockEntry {
  const refuse = (): never => {
    throw new BuildError(`${name} reads source ${id}, which it does not declare`);
  };
  const others = new Proxy(Object.create(null) as object, {
    // A symbol is asked for by whatever prints the entry, not by a step.
    get: (_, key) => (typeof key === 'symbol' ? undefined : refuse()),
    has: refuse,
    ownKeys: refuse
  });
  return Object.create(others, {
    id: { value: id, enumerable: true },
    undeclared: { get: refuse, enumerable: true }
  }) as LockEntry;
}

/**
 * `lock` with every entry in its place, where one that is not in `sources` has only its id:
 * reading more of it is a `BuildError` naming it and `name`. So a loop that picks entries by id
 * works, and a source the lock has not is still not there.
 */
export function declaredLock(lock: Lock, name: string, sources: readonly string[]): Lock {
  const declared = new Set(sources);
  return {
    ...lock,
    sources: lock.sources.map((s) => (declared.has(s.id) ? s : undeclared(name, s.id)))
  };
}
