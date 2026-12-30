// `npx tsx scripts/record-reviews.ts <folder> [--dry-run]`: writes the verdicts of the full review of
// 29 December 2026 into the shape files (`pipeline/towers/`). It was made for that one run: the folder
// has the packets' data (`key/`), the readers' verdicts (`verdicts/`) and what the newer photos show
// changed (`photo-change/changed.json`), and is only read. A verdict goes in only when the file says
// today what it said when it was judged. Prints each verdict that was not recorded and why, and the
// counts; `--dry-run` does it in a copy of the files. Exit 2 when it cannot run. Then run
// `scripts/assay score --stale`: the trees of the reviews change what the comparisons count.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Refused } from '../pipeline/assayer/buildings';
import { writeVerdict, type Packet } from '../pipeline/assayer/review-file';
import { cacheRoot, sharedCache } from '../pipeline/lib/cache-root';
import type { Duck } from '../pipeline/lib/duck';
import { canonicalJson } from '../pipeline/lib/lock';
import { isReviewed } from '../pipeline/lib/towers/review';
import { reviewHashes } from '../pipeline/lib/towers/review-hashes';
import {
  OLD_KEYS,
  parseShapeFile,
  readShapeFiles,
  TOWERS_DIR,
  type ShapeFile,
  type Verdict
} from '../pipeline/lib/towers/shape';
import { replacedBy, siteOf, type RawFiles } from '../pipeline/lib/towers/site';
import { openCity } from '../pipeline/steps/towers-building';

/** The commit whose files and tools the packets were made with. */
const JUDGED_AT = 'b3194ce07';
/** The day of the readers' verdicts, which their files do not say. */
const DAY = '2026-12-29';
/** From this set on a set is a second look at cases of the others. */
const SECOND_LOOKS = 180;
/** What a photo shows of a building that has changed: its model needs work, whatever was said. */
const CHANGED = ['gone', 'replaced', 'rebuilt', 'part added', 'part removed'];

interface Said {
  verdict: Verdict;
  why: string;
}

/** A shape file with what was found of it. */
export interface Case {
  /** The file's name. */
  name: string;
  /** Its text when the packet was made. */
  judged: string;
  packet: Packet;
  /** The reader's verdict; none when nobody read the packet. */
  said?: Said;
  change?: { kind: string; note: string };
}

/** Each case's verdict, the second look's where there was one. */
export function latest(
  sets: Readonly<Record<string, readonly (Said & { case: string })[]>>
): Map<string, Said> {
  const all = new Map<string, Said>();
  const isSecond = (set: string) => Number(set) >= SECOND_LOOKS;
  for (const second of [false, true]) {
    const seen = new Set<string>();
    for (const set of Object.keys(sets).filter((name) => isSecond(name) === second))
      for (const said of sets[set]) {
        if (seen.has(said.case)) throw new Error(`${said.case} is judged twice, again in ${set}`);
        seen.add(said.case);
        all.set(said.case, said);
      }
  }
  return all;
}

const sha256 = (value: unknown): string =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');

type Fields = Record<string, unknown>;

/**
 * What in the file is not as the packet showed it, or null. The tool of then hashed the old keys too,
 * so its hash first proves the text that was judged, and then the two texts are held together.
 */
function notAsJudged({ judged, packet }: Case, text: string): string | null {
  const [then, now] = [judged, text].map((of) => JSON.parse(of) as Fields);
  const { scores: _, outside = [], ...shape } = then;
  if (sha256(shape) !== packet.hashes.shape || sha256(outside) !== packet.hashes.outside)
    return `the file at ${JUDGED_AT} is not the file that the packet was made of`;
  const found = ['review', 'comparison', ...OLD_KEYS];
  const changed = [...new Set([...Object.keys(then), ...Object.keys(now)])]
    .filter((key) => !found.includes(key))
    .filter((key) => sha256(then[key] ?? null) !== sha256(now[key] ?? null));
  return changed.length ? `changed since it was judged: ${changed.join(', ')}` : null;
}

/** The verdict to write, the owner's own where that stays; or why there is none. */
function toGive(
  { said, change }: Case,
  { review }: ShapeFile,
  ownerStays: boolean
): (Said & { by: 'owner' | 'agent'; date: string }) | { not: string } | null {
  if (ownerStays) return review!.excused ? { not: 'the owner has judged it' } : { ...review! };
  const changed = change && CHANGED.includes(change.kind);
  if (!said)
    return changed ? { not: `${change.kind} by the photos, and nobody has reviewed it` } : null;
  const given = { ...said, by: 'agent', date: DAY } as const;
  if (!changed) return given;
  const why = `${said.why} By the photos of 2023 and 2025 (${change.kind}): ${change.note}`;
  return { ...given, verdict: 'fix', why };
}

interface Recorded {
  recorded: string;
  /** What `writeVerdict` says of it. */
  line: string;
  /** What was given up for the owner's verdict: the reader's, or a change by the photos. */
  kept?: string;
}

