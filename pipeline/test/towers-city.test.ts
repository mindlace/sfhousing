// The city's tables as `towers` keeps them: what their file is named for, and how one takes
// another's place while other processes read.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readLock } from '../lib/lock';
import { SOLIDS_ID } from '../lib/solids/artifact';
import type { SolidsCommandOpts } from '../steps/solids';
import { CITY_CODE_PATHS, cityKey, openCity } from '../steps/towers-building';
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
const currentFile = async (): Promise<string> => `city-${await cityKey(mini)}.duckdb`;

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
    const repoRoot = folder();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot });
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), 'before\n');
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'before');
    const before = await cityKey({ ...mini, repoRoot });
    writeFileSync(join(repoRoot, path), 'after\n');
    expect(await cityKey({ ...mini, repoRoot })).not.toBe(before);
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
    writeFileSync(join(dir, OLD), 'old');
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

  it('two at once both read what one of them makes', async () => {
    const dir = folder();
    writeFileSync(join(dir, OLD), 'old');
    const said: string[] = [];
    const o = { ...mini, err: (line: string) => said.push(line) };
    const both = await Promise.all([openCity(o, dir), openCity(o, dir)]);
    // the second waits for the first's file: the live city takes 5 GB to read
    expect(said.filter((line) => /reading the city/.test(line))).toHaveLength(1);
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
    for (const name of [`${current}.${dead}`, `${OLD}.${dead}-ab12.wal`, alive])
      writeFileSync(join(dir, name), 'not a database');
    writeFileSync(join(dir, `${current}.${process.pid}`), 'not a database');
    (await openCity(mini, dir)).close();
    expect(cityFiles(dir)).toEqual([alive, current, `${current}.${process.pid}`].sort());
  });
});
