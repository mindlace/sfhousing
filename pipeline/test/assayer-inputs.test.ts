// What the assayer's version follows (pipeline/assayer/inputs.txt), and the copy of it that a
// version's folder keeps, node_modules included.
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ask, WorkerOptions } from '../assayer/asks';
import { assayerInputs, filesUnder, INPUTS_FILE } from '../assayer/inputs';
import { prepare } from '../assayer/prepare';
import { readFrames, writeFrame } from '../assayer/worker';
import { copyFiles } from '../lib/copy-file';
import { keptCodeHash } from '../lib/kept-code';
import { TODAY_WORK_CODE } from '../lib/solids/today';
import { MINI } from './helpers';

const ROOT = resolve(import.meta.dirname, '../..');

describe('the list', () => {
  const listed = readFileSync(join(ROOT, INPUTS_FILE), 'utf8').split('\n').slice(0, -1);

  it('is what the worker and the city run', () => {
    expect(listed, 'run npx tsx pipeline/assayer/inputs.ts --write').toEqual(assayerInputs(ROOT));
    expect(listed).toEqual([...new Set(listed)].sort());
    for (const path of ['pipeline/assayer/worker.ts', 'pipeline/sql', 'package-lock.json', 'rust'])
      expect(listed).toContain(path);
  });

  it('names only what is there', () => {
    expect(listed.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  });

  it('holds no shape file and no test of the pipeline', () => {
    expect(listed.filter((path) => /^pipeline\/(towers|test)(\/|$)/.test(path))).toEqual([]);
    expect(listed).not.toContain('pipeline');
  });

  it('counts a folder whole, less the build and the golden answers', () => {
    const files = filesUnder(ROOT, listed);
    expect(files).toContain('rust/Cargo.lock');
    expect(files).toContain('pipeline/sql/50_clip.sql');
    expect(files.filter((file) => /^rust\/(target|golden)\//.test(file))).toEqual([]);
  });
});

describe('the copy', () => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'sfh-assayer-copy-')));
  /** A small tree with the tools alone, which a test may change and move away. */
  const tree = join(work, 'first/code');
  /** What npm writes last, and `npm ci` removes first. */
  const INSTALLED = 'node_modules/.package-lock.json';
  beforeAll(() => {
    prepare(ROOT, join(work, 'first'));
    copyFileSync(join(ROOT, INSTALLED), join(tree, INSTALLED));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('works when the tree it was made from is gone', async () => {
    prepare(tree, join(work, 'second'));
    renameSync(tree, `${tree}-away`);
    const code = join(work, 'second/code');
    // the tools' copy leaves out the mini, whose lock this worker reads: its answers beside it
    const answers = relative(ROOT, resolve(MINI, 'outlines'));
    cpSync(join(ROOT, answers), join(code, answers), { recursive: true });
    const options: WorkerOptions = {
      lockPath: resolve(MINI, 'sources.lock.json'),
      rawDir: resolve(MINI, 'raw'),
      byName: true,
      cityDir: join(work, 'city'),
      repoRoot: code,
      keptDir: null
    };
    const worker = spawn(
      process.execPath,
      [
        ...['--max-old-space-size=400', '--import', 'tsx', 'pipeline/assayer/worker.ts'],
        ...['--options', JSON.stringify(options)]
      ],
      { cwd: code, stdio: ['pipe', 'pipe', 'inherit'] }
    );
    try {
      const ask: Ask = { kind: 'find', towersDir: work, building: '3512014' };
      await writeFrame(worker.stdin, { id: 1, ask });
      worker.stdin.end();
      const replies: unknown[] = [];
      for await (const { message } of readFrames(worker.stdout)) replies.push(message);
      expect(replies).toMatchObject([{ id: 1, answer: { bid: 'b14', lots: ['3512014'] } }]);
    } finally {
      worker.kill();
      renameSync(`${tree}-away`, tree);
    }
  });

  it('keeps plain shapes under the hash that `solids` keeps them under', () => {
    // the copy is younger than this process
    const now = Date.now() + 60_000;
    expect(keptCodeHash(tree, TODAY_WORK_CODE, now)).toBe(keptCodeHash(ROOT, TODAY_WORK_CODE, now));
  });

  it('keeps the bytes and the right to run a program', () => {
    const esbuild = filesUnder(tree, ['node_modules/tsx']).find((f) => f.endsWith('/bin/esbuild'))!;
    expect(readFileSync(join(tree, esbuild)).equals(readFileSync(join(ROOT, esbuild)))).toBe(true);
    expect(statSync(join(tree, esbuild)).mode & 0o100).toBe(0o100);
  });

  it('is refused when an installed package is not the one the lock names', () => {
    const file = join(tree, 'node_modules/earcut/package.json');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/"version": "[^"]+"/, '"version": "0.0.1"'));
    expect(() => prepare(tree, join(work, 'third'))).toThrow(
      /node_modules\/earcut is 0\.0\.1.*package-lock\.json has .*npm ci/
    );
    writeFileSync(file, text);
  });

  it('is refused when a package is not installed', () => {
    const folder = join(tree, 'node_modules/resolve-protobuf-schema');
    renameSync(folder, `${folder}-away`);
    expect(() => prepare(tree, join(work, 'fourth'))).toThrow(
      /no node_modules\/resolve-protobuf-schema.*npm ci/
    );
    renameSync(`${folder}-away`, folder);
  });

  it('is refused when a package that this platform needs is not installed', () => {
    // optional, as the ones for other platforms are, which npm leaves out
    const own = `@esbuild/${process.platform}-${process.arch}`;
    const file = filesUnder(tree, ['node_modules']).find((f) => f.endsWith(`${own}/package.json`))!;
    const folder = join(tree, dirname(file));
    renameSync(folder, `${folder}-away`);
    expect(() => prepare(tree, join(work, 'eighth'))).toThrow(
      new RegExp(`no node_modules/.*${own} in .*npm ci`)
    );
    renameSync(`${folder}-away`, folder);
  });

  it('is refused while npm installs, or when it did meanwhile', () => {
    const file = join(tree, INSTALLED);
    const bytes = readFileSync(file);
    const during = (change: () => void) => () =>
      prepare(tree, join(work, 'fifth'), (from, to, names) => {
        copyFiles(from, to, names);
        change();
      });
    const changed = /packages in .* changed while they were copied: run it again/;
    expect(during(() => rmSync(file))).toThrow(changed);
    expect(during(() => {})).toThrow(/no node_modules\/\.package-lock\.json.*npm ci/);
    writeFileSync(file, bytes);
    // the same bytes, by another install
    const again = () => {
      rmSync(file);
      writeFileSync(file, bytes);
      utimesSync(file, 1, 1);
    };
    expect(during(again)).toThrow(changed);
  });

  it('is refused when a package did not come whole', () => {
    const copy = join(work, 'sixth');
    const partly = () =>
      prepare(tree, copy, (from, to, names) =>
        copyFiles(
          from,
          to,
          names.filter((name) => name !== 'node_modules/earcut/package.json')
        )
      );
    expect(partly).toThrow(/changed while they were copied.*node_modules\/earcut/);
  });

  it('is refused when the list is not that of the code', () => {
    const file = join(tree, INPUTS_FILE);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace('pipeline/assayer/corners.ts\n', ''));
    expect(() => prepare(tree, join(work, 'seventh'))).toThrow(
      'run npx tsx pipeline/assayer/inputs.ts --write'
    );
    writeFileSync(file, text);
  });

  it('passes over a link that leads nowhere', () => {
    const link = join(tree, 'rust/.#open');
    symlinkSync('me@here.123', link);
    expect(filesUnder(tree, ['rust'])).not.toContain('rust/.#open');
    rmSync(link);
    expect(() => filesUnder(tree, ['rust/nowhere'])).toThrow(/nowhere/);
  });
});
