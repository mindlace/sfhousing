import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import { keyOf } from '../lib/key';
import { readJson, writeJson, type FileEntry, type Prepared } from '../lib/store';
import { historyProjectsInputs, historyThingsInputs } from './key';
import { newStructureCounts } from './new-structure';
import {
  HISTORY_MANIFEST,
  manifestText,
  PROJECTS_FOLDERS,
  projectsBuckets,
  projectsDir,
  THINGS_FOLDERS,
  thingsBuckets,
  thingsDir,
  thingsManifest,
  writeFolders
} from './output';
import {
  makeProjects,
  projectsManifest,
  readAllSummaries,
  type ProjectsMade
} from './projects-step';
import { THINGS_RUN_HINT, type HistoryProjectsManifest, type HistoryThingsManifest } from './store';
import { SPACE_QUESTIONS } from './space';
import { runThings } from './things';
import { WHY, type Unexplained, type UnexplainedKind } from './trace';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const pairs = (r: Record<string, number>): string =>
  Object.keys(r)
    .sort(cmp)
    .map((k) => `${k} ${r[k]}`)
    .join(' ');

/** The counts as `history` prints them, one line each. */
export function formatCounts(
  things: HistoryThingsManifest['counts'],
  trace: HistoryThingsManifest['trace'],
  projects: ProjectsMade['counts'],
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
  if (things.newStructure) {
    const ns = newStructureCounts(things.newStructure);
    lines.push(
      `new structure wanted ${ns.wanted} answered ${ns.answered} unanswered ${ns.unanswered}` +
        ` lots ${ns.lots} new at bar ${ns.newAtBar} bar ${ns.bar}` +
        ` by hand read ${ns.byHandRead} by bar ${ns.byBar}` +
        ` hand read not asked ${ns.handReadNotAsked.length}`
    );
  }
  if (things.space) {
    const sp = things.space;
    lines.push(
      `space asked ${sp.asked} answered ${sp.answered} unanswered ${sp.unanswered}` +
        ` admitted held before ${sp.admitted.heldBefore} new ${sp.admitted.new} unsure ${sp.unsure}`
    );
    // In the report's order: a manifest's own is sorted, a run's is not.
    for (const question of SPACE_QUESTIONS)
      lines.push(`space ${question} ${pairs(sp.byChange[question])}`);
    lines.push(`floor area figures ${pairs(sp.figures) || 'none'}`);
    lines.push(
      `floor area left out all zero ${sp.leftOut.allZero} negative ${sp.leftOut.negative}` +
        ` no row ${pairs(sp.noRow) || 'none'} not held ${pairs(sp.notHeld) || 'none'}`
    );
    lines.push(`office allocations ${pairs(sp.allocations)}`);
    for (const source of Object.keys(sp.passedBy).sort(cmp))
      lines.push(`passed by ${source} ${pairs(sp.passedBy[source])}`);
    lines.push(`numbers in words ${pairs(things.areaWords)}`);
  }
  lines.push(`blank count alterations ${things.blankCountAlterations}`);
  lines.push(`unmatched lot things ${things.unmatchedLotThings}`);
  lines.push(`before coverage ${things.beforeCoverage}`);
  lines.push(
    `state rows ${things.state.rows} joined ${things.state.joined} ${pairs(things.state.bySubject)}`
  );
  lines.push(`state day ${pairs(things.stateDay)}`);
  lines.push(`certificate homes ${pairs(things.certificateHomesByYear)}`);
  lines.push(`permitted homes ${pairs(things.permittedHomesByYear)}`);
  const im = things.imagery;
  lines.push(`imagery sites ${im.sites} readings ${im.readings} ${pairs(im.bySource)}`);
  lines.push(`imagery events ${pairs(im.events)}`);
  const ap = im.againstPermit;
  lines.push(
    `imagery against permit agrees ${ap.agrees} conflicts ${ap.conflicts}` +
      ` no permit day ${ap.noPermitDay}`
  );
  lines.push(
    `imagery unassigned ${im.unassigned} finished not delivered ${im.finishedNotDelivered}`
  );
  const pc = im.partner;
  lines.push(
    `imagery partner agrees ${pc.agrees} differs ${pc.differs} not compared ${pc.notCompared}`
  );
  lines.push(`projects ${pairs(projects.projects)}`);
  lines.push(`marks ${pairs(projects.marks)}`);
  lines.push(`same permit pairs ${projects.samePermitPairs}`);
  lines.push(`entitled differs ${projects.entitledDiffers}`);
  lines.push(`jobs ${pairs(projects.jobs)}`);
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

/** A folder a manifest does not name (written before the folder was) counts as not there. */
const filesExist = (dir: string, folders: readonly string[], files: Record<string, FileEntry[]>) =>
  folders.every(
    (f) =>
      files[f] !== undefined &&
      files[f].every((e) => existsSync(join(dir, f, `${e.bucket}.ndjson.br`)))
  );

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
    const h = new Map((have[folder] ?? []).map((f) => [f.bucket, f.sha256]));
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
  /**
   * The text printed in place of the counts, called once, after the writes, so it reads the
   * history just written. The command line passes none under `check`.
   */
  report?: () => string;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const thingsInputs = historyThingsInputs(o.repoRoot, o.dataDir);
    const thingsKey = keyOf(thingsInputs);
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
    const force = o.force === true;
    const rebuild = Boolean(o.check || force);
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
      const summaries = made ? made.summaries : readAllSummaries(o.dataDir, beforeThings!.files);
      projects = makeProjects(o.dataDir, summaries);
      if (projects.unexplained.length > 0) {
        for (const line of faultLines(projects.unexplained)) o.err(line);
        return 1;
      }
    }

    const thingFiles = made ? thingsBuckets(made) : null;
    const projectFiles = projects ? projectsBuckets(projects.items) : null;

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
    const emit = (): void => {
      const text = o.report ? o.report() : formatCounts(thingsCounts, trace, projectsCounts, 0);
      for (const line of text.replace(/\n$/, '').split('\n')) o.out(line);
      o.out(`history-things ${thingsKey}`);
      o.out(`history-projects ${projectsKey}`);
    };
    if (o.check || !o.report) emit();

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
      const files = writeFolders(tDir, THINGS_FOLDERS, thingFiles, beforeThings?.files, force);
      const manifest = thingsManifest({
        key: thingsKey,
        inputs: thingsInputs,
        counts: made.counts,
        trace: made.trace,
        files
      });
      writeIfChanged(join(tDir, HISTORY_MANIFEST), manifest, force);
    }
    if (projects && projectFiles) {
      mkdirSync(pDir, { recursive: true });
      const files = writeFolders(
        pDir,
        PROJECTS_FOLDERS,
        projectFiles,
        beforeProjects?.files,
        force
      );
      const manifest = projectsManifest({
        key: projectsKey,
        inputs: projectsInputs,
        counts: projects.counts,
        files
      });
      writeIfChanged(join(pDir, HISTORY_MANIFEST), manifest, force);
    }
    // A report reads what is written, so it follows the writes.
    if (o.report) emit();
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
