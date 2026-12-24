// Where files stored by content are served (`src/lib/data/address.ts`): each by the sha256 of its
// bytes, the fonts together under one folder hash.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { extname, join } from 'node:path';
import { contentFolderUrl, contentUrl, isDatasetUrl } from '../../src/lib/data/address';

export interface AddressedFile {
  /** The path in the dataset's folder. */
  name: string;
  url: string;
  /** Of the file's own bytes, a font's too. */
  sha256: string;
  bytes: number;
}

const FONTS = 'fonts/';

async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(part);
    bytes += part.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * The address of each of `names`, files under `dir`, sorted by name. Every name under `fonts/`,
 * the fonts' licence included, is served under one folder hash: the sha256 of a line
 * `<sha256>  <path under fonts/>` a file, sorted by path. So `names` must hold the whole font
 * folder, or none of it. Throws on a name whose address the data route would refuse.
 */
export async function addressFiles(dir: string, names: string[]): Promise<AddressedFile[]> {
  const files: { name: string; sha256: string; bytes: number }[] = [];
  for (const name of [...names].sort())
    files.push({ name, ...(await hashFile(join(dir, ...name.split('/')))) });

  const fontsHash = createHash('sha256');
  for (const { name, sha256 } of files)
    if (name.startsWith(FONTS)) fontsHash.update(`${sha256}  ${name.slice(FONTS.length)}\n`);
  const fontsUrl = contentFolderUrl(fontsHash.digest('hex'));

  return files.map(({ name, sha256, bytes }) => {
    const url = name.startsWith(FONTS)
      ? `${fontsUrl}/${name.slice(FONTS.length)}`
      : contentUrl(sha256, extname(name).slice(1));
    // No version's own paths match: only an address by content passes.
    if (!isDatasetUrl(url, '')) throw new Error(`${name} cannot be served by content at ${url}`);
    return { name, url, sha256, bytes };
  });
}
