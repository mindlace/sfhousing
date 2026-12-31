import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepEach, KEPT_SAMPLE, keeperFor, type Keeper } from '../lib/kept';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, utimesSync: vi.fn(fs.utimesSync) };
});

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

let dir: string;
let lines: string[];
let keeper: Keeper;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-kept-'));
  lines = [];
  keeper = { dir, force: false, sample: 0, out: (line) => lines.push(line) };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Every file under the folder, sorted by its path. */
const files = (): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .sort();

interface Input {
  n: number;
}
const some = (count: number, from = 0): { id: string; input: Input }[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `b${String(i).padStart(2, '0')}`,
    input: { n: from + i }
  }));

/** Work that counts its calls. */
function doubling() {
  const seen: number[] = [];
  const work = ({ n }: Input) => {
    seen.push(n);
    return { twice: n * 2, name: `n${n}` };
  };
  return { seen, work };
}

describe('keepEach', () => {
  it('makes each result once, and takes it from the folder after that', async () => {
    const { seen, work } = doubling();
    const run = () => keepEach(keeper, { step: 'boxes', code: 'c', items: some(3), work });
    const first = await run();
    expect(first).toMatchObject({ made: 3, kept: 0 });
    expect(first.read('b02')).toEqual({ twice: 4, name: 'n2' });
    const second = await run();
    expect(second).toMatchObject({ made: 0, kept: 3 });
    expect(second.read('b02')).toEqual({ twice: 4, name: 'n2' });
    expect(seen).toEqual([0, 1, 2]);
    expect(lines).toEqual([
      'boxes: 0 kept, 3 made, 0 checked again',
      'boxes: 3 kept, 0 made, 0 checked again'
    ]);
    for (const f of files()) {
      expect(f.slice(dir.length)).toMatch(/^\/boxes\/([0-9a-f]{2})\/\1[0-9a-f]{62}$/);
    }
    expect(() => second.read('b99')).toThrow('boxes: no result of b99');
  });

  it('takes its items from an async source and waits for the work', async () => {
    async function* source() {
      yield* some(2);
    }
    const run = await keepEach(keeper, {
      step: 'boxes',
      code: 'c',
      items: source(),
      work: async ({ n }) => n + 1
    });
    expect(run.read('b01')).toBe(2);
  });

  it('gives the work what the hashed text says, and nothing else', async () => {
    const given: unknown[] = [];
    await keepEach(keeper, {
      step: 'boxes',
      code: 'c',
      items: [{ id: 'x', input: { c: NaN, b: undefined, a: 1 } }],
      work: (input) => {
        given.push(input);
        return 1;
      }
    });
    expect(given).toHaveLength(1);
    expect(given[0]).toStrictEqual({ a: 1, c: null });
  });

  it('makes a result again when its object, its step or its code changes, and finds the old one when it changes back', async () => {
    const { work } = doubling();
    const run = async (step: string, code: string, n: number) =>
      (await keepEach(keeper, { step, code, items: [{ id: 'x', input: { n } }], work })).made;
    expect(await run('boxes', 'c', 1)).toBe(1);
    expect(await run('boxes', 'c', 2)).toBe(1);
    expect(await run('solids', 'c', 1)).toBe(1);
    expect(await run('boxes', 'd', 1)).toBe(1);
    expect(await run('boxes', 'c', 1)).toBe(0);
  });

  it('makes again what a stopped run left empty or under a temporary name', async () => {
    const { work } = doubling();
    const run = () => keepEach(keeper, { step: 'boxes', code: 'c', items: some(3), work });
    await run();
    const [file] = files();
    truncateSync(file, 0);
    writeFileSync(`${file}.123.tmp`, '{"twi');
    const again = await run();
    expect(again).toMatchObject({ made: 1, kept: 2 });
    expect(some(3).map(({ id }) => again.read(id).twice)).toEqual([0, 2, 4]);
  });

  it('lets two runs write the same results at once', async () => {
    const run = () =>
      keepEach(keeper, {
        step: 'boxes',
        code: 'c',
        items: some(50),
        work: async ({ n }) => {
          await new Promise((done) => setImmediate(done));
          return { n };
        }
      });
    const both = await Promise.all([run(), run()]);
    for (const { read } of both) {
      expect(some(50).map(({ id }) => read(id))).toEqual(some(50).map(({ input }) => input));
    }
    expect(files()).toHaveLength(50);
  });

  it('makes a sample again and names the building that differs', async () => {
    const { seen, work } = doubling();
    const run = (sample: number) =>
      keepEach({ ...keeper, sample }, { step: 'boxes', code: 'c', items: some(20), work });
    await run(0);
    seen.length = 0;
    await run(5);
    expect(lines.at(-1)).toBe('boxes: 20 kept, 0 made, 5 checked again');
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    const file = files().find((f) => readFileSync(f, 'utf8').includes('"n7"'))!;
    writeFileSync(file, '{"twice":15,"name":"n7"}');
    await expect(run(Infinity)).rejects.toThrow(
      'boxes: the kept result of b07 is not what its inputs give: run it again with --force'
    );
  });

  it('with force makes everything again and writes over it', async () => {
    const { work } = doubling();
    const run = (force: boolean) =>
      keepEach({ ...keeper, force }, { step: 'boxes', code: 'c', items: some(3), work });
    await run(false);
    for (const f of files()) writeFileSync(f, '"wrong"');
    expect(await run(true)).toMatchObject({ made: 3, kept: 0 });
    expect((await run(false)).read('b01')).toEqual({ twice: 2, name: 'n1' });
  });

  it('keeps nothing of work that throws', async () => {
    const run = keepEach(keeper, {
      step: 'boxes',
      code: 'c',
      items: some(1),
      work: () => {
        throw new Error('no points');
      }
    });
    await expect(run).rejects.toThrow('no points');
    expect(files()).toEqual([]);
  });

  it('marks a result as used, at most once a day', async () => {
    const { work } = doubling();
    const run = () => keepEach(keeper, { step: 'boxes', code: 'c', items: some(2), work });
    await run();
    const [old, recent] = files();
    const now = Date.now();
    utimesSync(old, new Date(now - 2 * DAY), new Date(now - 2 * DAY));
    utimesSync(recent, new Date(now - HOUR), new Date(now - HOUR));
    await run();
    expect(statSync(old).mtimeMs).toBeGreaterThan(now - 60_000);
    expect(Math.abs(statSync(recent).mtimeMs - (now - HOUR))).toBeLessThan(1000);
  });

  it('makes again a result that is removed while it is looked up', async () => {
    const { work } = doubling();
    const run = () => keepEach(keeper, { step: 'boxes', code: 'c', items: some(1), work });
    await run();
    const [file] = files();
    const old = new Date(Date.now() - 31 * DAY);
    utimesSync(file, old, old);
    vi.mocked(utimesSync).mockImplementationOnce((path) => {
      rmSync(path as string);
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    const again = await run();
    expect(again).toMatchObject({ made: 1, kept: 0 });
    expect(again.read('b00').twice).toBe(0);
  });

  it('keeps no result that another run is to make again, and reads it in this one', async () => {
    let fails = true;
    const run = (over: Partial<Keeper> = {}) =>
      keepEach(
        { ...keeper, ...over },
        {
          step: 'boxes',
          code: 'c',
          items: some(2),
          work: ({ n }) => (fails && n === 1 ? { failed: 'this time' } : { n }),
          keeps: (result) => !('failed' in result)
        }
      );
    const first = await run();
    expect(first).toMatchObject({ made: 2, kept: 0 });
    expect(first.read('b01')).toEqual({ failed: 'this time' });
    expect(files()).toHaveLength(1);
    fails = false;
    const second = await run();
    expect(second).toMatchObject({ made: 1, kept: 1 });
    expect(second.read('b01')).toEqual({ n: 1 });
    // made again by force, and failing: the older result is not there to be found
    fails = true;
    await run({ force: true });
    expect(files()).toHaveLength(1);
  });

  it('stops when a check fails with a result that is not to be kept, and leaves the kept one', async () => {
    let fails = false;
    const run = () =>
      keepEach(
        { ...keeper, sample: 5 },
        {
          step: 'boxes',
          code: 'c',
          items: some(2),
          work: ({ n }) => (fails && n === 1 ? { failed: 'no room' } : { n }),
          keeps: (result) => !('failed' in result)
        }
      );
    await run();
    const before = files().map((f) => readFileSync(f, 'utf8'));
    fails = true;
    await expect(run()).rejects.toThrow(
      'boxes: the check of b01 failed, which says nothing of the result kept: {"failed":"no room"}'
    );
    expect(files().map((f) => readFileSync(f, 'utf8'))).toEqual(before);
    fails = false;
    expect(await run()).toMatchObject({ made: 0, kept: 2 });
  });

  it('refuses an id that comes twice', async () => {
    const { work } = doubling();
    const items = [...some(2), ...some(1, 5)];
    await expect(keepEach(keeper, { step: 'boxes', code: 'c', items, work })).rejects.toThrow(
      'boxes: the id b00 came twice'
    );
  });

  it('names the building whose kept result does not parse', async () => {
    const { work } = doubling();
    const run = await keepEach(keeper, { step: 'boxes', code: 'c', items: some(1), work });
    writeFileSync(files()[0], '{"twi');
    expect(() => run.read('b00')).toThrow(
      `boxes: the kept result of b00 does not parse: remove ${files()[0]} and run the same ` +
        'command again, which makes it anew'
    );
  });
});

describe('keeperFor', () => {
  it('keeps in the folder it is given and leaves it there', () => {
    const k = keeperFor({ keptDir: dir, force: true, out: keeper.out });
    expect(k).toMatchObject({ dir, force: true, sample: KEPT_SAMPLE });
    k.close();
    expect(existsSync(dir)).toBe(true);
  });

  it('with none keeps in a folder of its own, which close removes', () => {
    const k = keeperFor({ keptDir: null, out: keeper.out });
    expect(k.force).toBe(false);
    expect(existsSync(k.dir)).toBe(true);
    k.close();
    expect(existsSync(k.dir)).toBe(false);
  });
});
