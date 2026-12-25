import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addressFiles, fontNames } from '../lib/content-address';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const FILES: Record<string, string> = {
  'ground.bin': 'ground',
  'parcels/50_25.json': '{"a":1}',
  'fonts/NotoSans-Regular/0-255.pbf': 'regular',
  'fonts/NotoSans-Italic/0-255.pbf': 'italic',
  'fonts/OFL.txt': 'licence'
};
const NAMES = Object.keys(FILES);
const FONTS = NAMES.filter((n) => n.startsWith('fonts/')).sort();

let dir: string;
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
};
const urls = async () =>
  new Map((await addressFiles(dir, NAMES)).map((f) => [f.name, f.url] as const));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-content-address-'));
  for (const [name, text] of Object.entries(FILES)) write(name, text);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('addressFiles', () => {
  it('names a file by its own hash and extension, with its size', async () => {
    const files = await addressFiles(dir, ['ground.bin']);
    const hash = sha256('ground');
    expect(files).toEqual([
      { name: 'ground.bin', url: `/data/files/${hash}.bin`, sha256: hash, bytes: 6 }
    ]);
  });

  it('gives fonts one hash for the folder, the licence among them', async () => {
    const folder = sha256(
      FONTS.map((n) => `${sha256(FILES[n])}  ${n.slice('fonts/'.length)}\n`).join('')
    );
    const before = await urls();
    for (const n of FONTS)
      expect(before.get(n)).toBe(`/data/files/${folder}/${n.slice('fonts/'.length)}`);

    write('fonts/NotoSans-Italic/0-255.pbf', 'another italic');
    const after = await urls();
    expect(NAMES.filter((n) => after.get(n) !== before.get(n)).sort()).toEqual(FONTS);
  });

  it('counts the licence in the font folder and serves it there', async () => {
    const before = await urls();
    expect(before.get('fonts/OFL.txt')).toMatch(/^\/data\/files\/[0-9a-f]{64}\/OFL\.txt$/);
    write('fonts/OFL.txt', 'another licence');
    const after = await urls();
    expect(NAMES.filter((n) => after.get(n) !== before.get(n)).sort()).toEqual(FONTS);
  });

  it('is the same whatever the order of names', async () => {
    const files = await addressFiles(dir, NAMES);
    expect(await addressFiles(dir, [...NAMES].reverse())).toEqual(files);
    expect(files.map((f) => f.name)).toEqual([...NAMES].sort());
  });

  it('gives two files with the same bytes one address and both names', async () => {
    write('parcels/51_25.json', FILES['parcels/50_25.json']);
    const files = await addressFiles(dir, ['parcels/51_25.json', 'parcels/50_25.json']);
    expect(files.map((f) => f.name)).toEqual(['parcels/50_25.json', 'parcels/51_25.json']);
    expect(files[0].url).toBe(files[1].url);
  });

  it('refuses a file whose address the data route would not serve', async () => {
    write('README', 'x');
    write('fonts/index.html', 'x');
    await expect(addressFiles(dir, ['README'])).rejects.toThrow(/README/);
    await expect(addressFiles(dir, [...FONTS, 'fonts/index.html'])).rejects.toThrow(
      'fonts/index.html cannot be served by content'
    );
  });

  it('refuses a part of the font folder, naming what is missing', async () => {
    await expect(addressFiles(dir, ['ground.bin', FONTS[0]])).rejects.toThrow(
      `the font folder has one hash, and these files of it are missing: ${FONTS.slice(1).join(', ')}`
    );
  });

  it('lists the font folder', () => {
    expect(fontNames(dir)).toEqual(FONTS);
  });
});
