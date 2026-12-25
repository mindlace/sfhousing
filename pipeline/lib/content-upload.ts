// Files stored by content, sent to R2 only when it does not hold them. Staging serves the bucket
// the upload writes to, so its answer to a small request tells what is there: Wrangler can only
// learn it by downloading the object.
import type { AddressedFile } from './content-address';

/** The bytes stored at a dataset URL, null when nothing is there. */
export type SizeOf = (url: string) => Promise<number | null>;

/** Small requests at once. */
export const REQUESTS_AT_ONCE = 64;
/** Uploads at once. */
export const PUTS_AT_ONCE = 8;

/** Run `fn` over `items` with at most `n` in flight; resolves to the failures. */
export async function pool<T>(
  items: readonly T[],
  n: number,
  fn: (item: T) => Promise<void>
): Promise<{ item: T; error: unknown }[]> {
  const failures: { item: T; error: unknown }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (error) {
        failures.push({ item, error });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return failures;
}

/** What a request for a file's size must ask for: the length of a compressed body is another. */
export const PLAIN = { 'accept-encoding': 'identity' };

/** `url` with a query no earlier request had, so that no cache answers for the bucket. */
export const pastCaches = (url: string): string => `${url}?check=${Date.now()}`;

/** The file size a 200 gives in its headers. Throws when it gives none. */
export function plainSize(res: Response): number {
  const encoding = res.headers.get('content-encoding');
  if (encoding !== null && encoding !== 'identity')
    throw new Error(`200 with a ${encoding} body, whose length is not the file's`);
  const length = res.headers.get('content-length');
  if (length === null || !/^\d+$/.test(length)) throw new Error('200 with no content-length');
  return Number(length);
}

/**
 * Asks `origin` for sizes. A 404 is final and gives null; any other answer than a 200 and a
 * network error are asked again, and throw when they stay. A size is never guessed.
 */
export function servedSize(
  origin: string,
  fetchImpl: typeof fetch = fetch,
  opts: { attempts?: number; delayMs?: number; timeoutMs?: number } = {}
): SizeOf {
  const { attempts = 3, delayMs = 5000, timeoutMs = 15_000 } = opts;
  const base = origin.replace(/\/+$/, '');
  return async (url) => {
    let problem = '';
    for (let i = 0; i < attempts; i++) {
      if (i > 0 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      let res: Response;
      try {
        res = await fetchImpl(pastCaches(`${base}${url}`), {
          method: 'HEAD',
          headers: PLAIN,
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (e) {
        problem = (e as Error).message;
        continue;
      }
      if (res.status === 404) return null;
      if (res.status !== 200) {
        problem = `expected 200 or 404, got ${res.status}`;
        continue;
      }
      try {
        return plainSize(res);
      } catch (e) {
        throw new Error(`HEAD ${url}: ${(e as Error).message}`, { cause: e });
      }
    }
    throw new Error(`HEAD ${url}: ${problem}, ${attempts} times`);
  };
}

/** Files that could not be asked about or sent. */
export class TransferError extends Error {
  /** `<name>: <reason>` a file. */
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
    this.name = 'TransferError';
  }
}

/** `pool`, throwing a TransferError that names each item that failed, after all have run. */
export async function transferAll<T extends { name: string }>(
  items: readonly T[],
  n: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  const failures = await pool(items, n, fn);
  if (failures.length > 0)
    throw new TransferError(
      failures.map(({ item, error }) => `${item.name}: ${(error as Error).message}`)
    );
}

/**
 * Puts each of `files` that is missing or of another size, and counts them. An address is its
 * file's hash and a put is all or nothing, so a file of the right size is the file; two files with
 * the same bytes are one. Nothing is put unless every size is known. A put that fails does not
 * stop the others, so that a second run has only the failed ones left; then this throws a
 * TransferError.
 */
export async function sendMissing(
  files: readonly AddressedFile[],
  a: { sizeOf: SizeOf; put(file: AddressedFile): Promise<void> }
): Promise<{ sent: number; present: number; bytes: number }> {
  const byUrl = new Map<string, AddressedFile>();
  for (const f of files) if (!byUrl.has(f.url)) byUrl.set(f.url, f);
  const distinct = [...byUrl.values()];

  const present = new Set<AddressedFile>();
  await transferAll(distinct, REQUESTS_AT_ONCE, async (f) => {
    if ((await a.sizeOf(f.url)) === f.bytes) present.add(f);
  });
  const missing = distinct.filter((f) => !present.has(f));
  await transferAll(missing, PUTS_AT_ONCE, (f) => a.put(f));
  return {
    sent: missing.length,
    present: present.size,
    bytes: missing.reduce((sum, f) => sum + f.bytes, 0)
  };
}
