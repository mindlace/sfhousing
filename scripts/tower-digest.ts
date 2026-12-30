// `npx tsx scripts/tower-digest.ts <out.json> [--quick] [--sample <n>] [--part <i>/<n>]
// [--against <old.json>]`: a hash of what every shape file (`pipeline/towers/`) draws: the file, its
// solids, its joined mesh and the pieces the map draws of it. A change to the towers' code that
// is to leave the committed files alone writes the same hashes as before it. `--quick` stops at the
// solids and needs no city. `--sample` takes so many files, evenly spaced by size; `--part` takes
// one share of them, so that several may run at once. `--against` prints what differs from an
// earlier run: exit 1 on a difference, 2 when it cannot run.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cacheRoot, sharedCache } from '../pipeline/lib/cache-root';
import type { Duck } from '../pipeline/lib/duck';
import { onLots } from '../pipeline/lib/towers/faults';
import { shapeMesh } from '../pipeline/lib/towers/join';
import {
  readShapeFiles,
  shapeFileName,
  shapeHash,
  TOWERS_DIR,
  type ShapeFile
} from '../pipeline/lib/towers/shape';
import { replacedBy, siteOf } from '../pipeline/lib/towers/site';
import { allMeshes, type LocalMesh } from '../pipeline/lib/towers/solids';
import { openCity } from '../pipeline/steps/towers-building';

const USAGE =
  'usage: tower-digest.ts <out.json> [--quick] [--sample <n>] [--part <i>/<n>] ' +
  '[--against <old.json>]';

/** sha256 each; a stage that could not be made is `failed: <why>`. */
export interface TowerDigest {
  shape: string;
  solids: string;
  mesh?: string;
  pieces?: string;
}

const STAGES = ['shape', 'solids', 'mesh', 'pieces'] as const;

/** sha256 of the parts, each part's length in bytes going in before it. */
export function digestOf(parts: readonly (string | ArrayBufferView)[]): string {
  const hash = createHash('sha256');
  for (const part of parts) {
    const bytes =
      typeof part === 'string'
        ? Buffer.from(part)
        : new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
    hash.update(`${bytes.byteLength}:`).update(bytes);
  }
  return hash.digest('hex');
}

/** One line a file that differs, in the order of the names; only what both have is compared. */
export function differences(
  old: Record<string, TowerDigest>,
  now: Record<string, TowerDigest>
): string[] {
  const names = [...new Set([...Object.keys(old), ...Object.keys(now)])].sort();
  return names.flatMap((name) => {
    const [a, b] = [old[name], now[name]];
    if (!a) return [`${name}: new`];
    if (!b) return [`${name}: gone`];
    const differs = STAGES.filter((s) => a[s] !== undefined && b[s] !== undefined && a[s] !== b[s]);
    return differs.length ? [`${name}: ${differs.join(', ')}`] : [];
  });
}

const meshParts = (m: LocalMesh) => [m.positions, m.indices, m.groups];

/** What `solids` would draw of the file, or why it draws nothing. */
async function piecesHash(db: Duck, file: ShapeFile, mesh: LocalMesh): Promise<string> {
  const site = await siteOf(db, file.bid, replacedBy(file));
  const { built } = await onLots(db, file, mesh, site);
  if ('fallback' in built) return digestOf(['fallback', built.fallback, built.why]);
  return digestOf(
    [...built.pieces.keys()].sort().flatMap((lot) => {
      const p = built.pieces.get(lot)!;
      return [lot, p.x, p.y, p.zDm, p.normals, p.gradient, p.indices];
    })
  );
}

/** The file's hashes; without a city, only the file's and its solids', those cut away among them. */
export async function towerDigest(file: ShapeFile, db: Duck | null): Promise<TowerDigest> {
  const digest: Partial<TowerDigest> = {};
  try {
    digest.shape = shapeHash(file);
    digest.solids = digestOf(allMeshes(file.shape).flatMap((s) => [s.name, ...meshParts(s.mesh)]));
    if (db) {
      const mesh = await shapeMesh(file);
      digest.mesh = digestOf(meshParts(mesh));
      digest.pieces = await piecesHash(db, file, mesh);
    }
  } catch (error) {
    const failed = `failed: ${error instanceof Error ? error.message : String(error)}`;
    for (const stage of db ? STAGES : STAGES.slice(0, 2)) digest[stage] ??= failed;
  }
  return digest as TowerDigest;
}

