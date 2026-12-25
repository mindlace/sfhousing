// Overture's road segments as a locked source. The release's parquet is on S3: here the query runs
// for real on a hand-made one, put in the place of the glob it asks for.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { GROUND } from '../ground-config';
import { openDuck, type Duck } from '../lib/duck';
import { gridBounds } from '../lib/ground/terrain';
import { rawPath, readLock, writeLock, type Lock } from '../lib/lock';
import { overtureReleaseProblem } from '../sources/overture';
import { ROADS_ID, fetchOvertureRoads, readRoadSegments } from '../sources/overture-roads';
import { DEFAULT_FETCH_IDS, FETCH_IDS, LOCK_PATH, fetchAll } from '../steps/fetch';

const RELEASE = '2026-12-16.0';
const GLOB = `s3://overturemaps-us-west-2/release/${RELEASE}/theme=transportation/type=segment/*`;
const [WEST, SOUTH, EAST, NORTH] = gridBounds(GROUND.grid);
const LAT = 37.76;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'overture-roads-'));
  temps.push(d);
  return d;
};

interface Row {
  id: string;
  from: [number, number];
  to: [number, number];
  dataset?: string;
  license?: string;
  /** The whole `sources` column, in SQL, in place of one row. */
  sources?: string;
}

/** A DuckDB that reads `rows`, as a release's segments, where the query names `RELEASE`'s glob. */
async function duckWith(rows: Row[]): Promise<Duck> {
  const db = await openDuck();
  const file = join(temp(), 'segment.parquet');
  const flags = `[{values: ['is_bridge'], between: [0.25::DOUBLE, 0.75::DOUBLE]}]`;
  const selects = rows.map(({ id, from: [x0, y0], to: [x1, y1], dataset, license, sources }) => {
    const source =
      `{property: '', dataset: '${dataset ?? 'OpenStreetMap'}', ` +
      `license: '${license ?? 'ODbL-1.0'}', record_id: 'w1@2', ` +
      `"between": [0.25::DOUBLE, 0.75::DOUBLE]}`;
    return `SELECT '${id}' AS id, 'road' AS subtype, 'motorway' AS class, 'link' AS subclass,
      [{value: 'link', between: [0::DOUBLE, 1::DOUBLE]}] AS subclass_rules,
      {"primary": 'Road ${id}'} AS names, ${flags} AS road_flags,
      NULL::STRUCT("values" VARCHAR[], "between" DOUBLE[])[] AS rail_flags,
      [{value: 1, between: [0.25::DOUBLE, 0.75::DOUBLE]}] AS level_rules,
      [{connector_id: 'c-${id}', "at": 0::DOUBLE}] AS connectors,
      ${sources ?? `[${source}]`} AS sources,
      ST_GeomFromText('LINESTRING(${x0} ${y0}, ${x1} ${y1})') AS geometry,
      {xmin: ${Math.min(x0, x1)}::DOUBLE, xmax: ${Math.max(x0, x1)}::DOUBLE,
       ymin: ${Math.min(y0, y1)}::DOUBLE, ymax: ${Math.max(y0, y1)}::DOUBLE} AS bbox`;
  });
  await db.run(`COPY (${selects.join(' UNION ALL ')}) TO '${file}' (FORMAT parquet)`);
  return {
    ...db,
    // Without httpfs there is no S3 region to set.
    run: async (sql) => {
      if (!sql.startsWith('SET s3_region')) await db.run(sql.replaceAll(GLOB, file));
    }
  };
}

const INSIDE: Row = { id: 'b', from: [-122.42, LAT], to: [-122.41, LAT] };

async function fetchedRows(rows: Row[]) {
  const raw = temp();
  const db = await duckWith(rows);
  try {
    const entry = await fetchOvertureRoads(RELEASE, raw, db);
    const read = await db.all<{ id: string }>(
      `SELECT * REPLACE (ST_AsText(geom) AS geom)
       FROM read_parquet('${rawPath(raw, entry.files[0])}')`
    );
    return { entry, read };
  } finally {
    db.close();
  }
}

