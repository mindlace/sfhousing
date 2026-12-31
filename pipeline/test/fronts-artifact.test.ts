import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FRONTS, FRONT_TYPES, FRONT_TYPE_YEARS } from '../fronts-config';
import { openDuck, type Duck } from '../lib/duck';
import {
  FRONTS_FILES,
  FRONTS_GATED,
  FRONTS_ID,
  FRONTS_RECORDED,
  frontsInputsOf,
  frontsLiveProblem,
  frontsLockProblem,
  frontsStaleWarnings,
  frontsUpstreamVersion,
  readFronts
} from '../lib/fronts/artifact';
import { canonicalJson, readLock, writeLock, type Lock, type LockEntry } from '../lib/lock';
import { OUTLINES_FILES, OUTLINES_ID } from '../lib/outlines/artifact';
import { frontsCodeHash } from '../lib/version';
import { LIDAR_LOCK } from '../sources/lidar';
import { BuildError, build, staleWarnings } from '../steps/build';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const CODE = 'c'.repeat(64);
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The outlines are recorded by their table alone, which is found by its name. */
const nameOf = (id: string): string => (id === OUTLINES_ID ? OUTLINES_FILES.outlines : 'f');

const entry = (id: string, seed = 'a'): LockEntry => ({
  id,
  files: [{ url: 'u', sha256: sha(`${id}${seed}`), bytes: 1, archiveKey: 'k', name: nameOf(id) }],
  retrievedAt: '2026-01-01T00:00:00Z',
  upstreamVersion: 'v',
  rowCount: 1,
  license: 'x',
  homepage: 'h'
});
/** Every recorded source, those in `moved` with other files than at first. */
const main = (...moved: string[]): Lock => ({
  sources: FRONTS_RECORDED.map((id) => entry(id, moved.includes(id) ? 'b' : 'a'))
});
/** `lock` with a fronts entry derived from the sources as they were at first. */
const withFronts = (lock: Lock, from = frontsInputsOf(main(), CODE)): Lock => ({
  sources: [...lock.sources, { ...entry(FRONTS_ID), upstreamVersion: frontsUpstreamVersion(from) }]
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('building-fronts artifact', () => {
  it('records the code, the numbers, the hidden blocks and each source', () => {
    const inputs = frontsInputsOf({ sources: [entry('building-boxes')] }, CODE);
    expect(inputs).toEqual({
      code: CODE,
      config: sha(canonicalJson({ FRONTS, FRONT_TYPES, FRONT_TYPE_YEARS })),
      hide: [],
      sources: {
        ...Object.fromEntries(FRONTS_RECORDED.map((id) => [id, 'none'])),
        'building-boxes': sha(sha('building-boxesa'))
      }
    });
    expect(frontsUpstreamVersion(inputs)).toMatch(
      new RegExp(
        '^fronts/2 code=c{12} config=\\w{12} hide=none ' +
          'building-outlines=none ' +
          'building-boxes=\\w{12} overture-buildings=none datasf-parcels=none ground-surface=none ' +
          'datasf-streets=none ' +
          'datasf-assessor-roll=none datasf-landuse-2023=none datasf-parcel-attrs=none ' +
          'datasf-addresses=none$'
      )
    );
    const hidden = frontsInputsOf(main(), CODE, ['3512', '0026T']);
    expect(hidden.hide).toEqual(['0026T', '3512']);
    expect(frontsUpstreamVersion(hidden)).toMatch(/ hide=[0-9a-f]{12} /);
  });

  it.each(FRONTS_GATED)('stops a build when %s moved', (id) => {
    expect(frontsLockProblem(withFronts(main()))).toBeNull();
    expect(frontsLockProblem(withFronts(main(id)))).toMatch(
      new RegExp(
        `^building-fronts were derived from ${id} \\w{12}, the lock has \\w{12}: ` +
          'run npm run pipeline -- fronts$'
      )
    );
    expect(frontsStaleWarnings(withFronts(main(id)), CODE)).toEqual([]);
  });

  it.each(FRONTS_RECORDED.filter((id) => !(FRONTS_GATED as readonly string[]).includes(id)))(
    'only warns when %s moved',
    (id) => {
      expect(frontsLockProblem(withFronts(main(id)))).toBeNull();
      expect(frontsStaleWarnings(withFronts(main(id)), CODE)).toEqual([
        expect.stringMatching(
          new RegExp(
            `^building-fronts were derived from ${id} \\w{12}, the lock has \\w{12}: ` +
              'run npm run pipeline -- fronts to refresh$'
          )
        )
      ]);
    }
  );

  it('warns on other code, other numbers and hidden readings', () => {
    expect(frontsStaleWarnings(withFronts(main()), CODE)).toEqual([]);
    expect(frontsStaleWarnings(withFronts(main()), 'd'.repeat(64))).toEqual([
      expect.stringMatching(/fronts code c{12}, this tree has d{12}/)
    ]);
    const older = { ...frontsInputsOf(main(), CODE), config: 'e'.repeat(64) };
    expect(frontsStaleWarnings(withFronts(main(), older), CODE)).toEqual([
      expect.stringMatching(/FRONTS config e{12}, this tree has \w{12}/)
    ]);
    const hidden = frontsInputsOf(main(), CODE, ['3512']);
    expect(frontsStaleWarnings(withFronts(main(), hidden), CODE)).toEqual([
      expect.stringMatching(/readings hidden: run npm run pipeline -- fronts/)
    ]);
  });

  it('has a live build refuse any fronts, whose credit is gone, and take a lock with none', () => {
    expect(frontsLiveProblem(main())).toBeNull();
    const problem =
      'building-fronts in the lock: house fronts are not in the live dataset, and the credit of ' +
      'the street photos went with them: take the entry out of the lock and run npm run ' +
      'pipeline -- solids, or bring the credit back first (docs/dev/house-fronts.md)';
    expect(frontsLiveProblem(withFronts(main()))).toBe(problem);
    expect(frontsLiveProblem(withFronts(main(), frontsInputsOf(main(), CODE, ['3512'])))).toBe(
      problem
    );
    // one of another format too: to make it anew would be the wrong advice
    expect(frontsLiveProblem({ sources: [...main().sources, entry(FRONTS_ID)] })).toBe(problem);
  });

  it('says nothing without an entry, and stops on one in another format', () => {
    expect(frontsLockProblem(main('building-boxes'))).toBeNull();
    expect(frontsStaleWarnings(main(), 'd'.repeat(64))).toEqual([]);
    const odd = { sources: [...main().sources, entry(FRONTS_ID)] };
    expect(frontsLockProblem(odd)).toMatch(/not fronts\/2: v: run npm run pipeline -- fronts$/);
    expect(frontsStaleWarnings(odd, CODE)).toEqual([]);
  });
});

describe('the committed mini building-fronts artifact', () => {
  const lock = readLock(join(MINI, 'sources.lock.json'));
  let db: Duck;
  beforeAll(async () => {
    db = await openDuck();
  });
  afterAll(() => db.close());

  it('is current: derived by the fronts code and from the sources of this tree', async () => {
    expect(lock.sources.some((s) => s.id === FRONTS_ID)).toBe(true);
    expect(frontsLockProblem(lock)).toBeNull();
    expect(frontsStaleWarnings(lock, await frontsCodeHash(REPO))).toEqual([]);
  });

  it('holds a record a house, the sides of every building and the report', async () => {
    const got = (await readFronts(db, lock, join(MINI, 'raw'), true))!;
    const typeOf = (bid: string) => {
      const r = got.records.get(bid);
      return r && [r.source, r.type];
    };
    expect(typeOf('b01')).toEqual(['read', 'FCB']);
    expect(typeOf('b02')).toEqual(['read', 'AP']);
    expect(typeOf('b06')).toEqual(['guessed', 'MR']);
    expect(typeOf('b10')).toEqual(['guessed', 'AP']);
    for (const bid of ['b04', 'b13']) expect(typeOf(bid)?.[0]).toBe('guessed');
    expect(typeOf('b14')).toBeUndefined();
    // A "?": five floors suit its 16 m or so.
    expect(got.records.get('b02')!.floors).toBe(5);
    expect(got.records.get('b10')!.lot).toBe('3512010');

    expect(got.sides.has('b14')).toBe(false);
    const [side] = got.sides.get('b01')!;
    expect(side).toMatchObject({ bid: 'b01', ordinal: 0, street: 'MISSION ST', role: 'main' });
    expect(side.pavementM).toHaveLength(Math.ceil(side.lengthM) + 1);
    // The building stands at 20 m, the pavement below it.
    for (const m of side.pavementM) expect(m).toBeLessThan(20);
    for (const bid of got.records.keys()) expect(got.sides.get(bid)![0].role).toBe('main');

    expect(got.report).toMatchObject({ houses: got.records.size, read: 2 });
    expect(got.report.none.tower).toBe(1);
    expect(got.report).toEqual(
      JSON.parse(readFileSync(join(MINI, 'raw', FRONTS_FILES.report), 'utf8'))
    );
  });

  it('is null for a lock without one', async () => {
    const without = { sources: lock.sources.filter((s) => s.id !== FRONTS_ID) };
    expect(await readFronts(db, without, join(MINI, 'raw'), true)).toBeNull();
  });
});

describe('build and the building-fronts lock entry', () => {
  const mini = () => readLock(join(MINI, 'sources.lock.json'));

  it('warns on another address list, and not on this tree', async () => {
    const warnings = async (lock: Lock) =>
      (await staleWarnings(lock, LIDAR_LOCK.fixture, REPO)).filter((w) => w.startsWith(FRONTS_ID));
    expect(await warnings(mini())).toEqual([]);
    const moved = mini();
    moved.sources.find((s) => s.id === 'datasf-addresses')!.files[0].sha256 = sha('other');
    expect(await warnings(moved)).toEqual([expect.stringContaining('datasf-addresses')]);
  });

  it('says nothing of a lock with none', async () => {
    const none = { sources: mini().sources.filter((s) => s.id !== FRONTS_ID) };
    const warnings = await staleWarnings(none, LIDAR_LOCK.fixture, REPO);
    expect(warnings.filter((w) => w.includes(FRONTS_ID))).toEqual([]);
  });

  it.each(FRONTS_GATED)('stops before writing anything when %s moved', async (id) => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-build-fronts-'));
    dirs.push(root);
    cpSync(join(MINI, 'raw'), join(root, 'raw'), { recursive: true });
    const lockPath = join(root, 'sources.lock.json');
    const at = frontsInputsOf(mini(), CODE);
    at.sources[id] = '0'.repeat(64);
    // no files: the raw check passes and the gate is what stops the build
    const fronts = {
      ...entry(FRONTS_ID),
      files: [],
      upstreamVersion: frontsUpstreamVersion(at)
    };
    const kept = mini().sources.filter((s) => s.id !== FRONTS_ID);
    writeLock(lockPath, { sources: [...kept, fronts] });
    const run = build({
      lockPath,
      rawDir: join(root, 'raw'),
      rawByName: true,
      outRoot: join(root, 'out'),
      derivedRoot: join(root, 'out/derived'),
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      skipTiles: true
    });
    await expect(run).rejects.toBeInstanceOf(BuildError);
    await expect(run).rejects.toThrow(
      new RegExp(`building-fronts were derived from ${id} .*run npm run pipeline -- fronts$`)
    );
    expect(existsSync(join(root, 'out/fixture-0'))).toBe(false);
  });
});