/** Writes what there is to write of the case and says what, or why not; null when there is nothing. */
export async function record(
  o: RawFiles,
  db: Duck,
  towersDir: string,
  of: Case
): Promise<Recorded | { not: string } | null> {
  const { name, packet } = of;
  const text = readFileSync(join(towersDir, name), 'utf8');
  const file = parseShapeFile(text, name);
  const now = reviewHashes(o, file, await siteOf(db, file.bid, replacedBy(file)));
  const ownerStays = file.review?.by === 'owner' && isReviewed(file, now);
  const given = toGive(of, file, ownerStays);
  if (!given || 'not' in given) return given;
  const not = notAsJudged(of, text);
  if (not) return { not };
  // of the same shape and the same outside; whether the points are the same, writeVerdict asks
  const hashes = { ...now, points: packet.hashes.points };
  const { verdict, by, why, date } = given;
  try {
    const line = await writeVerdict(o, db, {
      ...{ towersDir, name, text, verdict, by, why, date },
      packet: { ...packet, hashes }
    });
    if (!ownerStays) return { recorded: `${verdict} by ${by}`, line };
    const over = [of.said && `the reader said ${of.said.verdict}`, of.change?.kind].filter(Boolean);
    return {
      ...{ recorded: `places of ${verdict} by owner`, line },
      ...(over.length && { kept: `the owner said ${verdict} on ${date}; ${over.join(', ')}` })
    };
  } catch (error) {
    if (error instanceof Refused) return { not: error.message };
    throw error;
  }
}

const readJson = <T>(...path: string[]): T => JSON.parse(readFileSync(join(...path), 'utf8')) as T;

/** Every case of the folder, with the text of its file when its packet was made. */
function casesIn(folder: string): Case[] {
  const names = readdirSync(join(folder, 'verdicts')).filter((name) => /^\d+\.json$/.test(name));
  const said = latest(
    Object.fromEntries(
      names.map((name) => [name.slice(0, -'.json'.length), readJson(folder, 'verdicts', name)])
    )
  );
  const changes = readJson<{ case: string; kind: string; note: string }[]>(
    folder,
    'photo-change/changed.json'
  );
  const index = readJson<{ case: string; file: string }[]>(folder, 'key/index.json');
  return index.map(({ case: id, file: name }) => ({
    name,
    judged: execFileSync('git', ['show', `${JUDGED_AT}:pipeline/towers/${name}`], {
      cwd: TOWERS_DIR,
      encoding: 'utf8',
      maxBuffer: 1 << 28
    }),
    packet: readJson<Packet>(folder, 'key', `${id}.json`),
    said: said.get(id),
    change: changes.find((change) => change.case === id)
  }));
}

/** How many there are of each, the most first. */
function countsOf(kinds: readonly string[]): string {
  const counts = [...Map.groupBy(kinds, (kind) => kind)].map(([kind, of]) => [kind, of.length]);
  counts.sort(([, a], [, b]) => Number(b) - Number(a));
  return counts.map(([kind, count]) => `${count} ${kind}`).join(', ') || 'none';
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false } }
  });
  if (positionals.length !== 1) throw new Error('usage: record-reviews.ts <folder> [--dry-run]');
  const cases = casesIn(positionals[0]);
  const root = resolve(import.meta.dirname, '..');
  const o = {
    lockPath: join(root, 'pipeline/sources.lock.json'),
    rawDir: sharedCache(cacheRoot()).raw,
    byName: false,
    repoRoot: root,
    err: console.error
  };
  const copy = values['dry-run'] ? mkdtempSync(join(tmpdir(), 'record-reviews-')) : null;
  if (copy) cpSync(TOWERS_DIR, copy, { recursive: true });
  const towersDir = copy ?? TOWERS_DIR;
  const db = await openCity(o, join(root, 'pipeline/.cache/towers'));
  try {
    const recorded: string[] = [];
    let not = 0;
    for (const of of cases) {
      const made = await record(o, db, towersDir, of);
      if (made && 'not' in made) {
        not++;
        console.log(`not recorded: ${of.name}: ${made.not}`);
      } else if (made) {
        recorded.push(made.recorded);
        if (made.kept) {
          not++;
          console.log(`not recorded, its places alone: ${of.name}: ${made.kept}`);
        }
        if (made.line.includes('not asked about')) console.log(made.line);
      }
    }
    const reviews = [...readShapeFiles(towersDir).values()].map(({ review }) =>
      review ? `${review.verdict} by ${review.by}` : 'with no verdict'
    );
    console.log(`${values['dry-run'] ? 'would record' : 'recorded'}: ${countsOf(recorded)}`);
    console.log(`not recorded: ${not}`);
    console.log(`${reviews.length} files: ${countsOf(reviews)}`);
    return 0;
  } finally {
    db.close();
    if (copy) rmSync(copy, { recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(2);
    }
  );
