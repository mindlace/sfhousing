import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeImageryTile,
  encodeImageryTile,
  writeImageryPlanes,
  type ImageryTile
} from '../lib/roofs/imagery-tile';

const T: ImageryTile = {
  tx: 1,
  ty: 2,
  sizeM: 0.5,
  resM: 0.125,
  nir: Uint8Array.from({ length: 16 }, (_, i) => i),
  red: new Uint8Array(16).fill(7),
  covered: new Uint8Array(16).fill(1)
};

describe('the sfir/1 tile', () => {
  it('round-trips a tile', () => {
    expect(decodeImageryTile(encodeImageryTile(T))).toEqual(T);
  });

  it('rejects a wrong magic and a short plane, naming the field', () => {
    const b = encodeImageryTile(T);
    b[0] = 0x78;
    expect(() => decodeImageryTile(b)).toThrow(/magic/);
    expect(() => decodeImageryTile(encodeImageryTile({ ...T, red: new Uint8Array(3) }))).toThrow(
      /red/
    );
  });

  it('rejects another version and a truncated file', () => {
    const b = encodeImageryTile(T);
    const v = b.slice();
    v[4] = 2;
    expect(() => decodeImageryTile(v)).toThrow(/version/);
    expect(() => decodeImageryTile(b.slice(0, b.length - 3))).toThrow(/sfir/);
  });

  it('writes the planes and tile.json the Python side reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-sfir-'));
    try {
      writeImageryPlanes(T, dir);
      expect([...readFileSync(join(dir, 'nir.u8'))]).toEqual([...T.nir]);
      expect(readFileSync(join(dir, 'red.u8')).length).toBe(16);
      expect(readFileSync(join(dir, 'covered.u8')).length).toBe(16);
      expect(JSON.parse(readFileSync(join(dir, 'tile.json'), 'utf8'))).toEqual({
        tx: 1,
        ty: 2,
        sizeM: 0.5,
        resM: 0.125,
        n: 4,
        covered: 16
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
