// Faults made on copies of good hand-made towers (pipeline/towers), and whether `scripts/assay try`
// tells each with a line that does not excuse it.
//
//   npx tsx scripts/assay-faults.ts
//
// It works in a copy of this tree in the temporary folder, so that no committed file changes, and
// needs the LiDAR of the buildings (fetched into the shared cache when it is not there). One line a
// fault: what was done, and the answer. Exit 1 when a fault is not told, 2 when it cannot run.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { copyFiles } from '../pipeline/lib/copy-file.js';
import {
  formatShapeFile,
  parseShapeFile,
  rectOutline,
  type Point2,
  type ShapeSolid
} from '../pipeline/lib/towers/shape.js';

const ROOT = resolve(import.meta.dirname, '..');
const TOWERS = 'pipeline/towers';

/** A side of the building's own frame. */
type Side = '+x' | '-x' | '+y' | '-y';
type Change = (solids: ShapeSolid[]) => ShapeSolid[];

const isBox = (s: ShapeSolid): s is Extract<ShapeSolid, { box: unknown }> => 'box' in s;
const hasLevels = (s: ShapeSolid): s is Extract<ShapeSolid, { levels: unknown }> => 'levels' in s;

/** Every height over the ground changed so; a part with nothing left between its ends goes. */
const heights = (to: (z: number) => number): Change => {
  const of = (z: number) => (z > 0 ? Math.max(to(z), 0) : z);
  return (solids) =>
    solids.flatMap((s): ShapeSolid[] => {
      if (isBox(s)) {
        const [x0, y0, z0, x1, y1, z1] = s.box;
        return of(z1) > of(z0) ? [{ ...s, box: [x0, y0, of(z0), x1, y1, of(z1)] }] : [];
      }
      if (hasLevels(s)) {
        const levels = s.levels.map((level) => ({ ...level, z: of(level.z) }));
        return levels[0].z < levels.at(-1)!.z && levels.filter(({ z }) => z === 0).length < 2
          ? [{ ...s, levels }]
          : [];
      }
      const [from, to_] = [s.bar.from, s.bar.to].map(([x, y, z]) => [x, y, of(z)] as const);
      return [{ ...s, bar: { ...s.bar, from: [...from], to: [...to_] } }];
    });
};

const axisOf = (side: Side): 0 | 1 => (side[1] === 'x' ? 0 : 1);
const signOf = (side: Side): 1 | -1 => (side[0] === '+' ? 1 : -1);

/** A ring's part that is not past `at` towards the side. */
function cutRing(ring: Point2[], side: Side, at: number): Point2[] {
  const [axis, sign] = [axisOf(side), signOf(side)];
  const past = (p: Point2) => sign * (p[axis] - at);
  return ring.flatMap((p, i) => {
    const next = ring[(i + 1) % ring.length];
    const [a, b] = [past(p), past(next)];
    const kept: Point2[] = a <= 0 ? [p] : [];
    if (a * b < 0) {
      const share = a / (a - b);
      kept.push([0, 1].map((k) => p[k] + share * (next[k] - p[k])) as Point2);
    }
    return kept;
  });
}

/** Everything past `at` towards the side is gone. */
const without =
  (side: Side, at: number): Change =>
  (solids) =>
    solids.flatMap((s): ShapeSolid[] => {
      const [axis, sign] = [axisOf(side), signOf(side)];
      if (isBox(s)) {
        const box = [...s.box] as typeof s.box;
        const [low, high] = [axis, axis + 3];
        if (sign > 0) box[high] = Math.min(box[high], at);
        else box[low] = Math.max(box[low], at);
        return box[low] < box[high] ? [{ ...s, box }] : [];
      }
      if (!hasLevels(s)) return [];
      const levels = s.levels.map(({ z, outline, rect, holes }) => {
        if (holes) throw new Error(`${s.name} has holes: take another model`);
        const ring = outline ?? (rect && rectOutline(rect));
        return ring ? { z, outline: cutRing(ring, side, at) } : { z };
      });
      if (levels[0].outline!.length < 3) return [];
      const end = levels.findIndex(({ outline }) => outline && outline.length < 3);
      return [{ name: s.name, levels: end < 0 ? levels : levels.slice(0, end) }];
    });

