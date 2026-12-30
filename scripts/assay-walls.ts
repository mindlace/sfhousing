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
import { reportOf, sidesOf } from './assay-sides.js';

const AT_ONCE = 5;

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

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { towers: { type: 'string' } }
  });
  if (positionals.length !== 1 || !values.towers)
    throw new Error('usage: npx tsx scripts/assay-walls.ts <sides.tsv> --towers <folder>');
  const sides = sidesOf(readFileSync(resolve(positionals[0]), 'utf8'));
  const bids = [...new Set(sides.map(({ bid }) => bid))];
  process.stdout.write(reportOf(sides, await answersOf(bids, resolve(values.towers))));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
