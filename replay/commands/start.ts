import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readThingsManifest, readProjectsManifest } from '../../reference/history/store';
import { canonicalJson } from '../../pipeline/lib/lock';
import { hashFiles } from '../../reference/lib/key';
import { dataDir, readJson } from '../../reference/lib/store';
import type { Io } from '../cli';
import { WINDOW, yearOf } from '../lib/days';
import { dataProblems, readData, writeData } from '../lib/files';
import {
  hasHomes,
  homesOf,
  type CityState,
  type IsoDay,
  type ReplayedHistory,
  type Thing,
  type UnderWay
} from '../lib/form';
import {
  FIRST_ROLL,
  type LastSale,
  type LotChange,
  type LotRow,
  type RollRow
} from '../lots/facts';
import { landLotOf, readParcelRows } from '../lots/parcels';
import { lastSales, rollOf, rollPages } from '../lots/roll';
import { theRecord } from '../record/sites';
import { buildStart, START_FOLDER } from '../start/state';

const LOTS = 'replay/data/lots';
/** The year whose state is committed. */
const COMMITTED = yearOf(WINDOW.from);
const INPUT_FILES = ['lots', 'changes', `roll-${FIRST_ROLL}`, 'last-sales'].map(
  (n) => `${LOTS}/${n}.ndjson.br`
);
const USAGE = `usage: npx tsx replay/cli.ts start [--year ${COMMITTED}..${yearOf(WINDOW.until)}]`;

/** The state of 1 January `year`, read from the roll of that year, or the first roll there is. */
export function stateOf(
  repoRoot: string,
  year: number,
  roll: RollRow[],
  sales: Map<string, IsoDay>
): CityState {
  const dir = join(repoRoot, LOTS);
  return buildStart({
    day: `${year}-01-01`,
    rollYear: Math.max(year, FIRST_ROLL),
    record: theRecord(repoRoot).history,
    lots: readData<LotRow>(dir, 'lots'),
    changes: readData<LotChange>(dir, 'changes'),
    roll,
    lastSales: sales
  });
}

function committed(repoRoot: string): { state: CityState; inputs: unknown } {
  const data = dataDir(repoRoot);
  const sold = readData<LastSale>(join(repoRoot, LOTS), 'last-sales');
  const state = stateOf(
    repoRoot,
    COMMITTED,
    readData<RollRow>(join(repoRoot, LOTS), `roll-${FIRST_ROLL}`),
    new Map(sold.map((s) => [s.lot, s.day]))
  );
  return {
    state,
    inputs: {
      day: state.day,
      rollYear: state.rollYear,
      history: {
        things: readThingsManifest(data).key,
        projects: readProjectsManifest(data).key
      },
      lots: hashFiles(repoRoot, INPUT_FILES)
    }
  };
}

/** The files of replay/data/start/. */
export function startRows({ day, rollYear, lots, underWay, counts }: CityState) {
  return { lots, 'under-way': underWay, state: [{ day, rollYear, counts }] };
}

/**
 * [] when the committed state is what its inputs give: every input is committed, so it is built
 * again and compared, file by file.
 */
export function startProblems(repoRoot: string, build = committed): string[] {
  const dir = join(repoRoot, START_FOLDER);
  const again = 'run npx tsx replay/cli.ts start';
  if (!existsSync(join(dir, 'manifest.json'))) {
    return [`${START_FOLDER}: nothing written; ${again}`];
  }
  const built = mkdtempSync(join(tmpdir(), 'replay-start-check-'));
  try {
    const { state, inputs } = build(repoRoot);
    const manifest = writeData(built, startRows(state), inputs);
    const same =
      canonicalJson(readJson(join(dir, 'manifest.json'))) === canonicalJson(manifest) &&
      dataProblems(dir, inputs).length === 0;
    return same ? [] : [`${START_FOLDER}: differs from its inputs; ${again}`];
  } finally {
    rmSync(built, { recursive: true, force: true });
  }
}

