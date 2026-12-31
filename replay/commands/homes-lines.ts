/**
 * The homes the committed history, its measures and the two guesses give, saved by `--out` and
 * compared by `--against`: the proof that a change to the record moved no line about homes.
 */

import { join, resolve } from 'node:path';
import {
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  thingsDir
} from '../../reference/history/store';
import { CannotRun } from '../../reference/lib/cannot-run';
import { dataDir, readBuckets, readJson, writeJson } from '../../reference/lib/store';
import { parseAreaFigure } from '../../reference/lib/uses';
import type { Io } from '../cli';
import { GUESS_IDS, keptGuesses, makeGuesses, type GuessId } from '../guesses/readings';
import { measure } from '../measures';
import { theRecord } from '../record/sites';
import { SEEDS } from '../run/runner';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const USAGE = 'usage: npx tsx replay/cli.ts homes-lines --out <file> | --against <file>';

/** The four kinds of thing the history held before any other was added. */
const KINDS = ['planning-case', 'building', 'alteration', 'demolition'];
const PROJECT_FIGURE = /^(homes|netHomes|entitledLessPermitted$)/;
const PROJECT_VALUES = ['mark', 'state', 'oneBuilding', 'firstHeardOf', 'lastHeardOf'];
const THING_VALUES = ['state', 'firstHeardOf', 'lastHeardOf'];
/** Figures the floor-area work adds beside the area figures: a new one of either is no difference. */
const SPACE_FIGURES = ['officeAllocated', 'existingStories'];
/** How the ids of the lines of work space begin: a new line of them is no difference either. */
const WORK_LINES = 'work/';

export interface HomesLines {
  /** Project id -> its homes figures, `mark`, `state`, `oneBuilding`, first and last heard of. */
  projects: Record<string, Record<string, string | number>>;
  /** `thing#figure#event` -> value, for every figure of the things of the four kinds. */
  figures: Record<string, number>;
  /** Thing key -> kind, for the four kinds held today. */
  kinds: Record<string, string>;
  /** Thing key -> `state`, first and last heard of, for those things. */
  things: Record<string, Record<string, string>>;
  /** Line id and cell -> value, low, high, n, on the record. */
  record: Record<string, string>;
  /** The same for each guess, by guess id: a guess's cell is its value of each seed. */
  guesses: Record<GuessId, Record<string, string>>;
}

type HistoryLines = Pick<HomesLines, 'projects' | 'figures' | 'kinds' | 'things'>;

/** The projects, figures, kinds and things of the committed history. */
function historyLines(repoRoot: string): HistoryLines {
  const data = dataDir(repoRoot);
  const manifest = readThingsManifest(data);
  const inThings = (folder: 'things' | 'figures') =>
    readBuckets(join(thingsDir(data), folder), manifest.files[folder]);

  const projects: HomesLines['projects'] = {};
  const held = readProjectsManifest(data).files.projects;
  for (const item of readBuckets(join(projectsDir(data), 'projects'), held)) {
    projects[item.about.id] = Object.fromEntries([
      ...Object.entries(item.figures).filter(([name]) => PROJECT_FIGURE.test(name)),
      ...Object.entries(item.values).filter(([name]) => PROJECT_VALUES.includes(name))
    ]);
  }

  const kinds: HomesLines['kinds'] = {};
  const things: HomesLines['things'] = {};
  for (const item of inThings('things')) {
    if (!KINDS.includes(item.values.kind)) continue;
    const thing = `${item.about.type}:${item.about.id}`;
    kinds[thing] = item.values.kind;
    things[thing] = Object.fromEntries(
      Object.entries(item.values).filter(([name]) => THING_VALUES.includes(name))
    );
  }

  const figures: HomesLines['figures'] = {};
  for (const item of inThings('figures')) {
    const thing = `${item.about.type}:${item.about.id}`;
    if (!Object.hasOwn(kinds, thing)) continue;
    // A thing may have a figure at several events of one name (a building's certificates), which
    // the item's id tells apart: figure#<thing>:<event, its day and type>:<figure>.
    const { figure } = item.values;
    const event = item.id.slice(`figure#${thing}:`.length, -`:${figure}`.length);
    figures[`${thing}#${figure}#${event}`] = item.figures.value;
  }

  return { projects, figures, kinds, things };
}

