// The city's tables as `scripts/assay` keeps them: what their file is named for, and how one takes
// another's place while other processes read.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { openDuck, type Duck } from '../lib/duck';
import { readLock } from '../lib/lock';
import { roofFitsFileOf } from '../lib/roofs/artifact';
import { SOLIDS_ID } from '../lib/solids/artifact';
import { siteOf } from '../lib/towers/site';
import { loadSolidsDb, type SolidsCommandOpts } from '../steps/solids';
import {
  CITY_CODE_PATHS,
  cityKey,
  KEEP_CITY_DAYS,
  openCity,
  smallFits
} from '../steps/towers-building';
import { MINI } from './helpers';
import { runtimeModules } from './helpers/import-walk';

/** Runs before a call of the step's to node:fs, or after one to existsSync. */
const hooks = vi.hoisted(() => ({
  rm: undefined as ((path: string) => void) | undefined,
  rename: undefined as (() => void) | undefined,
  found: undefined as ((path: string) => void) | undefined
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      hooks.rm?.(String(args[0]));
      fs.rmSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      hooks.rename?.();
      fs.renameSync(...args);
    },
    existsSync: (path: string) => {
      const found = fs.existsSync(path);
      if (found) hooks.found?.(path);
      return found;
    }
  };
});
afterEach(() => {
  hooks.rm = hooks.rename = hooks.found = undefined;
});

const folders: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-city-'));
  folders.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const mini: SolidsCommandOpts = {
  lockPath: join(MINI, 'sources.lock.json'),
  rawDir: join(MINI, 'raw'),
  byName: true,
  repoRoot: process.cwd(),
  fixture: true
};
const OLD = 'city-0123456789abcdef.duckdb';
const cityFiles = (dir: string): string[] => readdirSync(dir).sort();
/** Puts another city file in `dir` that was last opened so many days ago. */
function putOld(dir: string, days: number, name = OLD): void {
  writeFileSync(join(dir, name), 'old');
  const opened = Date.now() / 1000 - days * 24 * 60 * 60;
  utimesSync(join(dir, name), opened, opened);
}
const currentFile = async (): Promise<string> => `city-${await cityKey(mini)}.duckdb`;

/** A git repository with one committed file, and ways to change and to commit it. */
function treeWith(path: string, text: string) {
  const repoRoot = folder();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot });
  const write = (changed: string) => writeFileSync(join(repoRoot, path), changed);
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'a change');
  };
  mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
  write(text);
  git('init', '-q');
  commit();
  return { repoRoot, write, commit };
}

describe('what the file is named for', () => {
  it('covers every module that makes the tables', () => {
    const makers = [
      'pipeline/sources/normalise.ts',
      'pipeline/lib/sql.ts',
      'pipeline/steps/render-boxes.ts'
    ];
    const run = [...runtimeModules(process.cwd(), makers, () => true)];
    const covered = (file: string) =>
      CITY_CODE_PATHS.some((path) => file === path || file.startsWith(`${path}/`));
    expect(run.filter((file) => !covered(file))).toEqual([]);
    expect(CITY_CODE_PATHS.filter((path) => !existsSync(path))).toEqual([]);
  });

  it.each([
    'pipeline/steps/solids.ts',
    'pipeline/steps/towers-building.ts',
    'pipeline/lib/sql.ts',
    'pipeline/sql/50_clip.sql'
  ])('a change to %s names another file', async (path) => {
    const { repoRoot, write } = treeWith(path, 'before\n');
    const before = await cityKey({ ...mini, repoRoot });
    write('after\n');
    expect(await cityKey({ ...mini, repoRoot })).not.toBe(before);
  });

  it('is the same for a tree and a plain copy of it that git does not know', async () => {
    const { repoRoot } = treeWith('pipeline/sql/50_clip.sql', 'SELECT 1;\n');
    const copy = folder();
    cpSync(join(repoRoot, 'pipeline'), join(copy, 'pipeline'), { recursive: true });
    expect(await cityKey({ ...mini, repoRoot: copy })).toBe(await cityKey({ ...mini, repoRoot }));
  });

  it('is the same with a file whose name starts with a dot', async () => {
    const { repoRoot, write } = treeWith('pipeline/sql/50_clip.sql', 'SELECT 1;\n');
    const before = await cityKey({ ...mini, repoRoot });
    for (const name of ['.DS_Store', '.50_clip.sql.swp'])
      writeFileSync(join(repoRoot, 'pipeline/sql', name), 'left here');
    expect(await cityKey({ ...mini, repoRoot })).toBe(before);
    write('SELECT 2;\n');
    expect(await cityKey({ ...mini, repoRoot })).not.toBe(before);
  });

  it('is the same for a file edited and then committed', async () => {
    const { repoRoot, write, commit } = treeWith('pipeline/sql/50_clip.sql', 'SELECT 1;\n');
    write('SELECT 2;\n');
    const edited = await cityKey({ ...mini, repoRoot });
    commit();
    expect(await cityKey({ ...mini, repoRoot })).toBe(edited);
  });

  it('moves with the sources, but not with the solids made from them', async () => {
    const lock = readLock(mini.lockPath);
    const lockPath = join(folder(), 'lock.json');
    const keyOf = (sources: typeof lock.sources) => {
      writeFileSync(lockPath, JSON.stringify({ ...lock, sources }));
      return cityKey({ ...mini, lockPath });
    };
    const others = lock.sources.filter((s) => s.id !== SOLIDS_ID);
    expect(await keyOf(others)).toBe(await cityKey(mini));
    expect(await keyOf(others.slice(1))).not.toBe(await cityKey(mini));
  });
});

