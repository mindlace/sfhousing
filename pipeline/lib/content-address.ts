// Where files stored by content are served (`src/lib/data/address.ts`): each by the sha256 of its
// bytes, the fonts together under one folder hash.
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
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
/** The manifest's glyphs name every font at once, by this path under their folder. */
const GLYPHS = '{fontstack}/{range}.pbf';

/**
 * Every file under `folder` of the dataset in `dir`, by its path from `dir`, sorted. Dotfiles are
 * left out: a desktop drops them in a folder it opens.
 */
export function namesUnder(dir: string, folder = ''): string[] {
  return readdirSync(join(dir, folder), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

/** Every file of the font folder of the dataset in `dir`, the licence too, sorted. */
export function fontNames(dir: string): string[] {
  return namesUnder(dir, FONTS);
}

/** The sha256 and size of the file at `path`. */
export async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(part);
    bytes += part.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * The folder that serves the fonts among `files` and their licence, without a slash at the end:
 * its hash is the sha256 of a line `<sha256>  <path under fonts/>` a file, sorted by path.
 */
export function fontFolderUrl(files: readonly { name: string; sha256: string }[]): string {
  const hash = createHash('sha256');
  const fonts = new Map(files.filter((f) => f.name.startsWith(FONTS)).map((f) => [f.name, f]));
  for (const name of [...fonts.keys()].sort())
    hash.update(`${fonts.get(name)!.sha256}  ${name.slice(FONTS.length)}\n`);
  return contentFolderUrl(hash.digest('hex'));
}

/**
 * The address of each of `names`, files under `dir`, sorted by name. Every name under `fonts/`,
 * the fonts' licence included, is served under one folder hash (`fontFolderUrl`). Throws when
 * `names` holds only part of the font folder, and on a name whose address the data route refuses.
 */
export async function addressFiles(dir: string, names: string[]): Promise<AddressedFile[]> {
  if (names.some((name) => name.startsWith(FONTS))) {
    const missing = fontNames(dir).filter((name) => !names.includes(name));
    if (missing.length > 0)
      throw new Error(
        `the font folder has one hash, and these files of it are missing: ${missing.join(', ')}`
      );
  }
  const files: { name: string; sha256: string; bytes: number }[] = [];
  for (const name of [...names].sort())
    files.push({ name, ...(await hashFile(join(dir, ...name.split('/')))) });

  const fontsUrl = fontFolderUrl(files);
  return files.map(({ name, sha256, bytes }) => {
    const url = name.startsWith(FONTS)
      ? `${fontsUrl}/${name.slice(FONTS.length)}`
      : contentUrl(sha256, extname(name).slice(1));
    if (!isContentUrl(url)) throw new Error(`${name} cannot be served by content at ${url}`);
    return { name, url, sha256, bytes };
  });
}

/** Whether `url` names a file by its content, whatever dataset it is in. */
export function isContentUrl(url: string): boolean {
  // No version's own paths match an empty version: only an address by content passes.
  return isDatasetUrl(url, '');
}

/** Each file's address by its name, and with the fonts among them the glyphs template's too. */
export function contentUrls(files: readonly AddressedFile[]): Map<string, string> {
  const urls = new Map(files.map((f) => [f.name, f.url]));
  const font = files.find((f) => f.name.startsWith(FONTS));
  if (font) {
    const folder = font.url.slice(0, -font.name.slice(FONTS.length).length);
    urls.set(`${FONTS}${GLYPHS}`, `${folder}${GLYPHS}`);
  }
  return urls;
}
