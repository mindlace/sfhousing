import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { R2_BUCKET } from '../config/publish';
import { run as defaultRun, type RunResult } from './exec';

export interface R2Target {
  exists(key: string): Promise<boolean>;
  put(key: string, file: string, contentType: string, cacheControl: string): Promise<void>;
  /** Download `key` to `file`. Returns false when the object does not exist; throws on any other failure. */
  get(key: string, file: string): Promise<boolean>;
}

export type RunFn = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; input?: string }
) => Promise<RunResult>;

const WRANGLER = resolve(import.meta.dirname, '../../node_modules/.bin/wrangler');
const ROOT = resolve(import.meta.dirname, '../..');

/**
 * Wrangler's not-found text, pinned against wrangler 4.149.0 (`r2 object get` on a missing key
 * exits 1 and prints "The specified key does not exist." to stderr, wrapped in ANSI colour codes).
 */
const NOT_FOUND = /The specified key does not exist/i;

/** `wrangler r2 object put` refuses a larger file (its MAX_UPLOAD_SIZE_BYTES). */
export const WRANGLER_PUT_MAX_BYTES = 300 * 2 ** 20;
/** Every part but the last is this long; R2 takes parts of 5 MiB to 5 GiB, at most 10,000. */
const PART_BYTES = 50 * 2 ** 20;

/** The part of an R2 binding a multipart upload uses. */
export interface PartsBucket {
  createMultipartUpload(
    key: string,
    options: { httpMetadata: { contentType: string; cacheControl: string } }
  ): Promise<{
    uploadPart(
      partNumber: number,
      value: Uint8Array
    ): Promise<{ partNumber: number; etag: string }>;
    complete(parts: { partNumber: number; etag: string }[]): Promise<{ size: number }>;
    abort(): Promise<void>;
  }>;
  delete(key: string): Promise<void>;
}

export type OpenBucket = (opts: {
  bucket: string;
  local: boolean;
}) => Promise<{ bucket: PartsBucket; close(): Promise<void> }>;

/** The bucket as a binding, through Wrangler's own sign-in; `local` is the store `--local` uses. */
const openBinding: OpenBucket = async ({ bucket, local }) => {
  const { getPlatformProxy } = await import('wrangler');
  const dir = mkdtempSync(join(tmpdir(), 'sfh-r2-binding-'));
  try {
    const configPath = join(dir, 'wrangler.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        name: 'sfhousing-upload',
        compatibility_date: '2026-03-01',
        r2_buckets: [{ binding: 'BUCKET', bucket_name: bucket, remote: !local }]
      })
    );
    const proxy = await getPlatformProxy<{ BUCKET: PartsBucket }>({
      configPath,
      persist: { path: join(ROOT, '.wrangler/state/v3') }
    });
    return { bucket: proxy.env.BUCKET, close: () => proxy.dispose() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** One file as a multipart upload. A failure leaves no object under `key`. */
export async function putInParts(
  bucket: PartsBucket,
  key: string,
  file: string,
  httpMetadata: { contentType: string; cacheControl: string },
  partBytes = PART_BYTES
): Promise<void> {
  const size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    const upload = await bucket.createMultipartUpload(key, { httpMetadata });
    let stored: { size: number };
    try {
      const parts: { partNumber: number; etag: string }[] = [];
      for (let at = 0; at < size; at += partBytes) {
        const part = Buffer.alloc(Math.min(partBytes, size - at));
        if (readSync(fd, part, 0, part.length, at) !== part.length)
          throw new Error(`${file} changed while it was read`);
        parts.push(await upload.uploadPart(parts.length + 1, part));
      }
      stored = await upload.complete(parts);
    } catch (e) {
      // the upload's own error is the one to report
      await upload.abort().catch(() => undefined);
      throw e;
    }
    if (stored.size !== size) {
      await bucket.delete(key);
      throw new Error(`R2 stored ${stored.size} bytes of ${size}; the object was deleted`);
    }
  } finally {
    closeSync(fd);
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.geojson': 'application/geo+json',
  '.pmtiles': 'application/vnd.pmtiles',
  '.pbf': 'application/x-protobuf'
};

/** Content-Type stored with an artifact, by extension (the worker overrides it by extension too). */
export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * R2 through `wrangler r2 object …`, `--local` (Miniflare) or `--remote`; a file over
 * `putMaxBytes`, which Wrangler refuses, goes in parts through a binding.
 */
export function wranglerTarget(opts: {
  local: boolean;
  bucket?: string;
  run?: RunFn;
  openBucket?: OpenBucket;
  putMaxBytes?: number;
}): R2Target {
  const bucket = opts.bucket ?? R2_BUCKET;
  const run = opts.run ?? defaultRun;
  const where = opts.local ? '--local' : '--remote';
  const wr = (args: string[]) =>
    run(WRANGLER, ['r2', 'object', ...args, where], { cwd: ROOT, input: '' });
  const target: R2Target = {
    async get(key, file) {
      const r = await wr(['get', `${bucket}/${key}`, '--file', file]);
      if (r.code === 0) return true;
      if (NOT_FOUND.test(r.stderr) || NOT_FOUND.test(r.stdout)) {
        // wrangler leaves an empty file behind on not-found
        if (existsSync(file)) rmSync(file, { force: true });
        return false;
      }
      throw new Error(`wrangler r2 object get ${key} failed (exit ${r.code}): ${r.stderr.trim()}`);
    },
    /**
     * Wrangler has no HEAD for R2 objects (`r2 object` only has get/put/delete), so this downloads
     * the object to a temp file and discards it. Fine for the tiny manifest probe. For the
     * `sources/<sha>` archive probes it costs a full download of every archive that is already
     * published (basemap/Overture archives can be hundreds of MB); the missing-archive case, the
     * common first-publish one, fails fast. Accepted: re-uploads are rare and no new dependency
     * (S3 client) is warranted.
     */
    async exists(key) {
      const dir = mkdtempSync(join(tmpdir(), 'sfh-r2-'));
      try {
        return await target.get(key, join(dir, 'probe'));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async put(key, file, contentType, cacheControl) {
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > (opts.putMaxBytes ?? WRANGLER_PUT_MAX_BYTES)) {
        const open = opts.openBucket ?? openBinding;
        const binding = await open({ bucket, local: opts.local });
        try {
          await putInParts(binding.bucket, key, file, { contentType, cacheControl });
        } catch (e) {
          throw new Error(`R2 multipart put ${key} failed: ${(e as Error).message}`, { cause: e });
        } finally {
          await binding.close();
        }
        return;
      }
      const r = await wr([
        'put',
        `${bucket}/${key}`,
        '--file',
        file,
        '--content-type',
        contentType,
        '--cache-control',
        cacheControl
      ]);
      if (r.code !== 0) {
        throw new Error(
          `wrangler r2 object put ${key} failed (exit ${r.code}): ${r.stderr.trim()}`
        );
      }
    }
  };
  return target;
}
