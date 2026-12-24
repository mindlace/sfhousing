import { describe, expect, it } from 'vitest';
import {
  FRONT_FLAG,
  FRONT_FOOT_DM,
  FRONT_KIND,
  WALL_BYTES,
  WALL_FACE_FIELDS,
  readWall,
  writeWall,
  type FrontFace
} from './front-faces';

const FACE: FrontFace = {
  kind: FRONT_KIND.gable,
  lengthCm: 762,
  topCm: 1043,
  zeroCm: -215,
  columns: 3,
  floorCm: 306,
  windowCm: 122,
  tone: -9,
  flags: FRONT_FLAG.cornice | FRONT_FLAG.arch,
  rakeLeftCm: 250,
  rakeRightCm: 310
};

/** One wall's bytes, written at `at` in a buffer with room round it. */
function written(alongCm: number, face: FrontFace, at = 0): Uint8Array {
  const bytes = new Uint8Array(at + WALL_BYTES + 4);
  writeWall(new DataView(bytes.buffer), at, alongCm, face);
  return bytes;
}

const readBack = (alongCm: number, face: FrontFace) =>
  readWall(new DataView(written(alongCm, face).buffer), 0);

describe('front faces', () => {
  it('numbers the kinds and flags the shader reads', () => {
    expect(Object.values(FRONT_KIND)).toEqual(Array.from({ length: 15 }, (_, i) => i));
    expect(FRONT_FLAG).toEqual({ cornice: 1, rail: 2, arch: 4, wide: 8 });
    expect([WALL_BYTES, FRONT_FOOT_DM]).toEqual([16, -32768]);
  });

  it('writes the 16 bytes little-endian at the offset, and nothing round them', () => {
    // 517 = 0x0205, 762 = 0x02fa, 1043 = 0x0413, -215 = 0xff29
    const wall = [0x05, 0x02, 0xfa, 0x02, 0x13, 0x04, 0x29, 0xff];
    const holds = [6, 3, 153, 61, 119, 5, 25, 31];
    expect(Array.from(written(517, FACE, 3))).toEqual([0, 0, 0, ...wall, ...holds, 0, 0, 0, 0]);
  });

  it('reads back what it wrote', () => {
    expect(readBack(517, FACE)).toEqual({ alongCm: 517, face: FACE });
  });

  it('reads back the ends of each range', () => {
    const least: FrontFace = {
      kind: 0,
      lengthCm: 0,
      topCm: 0,
      zeroCm: -32768,
      columns: 0,
      floorCm: 0,
      windowCm: 0,
      tone: -127,
      flags: 0,
      rakeLeftCm: 0,
      rakeRightCm: 0
    };
    const most: FrontFace = {
      kind: FRONT_KIND.roof,
      lengthCm: 65_535,
      topCm: 65_535,
      zeroCm: 32_767,
      columns: 255,
      floorCm: 510,
      windowCm: 510,
      tone: 127,
      flags: 15,
      rakeLeftCm: 2550,
      rakeRightCm: 2550
    };
    expect(readBack(0, least)).toEqual({ alongCm: 0, face: least });
    expect(readBack(65_535, most)).toEqual({ alongCm: 65_535, face: most });
  });

  it('rounds a value to the step it is stored in', () => {
    const { alongCm, face } = readBack(12.4, { ...FACE, floorCm: 305.2, rakeLeftCm: 254 });
    expect([alongCm, face.floorCm, face.rakeLeftCm]).toEqual([12, 306, 250]);
  });

  it('clamps nothing silently: a value outside the wall layout throws', () => {
    expect(() => written(65_536, FACE)).toThrow(/^front face: alongCm 65536 /);
    expect(() => written(-1, FACE)).toThrow(/alongCm/);
    expect(() => written(Number.NaN, FACE)).toThrow(/alongCm/);
    const outside: [keyof FrontFace, number][] = [
      ['kind', FRONT_KIND.roof + 1],
      ['kind', -1],
      ['lengthCm', 65_536],
      ['topCm', -1],
      ['zeroCm', -32_769],
      ['zeroCm', 32_768],
      ['columns', 256],
      ['floorCm', 512],
      ['windowCm', 512],
      ['tone', -128],
      ['tone', 128],
      ['flags', 16],
      ['flags', FRONT_FLAG.rail | 32],
      ['rakeLeftCm', 2560],
      ['rakeRightCm', -10]
    ];
    for (const [field, value] of outside) {
      expect(() => written(0, { ...FACE, [field]: value })).toThrow(new RegExp(`${field} `));
    }
  });

  it('refuses a kind, a column count or flags that are not whole, rather than round them', () => {
    for (const name of ['kind', 'columns', 'flags'] as const) {
      for (const value of [2.5, 1.0001, Number.NaN]) {
        expect(() => written(0, { ...FACE, [name]: value })).toThrow(
          new RegExp(`^front face: ${name} ${value} `)
        );
      }
    }
  });

  it('lists every byte after the distance along once, in order', () => {
    let at = 2;
    for (const field of WALL_FACE_FIELDS) {
      expect(field.at).toBe(at);
      at += field.type === 'uint8' ? 1 : 2;
    }
    expect(at).toBe(WALL_BYTES);
  });
});
