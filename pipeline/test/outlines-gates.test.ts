import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { boxesKey, writeBoxesIndex } from '../lib/boxes-index';
import { FRONTS_ID, frontsInputsOf, frontsLockProblem } from '../lib/fronts/artifact';
import { frontsUpstreamVersion } from '../lib/fronts/artifact';
import { groupFiles, groupKey } from '../lib/group-key';
import { treeReader } from '../lib/import-closure';
import {
  BOXES_FILES,
  BOXES_ID,
  boxesInputsOf,
  boxesLockProblem,
  boxesUpstreamVersion,
  configHash
} from '../lib/lidar/artifact';
import { canonicalJson, readLock, writeLock, type Lock, type LockEntry } from '../lib/lock';
import { ANSWERS_TSV } from '../lib/outlines/answers';
import { OUTLINES_FILES, OUTLINES_ID } from '../lib/outlines/artifact';
import {
  ROOF_FITS_ID,
  roofFitsInputsOf,
  roofFitsLockProblem,
  roofFitsUpstreamVersion
} from '../lib/roofs/artifact';
import {
  SOLIDS_ID,
  solidsInputsOf,
  solidsLockProblem,
  solidsUpstreamVersion
} from '../lib/solids/artifact';
import { boxesCodeHash } from '../lib/version';
import { readLidarLock } from '../sources/lidar';
import { boxesCommand } from '../steps/boxes';
import { boxesReusing } from '../steps/boxes-reuse';
import { BuildError, build, staleWarnings } from '../steps/build';
import { checkV48 } from '../steps/check';
import { outlinesLockCheck } from '../steps/doctor';
import { frontsCommand } from '../steps/fronts';
import { roofsCommand } from '../steps/roofs';
import { solidsCommand } from '../steps/solids';
import { solidsReusing } from '../steps/solids-reuse';
import { openCity } from '../steps/towers-building';
import { MINI } from './helpers';

const REPO = process.cwd();
const CODE = 'c'.repeat(64);
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** An entry whose files are `files`, each with bytes of `seed`. */
const entry = (id: string, seed = 'a', files = [`${id}/data`]): LockEntry => ({
  id,
  files: files.map((name) => ({
    url: 'u',
    sha256: sha(`${name} ${seed}`),
    bytes: 1,
    archiveKey: 'k',
    name
  })),
  retrievedAt: '2026-01-01T00:00:00.000Z',
  upstreamVersion: 'v',
  rowCount: 1,
  license: 'x',
  homepage: 'h'
});
const outlines = (seed = 'a', inputs = 'a'): LockEntry => {
  const [table] = entry(OUTLINES_ID, seed, [OUTLINES_FILES.outlines]).files;
  const [record] = entry(OUTLINES_ID, inputs, [OUTLINES_FILES.inputs]).files;
  const files = [table, record].map((f) => ({ ...f, url: `derived:${f.name}` }));
  return { ...entry(OUTLINES_ID), files };
};
const without = (lock: Lock, ...ids: string[]): Lock => ({
  sources: lock.sources.filter((s) => !ids.includes(s.id))
});
const withEntry = (lock: Lock, one: LockEntry): Lock => ({
  sources: [...without(lock, one.id).sources, one]
});

const SOURCES = [
  'datasf-addresses',
  'datasf-assessor-roll',
  'datasf-footprints',
  'datasf-landuse-2023',
  'datasf-neighborhoods',
  'datasf-parcel-attrs',
  'datasf-parcels',
  'datasf-streets',
  'ground-surface',
  'overture-building-parts',
  'overture-buildings',
  'protomaps-basemap',
  'usgs-lidar-sf'
];
const survey: Lock = { sources: [entry('usgs-lidar-sf')] };

/** Everything the four artifacts are made of, and each of them made of it. */
function lockOfNow(): Lock {
  let lock: Lock = { sources: [...SOURCES.map((id) => entry(id)), outlines()] };
  const add = (id: string, upstreamVersion: string): void => {
    lock = withEntry(lock, { ...entry(id), upstreamVersion });
  };
  add(BOXES_ID, boxesUpstreamVersion(boxesInputsOf(lock, survey, CODE)));
  const run = { code: CODE, roofer: '', sample: false };
  add(ROOF_FITS_ID, roofFitsUpstreamVersion(roofFitsInputsOf(lock, survey, run)));
  add(FRONTS_ID, frontsUpstreamVersion(frontsInputsOf(lock, CODE)));
  add(SOLIDS_ID, solidsUpstreamVersion(solidsInputsOf(lock, survey, CODE)));
  return lock;
}

