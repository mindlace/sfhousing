import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readThingsManifest, readProjectsManifest } from '../../reference/history/store';
import { canonicalJson } from '../../pipeline/lib/lock';
import { hashFiles } from '../../reference/lib/key';
import { codeOf } from '../../reference/runtime';
import { dataDir, readJson } from '../../reference/lib/store';
import type { Io } from '../cli';
import { WINDOW, yearOf } from '../lib/days';
import { dataProblems, readData, writeData } from '../lib/files';
import type { OfficeOpening } from '../law/office-limit';
import {
  hasHomes,
  homesOf,
  noOffice,
  type CityState,
  type IsoDay,
  type ReplayedHistory,
  type StartCounts,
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
import { rollOf } from '../lots/roll';
import { datedFloor, floorKey } from '../record/floor';
import { FINISHED_PATH, OFFICE_LIST_PATH } from '../record/office';
import { theRecord } from '../record/sites';
import { HELD_PATH, LOST_PATH, officeOpening } from '../start/office';
import { readStanding, STANDING_PATH } from '../start/standing';
import { CARRIED_BACK } from '../start/floor';
import { carriedBackOff, centileOf, heldBy, type Kind, type OffBy } from '../start/range';
import { buildStart, lotFloorSources, START_FOLDER, type StartSources } from '../start/state';

const LOTS = 'replay/data/lots';
/** The year whose state is committed. */
const COMMITTED = yearOf(WINDOW.from);
/** The buildings it dates since the start are not those of the start (start/floor.ts). */
const LATER_ROLL = 'roll-2015';
const INPUT_FILES = ['lots', 'changes', `roll-${FIRST_ROLL}`, LATER_ROLL, 'last-sales'].map(
  (n) => `${LOTS}/${n}.ndjson.br`
);
/** What the office balance and the approvals are read from. */
const OFFICE_FILES = [HELD_PATH, LOST_PATH, OFFICE_LIST_PATH, FINISHED_PATH];
export const START_ENTRIES = ['replay/commands/start.ts'];
/**
 * The replay's own code that builds it. What it runs of reference/ reads the record, and the keys of
 * the history and the sizes cover that. After an edit to any of it, run `replay/cli.ts start` and
 * commit replay/data/start/, or `check` fails.
 */
const startCode = (repoRoot: string): string[] =>
  codeOf(repoRoot, START_ENTRIES).filter((file) => file.startsWith('replay/'));
const USAGE = `usage: npx tsx replay/cli.ts start [--year ${COMMITTED}..${yearOf(WINDOW.until)}]`;

/**
 * The state of 1 January `year`, read from the roll of that year, or the first roll there is. The
 * office balance is known only of the committed year.
 */
export const stateOf = (...of: Parameters<typeof sourcesOf>): CityState =>
  buildStart(sourcesOf(...of));

function sourcesOf(
  repoRoot: string,
  year: number,
  roll: RollRow[],
  sales: Map<string, IsoDay>
): StartSources {
  const dir = join(repoRoot, LOTS);
  const day = `${year}-01-01`;
  return {
    day,
    rollYear: Math.max(year, FIRST_ROLL),
    record: theRecord(repoRoot).history,
    lots: readData<LotRow>(dir, 'lots'),
    changes: readData<LotChange>(dir, 'changes'),
    roll,
    laterRoll: readData<RollRow>(dir, LATER_ROLL),
    lastSales: sales,
    standing: year === COMMITTED ? readStanding(repoRoot) : [],
    floor: datedFloor(repoRoot),
    office: (underWay) => (year === COMMITTED ? officeOpening(repoRoot, underWay) : noOffice(day))
  };
}

/** What the committed files are made from. */
export function startInputs(
  repoRoot: string,
  { day, rollYear }: Pick<CityState, 'day' | 'rollYear'>
) {
  const data = dataDir(repoRoot);
  return {
    day,
    rollYear,
    history: {
      things: readThingsManifest(data).key,
      projects: readProjectsManifest(data).key
    },
    lots: hashFiles(repoRoot, INPUT_FILES),
    floor: floorKey(repoRoot),
    standing: hashFiles(repoRoot, [STANDING_PATH]),
    office: hashFiles(repoRoot, OFFICE_FILES),
    code: hashFiles(repoRoot, startCode(repoRoot))
  };
}

/** What the committed state is built from. */
export function committedSources(repoRoot: string): StartSources {
  const sold = readData<LastSale>(join(repoRoot, LOTS), 'last-sales');
  return sourcesOf(
    repoRoot,
    COMMITTED,
    readData<RollRow>(join(repoRoot, LOTS), `roll-${FIRST_ROLL}`),
    new Map(sold.map((s) => [s.lot, s.day]))
  );
}

function committed(repoRoot: string) {
  const sources = committedSources(repoRoot);
  const state = buildStart(sources);
  return { state, inputs: startInputs(repoRoot, state), sources };
}

/** The files of replay/data/start/. */
export function startRows({ lots, underWay, jobsUnderWay, ...head }: CityState) {
  return { lots, 'under-way': underWay, 'jobs-under-way': jobsUnderWay, state: [head] };
}

/** [] when the committed state was written from today's inputs by today's code, by its key. */
export function startKeyProblems(repoRoot: string): string[] {
  const committed = { day: `${COMMITTED}-01-01`, rollYear: Math.max(COMMITTED, FIRST_ROLL) };
  const problems = dataProblems(join(repoRoot, START_FOLDER), startInputs(repoRoot, committed));
  return problems.map((p) => `${p}; run npx tsx replay/cli.ts start`);
}

/**
 * [] when the committed state is what its inputs give: every input is committed, so it is built
 * again and compared, file by file.
 */
export function startProblems(
  repoRoot: string,
  build: (repoRoot: string) => { state: CityState; inputs: unknown } = committed
): string[] {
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

/** The balance of the office limit, and the approvals before the day that hold space still. */
export function officeLines({ smallSqft, largeSqft, lostSqft, approved }: OfficeOpening): string[] {
  const held = approved.reduce((sum, a) => sum + a.netSqft, 0);
  return [
    `office balance small ${smallSqft}, large ${largeSqft}, lost and not yet back ${lostSqft}`,
    `office approvals held and not built ${approved.length}, of ${held} square feet`
  ];
}

/** What is known of the floor under way, and how much of it only from later, which is not given. */
export function floorLines(floor: StartCounts['floor']): string[] {
  return [
    `buildings under way with their floor ${floor.recorded}, known only later and held back ` +
      `${floor.heldBack}, not known ${floor.none}`,
    `plans with their floor ${floor.plans}`,
    `jobs under way with a size ${floor.jobs}, known only later and held back ${floor.jobsHeldBack}`,
    `lots with the floor of a shape ${floor.lotsByShape}, with an estimate ${floor.lotsEstimated}`
  ];
}

/**
 * How much of the floor that is carried back its one range holds, where it can be measured, and the
 * ends the range would have if it were set again.
 */
export function rangeLine(off: Record<Kind, OffBy[]>): string {
  const all = Object.values(off).flat();
  const held = (of: OffBy[]) => `${(100 * heldBy(of, CARRIED_BACK)).toFixed(1)}%`;
  const end = (share: number) => Number(centileOf(all, share).toPrecision(4));
  return (
    `floor carried back is ${CARRIED_BACK.low} to ${CARRIED_BACK.high} of what is known for ` +
    `${held(all)} of it (shapes ${held(off.shape)}, demolitions ` +
    `${held(off.demolition)}, estimates ${held(off.estimate)}); its 10th and 90th centiles ` +
    `are now ${end(0.1)} and ${end(0.9)}`
  );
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
  let range: string | null = null;
  if (year === COMMITTED) {
    const built = committed(repoRoot);
    state = built.state;
    writeData(join(repoRoot, START_FOLDER), startRows(state), built.inputs);
    range = rangeLine(carriedBackOff(lotFloorSources(built.sources)));
  } else {
    const { roll, sales } = rollOf(repoRoot, Math.max(year, FIRST_ROLL), `${year}-01-01`);
    state = stateOf(repoRoot, year, roll, sales);
  }
  const caseOnly = state.underWay.filter((u) => u.sizes.length === 0).length;
  io.out(`day ${state.day}, roll ${state.rollYear}`);
  io.out(`lots ${state.lots.length}`);
  io.out(`homes on the lots ${state.lots.reduce((sum, l) => sum + (l.homes?.value ?? 0), 0)}`);
  io.out(`lots with unknown homes ${state.lots.filter((l) => !l.homes).length}`);
  io.out(`projects under way ${state.underWay.length}, with only a Planning case ${caseOnly}`);
  const { floor, ...counts } = state.counts;
  for (const [name, value] of Object.entries(counts)) io.out(`${name} ${value}`);
  for (const line of floorLines(floor)) io.out(line);
  io.out(`jobs under way ${state.jobsUnderWay.length}`);
  if (range !== null) {
    io.out(range);
    for (const line of officeLines(state.office)) io.out(line);
  }
  for (const line of underWayLines(state, theRecord(repoRoot).history)) io.out(line);
  return 0;
}
