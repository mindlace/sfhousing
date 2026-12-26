// The lock as one part of the build sees it.
import { BuildError } from './build-error';
import { readOf } from './group-key';
import type { Lock, LockEntry, LockFile } from './lock';

/**
 * An object that gives the properties of `own` and refuses anything else. What is not its own is
 * asked of a prototype that refuses. Spreading, cloning and posting ask only for its own
 * properties, so one of them refuses too; a proxy in the entry's place could not be cloned at all,
 * and the error would name neither the part nor the source. Listing its keys gives no field that
 * is refused.
 */
function only<T extends object>(own: Partial<T>, refuse: (field?: string) => never): T {
  const others = new Proxy(Object.create(null) as object, {
    // A symbol is asked for by whatever prints the entry, not by a step.
    get: (_, key) => (typeof key === 'symbol' ? undefined : refuse(key)),
    has: (_, key) => refuse(String(key)),
    ownKeys: () => refuse()
  });
  return Object.create(others, {
    ...Object.getOwnPropertyDescriptors(own),
    undeclared: { get: () => refuse(), enumerable: true }
  }) as T;
}

/** An entry of a source the part does not declare: its id. */
const undeclared = (name: string, id: string): LockEntry =>
  only<LockEntry>({ id }, () => {
    throw new BuildError(`${name} reads source ${id}, which it does not declare`);
  });

/**
 * A declared entry as the group's key counts it (`readOf`): a fetched one as it is, and of one a
 * command made the counted fields and each product's name and sha256. Of its other file,
 * `inputs.json`, only the name is given, by which the steps look for theirs.
 */
function counted(name: string, entry: LockEntry): LockEntry {
  const read = readOf(entry);
  if (!('products' in read)) return entry;
  const refuse = (what: string): never => {
    throw new BuildError(
      `${name} reads ${what} of ${entry.id}, which its key leaves out: ` +
        'add it to readOf in pipeline/lib/group-key.ts'
    );
  };
  const { products, ...fields } = read;
  const sha256s = new Map(products);
  const files = entry.files.map((f) => {
    const file = f.name.slice(entry.id.length + 1);
    const sha256 = sha256s.get(f.name);
    const own = { name: f.name, ...(sha256 !== undefined ? { sha256 } : {}) };
    return only<LockFile>(own, (field = 'all') => refuse(`${file} (${field})`));
  });
  return only<LockEntry>({ ...fields, files }, (field = 'all') => refuse(field));
}

/**
 * `lock` with every entry in its place, where one that is not in `sources` has only its id, and one
 * that a command made only what the group's key counts: reading more of either is a `BuildError`
 * naming it and `name`. So a loop that picks entries by id works, and a source the lock has not is
 * still not there.
 */
export function declaredLock(lock: Lock, name: string, sources: readonly string[]): Lock {
  const declared = new Set(sources);
  return {
    ...lock,
    sources: lock.sources.map((s) =>
      declared.has(s.id) ? counted(name, s) : undeclared(name, s.id)
    )
  };
}
