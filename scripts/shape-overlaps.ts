// `npx tsx scripts/shape-overlaps.ts [--against <json>] [--towers <dir>]`: the pairs of hand-made
// shapes that stand on the same ground, at 2.5 m over each one's own, as JSON, the widest first: from
// 4 m² and 0.3 m wide, the limits of pipeline/assayer/shared-ground.ts. With `--against`, an earlier
// output, only the pairs that are new or grew by over 2 m². It reads the shape files alone, so it
// runs before and after the outlines change. A report, never a gate; exit 2 when it cannot run.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readShape, shapesIn } from '../pipeline/assayer/buildings.js';
import { sharedGround } from '../pipeline/assayer/shared-ground.js';
import type { Duck } from '../pipeline/lib/duck.js';
import { TOWERS_DIR } from '../pipeline/lib/towers/shape.js';
import type { TowerSite } from '../pipeline/lib/towers/site.js';

/** A pair that grew by less is as it was. */
const GREW_M2 = 2;

export interface Overlap {
  /** The two buildings, sorted. */
  bids: [string, string];
  /** Their files, in the same order. */
  files: [string, string];
  m2: number;
  /** On average. */
  widthM: number;
}

const toHundredth = (v: number): number => Math.round(v * 100) / 100;

/** `sharedGround` asks the city only for how high the grounds are, and no height is told here. */
const NO_CITY = { all: async () => [] } as unknown as Duck;
const NO_SITE = { groundM: 0, neighbours: [] } as unknown as TowerSite;

/** Every pair of the folder that shares ground. Throws when a file cannot be read. */
export async function overlapsIn(towersDir: string): Promise<Overlap[]> {
  const { files, unread } = shapesIn(towersDir);
  const refuse = (names: readonly string[]) => {
    if (names.length) throw new Error(`cannot be read: ${names.join(', ')}`);
  };
  refuse([...unread.values()]);
  const after = new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
  const overlaps: Overlap[] = [];
  for (const [bid, { name }] of [...after]) {
    // each pair once
    after.delete(bid);
    const file = readShape(towersDir, name);
    const others = { files: after, unread };
    const found = await sharedGround(NO_CITY, towersDir, others, file, NO_SITE);
    refuse(found.unread);
    for (const other of found.shared)
      overlaps.push({
        bids: [bid, other.bid],
        files: [name, other.name],
        m2: toHundredth(other.m2),
        widthM: toHundredth(other.widthM)
      });
  }
  return overlaps.sort((a, b) => b.widthM - a.widthM || b.m2 - a.m2);
}

export function newOrGrown(now: readonly Overlap[], before: readonly Overlap[]): Overlap[] {
  const was = new Map(before.map(({ bids, m2 }) => [bids.join(), m2]));
  return now.filter(({ bids, m2 }) => m2 > (was.get(bids.join()) ?? -Infinity) + GREW_M2);
}

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { against: { type: 'string' }, towers: { type: 'string', default: TOWERS_DIR } }
  });
  const before = values.against
    ? (JSON.parse(readFileSync(values.against, 'utf8')) as Overlap[])
    : null;
  const now = await overlapsIn(resolve(values.towers));
  console.log(JSON.stringify(before ? newOrGrown(now, before) : now, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
  );