describe('putting a file in place', () => {
  it('has the new file there before it takes an old one away, and never takes its own', async () => {
    const dir = folder();
    const current = await currentFile();
    putOld(dir, KEEP_CITY_DAYS + 1);
    const taken: string[] = [];
    hooks.rm = (path) => {
      if (dirname(path) !== dir || !/\.duckdb$/.test(path)) return;
      taken.push(basename(path));
      expect(existsSync(join(dir, current))).toBe(true);
    };
    // another process finishes the same file while this one makes its own
    const ready = folder();
    (await openCity(mini, ready)).close();
    const err = () => copyFileSync(join(ready, current), join(dir, current));
    (await openCity({ ...mini, err }, dir)).close();
    expect(taken).toEqual([OLD]);
    expect(cityFiles(dir)).toEqual([current]);
  });

  it('leaves another that was opened within seven days, and takes an older one away', async () => {
    const dir = folder();
    const older = 'city-fedcba9876543210.duckdb';
    putOld(dir, 6);
    putOld(dir, 8, older);
    (await openCity(mini, dir)).close();
    expect(cityFiles(dir)).toEqual([OLD, await currentFile()].sort());
  });

  it('counts the days from when a file was last opened, not from when it was made', async () => {
    const dir = folder();
    (await openCity(mini, dir)).close();
    const file = join(dir, await currentFile());
    const made = Date.now() / 1000 - 30 * 24 * 60 * 60;
    utimesSync(file, made, made);
    const before = Date.now();
    (await openCity(mini, dir)).close();
    expect(statSync(file).mtimeMs).toBeGreaterThan(before - 1000);
  });

  it('two at once both read what one of them makes', async () => {
    const dir = folder();
    putOld(dir, KEEP_CITY_DAYS + 1);
    const said: string[] = [];
    const o = { ...mini, err: (line: string) => said.push(line) };
    const both = await Promise.all([openCity(o, dir), openCity(o, dir)]);
    // the second waits for the first's file: the live city takes 5 GB to read
    expect(said.filter((line) => /reading the city/.test(line))).toHaveLength(1);
    // and says for whom, and by which file: a lock can be left with an id that is another's now
    const lock = `${join(dir, await currentFile())}.lock`;
    const waits = said.filter((line) => line.startsWith(`waiting for process ${process.pid} on `));
    expect(waits).toEqual([
      expect.stringMatching(/if that process is not making the city, remove the file /)
    ]);
    expect(waits[0]).toContain(lock);
    for (const db of both) {
      const [{ n }] = await db.all<{ n: number }>('SELECT count(*)::INT AS n FROM render_pieces');
      expect(n).toBeGreaterThan(0);
      db.close();
    }
    expect(cityFiles(dir)).toEqual([await currentFile()]);
  });

  it('a reader keeps its tables when its file is taken away', async () => {
    const dir = folder();
    const db = await openCity(mini, dir);
    rmSync(join(dir, await currentFile()));
    const [{ n }] = await db.all<{ n: number }>('SELECT count(geom)::INT AS n FROM buildings');
    db.close();
    expect(n).toBeGreaterThan(0);
  });

  it('makes the file again when it goes between being found and being opened', async () => {
    const dir = folder();
    const current = join(dir, await currentFile());
    (await openCity(mini, dir)).close();
    hooks.found = (path) => {
      if (path !== current) return;
      hooks.found = undefined;
      rmSync(current);
    };
    const db = await openCity(mini, dir);
    expect(await db.all('SELECT bid FROM buildings LIMIT 1')).toHaveLength(1);
    db.close();
  });
});