/** Every corner past `at` towards the side stands so much further out. */
const moved =
  (side: Side, at: number, out: number): Change =>
  (solids) => {
    const [axis, sign] = [axisOf(side), signOf(side)];
    const to = (v: number) => (sign * (v - at) > 0 ? v + sign * out : v);
    const point = (p: Point2) => p.map((v, k) => (k === axis ? to(v) : v)) as Point2;
    return solids.map((s) => {
      if (isBox(s))
        return { ...s, box: s.box.map((v, k) => (k % 3 === axis ? to(v) : v)) as typeof s.box };
      if (!hasLevels(s)) return s;
      const levels = s.levels.map(({ z, outline, rect, holes }) => {
        const ring = outline ?? (rect && rectOutline(rect));
        return {
          z,
          ...(ring && { outline: ring.map(point) }),
          ...(holes && { holes: holes.map((hole) => hole.map(point)) })
        };
      });
      return { ...s, levels };
    });
  };

const gone =
  (part: string): Change =>
  (solids) => {
    if (!solids.some(({ name }) => name === part)) throw new Error(`no part is named ${part}`);
    return solids.filter(({ name }) => name !== part);
  };

const added =
  (box: [number, number, number, number, number, number]): Change =>
  (solids) => [...solids, { name: 'made part', box }];

/** What the answer has to say. */
interface Told {
  kinds: string[];
  /** The least m2 of the kinds' lines that the good model does not have. */
  m2: number;
  /** A line that has to be there. */
  line?: RegExp;
  /** A side that no line may say to leave. */
  notExcused?: Side;
}

interface Fault {
  /** The start of the building's id. */
  id: string;
  what: string;
  change: Change;
  told: Told;
}

const FLOOR_M = 3.5;
const OVER_LINE = ['WHOSE?', 'ON A NEIGHBOUR'];
/** What `try` says of a side by a neighbour that may be off. */
const LOOK_AT_NORTH = /^ {2}.*\+y.*: by a neighbour: the wall may be off.*$/m;

const FAULTS: Fault[] = [
  {
    id: '4b608034',
    what: 'a floor too many',
    change: heights((z) => z + FLOOR_M),
    told: { kinds: ['EXTRA'], m2: 2000 }
  },
  {
    id: '56c44fc2',
    what: 'a floor too many, neighbours on every side',
    change: heights((z) => z + FLOOR_M),
    told: { kinds: ['EXTRA'], m2: 600 }
  },
  {
    id: 'f648fbf5',
    what: 'the roof 3 m low',
    change: heights((z) => z - 3),
    told: { kinds: ['MISSING'], m2: 450 }
  },
  {
    id: 'a02ff22d',
    what: 'the roof 3 m low, 6.4 m between two neighbours',
    change: heights((z) => z - 3),
    told: { kinds: ['MISSING'], m2: 180 }
  },
  {
    id: '67baf8c7',
    what: 'a wing gone in the open',
    change: gone('low wing'),
    told: { kinds: ['MISSING'], m2: 400 }
  },
  {
    id: '8a284c16',
    what: 'a wing gone in the open',
    change: gone('north east wing'),
    told: { kinds: ['MISSING'], m2: 45 }
  },
  {
    id: '410d6f0a',
    what: 'the east half gone beside a neighbour as tall',
    change: without('+x', 0),
    told: { kinds: ['MISSING'], m2: 280 }
  },
  {
    id: '305a1319',
    what: 'the east end gone beside a neighbour as tall',
    change: gone('east end'),
    told: { kinds: ['MISSING'], m2: 150 }
  },
  {
    id: '265b821e',
    what: 'the west wall 3 m out over a neighbour as tall',
    change: moved('-x', -11.8, 3),
    told: { kinds: OVER_LINE, m2: 130, notExcused: '-x' }
  },
  {
    id: '3cf4cbd0',
    what: 'the south wall 3 m out over a neighbour as tall',
    change: moved('-y', -8.6, 3),
    told: { kinds: OVER_LINE, m2: 130, notExcused: '-y' }
  },
  {
    id: 'ec8cc292',
    what: 'the north wall 1.7 m into the neighbour',
    change: moved('+y', 32.7, 1.7),
    told: { kinds: OVER_LINE, m2: 0, line: LOOK_AT_NORTH, notExcused: '+y' }
  },
  {
    id: '9750cccf',
    what: 'a part on ground with no points',
    change: added([-30, -32, 0, -18, -24, 8]),
    told: { kinds: ['NO POINTS'], m2: 40 }
  },
  {
    id: 'e3a59ed1',
    what: 'a part on ground with no points',
    change: added([-30, -21, 0, -17, -16.5, 8]),
    told: { kinds: ['NO POINTS'], m2: 30 }
  }
];

