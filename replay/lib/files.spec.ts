import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataProblems, readData, writeData } from './files';

const rows = [
  { id: 'b', n: 2 },
  { n: 1, id: 'a' }
];

describe('data files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'replay-files-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('gives the same bytes for the same rows in another order', () => {
    const first = writeData(join(dir, 'one'), { things: rows }, { day: 1 });
    const second = writeData(join(dir, 'two'), { things: [...rows].reverse() }, { day: 1 });
    expect(second).toEqual(first);
    const bytes = (at: string) => readFileSync(join(dir, at, 'things.ndjson.br'));
    expect(bytes('two').equals(bytes('one'))).toBe(true);
  });

  it('reads back the rows sorted, and removes a file it no longer writes', () => {
    writeData(dir, { things: rows, gone: rows }, {});
    writeData(dir, { things: rows }, {});
    expect(readData(dir, 'things')).toEqual([
      { id: 'a', n: 1 },
      { id: 'b', n: 2 }
    ]);
    expect(() => readFileSync(join(dir, 'gone.ndjson.br'))).toThrow('ENOENT');
    expect(() => readData(dir, 'gone')).toThrow('holds no gone');
  });

  it('finds no problem while the inputs and the files are as written', () => {
    writeData(dir, { things: rows }, { day: 1 });
    expect(dataProblems(dir, { day: 1 })).toEqual([]);
  });

  it('calls a changed input a problem', () => {
    writeData(dir, { things: rows }, { day: 1 });
    expect(dataProblems(dir, { day: 2 })).toEqual([`${dir}: its inputs changed`]);
  });

  it('calls a changed or missing file a problem', () => {
    writeData(dir, { things: rows }, {});
    const file = join(dir, 'things.ndjson.br');
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    writeFileSync(file, bytes);
    expect(dataProblems(dir, {})).toHaveLength(1);
    expect(dataProblems(dir, {})[0]).toContain('things.ndjson.br');
    expect(() => readData(dir, 'things')).toThrow('things.ndjson.br');
    rmSync(file);
    expect(dataProblems(dir, {})).toEqual([`${file}: missing`]);
  });

  it('calls a folder never written a problem', () => {
    expect(dataProblems(dir, {})).toEqual([`${dir}: nothing written`]);
  });
});