/** Largest first. */
const bySize = (files: ShapeFile[]): ShapeFile[] =>
  files
    .map((file) => ({ file, size: JSON.stringify(file.shape).length }))
    .sort((a, b) => b.size - a.size)
    .map(({ file }) => file);

/** `n` of the files, evenly spaced by size. */
const sampleOf = (files: ShapeFile[], n: number): ShapeFile[] =>
  n >= files.length
    ? files
    : Array.from({ length: n }, (_, i) => files[Math.floor(((i + 0.5) * files.length) / n)]);

/** One of `parts`, dealt back and forth so that the parts take about as long; counts from 1. */
const partOf = (files: ShapeFile[], part: number, parts: number): ShapeFile[] =>
  files.filter((_, i) => {
    const [row, place] = [Math.floor(i / parts), i % parts];
    return (row % 2 ? parts - 1 - place : place) === part - 1;
  });

/** The city's tables in this worktree's own cache, from the raw files of the machine's. */
function openLiveCity(): Promise<Duck> {
  const root = resolve(import.meta.dirname, '..');
  return openCity(
    {
      lockPath: join(root, 'pipeline/sources.lock.json'),
      rawDir: sharedCache(cacheRoot()).raw,
      byName: false,
      repoRoot: root,
      err: console.error
    },
    join(root, 'pipeline/.cache/towers')
  );
}

interface Args {
  out: string;
  quick: boolean;
  sample?: number;
  part?: [part: number, parts: number];
  against?: string;
}

function argsOf(argv: string[]): Args {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      quick: { type: 'boolean', default: false },
      sample: { type: 'string' },
      part: { type: 'string' },
      against: { type: 'string' }
    }
  });
  const sample = values.sample === undefined ? undefined : Number(values.sample);
  const part = values.part
    ?.match(/^(\d+)\/(\d+)$/)
    ?.slice(1)
    .map(Number) as Args['part'];
  if (
    positionals.length !== 1 ||
    (sample !== undefined && !(Number.isInteger(sample) && sample > 0)) ||
    (values.part !== undefined && !(part && part[0] >= 1 && part[0] <= part[1]))
  )
    throw new Error(USAGE);
  return { out: positionals[0], quick: values.quick, sample, part, against: values.against };
}

const minutes = (ms: number): string => `${(ms / 60_000).toFixed(1)} minutes`;

async function main(argv: string[]): Promise<number> {
  const args = argsOf(argv);
  // read first: with a wrong name, no time is spent
  const old: Record<string, TowerDigest> | undefined = args.against
    ? JSON.parse(readFileSync(args.against, 'utf8'))
    : undefined;
  const all = bySize([...readShapeFiles(TOWERS_DIR).values()]);
  const sampled = args.sample ? sampleOf(all, args.sample) : all;
  const files = args.part ? partOf(sampled, ...args.part) : sampled;

  const opening = performance.now();
  const db = args.quick ? null : await openLiveCity();
  const start = performance.now();
  const digests: [string, TowerDigest][] = [];
  try {
    for (const file of files) {
      digests.push([shapeFileName(file), await towerDigest(file, db)]);
      if (digests.length % 100 === 0) console.error(`${digests.length} of ${files.length}`);
    }
  } finally {
    db?.close();
  }
  const took = performance.now() - start;

  const now = Object.fromEntries(digests.sort(([a], [b]) => (a < b ? -1 : 1)));
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, `${JSON.stringify(now, null, 1)}\n`);
  const failed = digests.filter(([, d]) => STAGES.some((s) => d[s]?.startsWith('failed: '))).length;
  console.log(
    `${files.length} files in ${minutes(took)} (city opened in ${minutes(start - opening)}), ` +
      `${failed} failed, written to ${args.out}`
  );
  if (files.length < all.length)
    console.log(
      `all ${all.length} files would take ${minutes((took / files.length) * all.length)}`
    );

  if (!old) return 0;
  // a sample or a part is held to its own files: the rest are not gone
  const held =
    files.length < all.length
      ? Object.fromEntries(Object.entries(old).filter(([name]) => name in now))
      : old;
  const lines = differences(held, now);
  console.log(lines.length ? lines.join('\n') : `${files.length} files, all as they were`);
  return lines.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(2);
    }
  );
