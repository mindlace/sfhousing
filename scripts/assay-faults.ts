// Faults made on copies of good hand-made towers (pipeline/towers), and whether `scripts/assay try`
// tells each with a line that does not excuse it.
//
//   npx tsx scripts/assay-faults.ts
//
// It works in a copy of this tree in the temporary folder, so that no committed file changes, and
// needs the LiDAR of the buildings (fetched into the shared cache when it is not there). One line a
// fault: what was done, and the answer. Exit 1 when a fault is not told, 2 when it cannot run.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatShapeFile, parseShapeFile } from '../pipeline/lib/towers/shape.js';
import { ROOT, TOWERS } from './assay-copy.js';
import {
  added,
  gone,
  heights,
  inCopy,
  moved,
  without,
  type Change,
  type Side
} from './assay-damage.js';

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

function main(): Promise<number> {
  const names = readdirSync(join(ROOT, TOWERS)).filter((name) => name.endsWith('.json'));
  return inCopy(async (tree, tryIt) => {
    let missed = 0;
    for (const { id, what, change, told } of FAULTS) {
      const name = names.find((name) => name.includes(`_${id}`));
      if (!name) throw new Error(`no shape file of ${id}`);
      const path = join(tree, TOWERS, name);
      const text = readFileSync(path, 'utf8');
      const file = parseShapeFile(text, name);
      const good = await tryIt(file.bid);
      writeFileSync(
        path,
        formatShapeFile({ ...file, shape: { solids: change(file.shape.solids) } })
      );
      const answer = await tryIt(file.bid);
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
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