/** What each entry was made by and of before the outlines, in the form it had then. */
const BEFORE: Record<string, { schema: string; fields: string[] }> = {
  [BOXES_ID]: {
    schema: 'boxes/2',
    fields: [
      'overture-buildings',
      'overture-building-parts',
      'usgs-lidar-sf',
      'datasf-parcels',
      'datasf-streets',
      'datasf-neighborhoods'
    ]
  },
  [ROOF_FITS_ID]: {
    schema: 'roof-fits/1',
    fields: ['roofer', 'sample', BOXES_ID, 'overture-buildings', 'usgs-lidar-sf', 'sf-irg-2023']
  },
  [FRONTS_ID]: {
    schema: 'fronts/1',
    fields: [
      'hide',
      BOXES_ID,
      'overture-buildings',
      'datasf-parcels',
      'ground-surface',
      'datasf-streets',
      'datasf-assessor-roll',
      'datasf-landuse-2023',
      'datasf-parcel-attrs',
      'datasf-addresses'
    ]
  },
  [SOLIDS_ID]: {
    schema: 'solids/3',
    fields: [
      BOXES_ID,
      'overture-buildings',
      'datasf-parcels',
      'protomaps-basemap',
      ROOF_FITS_ID,
      FRONTS_ID,
      'ground-surface',
      'overture-building-parts',
      'datasf-footprints',
      'datasf-landuse-2023',
      'datasf-neighborhoods',
      'usgs-lidar-sf'
    ]
  }
};
/** The lock of now, its four artifacts as they were before the outlines, each of these inputs. */
function lockOfBefore(): Lock {
  const now = lockOfNow();
  const absent: Record<string, string> = { roofer: '-', sample: '0', hide: 'none' };
  const prefixOf = (id: string): string => {
    const found = now.sources.find((s) => s.id === id);
    return found
      ? sha(found.files.map((f) => f.sha256).join(',')).slice(0, 12)
      : (absent[id] ?? '-');
  };
  return {
    sources: now.sources.map((s) => {
      const was = BEFORE[s.id];
      if (!was) return s;
      const fields = was.fields.map((f) => `${f}=${prefixOf(f)}`).join(' ');
      const c = 'c'.repeat(12);
      return { ...s, upstreamVersion: `${was.schema} code=${c} config=${c} ${fields}` };
    })
  };
}

const STEPS = [
  ['boxes', boxesLockProblem],
  ['roofs', roofFitsLockProblem],
  ['fronts', frontsLockProblem],
  ['solids', solidsLockProblem]
] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** A folder of its own with a copy of the mini's locks and sources, `change` made to the lock. */
function mini(change: (lock: Lock) => Lock = (lock) => lock) {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-outlines-gates-'));
  dirs.push(dir);
  cpSync(join(MINI, 'lidar.lock.json'), join(dir, 'lidar.lock.json'));
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  const lockPath = join(dir, 'sources.lock.json');
  writeLock(lockPath, change(readLock(join(MINI, 'sources.lock.json'))));
  const lines: string[] = [];
  return {
    dir,
    lines,
    lockPath,
    options: {
      lockPath,
      lidarLockPath: join(dir, 'lidar.lock.json'),
      rawDir: join(dir, 'raw'),
      byName: true,
      repoRoot: REPO,
      fixture: true,
      out: () => {},
      err: (line: string) => lines.push(line)
    }
  };
}

describe('the artifacts made of the outlines', () => {
  it.each(STEPS)('%s of now are taken', (_, problem) => {
    expect(problem(lockOfNow())).toBeNull();
  });

  it.each(STEPS)('%s of before the outlines are refused', (command, problem) => {
    const message = problem(lockOfBefore());
    expect(message).toContain(`run npm run pipeline -- ${command}`);
    // their form is what is wrong, whatever they were made of
    expect(message).toMatch(/upstreamVersion is not [a-z-]+\/\d/);
  });

  it.each(STEPS)('%s made from other outlines are refused', (command, problem) => {
    expect(problem(withEntry(lockOfNow(), outlines('b')))).toMatch(
      new RegExp(`derived from building-outlines .* run npm run pipeline -- ${command}$`)
    );
  });

  it.each(STEPS)(
    '%s are not made old by another run that chose the same outlines',
    (_, problem) => {
      expect(problem(withEntry(lockOfNow(), outlines('a', 'b')))).toBeNull();
    }
  );
});

