import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sortKeys } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Evidence } from '../lib/claim';
import { keyOf } from '../lib/key';
import {
  prepare,
  readJson,
  writeJson,
  writePrepared,
  type FileEntry,
  type Prepared
} from '../lib/store';
import type { Mark } from '../group/assemble';
import { historyProjectsInputs, historyThingsInputs } from './key';
import {
  newBuildingSamePairs,
  projectItems,
  readGroupsForHistory,
  type ProjectState
} from './projects';
import { readAllSummaries } from './read';
import {
  HISTORY_MANIFEST,
  memberBucket,
  projectBucket,
  PROJECTS_FOLDERS,
  projectsDir,
  siteBucket,
  THINGS_FOLDERS,
  thingBucket,
  thingsDir,
  THINGS_RUN_HINT,
  type HistoryProjectsManifest,
  type HistoryThingsManifest,
  type ProjectsFolder,
  type ThingsFolder
} from './store';
import type { ThingSummary } from './summary';
import { runThings, type ThingsOutput } from './things';
import { traceProject, WHY, type Unexplained, type UnexplainedKind } from './trace';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function prepared(items: DerivedItem[], bucketOf: (i: DerivedItem) => string): Prepared[] {
  const buckets = new Map<string, Evidence[]>();
  for (const item of items) {
    const b = bucketOf(item);
    const list = buckets.get(b);
    if (list) list.push(item);
    else buckets.set(b, [item]);
  }
  return prepare(buckets);
}

const manifestText = (m: unknown): string => JSON.stringify(sortKeys(m), null, 2) + '\n';

interface ProjectsMade {
  items: DerivedItem[];
  counts: HistoryProjectsManifest['counts'];
  unexplained: Unexplained[];
}

/** The project and member items over the things' summaries, each project item traced. */
function makeProjects(dataDir: string, summaries: Map<string, ThingSummary>): ProjectsMade {
  const groups = readGroupsForHistory(dataDir);
  const items = projectItems(groups, summaries);
  const unexplained: Unexplained[] = [];
  const counts: ProjectsMade['counts'] = {
    projects: { open: 0, ended: 0, delivered: 0, 'delivered-in-part': 0 },
    marks: { settled: 0, unsettled: 0, contradicted: 0 },
    samePermitPairs: newBuildingSamePairs(groups, summaries),
    entitledDiffers: 0
  };
  for (const item of items) {
    if (item.event !== 'history-project') continue;
    unexplained.push(...traceProject(item, summaries));
    counts.projects[item.values.state as ProjectState]++;
    counts.marks[item.values.mark as Mark]++;
    const gap = item.figures.entitledLessPermitted;
    if (gap !== undefined && gap !== 0) counts.entitledDiffers++;
  }
  return { items, counts, unexplained };
}

const pairs = (r: Record<string, number>): string =>
  Object.keys(r)
    .sort(cmp)
    .map((k) => `${k} ${r[k]}`)
    .join(' ');

/** The counts as `history` prints them, one line each. */
export function formatCounts(
  things: HistoryThingsManifest['counts'],
  trace: HistoryThingsManifest['trace'],
  projects: HistoryProjectsManifest['counts'],
  unexplained: number
): string {
  const lines: string[] = [];
  for (const kind of Object.keys(things.things).sort(cmp))
    lines.push(`things ${kind} ${things.things[kind as keyof typeof things.things]}`);
  for (const key of Object.keys(things.events).sort(cmp))
    lines.push(`events ${key} ${pairs(things.events[key])}`);
  for (const key of Object.keys(things.absent).sort(cmp))
    lines.push(`absent ${key} ${things.absent[key]}`);
  for (const reason of Object.keys(things.unused).sort(cmp))
    lines.push(`unused ${reason} ${things.unused[reason as keyof typeof things.unused]}`);
  for (const key of Object.keys(things.contradicted).sort(cmp))
    lines.push(`contradicted ${key} ${things.contradicted[key]}`);
  const nh = things.notHomes;
  lines.push(
    `not homes things ${nh.things} asked ${nh.asked} not asked ${nh.notAsked} left out ${nh.leftOut} bar ${nh.bar}`
  );
  lines.push(`blank count alterations ${things.blankCountAlterations}`);
  lines.push(`unmatched lot things ${things.unmatchedLotThings}`);
  lines.push(`before coverage ${things.beforeCoverage}`);
  lines.push(
    `state rows ${things.state.rows} joined ${things.state.joined} ${pairs(things.state.bySubject)}`
  );
  lines.push(`state day ${pairs(things.stateDay)}`);
  lines.push(`first certificate homes ${pairs(things.firstCertificateHomesByYear)}`);
  lines.push(`permitted homes ${pairs(things.permittedHomesByYear)}`);
  lines.push(`projects ${pairs(projects.projects)}`);
  lines.push(`marks ${pairs(projects.marks)}`);
  lines.push(`same permit pairs ${projects.samePermitPairs}`);
  lines.push(`entitled differs ${projects.entitledDiffers}`);
  lines.push(`items ${pairs(trace.itemsByRule)}`);
  lines.push(`claims ${trace.claims} used ${trace.used}`);
  lines.push(`unexplained ${unexplained}`);
  return lines.map((l) => l.trimEnd()).join('\n');
}

