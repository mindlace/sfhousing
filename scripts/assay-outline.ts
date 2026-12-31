// The mapped outline of a building changed in a copy of the tree, for those who judge whether an
// outline catches its building. The assayer finds the outlines by the hash that the lock names, in
// the machine's shared cache, which holds one copy of every source: the changed file never goes there.
// The copy gets a cache of its own, given to the assayer as SFH_CACHE_DIR, with that file in it. The
// survey and the photos in it are links, so a tile that is lacking is fetched to the shared cache, as
// by any other call.
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { cacheRoot, sharedCache } from '../pipeline/lib/cache-root.js';
import { copyFiles } from '../pipeline/lib/copy-file.js';
import { openDuck } from '../pipeline/lib/duck.js';
import { entryHash } from '../pipeline/lib/lidar/artifact.js';
import { rawPath, readLock, sha256File, writeLock } from '../pipeline/lib/lock.js';
import { toFrame, type Point2, type ShapeFile } from '../pipeline/lib/towers/shape.js';
import { cutRing, movedPoint, type Side } from './assay-damage.js';

/** What is done to an outline, by the axes of the building's shape file. */
export type OutlineChange =
  /** The whole of it stands `out` metres further to the side. */
  | { what: 'outline moved'; side: Side; out: number }
  /** What is past `at` towards the side is gone. */
  | { what: 'outline cut'; side: Side; at: number }
  /** Corners past `at` towards the side stand `out` metres further out. */
  | { what: 'outline grown'; side: Side; at: number; out: number };

export interface ChangedOutline {
  file: Pick<ShapeFile, 'bid' | 'frame'>;
  change: OutlineChange;
}

const OUTLINES = 'overture-buildings';
const LOCK = 'pipeline/sources.lock.json';

/** A ring without its closing repeat, in the file's frame. */
export function changedRing(ring: Point2[], change: OutlineChange): Point2[] {
  const { what, side } = change;
  if (what === 'outline cut') return cutRing(ring, side, change.at);
  // every corner is past it
  const before = side[0] === '+' ? -Infinity : Infinity;
  return ring.map(movedPoint(side, what === 'outline moved' ? before : change.at, change.out));
}

/** A point of the file's frame in EPSG:7131. */
function fromFrame(frame: ShapeFile['frame'], point: Point2): Point2 {
  const [x, y] = toFrame({ ...frame, origin: [0, 0], angle: -frame.angle }, point);
  return [x + frame.origin[0], y + frame.origin[1]];
}

const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** The locked outlines written to `to` with those of the buildings changed, all else as it was. */
async function writeOutlines(from: string, to: string, changes: ChangedOutline[]): Promise<void> {
  const db = await openDuck();
  try {
    const cases: string[] = [];
    for (const { file, change } of changes) {
      const [row] = await db.all<{ outline: string }>(`
        SELECT ST_AsGeoJSON(ST_Transform(geom::GEOMETRY, 'EPSG:4326', 'EPSG:7131',
                                         always_xy := true)) AS outline
        FROM read_parquet(${q(from)}) WHERE id = ${q(file.bid)}`);
      if (!row) throw new Error(`the map has no outline of ${file.bid}`);
      const { type, coordinates } = JSON.parse(row.outline) as {
        type: string;
        coordinates: Point2[][];
      };
      if (type !== 'Polygon' || coordinates.length !== 1)
        throw new Error(`the outline of ${file.bid} is not one ring: take another building`);
      const ring = coordinates[0].slice(0, -1).map((point) => toFrame(file.frame, point));
      const changed = changedRing(ring, change).map((point) => fromFrame(file.frame, point));
      const text = [...changed, changed[0]].map((point) => point.join(' ')).join();
      cases.push(`WHEN ${q(file.bid)} THEN ST_Transform(ST_GeomFromText('POLYGON((${text}))'),
        'EPSG:7131', 'EPSG:4326', always_xy := true)`);
    }
    await db.run(`
      COPY (
        SELECT * REPLACE (
          (CASE id ${cases.join(' ')} ELSE geom::GEOMETRY END)::GEOMETRY('OGC:CRS84') AS geom)
        FROM read_parquet(${q(from)}) ORDER BY id
      ) TO ${q(to)} (FORMAT parquet, COMPRESSION zstd)`);
  } finally {
    db.close();
  }
}

/** A cache folder with what the assayer reads: copies of the raw files, links to the survey. */
function ownCache(shared: string, cache: string, raw: string[]): void {
  copyFiles(sharedCache(shared).raw, sharedCache(cache).raw, raw);
  // the program built already, so that it is not built again
  const programs = join(shared, 'assayer/programs');
  const built = existsSync(programs) ? readdirSync(programs) : [];
  copyFiles(
    programs,
    join(cache, 'assayer/programs'),
    built.map((key) => join(key, 'assay')).filter((file) => existsSync(join(programs, file)))
  );
  mkdirSync(join(cache, 'assayer'), { recursive: true, mode: 0o700 });
  // The survey and the photos as they are, and the slots, which keep all servers of the machine to
  // their jobs at once.
  for (const name of ['ept', 'imagery', 'assayer/slots'])
    if (existsSync(join(shared, name))) symlinkSync(join(shared, name), join(cache, name));
}

/**
 * Gives the copy of the tree the outlines changed: a cache of its own in the new folder `cache`, and a
 * lock that names the changed file. The boxes and roof fits stay as they were and are said to be
 * derived from the changed outlines. So the shift stays, and of today's shape only what is made from
 * the outline itself follows the change.
 */
export async function withOutlines(
  tree: string,
  shared: string,
  cache: string,
  changes: ChangedOutline[]
): Promise<void> {
  const lockPath = join(tree, LOCK);
  const { sources } = readLock(lockPath);
  const outlines = sources.find(({ id }) => id === OUTLINES);
  if (outlines?.files.length !== 1) throw new Error(`the lock has no one file of ${OUTLINES}`);
  const [file] = outlines.files;
  const used = sources.flatMap(({ id, files }) => (id === 'building-solids' ? [] : files));
  const names = used.map(({ sha256 }) => sha256).filter((sha256) => sha256 !== file.sha256);
  ownCache(shared, cache, [...new Set(names)]);

  const { raw } = sharedCache(cache);
  const part = join(raw, 'outlines.part');
  await writeOutlines(rawPath(sharedCache(shared).raw, file), part, changes);
  const sha256 = await sha256File(part);
  const changed = { ...outlines, files: [{ ...file, sha256, bytes: statSync(part).size }] };
  renameSync(part, rawPath(raw, changed.files[0]));
  const nameOf = (entry: typeof outlines) => `${OUTLINES}=${entryHash(entry).slice(0, 12)}`;
  writeLock(lockPath, {
    sources: sources.map((entry) =>
      entry === outlines
        ? changed
        : {
            ...entry,
            upstreamVersion: entry.upstreamVersion.replace(nameOf(outlines), nameOf(changed))
          }
    )
  });
}

/** For `inCopy`: the outlines changed in the copy, and the environment that its assayer needs. */
export const outlinesChanged =
  (changes: ChangedOutline[]) =>
  async (tree: string): Promise<Record<string, string>> => {
    // short, as the path of a socket has to be
    const cache = join(tree, 'cache');
    await withOutlines(tree, cacheRoot(), cache, changes);
    return { SFH_CACHE_DIR: cache };
  };