describe('the place of a footprint', () => {
  const doubted = async (db: Duck, bids: string[]) =>
    Promise.all(bids.map(async (bid) => (await siteOf(db, bid)).shiftDoubted));

  it("is doubted where Overture's outline was moved by a guess", async () => {
    const db = await openCity(mini, folder());
    // bpier: no fit and no City outline; b04 has a fit, b01 is the City's
    expect(await doubted(db, ['bpier', 'b04', 'b01'])).toEqual([true, false, false]);
    db.close();
  });

  it("is not doubted for the City's outline, whatever moved Overture's beside it", async () => {
    const db = await loadSolidsDb(mini);
    await db.run("UPDATE src_outlines SET shift_source = 'guess'");
    expect(await doubted(db, ['b04', 'b01'])).toEqual([true, false]);
    // a building only the City has never had a move
    await db.run('UPDATE src_outlines SET shift_source = NULL');
    expect(await doubted(db, ['city-0000007'])).toEqual([false]);
    db.close();
  });
});

describe('the roof fits in small groups', () => {
  it('are the locked ones, made once, and go when nobody has used them', async () => {
    const dir = folder();
    const file = (await smallFits(mini, dir))!;
    const db = await openDuck();
    try {
      const rows = (path: string) => db.all(`SELECT * FROM read_parquet('${path}') ORDER BY bid`);
      const locked = roofFitsFileOf(readLock(mini.lockPath), mini.rawDir, true)!;
      expect(await rows(file)).toEqual(await rows(locked));
    } finally {
      db.close();
    }
    const made = statSync(file).ino;
    expect(await smallFits(mini, dir)).toBe(file);
    expect(statSync(file).ino).toBe(made);
    putOld(dir, KEEP_CITY_DAYS + 1, 'fits-0123456789abcdef.parquet');
    writeFileSync(join(dir, `${basename(file)}.tmp-${spawnSync('true').pid}-ab12`), 'a part');
    (await openCity(mini, dir)).close();
    expect(cityFiles(dir)).toEqual([await currentFile(), basename(file)].sort());
  });
});

describe('part files', () => {
  it('leaves none when it fails', async () => {
    const dir = folder();
    hooks.rename = () => {
      throw new Error('disk trouble');
    };
    await expect(openCity(mini, dir)).rejects.toThrow('disk trouble');
    expect(cityFiles(dir)).toEqual([]);
  });

  it('clears those of dead processes, leaves a live one alone, and opens none', async () => {
    const dir = folder();
    const current = await currentFile();
    const dead = spawnSync('true').pid;
    const alive = `${OLD}.${process.ppid}-ab12`;
    // an earlier process with this one's id left the third
    // a lock is written beside its name, then linked there
    const lockPart = (pid: number) => `${OLD}.lock.tmp-${pid}-ab12`;
    const parts = [`${current}.${dead}`, `${OLD}.${dead}-ab12.wal`, lockPart(dead)];
    for (const name of [...parts, alive, lockPart(process.ppid)])
      writeFileSync(join(dir, name), 'not a database');
    writeFileSync(join(dir, `${current}.${process.pid}`), 'not a database');
    (await openCity(mini, dir)).close();
    const living = [alive, current, `${current}.${process.pid}`, lockPart(process.ppid)];
    expect(cityFiles(dir)).toEqual(living.sort());
  });
});
