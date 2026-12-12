import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvText, streamCsv } from './csv';

const tmpFile = (text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), 'ref-csv-')), 'a.csv');
  writeFileSync(p, text);
  return p;
};

describe('streamCsv', () => {
  it('counts a quoted newline as one record', async () => {
    const p = tmpFile('A,B\n1,"x\ny, ""q"""\n2,z\n');
    const seen: [string[], number][] = [];
    expect(await streamCsv(p, (f, i) => seen.push([f, i]))).toBe(3);
    expect(seen[1]).toEqual([['1', 'x\ny, "q"'], 1]);
    expect(seen[2]).toEqual([['2', 'z'], 2]);
  });

  it('splits a record across stream chunks', async () => {
    const big = 'é,'.repeat(100_000);
    const p = tmpFile(`A,B\n1,"${big}"\n2,z`);
    const seen: string[][] = [];
    expect(await streamCsv(p, (f) => seen.push(f))).toBe(3);
    expect(seen[1][1]).toBe(big);
    expect(seen[2]).toEqual(['2', 'z']);
  });

  it('counts nothing for an empty file', async () => {
    expect(await streamCsv(tmpFile(''), () => {})).toBe(0);
  });
});

describe('parseCsvText', () => {
  it('reads CRLF lines and a missing final newline', () => {
    expect(parseCsvText('a,b\r\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2']
    ]);
  });

  it('keeps empty fields and a trailing empty field', () => {
    expect(parseCsvText('a,,c,\n')).toEqual([['a', '', 'c', '']]);
  });
});