describe('the reuse index', () => {
  /** A run of boxes with, in the index, one that the code of before left for the same inputs. */
  async function boxesReusingWith(inputsOf: (lock: Lock, lidar: Lock) => Promise<object>) {
    const at = mini((lock) => without(lock, BOXES_ID));
    const { lockPath, lidarLockPath, rawDir } = at.options;
    const inputs = await inputsOf(readLock(lockPath), readLidarLock(lidarLockPath)!);
    const texts = {
      [BOXES_FILES.boxes]: 'boxes',
      [BOXES_FILES.roofs]: 'roofs',
      [BOXES_FILES.inputs]: canonicalJson(inputs) + '\n'
    };
    const base = entry(BOXES_ID);
    const files = Object.entries(texts).map(([name, text]) => {
      mkdirSync(dirname(join(rawDir, name)), { recursive: true });
      writeFileSync(join(rawDir, name), text);
      return { ...base.files[0], name, sha256: sha(text), bytes: text.length };
    });
    const indexDir = join(at.dir, 'index');
    writeBoxesIndex(indexDir, boxesKey(inputs), { ...base, files });
    let ran = false;
    await boxesReusing({ ...at.options, indexDir }, async () => {
      ran = true;
      return 1;
    });
    return { ran };
  }

  it('no run of before is taken from the reuse index', async () => {
    const { ran } = await boxesReusingWith(async (lock, lidar) => {
      const hash = (from: Lock, id: string) =>
        sha(
          from.sources
            .find((s) => s.id === id)!
            .files.map((f) => f.sha256)
            .join(',')
        );
      const sources = Object.fromEntries(
        BEFORE[BOXES_ID].fields.map((id) => [id, hash(id === 'usgs-lidar-sf' ? lidar : lock, id)])
      );
      return { schema: 2, code: await boxesCodeHash(REPO), config: configHash(), sources };
    });
    expect(ran).toBe(true);
  });

  it('takes one of the same outlines', async () => {
    const { ran } = await boxesReusingWith(async (lock, lidar) =>
      boxesInputsOf(lock, lidar, await boxesCodeHash(REPO))
    );
    expect(ran).toBe(false);
  });
});