/** The trace's faults: the count, the count of each kind, each item. */
function faultLines(unexplained: Unexplained[]): string[] {
  const byKind = new Map<UnexplainedKind, number>();
  for (const u of unexplained) {
    const kind = (Object.keys(WHY) as UnexplainedKind[]).find((k) => WHY[k] === u.why)!;
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  }
  return [
    `unexplained ${unexplained.length}`,
    ...[...byKind].sort(([a], [b]) => cmp(a, b)).map(([kind, n]) => `${WHY[kind]}: ${n}`),
    ...unexplained.map((u) => `  ${u.thing} ${u.item ?? '-'} ${u.claim ?? '-'} ${u.why}`)
  ];
}

const filesExist = (dir: string, folders: readonly string[], files: Record<string, FileEntry[]>) =>
  folders.every((f) => files[f].every((e) => existsSync(join(dir, f, `${e.bucket}.ndjson.br`))));

/** The names of the buckets whose lines differ between what the inputs give and the manifest. */
function differing(
  prefix: string,
  folders: readonly string[],
  want: Record<string, Prepared[]>,
  have: Record<string, FileEntry[]>
): string[] {
  const out: string[] = [];
  for (const folder of folders) {
    const w = new Map(want[folder].map((p) => [p.bucket, p.sha256]));
    const h = new Map(have[folder].map((f) => [f.bucket, f.sha256]));
    for (const b of [...new Set([...w.keys(), ...h.keys()])].sort(cmp))
      if (w.get(b) !== h.get(b)) out.push(`${prefix}/${folder}/${b}.ndjson.br`);
  }
  return out;
}

/**
 * `history`: resolves every thing, traces it, and writes the things (events, figures, thing items,
 * sites) and the projects under `reference/data/history/`, each folder with its manifest written
 * last. A trace fault: nothing is written, each unexplained item is printed, exit 1. A folder
 * whose key is already committed is not built again (`force` builds and rewrites it). With
 * `check` nothing is written, and 1 names each file and each key that differs from the manifests.
 * 0 ran, 2 an input could not be read.
 */
