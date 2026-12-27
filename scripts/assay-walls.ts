// What `scripts/assay try` says of the walls of many finished buildings, beside what another reader
// of the same points said of them, with every side on which the two differ.
//
//   npx tsx scripts/assay-walls.ts <sides.tsv> --towers <folder of shape files>
//
// The file has a line a side, with tabs between: building, half, side, try, result and faces. `result`
// is the reader's answer, and `faces` the walls it was read on: a list of [length, [[[z0, z1],
// counts], ...]]. The folder has the shape files as they were read. It works in a copy of this tree,
// 5 buildings at once, and needs the LiDAR. A report, never a gate; exit 2 when it cannot run.
import { copyFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { TOWERS, inCopy } from './assay-copy.js';

const AT_ONCE = 5;

type Said = 'off' | 'one height' | 'right' | 'not told';
interface Face {
  length: number;
  z: [number, number];
}
interface Side {
  bid: string;
  side: string;
  result: string;
  said: Said;
  eave: boolean;
  faces: Face[];
}
interface Call extends Face {
  side: string;
  off: number;
  line: string;
}

function saidOf(result: string): Said {
  if (/two or more|^off/.test(result)) return 'off';
  if (result.includes('one height')) return 'one height';
  return /^no narrow|not this/.test(result) ? 'right' : 'not told';
}

/** The reader left out about 1.2 m at a wall's foot and 0.9 m at its top. */
function facesOf(text: string): Face[] {
  if (!text.startsWith('[')) return [];
  const faces = JSON.parse(text) as [number, [[number, number], number[] | null][]][];
  return faces.map(([length, bands]) => ({
    length,
    z: [bands[0][0][0] - 1.2, bands.at(-1)![0][1] + 0.9]
  }));
}

function sidesOf(path: string): Side[] {
  const [head, ...lines] = readFileSync(path, 'utf8').trimEnd().split('\n');
  if (!head.split('\t').join().startsWith('building,half,side,try,result,faces'))
    throw new Error(`${path}: not a file of sides`);
  return lines.map((line) => {
    const [bid, , side, , result, faces] = line.split('\t');
    const eave = result.includes('roof edge at the drawn wall');
    return { bid, side, result, said: saidOf(result), eave, faces: facesOf(faces) };
  });
}

function callsOf(answer: string): Call[] {
  const form = /^WALL OFF (\S+) (\S+) m: (\S+) m long, z (\S+) to (\S+);/;
  return answer.split('\n').flatMap((line) => {
    const [, side, off, length, z0, z1] = form.exec(line) ?? [];
    if (!side) return [];
    return [{ side, off: Number(off), length: Number(length), z: [Number(z0), Number(z1)], line }];
  });
}

/** Whether the two are one wall: about as long, and most of the heights the same. */
function isSame(a: Face, b: Face): boolean {
  const common = Math.min(a.z[1], b.z[1]) - Math.max(a.z[0], b.z[0]);
  const longest = Math.max(a.z[1] - a.z[0], b.z[1] - b.z[0]);
  return Math.abs(a.length - b.length) <= Math.max(0.6, 0.1 * b.length) && common > 0.6 * longest;
}

/** What `try` says of a side: a number, one under an eave, or none. */
function numberOf(answer: string, side: string): string {
  const line = answer.split('\n').find((line) => line.startsWith('walls by side')) ?? '';
  const sides = line.slice(line.indexOf('): ') + 3).split(', ');
  return sides.find((of) => of.startsWith(side))?.slice(side.length + 1) ?? 'not measured';
}

type Outcome = 'called' | 'called on another wall' | 'under an eave' | 'none' | 'not called';

function outcomeOf(side: Side, answer: string): { outcome: Outcome; calls: Call[] } {
  const calls = callsOf(answer).filter((call) => call.side === side.side);
  const onRead = calls.filter((call) => side.faces.some((face) => isSame(call, face)));
  if (onRead.length) return { outcome: 'called', calls: onRead };
  if (calls.length) return { outcome: 'called on another wall', calls };
  const number = numberOf(answer, side.side);
  if (number.endsWith('under an eave')) return { outcome: 'under an eave', calls };
  return { outcome: /^[+-]/.test(number) ? 'not called' : 'none', calls };
}

async function answersOf(bids: string[], towers: string): Promise<Map<string, string>> {
  const names = readdirSync(towers).filter((name) => name.endsWith('.json'));
  const nameOf = new Map(
    names.map((name) => [
      (JSON.parse(readFileSync(join(towers, name), 'utf8')) as { bid: string }).bid,
      name
    ])
  );
  const without = bids.filter((bid) => !nameOf.has(bid));
  if (without.length) throw new Error(`${towers} has no shape file of ${without.join(', ')}`);
  return inCopy(async (tree, tryIt) => {
    const folder = join(tree, TOWERS);
    for (const name of readdirSync(folder)) if (name.endsWith('.json')) rmSync(join(folder, name));
    for (const bid of bids)
      copyFileSync(join(towers, nameOf.get(bid)!), join(folder, nameOf.get(bid)!));
    const answers = new Map<string, string>();
    const left = [...bids];
    const work = async () => {
      for (let bid = left.shift(); bid; bid = left.shift()) answers.set(bid, await tryIt(bid));
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    return answers;
  });
}

function tell(sides: Side[], answers: Map<string, string>) {
  const rows = sides.map((side) => ({ side, ...outcomeOf(side, answers.get(side.bid)!) }));
  const of = (said: Said, outcome?: Outcome, eave?: boolean) =>
    rows.filter(
      (row) =>
        row.side.said === said &&
        (outcome === undefined || row.outcome === outcome) &&
        (eave === undefined || row.side.eave === eave)
    );
  const outcomes: Outcome[] = [
    'called',
    'called on another wall',
    'under an eave',
    'none',
    'not called'
  ];
  const print = (title: string, found: typeof rows) => {
    console.log(`\n${title}: ${found.length}`);
    for (const { side, calls } of found) {
      const answer = answers.get(side.bid)!;
      console.log(`  ${side.bid} ${side.side} ${numberOf(answer, side.side)} | ${side.result}`);
      for (const { line } of calls) console.log(`    ${line}`);
    }
  };
  print('Called where the reader says right', of('right', 'called'));
  print('The reader says off, and it was not called', [
    ...of('off', 'none'),
    ...of('off', 'not called')
  ]);
  print(
    'The reader says off, called on a wall that was not read',
    of('off', 'called on another wall')
  );

  console.log(
    `\n${answers.size} buildings, ${sides.length} sides. The reader's answer, and try's:`
  );
  console.log(`${''.padEnd(26)}${outcomes.map((name) => name.padStart(24)).join('')}`);
  const kinds: [string, Said, boolean?][] = [
    ['off', 'off', false],
    ['off, the edge is right', 'off', true],
    ['off at one height', 'one height'],
    ['right', 'right'],
    ['does not tell', 'not told']
  ];
  for (const [name, said, eave] of kinds) {
    const counts = outcomes.map((outcome) => String(of(said, outcome, eave).length).padStart(24));
    console.log(`${name.padEnd(26)}${counts.join('')}`);
  }
  const told = of('off').length - of('off', 'none').length - of('off', 'not called').length;
  const good = of('off', 'called').length;
  const bad = of('right', 'called').length;
  const share = (part: number, all: number) =>
    `${part} of ${all} (${Math.round((100 * part) / all)}%)`;
  console.log(`off by the reader and told, an eave too: ${share(told, of('off').length)}`);
  console.log(`called on a wall that was read, and off by the reader: ${share(good, good + bad)}`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { towers: { type: 'string' } }
  });
  if (positionals.length !== 1 || !values.towers)
    throw new Error('usage: npx tsx scripts/assay-walls.ts <sides.tsv> --towers <folder>');
  const sides = sidesOf(resolve(positionals[0]));
  const bids = [...new Set(sides.map(({ bid }) => bid))];
  tell(sides, await answersOf(bids, resolve(values.towers)));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
