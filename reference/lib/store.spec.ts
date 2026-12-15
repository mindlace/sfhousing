import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { brotliCompressSync } from 'node:zlib';
import { CannotRun } from './cannot-run';
import { commit, sourceClaim, type Claim, type Evidence } from './claim';
import {
  dataDir,
  pack,
  prepare,
  readBucket,
  readBuckets,
  readJson,
  unpack,
  writeBuckets,
  writeJson,
  writePrepared,
  yearOf
} from './store';

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const claim = (n: number, v = 'a'): Claim =>
  commit([
    sourceClaim({
      row: { source: 's', file: 'ab'.repeat(32), row: n, key: `K${n}` },
      tag: 'filed',
      about: { type: 'permit', id: `P${n}` },
      event: 'filed',
      day: { when: { day: '2020-01-02' }, rawWhen: '2020-01-02', implausible: null },
      field: 'filed',
      measure: 'permit-desk',
      values: { v }
    })
  ])[0];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the bucket store', () => {
  const buckets = (m: Record<string, Evidence[]>) => new Map(Object.entries(m));

  it('writes each bucket sorted by id, one line an item, and reads it back', () => {
    const items = [claim(3), claim(1), claim(2)];
    const files = writeBuckets(dir, buckets({ '2019': items }), []);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ bucket: '2019', items: 3 });
    const back = readBucket(dir, files[0]);
    expect(back.map((c) => c.id)).toEqual(['s#K1:filed', 's#K2:filed', 's#K3:filed']);
    expect(back).toEqual([claim(1), claim(2), claim(3)]);
    const text = unpack(readFileSync(join(dir, '2019.ndjson.br')), 'x').toString('utf8');
    expect(text.split('\n')).toHaveLength(4);
    expect([...readBuckets(dir, files)]).toHaveLength(3);
  });

  it('gives the same bytes for the same items in any order', () => {
    const other = mkdtempSync(join(tmpdir(), 'store-'));
    try {
      writeBuckets(dir, buckets({ '2019': [claim(1), claim(2), claim(3)] }), []);
      writeBuckets(other, buckets({ '2019': [claim(3), claim(1), claim(2)] }), []);
      const a = readFileSync(join(dir, '2019.ndjson.br'));
      const b = readFileSync(join(other, '2019.ndjson.br'));
      expect(a.equals(b)).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('rewrites only the bucket whose row changed', () => {
    const first = writePrepared(
      dir,
      prepare(buckets({ '2014': [claim(1)], '2015': [claim(2), claim(3)] })),
      []
    );
    expect(first.written).toEqual(['2014', '2015']);
    const before2014 = readFileSync(join(dir, '2014.ndjson.br'));
    const second = writePrepared(
      dir,
      prepare(buckets({ '2014': [claim(1)], '2015': [claim(2), claim(3, 'changed')] })),
      first.files
    );
    expect(second.written).toEqual(['2015']);
    expect(readFileSync(join(dir, '2014.ndjson.br')).equals(before2014)).toBe(true);
    expect(readBucket(dir, second.files[1]).map((c) => c.values.v)).toEqual(['a', 'changed']);
  });

  it('leaves a file alone when its rows did not change, whatever its bytes', () => {
    const p = prepare(buckets({ '2019': [claim(1)] }));
    const first = writePrepared(dir, p, []);
    const slow = brotliCompressSync(p[0].lines, { params: { 1: 1 } });
    writeFileSync(join(dir, '2019.ndjson.br'), slow);
    const again = writePrepared(dir, p, first.files);
    expect(again.written).toEqual([]);
    expect(readFileSync(join(dir, '2019.ndjson.br')).equals(slow)).toBe(true);
  });

  it('writes a file whose entry is known but whose file is gone', () => {
    const p = prepare(buckets({ '2019': [claim(1)] }));
    const first = writePrepared(dir, p, []);
    rmSync(join(dir, '2019.ndjson.br'));
    expect(writePrepared(dir, p, first.files).written).toEqual(['2019']);
  });

  it('packs by default exactly as before (quality 11), and at a lower quality when asked', () => {
    const bytes = Buffer.from(Array.from({ length: 400 }, (_, i) => `{"n":${i}}\n`).join(''));
    // What `pack` was before it took a quality: brotli at 11, a 24-bit window, the size hint.
    const before = brotliCompressSync(bytes, {
      params: { 1: 11, 2: 24, 5: bytes.length }
    });
    expect(pack(bytes).equals(before)).toBe(true);
    expect(pack(bytes, 11).equals(before)).toBe(true);
    const fast = pack(bytes, 5);
    expect(fast.equals(before)).toBe(false);
    expect(unpack(fast, 'x').equals(bytes)).toBe(true);

    const p = prepare(buckets({ '2019': [claim(1), claim(2)] }));
    writePrepared(dir, p, []);
    const byDefault = readFileSync(join(dir, '2019.ndjson.br'));
    expect(byDefault.equals(pack(p[0].lines))).toBe(true);
    writePrepared(dir, p, [], 5);
    expect(readFileSync(join(dir, '2019.ndjson.br')).equals(pack(p[0].lines, 5))).toBe(true);
  });

  it('removes a bucket that no longer has items', () => {
    const first = writeBuckets(dir, buckets({ '2013': [claim(1)], '2014': [claim(2)] }), []);
    const r = writePrepared(dir, prepare(buckets({ '2013': [], '2014': [claim(2)] })), first);
    expect(r.removed).toEqual(['2013']);
    expect(r.written).toEqual([]);
    expect(readdirSync(dir)).toEqual(['2014.ndjson.br']);
  });

  it('refuses an item the form rejects, naming it, and writes nothing', () => {
    const c1 = claim(1);
    const bad = { ...c1, when: { day: 'x' } } as Evidence;
    expect(() => writeBuckets(dir, buckets({ '2019': [claim(2), bad] }), [])).toThrow(c1.id);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses an id that appears twice and a bucket name that is not allowed', () => {
    expect(() => prepare(buckets({ '2019': [claim(1), claim(1)] }))).toThrow('s#K1:filed');
    expect(() => prepare(buckets({ '../x': [claim(1)] }))).toThrow('../x');
  });

  it('cannot run on a bucket that does not decode, naming the file', () => {
    const files = writeBuckets(dir, buckets({ '2019': [claim(1), claim(2)] }), []);
    const file = join(dir, '2019.ndjson.br');
    const good = readFileSync(file);
    writeFileSync(file, good.subarray(0, good.length - 5));
    expect(() => readBucket(dir, files[0])).toThrow(CannotRun);
    expect(() => readBucket(dir, files[0])).toThrow(file);

    writeFileSync(file, pack(Buffer.from('{"a":1}\n')));
    expect(() => readBucket(dir, files[0])).toThrow(file);

    writeFileSync(file, good);
    expect(readBucket(dir, files[0])).toHaveLength(2);

    expect(() => readBucket(dir, { bucket: '2020', items: 0, sha256: 'x' })).toThrow(CannotRun);
    expect(() => readBucket(dir, { bucket: '2020', items: 0, sha256: 'x' })).toThrow('2020');
  });

  it('cannot run on a line that is not JSON', () => {
    const lines = Buffer.from('not json\n');
    const file = join(dir, 'b.ndjson.br');
    writeFileSync(file, pack(lines));
    const sha256 = sha(lines);
    expect(() => readBucket(dir, { bucket: 'b', items: 1, sha256 })).toThrow('not JSON');
  });

  it('reads the year from a key', () => {
    expect(
      ['201910073782', '2015-000453PRJ', '2004.0055E', '2023:201910073782', '20000109571'].map(
        yearOf
      )
    ).toEqual(['2019', '2015', '2004', '2023', '2000']);
    expect(['9005216S', '3702803', '2012001', 'Academe 198', ''].map(yearOf)).toEqual([
      'other',
      'other',
      'other',
      'other',
      'other'
    ]);
  });

  it('places the committed data under reference/data', () => {
    expect(dataDir('/r')).toBe(join('/r', 'reference', 'data'));
  });

  it('writes and reads json with sorted keys, null when absent, CannotRun when bad', () => {
    const p = join(dir, 'sub', 'm.json');
    expect(readJson(p)).toBeNull();
    writeJson(p, { b: 1, a: { d: 1, c: 2 } });
    expect(readFileSync(p, 'utf8')).toBe(
      '{\n  "a": {\n    "c": 2,\n    "d": 1\n  },\n  "b": 1\n}\n'
    );
    expect(readJson(p)).toEqual({ a: { c: 2, d: 1 }, b: 1 });
    writeFileSync(p, '{');
    expect(() => readJson(p)).toThrow(CannotRun);
    expect(() => readJson(p)).toThrow(p);
  });
});
