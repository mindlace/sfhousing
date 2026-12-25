// A dataset's files found through its manifest, which names each by a URL: under the version by a
// readable path, or by content (`src/lib/data/address.ts`). A local folder holds every file under
// its readable name, whichever form its manifest's URLs have.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDatasetUrl } from '../../src/lib/data/address';
import { fileNames, type Manifest } from '../../src/lib/data/manifest';
import type { FetchLike } from '../../src/lib/sim/chunks';
import type { FetchBytesLike } from '../../src/lib/sim/world/input/load';

export type Sources = { fetch: FetchLike; fetchBytes: FetchBytesLike };

/** The R2 key of a dataset URL. */
export const keyOfUrl = (url: string): string => url.slice(1);

/**
 * The file in `dir` that `m` names by `url`, whether or not it is there; null for a URL `m` does
 * not name. The glyphs are named by their template, so a single font's URL gives null.
 */
export function pathInDir(dir: string, m: Manifest, url: string): string | null {
  const name = fileNames(m).get(url);
  return name === undefined ? null : join(dir, name);
}

/** `pathInDir`, throwing for a URL `m` does not name. */
export function fileInDir(dir: string, m: Manifest, url: string): string {
  const path = pathInDir(dir, m, url);
  if (path === null) throw new Error(`the manifest of ${m.datasetVersion} names no ${url}`);
  return path;
}

/** Answers for one file's bytes: null serves a 404. */
function served(read: (url: string) => Promise<ArrayBuffer | null>): Sources {
  return {
    fetch: async (url) => {
      const b = await read(url);
      return b === null
        ? { ok: false, status: 404, json: async () => ({}) }
        : {
            ok: true,
            status: 200,
            json: async () => JSON.parse(new TextDecoder().decode(b))
          };
    },
    fetchBytes: async (url) => {
      const b = await read(url);
      return b === null
        ? { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
        : { ok: true, status: 200, arrayBuffer: async () => b.slice(0) };
    }
  };
}

/** The files `m` names, read from `dir`; a missing file or a URL `m` does not name answers 404. */
export function dirSource(dir: string, m: Manifest): Sources {
  const names = fileNames(m);
  return served(async (url) => {
    const name = names.get(url);
    if (name === undefined) return null;
    try {
      const b = readFileSync(join(dir, name));
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    } catch {
      return null;
    }
  });
}

/**
 * A published version's files, its manifest included, fetched from `<origin><url>` and each file's
 * bytes kept for the life of the source; a failed fetch (a throw or an answer not ok) answers 404
 * and is not kept, and a URL the version cannot name (`isDatasetUrl`) answers 404 unasked.
 */
export function versionSource(
  version: string,
  origin: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Sources {
  const base = origin.replace(/\/+$/, '');
  const kept = new Map<string, Promise<ArrayBuffer | null>>();
  return served((url) => {
    if (!isDatasetUrl(url, version)) return Promise.resolve(null);
    let bytes = kept.get(url);
    if (bytes === undefined) {
      // A throw from the fetch or from reading the body is a failed fetch.
      bytes = fetchImpl(`${base}${url}`)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null);
      kept.set(url, bytes);
      void bytes.then((b) => {
        if (b === null) kept.delete(url);
      });
    }
    return bytes;
  });
}