export function homesLines(repoRoot: string): HomesLines {
  const { history, context, key } = theRecord(repoRoot);
  const record: HomesLines['record'] = {};
  for (const { line, cell, value, low, high, n } of measure(history, context))
    record[`${line}|${cell}`] = `value ${value} low ${low} high ${high} n ${n}`;

  const runs = keptGuesses({
    repoRoot,
    codeRoot: REPO_ROOT,
    recordKey: key,
    seeds: SEEDS,
    make: () => makeGuesses(repoRoot, history, context, SEEDS)
  });
  const guesses = Object.fromEntries(
    GUESS_IDS.map((id) => {
      const { cells } = runs.find((r) => r.id === id)!;
      return [id, Object.fromEntries([...cells].map(([k, v]) => [k, JSON.stringify(v)]))];
    })
  ) as HomesLines['guesses'];

  return { ...historyLines(repoRoot), record, guesses };
}

const shown = (value: string | number | undefined): string | number => value ?? 'absent';

/** One line for each name whose value differs, by name. */
function apart(
  section: string,
  before: Record<string, string | number> = {},
  after: Record<string, string | number> = {}
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => before[name] !== after[name])
    .sort()
    .map((name) => `${section} ${name} ${shown(before[name])} -> ${shown(after[name])}`);
}

/** Whether a figure's key names one the floor-area work adds: its second part, as an event has `#`. */
function ofSpace(key: string): boolean {
  const name = key.split('#')[1] ?? '';
  return parseAreaFigure(name) !== null || SPACE_FIGURES.includes(name);
}

/** The cells without those of a line of work space that was not saved. */
function withoutNewWork(
  before: Record<string, string>,
  after: Record<string, string>
): Record<string, string> {
  const lineOf = (key: string): string => key.split('|')[0];
  const lines = new Set(Object.keys(before).map(lineOf));
  return Object.fromEntries(
    Object.entries(after).filter(([key]) => !key.startsWith(WORK_LINES) || lines.has(lineOf(key)))
  );
}

/** One line a difference: `projects permit:201… homesDelivered 74 -> 73`; [] when none. */
export function differences(before: HomesLines, after: HomesLines): string[] {
  const ids = new Set([...Object.keys(before.projects), ...Object.keys(after.projects)]);
  const projects = [...ids].sort().flatMap((id) => {
    const [was, is] = [before.projects[id], after.projects[id]];
    // A project that is new and says nothing of homes moves no homes line.
    if (!was && !Object.keys(is).some((name) => PROJECT_FIGURE.test(name))) return [];
    return apart(`projects ${id}`, was, is);
  });
  const figures = Object.fromEntries(
    Object.entries(after.figures).filter(
      ([key]) => Object.hasOwn(before.figures, key) || !ofSpace(key)
    )
  );
  const things = new Set([...Object.keys(before.things), ...Object.keys(after.things)]);
  return [
    ...projects,
    ...apart('figures', before.figures, figures),
    // Only the four kinds are held, so all that is new of kinds and things is a difference.
    ...apart('kinds', before.kinds, after.kinds),
    ...[...things]
      .sort()
      .flatMap((id) => apart(`things ${id}`, before.things[id], after.things[id])),
    ...apart('record', before.record, withoutNewWork(before.record, after.record)),
    ...GUESS_IDS.flatMap((id) => {
      const [was, is] = [before.guesses[id], after.guesses[id]];
      return apart(`guesses ${id}`, was, withoutNewWork(was, is));
    })
  ];
}

const isObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The saved lines; CannotRun naming the file when it is absent or lacks a section. */
function saved(file: string): HomesLines {
  const read = readJson<HomesLines>(file);
  if (!read) throw new CannotRun(`${file}: missing`);
  const sections = [
    ...[read.projects, read.figures, read.kinds, read.things, read.record],
    ...GUESS_IDS.map((id) => read.guesses?.[id])
  ];
  if (!sections.every(isObject)) throw new CannotRun(`${file}: lacks a section of the homes lines`);
  return read;
}

/** Exits 0 when written or nothing differs, 1 when something differs. */
export async function run(args: string[], io: Io, linesOf = homesLines): Promise<number> {
  const [option, file] = args;
  if (args.length !== 2 || (option !== '--out' && option !== '--against')) {
    io.err(USAGE);
    return 2;
  }
  if (option === '--out') {
    writeJson(file, linesOf(REPO_ROOT));
    io.out(`written: ${file}`);
    return 0;
  }
  const before = saved(file);
  const found = differences(before, linesOf(REPO_ROOT));
  for (const line of found) io.out(line);
  if (found.length === 0) io.out('no difference');
  return found.length === 0 ? 0 : 1;
}
