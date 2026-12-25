// The lock as one part of the build sees it.
import { BuildError } from './build-error';
import type { Lock, LockEntry } from './lock';

/** An entry that gives its id and throws on anything else. */
function undeclared(name: string, id: string): LockEntry {
  const refuse = (): never => {
    throw new BuildError(`${name} reads source ${id}, which it does not declare`);
  };
  return new Proxy({ id } as LockEntry, {
    // A symbol is asked for by whatever prints the entry, not by a step.
    get: (_, key) => (key === 'id' ? id : typeof key === 'symbol' ? undefined : refuse()),
    has: (_, key) => (key === 'id' ? true : refuse()),
    ownKeys: refuse,
    getOwnPropertyDescriptor: refuse
  });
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
