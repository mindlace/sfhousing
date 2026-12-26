// What the assayer's version follows (pipeline/assayer/inputs.txt), and the copy of it that a
// version's folder keeps, node_modules included.
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ask, WorkerOptions } from '../assayer/asks';
import { assayerInputs, filesUnder, INPUTS_FILE } from '../assayer/inputs';
import { prepare } from '../assayer/prepare';
import { readFrames, writeFrame } from '../assayer/worker';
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
  beforeAll(() => prepare(ROOT, join(work, 'first')));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('works when the tree it was made from is gone', async () => {
    prepare(tree, join(work, 'second'));
    renameSync(tree, `${tree}-away`);
    const code = join(work, 'second/code');
    const options: WorkerOptions = {
      lockPath: resolve(MINI, 'sources.lock.json'),
      rawDir: resolve(MINI, 'raw'),
      byName: true,
      cityDir: join(work, 'city'),
      repoRoot: code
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
});
