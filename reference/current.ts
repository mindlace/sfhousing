/**
 * Whether the committed groups, history and sizes are of today's inputs and code, by their keys and
 * the hash of every file: seconds, where making them again takes a minute and 5 GB each. No key
 * covers this file.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../pipeline/lib/lock';
import { GROUP_ENTRIES, groupInputs } from './group/key';
import { readGroupsManifest } from './group/run';
import {
  HISTORY_PROJECTS_ENTRIES,
  HISTORY_THINGS_ENTRIES,
  historyProjectsInputs,
  historyThingsInputs
} from './history/key';
import { readProjectsManifest, readThingsManifest } from './history/store';
import { CannotRun } from './lib/cannot-run';
import { readEvidenceManifest } from './lib/evidence';
import { keyOf } from './lib/key';
import { DATA_DIR, readJson, unpack, type FileEntry } from './lib/store';
import { readLotsManifest } from './lots/run';
import { extractBehind } from './sizes/extract';
import { SIZES_ENTRIES, SIZES_MANIFEST, sizesDir, sizesInputs } from './sizes/key';

interface At {
  repoRoot: string;
  dataDir: string;
}
export type Made = 'group' | 'history' | 'sizes';

const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** The files under `folder` of the data that do not hold what the manifest says. */
function changed(dataDir: string, folder: string, files: readonly FileEntry[], end = '.ndjson.br') {
  return files.flatMap(({ bucket, sha256 }) => {
    const name = `${folder}/${bucket}${end}`;
    const path = join(dataDir, name);
    if (!existsSync(path)) return [`${DATA_DIR}/${name}: missing`];
    try {
      if (sha(unpack(readFileSync(path), path)) === sha256) return [];
    } catch (e) {
      if (!(e instanceof CannotRun)) throw e;
    }
    return [`${DATA_DIR}/${name}: not as its manifest has it`];
  });
}

const stale = (folder: string, committed: string, inputs: unknown): string[] =>
  committed === keyOf(inputs) ? [] : [`${DATA_DIR}/${folder}: its inputs or its code changed`];

/** With the evidence and the lots, whose manifests alone the keys cover. */
function groupProblems({ repoRoot, dataDir }: At): string[] {
  const { key, files } = readGroupsManifest(dataDir);
  const { list, ...kinds } = files;
  return [
    ...stale('groups', key, groupInputs(repoRoot, dataDir)),
    ...Object.entries(kinds).flatMap(([kind, of]) => changed(dataDir, `groups/${kind}`, of)),
    ...changed(dataDir, 'groups', [list], '.json.br'),
    ...changed(dataDir, 'lots', readLotsManifest(dataDir).files),
    ...readEvidenceManifest(dataDir).sources.flatMap((s) =>
      changed(dataDir, `evidence/${s.id}`, s.files)
    )
  ];
}

function historyProblems({ repoRoot, dataDir }: At): string[] {
  const things = readThingsManifest(dataDir);
  const projects = readProjectsManifest(dataDir);
  const of = (part: string, files: Record<string, FileEntry[]>): string[] =>
    Object.entries(files).flatMap(([folder, f]) =>
      changed(dataDir, `history/${part}/${folder}`, f)
    );
  return [
    ...stale('history/things', things.key, historyThingsInputs(repoRoot, dataDir)),
    ...stale('history/projects', projects.key, historyProjectsInputs(repoRoot, dataDir)),
    ...of('things', { ...things.files }),
    ...of('projects', { ...projects.files })
  ];
}

const SIZES_FOLDERS = ['things', 'jobs', 'projects', 'lots'] as const;

/** With the rolls and the shapes, which the build's lock and the history's lots make stale. */
function sizesProblems({ repoRoot, dataDir }: At): string[] {
  const dir = sizesDir(dataDir);
  const made = readJson<
    { key: string; spreads: string } & Record<(typeof SIZES_FOLDERS)[number], FileEntry[]>
  >(join(dir, SIZES_MANIFEST));
  if (!made) throw new CannotRun(`no sizes under ${DATA_DIR}: ${RUN.sizes}`);
  const behind = extractBehind(repoRoot, dataDir);
  if (behind.length > 0)
    return [`the rolls and shapes are behind on ${behind.join(', ')}: run ${CLI} sizes lots first`];
  const extract = readJson<Record<'rolls' | 'shapes', { files: FileEntry[] }>>(
    join(dir, 'extract.json')
  );
  const spreads = readJson<unknown>(join(dir, 'spreads.json'));
  return [
    ...stale('sizes', made.key, sizesInputs(repoRoot, dataDir)),
    ...SIZES_FOLDERS.flatMap((folder) => changed(dataDir, `sizes/${folder}`, made[folder])),
    ...(['rolls', 'shapes'] as const).flatMap((folder) =>
      changed(dataDir, `sizes/${folder}`, extract?.[folder].files ?? [])
    ),
    ...(sha(canonicalJson(spreads)) === made.spreads
      ? []
      : [`${DATA_DIR}/sizes/spreads.json: not as its manifest has it`])
  ];
}

const CLI = 'npx tsx reference/cli.ts';
const RUN: Record<Made, string> = {
  group: `run ${CLI} group`,
  history: `run ${CLI} history`,
  sizes: `run ${CLI} sizes`
};

/** The code that makes each, whose packages no key covers. */
export const ENTRIES: Record<Made, readonly string[]> = {
  group: GROUP_ENTRIES,
  history: [...HISTORY_THINGS_ENTRIES, ...HISTORY_PROJECTS_ENTRIES],
  sizes: SIZES_ENTRIES
};
const PROBLEMS: Record<Made, (at: At) => string[]> = {
  group: groupProblems,
  history: historyProblems,
  sizes: sizesProblems
};

/** Names what is not current and what to run. 0 all is, 1 something is not, 2 nothing is there. */
export function currentCommand(
  made: Made,
  o: At & { out: (l: string) => void; err: (l: string) => void }
): number {
  try {
    const problems = PROBLEMS[made](o);
    for (const problem of problems) o.err(problem);
    if (problems.length > 0) o.err(RUN[made]);
    else o.out(`${made}: every key and file is current`);
    return problems.length > 0 ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