/** The year asked for: the committed one with no argument; null for anything else not a year. */
function yearAsked(args: string[]): number | null {
  if (args.length === 0) return COMMITTED;
  const year = args.length === 2 && args[0] === '--year' ? Number(args[1]) : NaN;
  return Number.isInteger(year) && year >= COMMITTED && year <= yearOf(WINDOW.until) ? year : null;
}

/** What the start knows of a project with only a Planning case. */
const CASE_GROUPS = [
  'no event in five years',
  'homes on a case',
  '0 homes on its cases',
  'no count of homes'
] as const;

/**
 * How many of the projects with only a Planning case hold a building with homes in the history, by
 * what the start knows of them, and the buildings under way that name no lot.
 */
export function underWayLines({ underWay }: CityState, history: ReplayedHistory): string[] {
  const projectOf = new Map(history.projects.flatMap((p) => p.things.map((t) => [t.id, p])));
  const builtOf = ({ project }: UnderWay): Thing[] =>
    [...new Set(project.things.flatMap((t) => projectOf.get(t.id) ?? []))]
      .flatMap((p) => p.things)
      .filter((t) => t.kind === 'building' && hasHomes(t));
  const sum = (homes: number[]) => homes.reduce((a, b) => a + b, 0);

  const cases = Map.groupBy(
    underWay.filter((u) => u.sizes.length === 0),
    ({ project, quiet }): (typeof CASE_GROUPS)[number] => {
      if (quiet) return 'no event in five years';
      const known = project.things.map(homesOf).filter((homes) => homes !== null);
      if (known.length === 0) return 'no count of homes';
      return known.some((homes) => homes > 0) ? 'homes on a case' : '0 homes on its cases';
    }
  );
  const caseLines = CASE_GROUPS.map((group) => {
    const held = cases.get(group) ?? [];
    const built = held.map(builtOf).filter((things) => things.length > 0);
    const homes = sum(built.flat().map((t) => homesOf(t)!));
    const said = `  ${group}: ${built.length} of ${held.length}`;
    return homes > 0 ? `${said}, with ${homes} homes` : said;
  });

  const unplaced = underWay.flatMap(({ project, sizes }) => {
    const none = new Set(project.things.filter((t) => t.lots.length === 0).map((t) => t.id));
    return sizes.filter((s) => none.has(s.building));
  });
  const homes = sum(unplaced.map((s) => s.homes?.value ?? 0));
  return [
    'projects with only a Planning case, and how many hold a building with homes in the history:',
    ...caseLines,
    `buildings under way that name no lot ${unplaced.length}, with ${homes} homes`
  ];
}

/** Writes replay/data/start/; for another year than it holds, only prints the counts. */
export async function run(args: string[], io: Io): Promise<number> {
  const year = yearAsked(args);
  if (year === null) {
    io.err(USAGE);
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  let state: CityState;
  if (year === COMMITTED) {
    const built = committed(repoRoot);
    state = built.state;
    writeData(join(repoRoot, START_FOLDER), startRows(state), built.inputs);
  } else {
    const rollYear = Math.max(year, FIRST_ROLL);
    const sold = lastSales(
      rollPages(repoRoot),
      landLotOf(readParcelRows(repoRoot)),
      rollYear,
      `${year}-01-01`
    );
    state = stateOf(repoRoot, year, rollOf(repoRoot, rollYear), sold);
  }
  const caseOnly = state.underWay.filter((u) => u.sizes.length === 0).length;
  io.out(`day ${state.day}, roll ${state.rollYear}`);
  io.out(`lots ${state.lots.length}`);
  io.out(`homes on the lots ${state.lots.reduce((sum, l) => sum + (l.homes?.value ?? 0), 0)}`);
  io.out(`lots with unknown homes ${state.lots.filter((l) => !l.homes).length}`);
  io.out(`projects under way ${state.underWay.length}, with only a Planning case ${caseOnly}`);
  for (const [name, value] of Object.entries(state.counts)) io.out(`${name} ${value}`);
  for (const line of underWayLines(state, theRecord(repoRoot).history)) io.out(line);
  return 0;
}
