import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  contentTypeFor,
  putInParts,
  wranglerTarget,
  type PartsBucket,
  type RunFn
} from '../lib/r2';

function fakeRun(result: { code: number; stdout?: string; stderr?: string }) {
  const calls: { cmd: string; args: string[]; input?: string }[] = [];
  const run: RunFn = async (cmd, args, opts) => {
    calls.push({ cmd, args, input: opts?.input });
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', code: result.code };
  };
  return { calls, run };
}

describe('wranglerTarget.get', () => {
  it('runs `r2 object get <bucket>/<key> --file <f> --remote` with stdin closed', async () => {
    const { calls, run } = fakeRun({ code: 0 });
    expect(await wranglerTarget({ local: false, run }).get('sources/ab.geojson', '/tmp/f')).toBe(
      true
    );
    expect(calls[0].args).toEqual([
      'r2',
      'object',
      'get',
      'sfhousing/sources/ab.geojson',
      '--file',
      '/tmp/f',
      '--remote'
    ]);
    expect(calls[0].input).toBe('');
  });

  it('uses --local and a custom bucket', async () => {
    const { calls, run } = fakeRun({ code: 0 });
    await wranglerTarget({ local: true, bucket: 'b', run }).get('k', '/tmp/f');
    expect(calls[0].args.slice(3)).toEqual(['b/k', '--file', '/tmp/f', '--local']);
  });

  it('maps the pinned not-found text (with ANSI codes) to false', async () => {
    const { run } = fakeRun({
      code: 1,
      stderr:
        '\u001b[31m✘ \u001b[41;31m[ERROR]\u001b[0m \u001b[1mThe specified key does not exist.\u001b[0m\n'
    });
    expect(await wranglerTarget({ local: true, run }).get('k', '/tmp/nonexistent-f')).toBe(false);
  });

  it('throws on any other failure, never treating an auth error as not-found', async () => {
    const { run } = fakeRun({ code: 1, stderr: 'Authentication error [code: 10000]' });
    await expect(wranglerTarget({ local: false, run }).get('k', '/tmp/f')).rejects.toThrow(
      /Authentication error/
    );
  });
});

describe('wranglerTarget.put/exists', () => {
  it('puts with content-type and cache-control', async () => {
    const { calls, run } = fakeRun({ code: 0 });
    await wranglerTarget({ local: false, run }).put(
      'data/v/m.json',
      '/tmp/m',
      'application/json',
      'cc'
    );
    expect(calls[0].args).toEqual([
      'r2',
      'object',
      'put',
      'sfhousing/data/v/m.json',
      '--file',
      '/tmp/m',
      '--content-type',
      'application/json',
      '--cache-control',
      'cc',
      '--remote'
    ]);
  });

  it('put throws on failure; exists is false only on not-found', async () => {
    await expect(
      wranglerTarget({ local: false, run: fakeRun({ code: 1, stderr: 'nope' }).run }).put(
        'k',
        'f',
        'a',
        'b'
      )
    ).rejects.toThrow(/nope/);
    const nf = fakeRun({ code: 1, stderr: 'The specified key does not exist.' });
    expect(await wranglerTarget({ local: true, run: nf.run }).exists('k')).toBe(false);
    expect(await wranglerTarget({ local: true, run: fakeRun({ code: 0 }).run }).exists('k')).toBe(
      true
    );
  });
});

describe('files over the size Wrangler takes', () => {
  let dir: string;
  let file: string;
  const meta = { contentType: 'application/octet-stream', cacheControl: 'cc' };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfh-r2-test-'));
    file = join(dir, 'big');
    writeFileSync(file, '0123456789');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function fakeBucket(o: { failPart?: number; storedSize?: number } = {}) {
    const log: string[] = [];
    const sent: string[] = [];
    const bucket: PartsBucket = {
      async createMultipartUpload(key, options) {
        log.push(`create ${key} ${JSON.stringify(options.httpMetadata)}`);
        return {
          async uploadPart(partNumber, value) {
            if (partNumber === o.failPart) throw new Error('part refused');
            sent.push(Buffer.from(value).toString());
            return { partNumber, etag: `e${partNumber}` };
          },
          async complete(parts) {
            log.push(`complete ${parts.map((p) => `${p.partNumber}:${p.etag}`).join(' ')}`);
            return { size: o.storedSize ?? sent.join('').length };
          },
          async abort() {
            log.push('abort');
          }
        };
      },
      async delete(key) {
        log.push(`delete ${key}`);
      }
    };
    return { bucket, log, sent };
  }

  it('sends every byte in order, the last part short', async () => {
    const { bucket, log, sent } = fakeBucket();
    await putInParts(bucket, 'k', file, meta, 4);
    expect(sent).toEqual(['0123', '4567', '89']);
    expect(log).toEqual([`create k ${JSON.stringify(meta)}`, 'complete 1:e1 2:e2 3:e3']);
  });

  it('sends no empty part when the size is a whole number of parts', async () => {
    const { bucket, sent } = fakeBucket();
    await putInParts(bucket, 'k', file, meta, 5);
    expect(sent).toEqual(['01234', '56789']);
  });

  it('aborts and throws when a part fails', async () => {
    const { bucket, log } = fakeBucket({ failPart: 2 });
    await expect(putInParts(bucket, 'k', file, meta, 4)).rejects.toThrow('part refused');
    expect(log.slice(1)).toEqual(['abort']);
  });

  it('deletes an object stored at another size, so a rerun does not take it as archived', async () => {
    const { bucket, log } = fakeBucket({ storedSize: 9 });
    await expect(putInParts(bucket, 'k', file, meta, 4)).rejects.toThrow('9 bytes of 10');
    expect(log.at(-1)).toBe('delete k');
  });

  it('put goes to the binding only past the limit, and closes it on failure too', async () => {
    const { calls, run } = fakeRun({ code: 0 });
    const opened: unknown[] = [];
    let closed = 0;
    const target = (putMaxBytes: number, failPart?: number) =>
      wranglerTarget({
        local: false,
        run,
        putMaxBytes,
        openBucket: async (o) => {
          opened.push(o);
          return {
            bucket: fakeBucket({ failPart }).bucket,
            close: async () => {
              closed++;
            }
          };
        }
      });
    await target(10).put('k', file, 'a', 'b');
    expect([calls.length, opened.length]).toEqual([1, 0]);
    await target(9).put('k', file, 'a', 'b');
    expect([calls.length, closed]).toEqual([1, 1]);
    expect(opened).toEqual([{ bucket: 'sfhousing', local: false }]);
    await expect(target(9, 1).put('k', file, 'a', 'b')).rejects.toThrow(
      'R2 multipart put k failed: part refused'
    );
    expect(closed).toBe(2);
  });
});

describe('contentTypeFor', () => {
  it('maps extensions per the brief, defaulting to octet-stream', () => {
    expect(contentTypeFor('a/b.json')).toBe('application/json');
    expect(contentTypeFor('n.geojson')).toBe('application/geo+json');
    expect(contentTypeFor('b.pmtiles')).toBe('application/vnd.pmtiles');
    expect(contentTypeFor('fonts/X/0-255.pbf')).toBe('application/x-protobuf');
    expect(contentTypeFor('fonts/OFL.txt')).toBe('application/octet-stream');
    expect(contentTypeFor('noext')).toBe('application/octet-stream');
  });
});
