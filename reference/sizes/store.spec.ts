import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { writeJson } from '../lib/store';
import { SIZES_COMMANDS, sizesCommand } from './cli';
import { readSizes } from './read';
import { readRows, writeRows } from './store';

const schema = z.strictObject({ id: z.string(), n: z.number() });
type Row = z.infer<typeof schema>;
const idOf = (r: Row) => r.id;
const rows: Row[] = [
  { id: 'permit:201501019999', n: 1 },
  { id: 'case:1974.028', n: 2 },
  { id: '3708096', n: 3 },
  { id: '0118025', n: 4 }
];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sizes-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const file = (bucket: string) => join(dir, `${bucket}.ndjson.br`);

describe('the store', () => {
  it('puts a row in the bucket of its year, or of its lot digit', () => {
    const files = writeRows(dir, rows, idOf, []);
    expect(files.map((f) => [f.bucket, f.items])).toEqual([
      ['0', 1],
      ['1974', 1],
      ['2015', 1],
      ['3', 1]
    ]);
    expect(readRows(dir, files, schema).map(idOf).sort()).toEqual(rows.map(idOf).sort());
  });

  it('writes the same bytes whatever the order of the rows', () => {
    const two = [
      { id: '3708097', n: 1 },
      { id: '3708096', n: 2 }
    ];
    const files = writeRows(dir, two, idOf, []);
    const bytes = readFileSync(file('3'));
    rmSync(file('3'));
    expect(writeRows(dir, [...two].reverse(), idOf, [])).toEqual(files);
    expect(readFileSync(file('3'))).toEqual(bytes);
    expect(readRows(dir, files, schema).map(idOf)).toEqual(['3708096', '3708097']);
  });

  it('leaves alone a bucket whose rows did not change', () => {
    const files = writeRows(dir, rows, idOf, []);
    const then = new Date('2000-01-01');
    utimesSync(file('3'), then, then);
    utimesSync(file('0'), then, then);
    const changed = rows.map((r) => (r.id === '0118025' ? { ...r, n: 5 } : r));
    writeRows(dir, changed, idOf, files);
    expect(statSync(file('3')).mtime).toEqual(then);
    expect(statSync(file('0')).mtime).not.toEqual(then);
  });

  it('refuses an id that appears twice', () => {
    expect(() => writeRows(dir, [rows[0], rows[0]], idOf, [])).toThrow('appears twice');
  });

  it('refuses a bucket whose bytes are not what the manifest says', () => {
    const files = writeRows(dir, rows, idOf, []);
    writeFileSync(file('3'), brotliCompressSync('{"id":"3708096","n":9}\n'));
    expect(() => readRows(dir, files, schema)).toThrow(CannotRun);
    expect(() => readRows(dir, files, schema)).toThrow('3.ndjson.br: does not hash to');
  });

  it('refuses a row that is not in the form, naming the file', () => {
    const files = writeRows(dir, [{ id: '3708096', n: 'x' }], (r) => r.id, []);
    expect(() => readRows(dir, files, schema)).toThrow('3.ndjson.br');
  });
});

describe('readSizes', () => {
  const lot = { lot: '3708096', squareFeet: 10, low: 5, high: 20 };
  const spread = { n: 10, middle: 1, low: 0.8, high: 1.2 };
  const pair = { 'homes-only': spread, other: spread };
  const spreads = {
    heightPerFloor: { 'homes-only': 3.4, other: 4 },
    planning: { 'homes-only': { ownError: 0.1 }, other: { ownError: 0.1 } },
    roll: pair,
    shape: pair,
    footprint: pair,
    share: spread,
    groundFloor: spread,
    added: { words: spread, stories: spread, rollChange: spread },
    allocation: spread,
    energy: spread
  };

  it('says what to run when the sizes are not made', () => {
    expect(() => readSizes(dir)).toThrow(CannotRun);
    expect(() => readSizes(dir)).toThrow('npx tsx reference/cli.ts sizes');
  });

  it('reads the sizes by thing, project and lot', () => {
    const at = join(dir, 'sizes');
    const size = {
      thing: 'permit:201501019999',
      side: 'after',
      total: null,
      byUse: {},
      parking: null,
      none: 'no-source',
      flags: []
    };
    const job = {
      id: 'permit:201501019999',
      permits: ['201501019999'],
      projects: [],
      state: 'open',
      added: {},
      removed: {},
      moved: [],
      flags: []
    };
    const project = { project: 'case:2015.001', case: '2015.001', after: {}, before: {} };
    writeJson(join(at, 'manifest.json'), {
      things: writeRows(join(at, 'things'), [size], (r) => r.thing, []),
      jobs: writeRows(join(at, 'jobs'), [job], (r) => r.id, []),
      projects: writeRows(join(at, 'projects'), [project], (r) => r.project, []),
      lots: writeRows(join(at, 'lots'), [lot], (r) => r.lot, [])
    });
    writeJson(join(at, 'spreads.json'), spreads);
    const sizes = readSizes(dir);
    expect(sizes.things.get(size.thing)).toEqual(size);
    expect(sizes.jobs).toEqual([job]);
    expect(sizes.projects.get(project.project)).toEqual(project);
    expect(sizes.lots.get(lot.lot)).toEqual(lot);
    expect(sizes.spreads).toEqual(spreads);
  });
});

describe('sizes commands', () => {
  const at = { repoRoot: '.', dataDir: '.' };

  it('prints the usage and exits 2 with no command or an unknown one', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sizesCommand([], at)).toBe(2);
    expect(await sizesCommand(['constructor'], at)).toBe(2);
    expect(err.mock.calls[0][0]).toContain('usage: npx tsx reference/cli.ts sizes');
    err.mockRestore();
  });

  it('runs a command of the table with the arguments after it', async () => {
    const run = vi.fn(async () => 0);
    SIZES_COMMANDS.lots = run;
    SIZES_COMMANDS[''] = run;
    expect(await sizesCommand(['lots', '--force'], at)).toBe(0);
    expect(await sizesCommand(['--check'], at)).toBe(0);
    expect(run.mock.calls).toEqual([
      [['--force'], at],
      [['--check'], at]
    ]);
    delete SIZES_COMMANDS.lots;
    delete SIZES_COMMANDS[''];
  });
});
