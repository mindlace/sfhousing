import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Http } from '../../pipeline/lib/http';

/** The only client name the record sends. */
export const USER_AGENT = 'open-data-reader/1.0';

export interface Fetcher extends Http {
  /** Streams the body to `dest`; follows redirects; retries 429, 5xx and network errors 3 times. */
  download(url: string, dest: string): Promise<{ status: number; headers: Headers }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `attempt` up to 4 times; a 429, a 5xx or a thrown error is tried again after a wait. */
async function withRetries<T extends { status: number }>(
  url: string,
  attempt: () => Promise<T>
): Promise<T> {
  let lastErr: unknown;
  for (let n = 0; n < 4; n++) {
    if (n > 0) await sleep(1000 * 2 ** (n - 1));
    try {
      const res = await attempt();
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`GET ${url}: HTTP ${res.status}`);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** A page of rows: the whole request, body included. */
export const GET_TIMEOUT_MS = 120_000;
/** A file download (the largest is 296 MB): the whole request, body included. */
export const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

/** A timeout aborts the request and throws, so `withRetries` tries it again like a network error. */
const request = (url: string, timeoutMs: number) =>
  fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });

export const nodeFetcher: Fetcher = {
  get: (url) =>
    withRetries(url, async () => {
      const res = await request(url, GET_TIMEOUT_MS);
      return {
        status: res.status,
        headers: res.headers,
        body: new Uint8Array(await res.arrayBuffer())
      };
    }),
  download: (url, dest) =>
    withRetries(url, async () => {
      const res = await request(url, DOWNLOAD_TIMEOUT_MS);
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel();
        return { status: res.status, headers: res.headers };
      }
      if (res.body) {
        await pipeline(Readable.fromWeb(res.body as WebReadableStream), createWriteStream(dest));
      } else {
        await pipeline(Readable.from([]), createWriteStream(dest));
      }
      return { status: res.status, headers: res.headers };
    })
};
