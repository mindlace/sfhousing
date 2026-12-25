// A group's key: a hash of everything the group may read. The same key means the same files, so
// what is left out here is what a build would reuse stale. Node built-ins only, since the app's
// build loads this to compute the dataset version.
import { createHash } from 'node:crypto';
import { TOOL_VERSIONS } from '../config/publish.js';
import { GROUPS, SHARED, type GroupName } from '../groups/declare.js';
import { importClosure, treeReader, type ReadFile } from './import-closure.js';
import { canonicalJson, type Lock } from './lock.js';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** Each file with the sha256 of its bytes, or with null when it is not there. */
export function fileHashes(files: readonly string[], read: ReadFile): [string, string | null][] {
  return files.map((file) => {
    const bytes = read(file);
    return [file, bytes === null ? null : sha256(bytes)];
  });
}

/**
 * The repo-relative files in a group's key, sorted: the modules it and the shared part run, and
 * the files both declare, there or not.
 */
export function groupFiles(repoRoot: string, group: GroupName, read: ReadFile): string[] {
  const parts = [SHARED, GROUPS[group]];
  const modules = importClosure(
    repoRoot,
    parts.flatMap((p) => p.entries),
    read
  );
  return [...new Set([...modules, ...parts.flatMap((p) => p.files)])].sort();
}

/**
 * The key of a group on this tree and `lock`: 16 hex over the lock entries, files and pinned tools
 * the group and the shared part read, with the files. An entry counts whole, since steps read its
 * upstream version and fetch day too. Installed packages are not in it (docs/dev/pipeline.md).
 */
export function groupKey(
  repoRoot: string,
  group: GroupName,
  lock: Lock,
  read: ReadFile = treeReader(repoRoot)
): { key: string; files: string[] } {
  const parts = [SHARED, GROUPS[group]];
  const ids = new Set(parts.flatMap((p) => p.sources));
  const tools = new Set(parts.flatMap((p) => p.tools));
  const files = groupFiles(repoRoot, group, read);
  const body = {
    form: 1,
    group,
    sources: lock.sources
      .filter((s) => ids.has(s.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    files: fileHashes(files, read),
    tools: Object.fromEntries([...tools].map((t) => [t, TOOL_VERSIONS[t]]))
  };
  return { key: sha256(canonicalJson(body)).slice(0, 16), files };
}