describe('fetchOvertureRoads', () => {
  it('locks one parquet of the named release, ordered by id, with flags and levels as ranges', async () => {
    const { entry, read } = await fetchedRows([
      INSIDE,
      { ...INSIDE, id: 'c', dataset: 'TomTom' },
      { ...INSIDE, id: 'a' }
    ]);

    expect(entry).toMatchObject({
      id: 'overture-roads',
      upstreamVersion: RELEASE,
      rowCount: 3,
      license: 'ODbL-1.0',
      label: 'Overture Maps Roads (OpenStreetMap, TomTom)',
      homepage: 'https://overturemaps.org'
    });
    expect(entry.files).toHaveLength(1);
    expect(entry.files[0]).toMatchObject({ name: 'overture-roads.parquet', url: GLOB });
    expect(entry.files[0].archiveKey).toBe(`sources/${entry.files[0].sha256}.parquet`);
    expect(read.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(read[1]).toEqual({
      id: 'b',
      subtype: 'road',
      class: 'motorway',
      subclass: 'link',
      subclass_rules: [{ value: 'link', between: [0, 1] }],
      name: 'Road b',
      road_flags: [{ values: ['is_bridge'], between: [0.25, 0.75] }],
      rail_flags: null,
      level_rules: [{ value: 1, between: [0.25, 0.75] }],
      connectors: [{ connector_id: 'c-b', at: 0 }],
      sources: [
        {
          property: '',
          dataset: 'OpenStreetMap',
          license: 'ODbL-1.0',
          record_id: 'w1@2',
          between: [0.25, 0.75]
        }
      ],
      geom: 'LINESTRING (-122.42 37.76, -122.41 37.76)'
    });
  });

  it('is read back as segments, their lines in lng/lat', async () => {
    const raw = temp();
    const db = await duckWith([INSIDE]);
    try {
      const { files } = await fetchOvertureRoads(RELEASE, raw, db);
      const [segment, ...rest] = await readRoadSegments(rawPath(raw, files[0]), db);
      expect(rest).toEqual([]);
      expect(segment).toMatchObject({
        id: 'b',
        subtype: 'road',
        class: 'motorway',
        subclass: 'link',
        road_flags: [{ values: ['is_bridge'], between: [0.25, 0.75] }],
        rail_flags: null,
        level_rules: [{ value: 1, between: [0.25, 0.75] }],
        connectors: [{ connector_id: 'c-b', at: 0 }],
        sources: [{ property: '', record_id: 'w1@2', between: [0.25, 0.75] }],
        line: [INSIDE.from, INSIDE.to]
      });
    } finally {
      db.close();
    }
  });

  it('keeps a segment that crosses the edge of the grid', async () => {
    const { read } = await fetchedRows([
      { id: 'east-edge', from: [EAST - 0.001, LAT], to: [EAST + 0.1, LAT] },
      { id: 'right-across', from: [WEST - 0.1, LAT], to: [EAST + 0.1, LAT] },
      { id: 'south-strip', from: [-122.42, SOUTH + 0.001], to: [-122.41, SOUTH + 0.002] },
      { id: 'past-east', from: [EAST + 0.001, LAT], to: [EAST + 0.1, LAT] },
      { id: 'past-west', from: [WEST - 0.1, LAT], to: [WEST - 0.001, LAT] },
      { id: 'past-north', from: [-122.42, NORTH + 0.001], to: [-122.42, NORTH + 0.1] },
      { id: 'past-south', from: [-122.42, SOUTH - 0.1], to: [-122.42, SOUTH - 0.001] }
    ]);
    expect(read.map((r) => r.id)).toEqual(['east-edge', 'right-across', 'south-strip']);
  });

  it('refuses a segment under another licence, and a release that is not one', async () => {
    const run = fetchedRows([{ ...INSIDE, dataset: 'Someone', license: 'CC-BY-4.0' }]);
    await expect(run).rejects.toThrow('Someone is under CC-BY-4.0, not ODbL-1.0');
    const db = await duckWith([INSIDE]);
    try {
      await expect(fetchOvertureRoads('latest', temp(), db)).rejects.toThrow(
        'bad Overture release: latest'
      );
    } finally {
      db.close();
    }
  });

  it.each(['NULL', '[]'])('refuses a segment whose sources are %s', async (sources) => {
    const run = fetchedRows([INSIDE, { ...INSIDE, id: 'c', sources }]);
    await expect(run).rejects.toThrow('overture-roads: 1 segment names no source, so no licence');
  });
});

describe('fetch --only overture-roads', () => {
  /** The committed lock with no roads yet, in a folder of its own. */
  const lockWithoutRoads = () => {
    const lockPath = join(temp(), 'sources.lock.json');
    const lock = readLock(LOCK_PATH);
    writeLock(lockPath, { sources: lock.sources.filter((s) => s.id !== ROADS_ID) });
    return lockPath;
  };

  it('is not fetched by default, and refuses to run without --release', async () => {
    expect(FETCH_IDS as readonly string[]).toContain(ROADS_ID);
    expect(DEFAULT_FETCH_IDS).not.toContain(ROADS_ID);

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const openDb = vi.fn<typeof openDuck>();
    const lockPath = lockWithoutRoads();
    const before = readFileSync(lockPath, 'utf8');
    expect(await fetchAll({ only: ROADS_ID, lockPath, rawDir: temp(), openDb })).toBe(2);
    expect(error).toHaveBeenCalledWith('--only overture-roads needs --release');
    expect(openDb).not.toHaveBeenCalled();
    expect(readFileSync(lockPath, 'utf8')).toBe(before);
  });

  it('leaves every other lock entry as it was; overture-buildings on another release is no problem', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const lockPath = lockWithoutRoads();
    const before = readFileSync(lockPath, 'utf8');
    const code = await fetchAll({
      only: ROADS_ID,
      release: RELEASE,
      lockPath,
      rawDir: temp(),
      openDb: () => duckWith([INSIDE])
    });
    expect(code).toBe(0);

    const lock: Lock = readLock(lockPath);
    const release = (id: string) => lock.sources.find((s) => s.id === id)?.upstreamVersion;
    expect(release(ROADS_ID)).toBe(RELEASE);
    expect(release('overture-buildings')).not.toBe(RELEASE);
    expect(overtureReleaseProblem(lock)).toBeNull();
    writeLock(lockPath, { sources: lock.sources.filter((s) => s.id !== ROADS_ID) });
    expect(readFileSync(lockPath, 'utf8')).toBe(before);
  });
});