export function historyCommand(o: {
  repoRoot: string;
  dataDir: string;
  check?: boolean;
  force?: boolean;
  markdown?: boolean;
  report?: (t: ThingsOutput, p: DerivedItem[]) => string;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const thingsKey = keyOf(historyThingsInputs(o.repoRoot, o.dataDir));
    const projectsInputs = historyProjectsInputs(o.repoRoot, o.dataDir, thingsKey);
    const projectsKey = keyOf(projectsInputs);
    const tDir = thingsDir(o.dataDir);
    const pDir = projectsDir(o.dataDir);
    const beforeThings = readJson<HistoryThingsManifest>(join(tDir, HISTORY_MANIFEST));
    const beforeProjects = readJson<HistoryProjectsManifest>(join(pDir, HISTORY_MANIFEST));
    if (o.check && (!beforeThings || !beforeProjects)) {
      o.err(`no history under reference/data: ${THINGS_RUN_HINT}`);
      return 1;
    }
    const rebuild = Boolean(o.check || o.force || o.report);
    const thingsCurrent =
      !rebuild &&
      beforeThings?.key === thingsKey &&
      filesExist(tDir, THINGS_FOLDERS, beforeThings.files);
    const projectsCurrent =
      !rebuild &&
      beforeProjects?.key === projectsKey &&
      filesExist(pDir, PROJECTS_FOLDERS, beforeProjects.files);

    const made = thingsCurrent ? null : runThings(o.repoRoot, o.dataDir);
    if (made && made.trace.unexplained.length > 0) {
      for (const line of faultLines(made.trace.unexplained)) o.err(line);
      return 1;
    }
    let projects: ProjectsMade | null = null;
    if (!projectsCurrent) {
      const summaries = made ? made.summaries : readAllSummaries(o.dataDir, beforeThings!);
      projects = makeProjects(o.dataDir, summaries);
      if (projects.unexplained.length > 0) {
        for (const line of faultLines(projects.unexplained)) o.err(line);
        return 1;
      }
    }

    const thingFiles = made
      ? ({
          events: prepared(made.events, thingBucket),
          figures: prepared(made.figures, thingBucket),
          things: prepared(made.things, thingBucket),
          sites: prepared(made.sites, siteBucket)
        } satisfies Record<ThingsFolder, Prepared[]>)
      : null;
    const projectFiles = projects
      ? ({
          projects: prepared(
            projects.items.filter((i) => i.event === 'history-project'),
            projectBucket
          ),
          members: prepared(
            projects.items.filter((i) => i.event === 'link'),
            memberBucket
          )
        } satisfies Record<ProjectsFolder, Prepared[]>)
      : null;

    const thingsCounts = made ? made.counts : beforeThings!.counts;
    const trace = made
      ? {
          things: made.trace.things,
          items: made.trace.items,
          claims: made.trace.claims,
          used: made.trace.used,
          itemsByRule: made.trace.itemsByRule
        }
      : beforeThings!.trace;
    const projectsCounts = projects ? projects.counts : beforeProjects!.counts;
    const text = o.report
      ? o.report(made!, projects!.items)
      : formatCounts(thingsCounts, trace, projectsCounts, 0);
    for (const line of text.replace(/\n$/, '').split('\n')) o.out(line);
    o.out(`history-things ${thingsKey}`);
    o.out(`history-projects ${projectsKey}`);

    if (o.check) {
      const differ = [
        ...differing('history/things', THINGS_FOLDERS, thingFiles!, beforeThings!.files),
        ...differing('history/projects', PROJECTS_FOLDERS, projectFiles!, beforeProjects!.files)
      ];
      if (beforeThings!.key !== thingsKey)
        differ.push(
          `the key of history/things: ${beforeThings!.key} committed, ${thingsKey} from the tree`
        );
      if (beforeProjects!.key !== projectsKey)
        differ.push(
          `the key of history/projects: ${beforeProjects!.key} committed, ${projectsKey} from the tree`
        );
      for (const d of differ) o.err(`differs: ${d}`);
      if (differ.length > 0) o.err(THINGS_RUN_HINT);
      return differ.length > 0 ? 1 : 0;
    }

    if (made && thingFiles) {
      mkdirSync(tDir, { recursive: true });
      const written = {} as Record<ThingsFolder, FileEntry[]>;
      for (const folder of THINGS_FOLDERS)
        written[folder] = writePrepared(
          join(tDir, folder),
          thingFiles[folder],
          o.force ? [] : (beforeThings?.files[folder] ?? [])
        ).files;
      const manifest: HistoryThingsManifest = {
        form: 1,
        key: thingsKey,
        inputs: historyThingsInputs(o.repoRoot, o.dataDir),
        counts: made.counts,
        trace,
        files: written
      };
      writeIfChanged(join(tDir, HISTORY_MANIFEST), manifest, o.force === true);
    }
    if (projects && projectFiles) {
      mkdirSync(pDir, { recursive: true });
      const written = {} as Record<ProjectsFolder, FileEntry[]>;
      for (const folder of PROJECTS_FOLDERS)
        written[folder] = writePrepared(
          join(pDir, folder),
          projectFiles[folder],
          o.force ? [] : (beforeProjects?.files[folder] ?? [])
        ).files;
      const manifest: HistoryProjectsManifest = {
        form: 1,
        key: projectsKey,
        inputs: projectsInputs,
        counts: projects.counts,
        files: written
      };
      writeIfChanged(join(pDir, HISTORY_MANIFEST), manifest, o.force === true);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

function writeIfChanged(path: string, manifest: unknown, force: boolean): void {
  const was = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (force || was !== manifestText(manifest)) writeJson(path, manifest);
}

/**
 * `key`'s history lines (`history-things <key> current|stale|absent`, then `history-projects …`),
 * or with a `step`, the files its key covers.
 */
export function historyKeyCommand(o: {
  repoRoot: string;
  dataDir: string;
  step: 'history-things' | 'history-projects' | null;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    if (o.step !== null) {
      const inputs =
        o.step === 'history-things'
          ? historyThingsInputs(o.repoRoot, o.dataDir)
          : historyProjectsInputs(o.repoRoot, o.dataDir);
      for (const f of inputs.files) o.out(f.path);
      return 0;
    }
    const line = (step: string, key: string, committed: { key: string } | null): void =>
      o.out(
        `${step} ${key} ${!committed ? 'absent' : committed.key === key ? 'current' : 'stale'}`
      );
    line(
      'history-things',
      keyOf(historyThingsInputs(o.repoRoot, o.dataDir)),
      readJson<HistoryThingsManifest>(join(thingsDir(o.dataDir), HISTORY_MANIFEST))
    );
    line(
      'history-projects',
      keyOf(historyProjectsInputs(o.repoRoot, o.dataDir)),
      readJson<HistoryProjectsManifest>(join(projectsDir(o.dataDir), HISTORY_MANIFEST))
    );
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