describe('a step with no outlines, or with others than the answers give', () => {
  const NONE = 'no building-outlines in the lock: run npm run pipeline -- outlines';
  const noOutlines = (lock: Lock): Lock => without(lock, OUTLINES_ID);
  /** The outlines as another table of answers chose them. */
  const otherAnswers = (lock: Lock): Lock => {
    const own = lock.sources.find((s) => s.id === OUTLINES_ID) ?? outlines();
    return withEntry(lock, {
      ...own,
      upstreamVersion: own.upstreamVersion.replace(/answers=\w+/, `answers=${'0'.repeat(12)}`)
    });
  };
  const STARTS: [string, (at: ReturnType<typeof mini>) => Promise<number>][] = [
    ['boxes', (at) => boxesCommand(at.options)],
    ['boxes, when it may reuse', (at) => boxesReusing({ ...at.options, indexDir: at.dir })],
    ['roofs', (at) => roofsCommand(at.options)],
    ['fronts', (at) => frontsCommand(at.options)],
    ['solids', (at) => solidsCommand(at.options)],
    ['solids, when it may reuse', (at) => solidsReusing({ ...at.options, indexDir: at.dir })]
  ];

  it.each(STARTS)('%s names outlines before anything else', async (_, start) => {
    // the raw files are wrong too, which is told only after this
    const broken = (lock: Lock): Lock => withEntry(lock, entry('datasf-parcels', 'gone'));
    const none = mini((lock) => broken(noOutlines(lock)));
    expect(await start(none)).toBe(1);
    expect(none.lines).toEqual([NONE]);
    const other = mini((lock) => broken(otherAnswers(lock)));
    expect(await start(other)).toBe(1);
    expect(other.lines).toEqual([
      expect.stringMatching(/chosen by other answers .*: run npm run pipeline -- outlines$/)
    ]);
  });

  it('the city of scripts/assay is not opened, though its file is there', async () => {
    const at = mini(noOutlines);
    const dir = join(at.dir, 'city');
    await expect(openCity(at.options, dir)).rejects.toThrow(NONE);
    const now = mini();
    (await openCity(now.options, dir)).close();
    writeLock(now.lockPath, otherAnswers(readLock(now.lockPath)));
    await expect(openCity(now.options, dir)).rejects.toThrow('chosen by other answers');
  });

  const buildOf = (at: ReturnType<typeof mini>, more: object = {}) =>
    build({
      lockPath: at.lockPath,
      rawDir: at.options.rawDir,
      rawByName: true,
      outRoot: join(at.dir, 'out'),
      derivedRoot: join(at.dir, 'out/derived'),
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      skipTiles: true,
      ...more
    });

  it('build names outlines first', async () => {
    // the boxes are old too
    const at = mini((lock) => without(lock, OUTLINES_ID, BOXES_ID));
    for (const more of [{}, { scratch: true }]) {
      await expect(buildOf(at, more)).rejects.toThrow(NONE);
      await expect(buildOf(at, more)).rejects.toBeInstanceOf(BuildError);
    }
    expect(existsSync(join(at.dir, 'out'))).toBe(false);
    await expect(buildOf(mini(otherAnswers))).rejects.toThrow('chosen by other answers');
  });

  it('build warns of outlines made by other code', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const lidarLock = join(MINI, 'lidar.lock.json');
    const own = lock.sources.find((s) => s.id === OUTLINES_ID)!;
    const older = own.upstreamVersion.replace(/code=\w+/, `code=${'0'.repeat(12)}`);
    const warnings = await staleWarnings(
      withEntry(lock, { ...own, upstreamVersion: older }),
      lidarLock,
      REPO,
      ANSWERS_TSV.fixture
    );
    expect(warnings).toContainEqual(
      expect.stringMatching(/^building-outlines were derived from outlines code 0{12}, this tree/)
    );
  });

  it('doctor tells it', () => {
    const check = (at: ReturnType<typeof mini>) => outlinesLockCheck(at.lockPath, true);
    expect(check(mini())).toMatchObject({ name: 'outlines-lock', ok: true });
    expect(check(mini(noOutlines))).toMatchObject({
      ok: false,
      found: 'no building-outlines entry',
      hint: NONE
    });
    expect(check(mini(otherAnswers))).toMatchObject({
      ok: false,
      hint: expect.stringContaining('run npm run pipeline -- outlines')
    });
    expect(outlinesLockCheck('/nowhere/sources.lock.json')).toMatchObject({ ok: true });
  });
});

describe('the keys of the build', () => {
  const read = treeReader(REPO);
  const GROUPS = ['simulation', 'map'] as const;

  it.each(GROUPS)('%s moves with the outlines and not with the run that chose them', (group) => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const key = (of: Lock): string => groupKey(REPO, group, of, read).key;
    const same = key(withEntry(lock, outlines('a', 'a')));
    expect(key(withEntry(lock, outlines('a', 'b')))).toBe(same);
    expect(key(withEntry(lock, outlines('b', 'a')))).not.toBe(same);
  });

  it.each(GROUPS)('%s does not move with the rules that chose the outlines', (group) => {
    const files = groupFiles(REPO, group, read);
    expect(files).toContain('pipeline/lib/outlines/artifact.ts');
    expect(files).not.toContain('pipeline/outlines-config.ts');
    expect(files).not.toContain('pipeline/lib/outlines/answers.ts');
  });
});

describe('V48', () => {
  it('V48 fails on a building with no outline, and on two on the same ground', () => {
    expect(checkV48({ 'outlines.missing': 1, 'outlines.overlaps': 0 }).ok).toBe(false);
    expect(checkV48({ 'outlines.missing': 0, 'outlines.overlaps': 1 }).ok).toBe(false);
    const v = checkV48({
      'outlines.missing': 0,
      'outlines.overlaps': 0,
      'outlines.roofs_unanswered': 7
    });
    expect([v.ok, v.detail]).toEqual([true, expect.stringContaining('7 roofs with no answer')]);
  });

  it('says how many roofs have no answer when it fails too, and wants each count', () => {
    const counts = {
      'outlines.missing': 2,
      'outlines.overlaps': 3,
      'outlines.roofs_unanswered': 7
    };
    const v = checkV48(counts);
    expect(v.detail).toContain('2 buildings with no outline');
    expect(v.detail).toContain('3 pairs');
    expect(v.detail).toContain('7 roofs with no answer');
    expect(checkV48({})).toMatchObject({
      id: 'V48',
      ok: false,
      detail: expect.stringContaining('outlines.missing not measured')
    });
  });
});
