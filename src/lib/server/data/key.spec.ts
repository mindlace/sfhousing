import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { dataKey, DATASET_VERSION_RE } from './key';

describe('dataKey', () => {
  it.each([
    ['fixture-0', 'parcels/48_24.json', 'data/fixture-0/parcels/48_24.json'],
    [
      '2026-10-10-3fa9c2d1',
      'fonts/NotoSans-Regular/0-255.pbf',
      'data/2026-10-10-3fa9c2d1/fonts/NotoSans-Regular/0-255.pbf'
    ]
  ])('accepts %s / %s', (v, rest, key) => {
    expect(dataKey(v, rest)).toBe(key);
  });

  it.each([
    ['fixture-0', '..'],
    ['fixture-0', 'a/../b'],
    ['fixture-0', '.'],
    ['fixture-0', 'a/./b'],
    ['fixture-0', 'a//b'],
    ['fixture-0', '/a'],
    ['fixture-0', 'a/'],
    ['fixture-0', ''],
    ['fixture-0', '%2e%2e'],
    ['fixture-0', 'a b.json'],
    ['fixture-0', 'x'.repeat(257)],
    ['20261010-3fa9c2d1', 'manifest.json'],
    ['test-v1', 'manifest.json'],
    ['fixture-', 'manifest.json'],
    ['2026-10-10-3FA9C2D1', 'manifest.json'],
    ['2026-10-10-3fa9c2d', 'manifest.json']
  ])('rejects %s / %s', (v, rest) => {
    expect(dataKey(v, rest)).toBeNull();
  });

  const H = '0123456789abcdef'.repeat(4);

  it.each([
    ['files', `${H}.pmtiles`],
    ['files', `${H}/NotoSans-Regular/0-255.pbf`],
    ['files', `${H}/OFL.txt`],
    ['groups', 'map/0123456789abcdef.json'],
    ['groups', 'simulation/0123456789abcdef.json']
  ])('accepts %s / %s', (first, rest) => {
    expect(dataKey(first, rest)).toBe(`data/${first}/${rest}`);
  });

  it.each([
    ['files', H],
    ['files', 'x.bin'],
    ['files', `${H}/a/b/c.pbf`],
    ['files', `${H}/a.pbf`],
    ['files', `${H}/a/b.json`],
    ['files', `${H}/../b.pbf`],
    ['files', `${H}/../OFL.txt`],
    ['files', `${H}/other.txt`],
    ['files', `${H}/{fontstack}/{range}.pbf`],
    ['files', `${H.toUpperCase()}.bin`],
    ['files', `${H.slice(1)}.bin`],
    ['files', `${H}.bin/`],
    ['files', `../${H}.bin`],
    ['files', `${H}/a/${'b'.repeat(256)}.pbf`],
    ['groups', 'other/0123456789abcdef.json'],
    ['groups', 'map/0123456789abcde.json'],
    ['groups', 'map/0123456789ABCDEF.json'],
    ['groups', 'map/x/0123456789abcdef.json'],
    ['groups', '0123456789abcdef.json']
  ])('rejects %s / %s', (first, rest) => {
    expect(dataKey(first, rest)).toBeNull();
  });

  it('accepts exactly 256 chars of path', () => {
    expect(dataKey('fixture-0', 'x'.repeat(256))).toBe(`data/fixture-0/${'x'.repeat(256)}`);
  });

  it('every accepted key is under data/ and its own first segment, with no dot segments', () => {
    // Wrapped in expect(...) because the server project sets expect.requireAssertions.
    expect(() =>
      fc.assert(
        fc.property(
          fc.oneof(
            fc.constantFrom('fixture-0', '2026-10-10-3fa9c2d1', 'files', 'groups'),
            fc.string()
          ),
          fc.array(
            fc.oneof(
              fc.constantFrom('..', '.', '', 'a', 'b.json', '%2e', H, `${H}.bin`, '0-255.pbf'),
              fc.constantFrom('OFL.txt', 'map', '0123456789abcdef.json'),
              fc.string()
            ),
            { minLength: 1, maxLength: 6 }
          ),
          (first, segs) => {
            const key = dataKey(first, segs.join('/'));
            if (key === null) return true;
            return (
              (['files', 'groups'].includes(first) || DATASET_VERSION_RE.test(first)) &&
              key.startsWith(`data/${first}/`) &&
              !key.split('/').some((s) => s === '..' || s === '.' || s === '')
            );
          }
        )
      )
    ).not.toThrow();
  });
});