/** The first line of a kind that the good model's answer lacks, and the m2 of all such lines. */
function newLines(text: string, good: string, kinds: string[]) {
  const had = new Set(good.split('\n'));
  const lines = text
    .split('\n')
    .filter((line) => !had.has(line) && kinds.some((kind) => line.startsWith(`${kind} `)));
  const m2 = lines.reduce((sum, line) => sum + Number(/ (\d+) m2/.exec(line)?.[1] ?? 0), 0);
  return { line: lines[0], m2 };
}

/** Why the answer does not tell the fault, or undefined. */
function notTold(text: string, good: string, told: Told): string | undefined {
  const { m2 } = newLines(text, good, told.kinds);
  if (m2 < told.m2) return `${m2} m2 of ${told.kinds.join(' or ')} told, and it is ${told.m2}`;
  if (told.line && !told.line.test(text)) return `no line like ${told.line}`;
  const excused = text.split('\n').find((line) => line.includes('no reason to move the wall'));
  const sides = excused?.split(':')[0].trim().split(', ') ?? [];
  if (told.notExcused && sides.includes(told.notExcused)) return `it says to leave the wall`;
  return undefined;
}

/** A copy of this tree in the temporary folder; `run` is given `try` in it. */
function inCopy<T>(run: (tree: string, tryIt: (bid: string) => string) => T): T {
  const tree = realpathSync(mkdtempSync('/tmp/assay-faults-'));
  const assay = (...words: string[]) =>
    spawnSync(join(tree, 'scripts/assay'), words, { cwd: tree, encoding: 'utf8' });
  // it may serve another worktree with the same code
  let ran = true;
  try {
    const paths = ['pipeline', 'src', 'scripts', 'rust', 'package.json', 'package-lock.json'];
    const listed = execFileSync(
      'git',
      ['ls-files', '-coz', '--exclude-standard', ...paths, 'tsconfig.json', '.nvmrc', '.npmrc'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }
    );
    copyFiles(ROOT, tree, listed.split('\0').filter(Boolean));
    symlinkSync(join(ROOT, 'node_modules'), join(tree, 'node_modules'));
    symlinkSync(join(ROOT, '.svelte-kit'), join(tree, '.svelte-kit'));
    ran = assay('status').stdout.includes("(this worktree's)");
    return run(tree, (bid) => {
      const { status, stdout, stderr } = assay('try', bid, '--all');
      if (status !== 0 && status !== 1)
        throw new Error(`try ${bid} ended with ${status}: ${stderr}`);
      return stdout;
    });
  } finally {
    if (!ran) assay('stop');
    rmSync(tree, { recursive: true, force: true });
  }
}

function main(): number {
  const names = readdirSync(join(ROOT, TOWERS)).filter((name) => name.endsWith('.json'));
  return inCopy((tree, tryIt) => {
    let missed = 0;
    for (const { id, what, change, told } of FAULTS) {
      const name = names.find((name) => name.includes(`_${id}`));
      if (!name) throw new Error(`no shape file of ${id}`);
      const path = join(tree, TOWERS, name);
      const text = readFileSync(path, 'utf8');
      const file = parseShapeFile(text, name);
      const good = tryIt(file.bid);
      writeFileSync(
        path,
        formatShapeFile({ ...file, shape: { solids: change(file.shape.solids) } })
      );
      const answer = tryIt(file.bid);
      writeFileSync(path, text);
      const why = notTold(answer, good, told);
      if (why) missed += 1;
      const line = told.line?.exec(answer)?.[0].trim() ?? newLines(answer, good, told.kinds).line;
      console.log(`${why ? 'NOT TOLD' : 'told'}  ${id}, ${what}: ${why ?? line}`);
    }
    console.log(`${FAULTS.length - missed} of ${FAULTS.length} faults told`);
    return missed ? 1 : 0;
  });
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
