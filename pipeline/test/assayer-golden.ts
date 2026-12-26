// The old tower tools' answers, kept before their replacement: `checks` runs `towers check` on every
// shape file, `buildings` keeps what the Python measures of sixty of them and of two that replace
// other buildings, and copies a few into rust/golden. Both go on from what is there. `spaces` writes
// the footprint, the lots and the space (`spaceOf`) of each of those, one for the same lots, into
// rust/golden/spaces.json.
// Goes when the Python does.
//
//   npx tsx pipeline/test/assayer-golden.ts <checks|buildings|spaces>
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import { sharedCache } from '../lib/cache-root.js';
import { spaceOf } from '../lib/towers/boundary.js';
import { towersRun } from '../lib/towers/python.js';
import { parseShapeFile, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape.js';
import { replacedBy, siteOf } from '../lib/towers/site.js';
import { openCity } from '../steps/towers-building.js';
import { towersCommand, type TowersCommandOpts } from '../steps/towers.js';

const ROOT = resolve(import.meta.dirname, '../..');
const GOLDEN = join(sharedCache().root, 'assayer-golden');
const COMMITTED = join(ROOT, 'rust/golden');
const GOLDEN_PY = join(ROOT, 'pipeline/lidar-raster/towers/golden.py');

const BUILDINGS = 60;
const SMALL = 12;
const SMALL_TRIANGLES = 300;
const COPIED = ['request.json', 'today.bin', 'model.bin', 'score.txt', 'profile.txt', 'walls.txt'];
const SAMPLE = 100;
const CHECKS_PER_WRITE = 50;
const MOST_DIFFERENCE = 0.001;

/** As `pipeline/cli.ts` runs `towers`. */
const OPTS: Omit<TowersCommandOpts, 'args'> = {
  workDir: join(ROOT, 'pipeline/.cache/towers'),
  lockPath: join(ROOT, 'pipeline/sources.lock.json'),
  rawDir: sharedCache().raw,
  byName: false,
  repoRoot: ROOT,
  eptDir: sharedCache().ept
};

const fileNames = (): string[] =>
  readdirSync(TOWERS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();

const bidOf = (name: string): string => name.slice(name.indexOf('_') + 1, -'.json'.length);

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

/** Makes the city's tables first, so that what making them says is in no building's lines. */
async function makeCity(): Promise<void> {
  const db = await openCity({ ...OPTS, err: (line) => console.error(line) }, OPTS.workDir);
  db.close();
}

interface Check {
  code: number;
  lines: string[];
}

async function checks(): Promise<void> {
  const path = join(GOLDEN, 'checks.json');
  const kept = existsSync(path) ? readJson<Record<string, Check>>(path) : {};
  const write = () => writeFileAtomic(path, JSON.stringify(kept, null, 1) + '\n');
  const left = fileNames().filter((name) => !(name in kept));
  console.log(`${Object.keys(kept).length} kept, ${left.length} to check`);
  let done = 0;
  for (const name of left) {
    const lines: string[] = [];
    const say = (line: string) => void lines.push(line);
    const code = await towersCommand({ ...OPTS, args: ['check', bidOf(name)], out: say, err: say });
    kept[name] = { code, lines };
    if (++done % CHECKS_PER_WRITE === 0) {
      write();
      console.log(`${done} of ${left.length}`);
    }
  }
  write();
  const failed = Object.entries(kept).filter(([, check]) => check.code !== 0);
  console.log(`${Object.keys(kept).length} checks, ${failed.length} with a code other than 0`);
  for (const [name, { code, lines }] of failed)
    console.log(`${code} ${name}: ${lines.join(' | ')}`);
}

/**
 * Sixty spread evenly over the files by how many points their scores were measured on, then the
 * first and the last of the others that replace buildings, whose footprints are joined from several.
 */
function chosenFiles(): { spread: ShapeFile[]; replacing: ShapeFile[] } {
  const files = fileNames().map((name) => ({
    name,
    file: parseShapeFile(readFileSync(join(TOWERS_DIR, name), 'utf8'), name)
  }));
  files.sort((a, b) => a.file.scores!.points - b.file.scores!.points || (a.name < b.name ? -1 : 1));
  const last = files.length - 1;
  const spread = Array.from(
    { length: BUILDINGS },
    (_, i) => files[Math.round((i * last) / (BUILDINGS - 1))].file
  );
  const others = files
    .map(({ file }) => file)
    .filter((file) => file.replaces?.length && !spread.includes(file));
  if (others.length < 2) throw new Error(`only ${others.length} others replace buildings`);
  return { spread, replacing: [others[0], others[others.length - 1]] };
}

/** Writes the request as `towers` does, then runs golden.py on it where the tools would run. */
async function capture(bid: string): Promise<void> {
  const folder = join(GOLDEN, bid);
  if (existsSync(join(folder, 'score.txt'))) return;
  const code = await towersCommand({
    ...OPTS,
    args: ['profile', bid, '--work', folder],
    python: (asked) =>
      towersRun(['python', GOLDEN_PY, asked[asked.indexOf('--request') + 1], folder])
  });
  if (code !== 0) throw new Error(`${bid}: golden.py ended with ${code}`);
}

interface Version {
  wallM: number | null;
  roofM: number | null;
  triangles: number;
}

interface Numbers {
  points: number;
  pastSupportM: number | null;
  pastSilentShare: number | null;
  versions: { today: Version; model: Version };
}

/**
 * How far the numbers are from the committed scores, the largest first; the share of silent wall is
 * committed to two decimals and compared so.
 */
function differences(numbers: Numbers, file: ShapeFile): [string, number][] {
  const committed = file.scores!;
  const apart = (a: number | null, b: number | null): number =>
    a === null || b === null ? (a === b ? 0 : Infinity) : Math.abs(a - b);
  const share = numbers.pastSilentShare;
  const found: [string, number][] = [
    ['points', apart(numbers.points, committed.points)],
    ['pastSupportM', apart(numbers.pastSupportM, committed.pastSupportM)],
    [
      'pastSilentShare',
      apart(share === null ? null : Math.round(share * 100) / 100, committed.pastSilentShare)
    ]
  ];
  for (const version of ['today', 'model'] as const)
    for (const key of ['wallM', 'roofM', 'triangles'] as const)
      found.push([
        `${version}.${key}`,
        apart(numbers.versions[version][key], committed[version][key])
      ]);
  return found.sort((a, b) => b[1] - a[1]);
}

/** A building's line of buildings.json. */
function summary(bid: string, numbers: Numbers) {
  const folder = join(GOLDEN, bid);
  const points = readFileSync(join(folder, 'points.f64'));
  const noise = readFileSync(join(folder, 'noise.u8'));
  const read = points.length / 24;
  if (!read || read !== noise.length) throw new Error(`${bid}: ${read} points, ${noise.length}`);
  const noisy = noise.reduce((sum, flag) => sum + flag, 0);
  const { model, today } = numbers.versions;
  return {
    bid,
    points: read,
    kept: read - noisy,
    noise: noisy,
    scored: numbers.points,
    wallM: model.wallM,
    roofM: model.roofM,
    todayWallM: today.wallM,
    todayRoofM: today.roofM,
    pastSupportM: numbers.pastSupportM,
    pastSilentShare: numbers.pastSilentShare,
    sample: Array.from({ length: SAMPLE }, (_, i) => {
      const at = 24 * Math.round((i * (read - 1)) / (SAMPLE - 1));
      return [0, 8, 16].map((byte) => points.readDoubleLE(at + byte));
    })
  };
}

async function buildings(): Promise<void> {
  const { spread, replacing } = chosenFiles();
  const files = [...spread, ...replacing];
  for (const [i, { bid }] of files.entries()) {
    await capture(bid);
    console.log(`${i + 1} of ${files.length}: ${bid}`);
  }

  const measured = files.map((file) => ({
    file,
    numbers: readJson<Numbers>(join(GOLDEN, file.bid, 'numbers.json'))
  }));
  const worst = measured.map(({ file, numbers }) => ({
    bid: file.bid,
    found: differences(numbers, file)
  }));
  const largest = new Map<string, number>();
  for (const { found } of worst)
    for (const [key, by] of found) largest.set(key, Math.max(by, largest.get(key) ?? 0));
  console.log('largest differences from the committed scores:', Object.fromEntries(largest));
  const past = worst.filter(({ found }) => found[0][1] > MOST_DIFFERENCE);
  if (past.length) {
    for (const { bid, found } of past) console.error(`${bid}: ${found[0][0]} by ${found[0][1]}`);
    throw new Error(`${past.length} buildings differ by more than ${MOST_DIFFERENCE}`);
  }

  mkdirSync(COMMITTED, { recursive: true });
  const lines = measured.map(({ file, numbers }) => JSON.stringify(summary(file.bid, numbers)));
  writeFileSync(join(COMMITTED, 'buildings.json'), `[\n${lines.join(',\n')}\n]\n`);

  const small = spread
    .filter((file) => file.scores!.model.triangles <= SMALL_TRIANGLES)
    .slice(0, SMALL);
  if (small.length < SMALL) throw new Error(`only ${small.length} small buildings`);
  for (const { bid, scores } of small) {
    mkdirSync(join(COMMITTED, bid), { recursive: true });
    for (const name of COPIED) copyFileSync(join(GOLDEN, bid, name), join(COMMITTED, bid, name));
    const bytes = statSync(join(COMMITTED, bid, 'model.bin')).size;
    console.log(`small: ${bid}, ${bytes / 72} triangles (scored ${scores!.model.triangles})`);
  }

  const drafts = await towersRun([
    'python',
    GOLDEN_PY,
    '--drafts',
    join(COMMITTED, 'drafts.json'),
    ...files.map(({ bid }) => join(GOLDEN, bid))
  ]);
  if (drafts.code !== 0) throw new Error(`drafts: ${drafts.stdout}${drafts.stderr}`);

  const box = await towersRun(['python', GOLDEN_PY, '--ept-box', join(COMMITTED, 'ept-box')]);
  if (box.code !== 0) throw new Error(`ept-box: ${box.stdout}${box.stderr}`);
  console.log(box.stdout.trimEnd());
}

/** To 0.1 mm, or the file is twice as large. */
const shorter = (_: string, value: unknown): unknown =>
  typeof value === 'number' ? Math.round(value * 1e4) / 1e4 : value;

/** What `check` holds a shape to, for the measuring library to be compared with. */
async function spaces(): Promise<void> {
  const db = await openCity({ ...OPTS, err: (line) => console.error(line) }, OPTS.workDir);
  const nameOf = new Map(fileNames().map((name) => [bidOf(name), name]));
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const { bid } of readJson<{ bid: string }[]>(join(COMMITTED, 'buildings.json'))) {
    const name = nameOf.get(bid)!;
    const file = parseShapeFile(readFileSync(join(TOWERS_DIR, name), 'utf8'), name);
    const site = await siteOf(db, bid, replacedBy(file));
    const { footprint, lots } = site;
    const ids = lots.map((lot) => lot.id).join();
    // the Presidio is one lot of 2,860 corners, and four of the buildings stand on it
    if (seen.has(ids)) continue;
    seen.add(ids);
    const space = spaceOf(site, file.frame);
    lines.push(JSON.stringify({ bid, frame: file.frame, footprint, lots, space }, shorter));
  }
  db.close();
  writeFileSync(join(COMMITTED, 'spaces.json'), `[\n${lines.join(',\n')}\n]\n`);
}

const MODES: Record<string, () => Promise<void>> = { checks, buildings, spaces };
const mode = MODES[process.argv[2]];
if (!mode) throw new Error('usage: assayer-golden.ts <checks|buildings|spaces>');
mkdirSync(GOLDEN, { recursive: true });
await makeCity();
await mode();
