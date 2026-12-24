import { describe, expect, it } from 'vitest';
import { contentFolderUrl, contentUrl, isDatasetUrl } from './address';

const H = '0123456789abcdef'.repeat(4);
const V = '2026-12-24-3249945d';

describe('content addresses', () => {
  it('names a file and a folder by their hash', () => {
    expect(contentUrl(H, 'bin')).toBe(`/data/files/${H}.bin`);
    expect(contentFolderUrl(H)).toBe(`/data/files/${H}`);
  });
});

describe('isDatasetUrl', () => {
  it('accepts the two forms and nothing else', () => {
    for (const u of [
      `/data/${V}/parcels/1_2.json`,
      `/data/files/${H}.bin`,
      `/data/files/${H}/{fontstack}/{range}.pbf`,
      `/data/files/${H}/NotoSans-Regular/0-255.pbf`,
      `/data/files/${H}/OFL.txt`
    ])
      expect(isDatasetUrl(u, V), u).toBe(true);
    for (const u of [
      '/data/2026-01-01-00000000/a.bin',
      `/data/files/${H}`,
      '/data/files/abc.bin',
      '/data/groups/map/0123456789abcdef.json',
      `https://x.org/data/files/${H}.bin`,
      `/data/files/../${H}.bin`,
      `/data/files/${H.toUpperCase()}.bin`,
      `/data/files/${H}.`,
      `/data/files/${H}.bin/`,
      `/data/files/${H}/a.pbf`,
      `/data/files/${H}/other.txt`,
      `/data/files/${H}/a/OFL.txt`,
      `/data/files/${H}/a/b/c.pbf`,
      `/data/files/${H}/../a.pbf`,
      `/data/files/${H}/%2e%2e/a.pbf`,
      `/data/files/${H}/a\\b/c.pbf`,
      `/data/${V}/`,
      `/data/${V}/../a.bin`,
      `/data/${V}/./a.bin`,
      `/data/${V}//a.bin`
    ])
      expect(isDatasetUrl(u, V), u).toBe(false);
  });
});
