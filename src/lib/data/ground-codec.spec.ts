import { describe, expect, it } from 'vitest';
import { decodeGround, encodeGround, groundAt, groundUnder, type GroundGrid } from './ground-codec';

const X0 = 5241 * 256,
  Y0 = 12667 * 256;
const lngOf = (i: number) => ((X0 + i + 0.5) / 2 ** 23) * 360 - 180;
const latOf = (j: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y0 + j + 0.5)) / 2 ** 23))) * 180) / Math.PI;
// 4 x 3: 10.0 m in the north-west, 1.0 m a sample east, 2.0 m a sample south
const g: GroundGrid = {
  x0: X0,
  y0: Y0,
  width: 4,
  height: 3,
  dm: Int16Array.from([100, 110, 120, 130, 120, 130, 140, 150, 140, 150, 160, 170])
};
const box = (i0: number, j0: number, i1: number, j1: number) => [
  [
    [lngOf(i0), latOf(j0)],
    [lngOf(i1), latOf(j0)],
    [lngOf(i1), latOf(j1)],
    [lngOf(i0), latOf(j1)],
    [lngOf(i0), latOf(j0)]
  ]
];

describe('ground codec', () => {
  it('round-trips a grid with negative and extreme values', () => {
    const odd = {
      ...g,
      dm: Int16Array.from([-108, 3992, 10, 10, 0, -1, 1, 4200, 10, 10, 10, -150])
    };
    expect(decodeGround(encodeGround(odd))).toEqual(odd);
  });
  it('round-trips deltas that do not fit 16 bits', () => {
    const wild = {
      ...g,
      dm: Int16Array.from([
        -32768, 32767, -32768, 32767, 32767, -32768, 32767, -32768, -32768, 32767, 0, -32768
      ])
    };
    expect(decodeGround(encodeGround(wild))).toEqual(wild);
  });
  it('lays out the header, then the low bytes, then the high bytes', () => {
    const two = { x0: 1, y0: 2, width: 2, height: 1, dm: Int16Array.from([200, 199]) };
    // zigzag(200) = 400 = 0x0190, zigzag(-1) = 1
    expect([...encodeGround(two)]).toEqual([
      ...[0x53, 0x46, 0x48, 0x47, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0],
      ...[0x90, 0x01, 0x01, 0x00]
    ]);
  });
  it('decodes from a view into a larger buffer', () => {
    const b = encodeGround(g);
    const padded = new Uint8Array(b.length + 3);
    padded.set(b, 3);
    expect(decodeGround(padded.subarray(3))).toEqual(g);
  });
  it('throws on another magic, another version and a short body', () => {
    const b = encodeGround(g);
    expect(() => decodeGround(Uint8Array.from(b, (v, i) => (i === 0 ? 0 : v)))).toThrow(
      /not a ground/
    );
    expect(() => decodeGround(Uint8Array.from(b, (v, i) => (i === 4 ? 2 : v)))).toThrow(
      /version 2/
    );
    expect(() => decodeGround(b.subarray(0, b.length - 1))).toThrow(/length/);
    expect(() => decodeGround(b.subarray(0, 10))).toThrow(/length/);
  });
  it('will not encode samples that do not fill the grid', () => {
    expect(() => encodeGround({ ...g, width: 5 })).toThrow(/length/);
  });
  it('reads bilinearly and holds the edge past it', () => {
    expect(groundAt(g, lngOf(1), latOf(1))).toBeCloseTo(13, 5);
    expect(groundAt(g, lngOf(0.5), latOf(0))).toBeCloseTo(10.5, 3);
    expect(groundAt(g, lngOf(-50), latOf(-50))).toBeCloseTo(10, 5);
    expect(groundAt(g, lngOf(90), latOf(90))).toBeCloseTo(17, 5);
  });
  it('gives the median and lowest sample under a footprint, holes left out', () => {
    expect(groundUnder(g, box(-0.4, -0.4, 2.4, 1.4))).toEqual({ medianM: 12, minM: 10 });
    const holed = [...box(-0.4, -0.4, 2.4, 1.4), ...box(-0.3, -0.3, 0.3, 0.3)];
    expect(groundUnder(g, holed)).toEqual({ medianM: 12, minM: 11 });
  });
  it('falls back to the centroid for a footprint between samples or off the grid', () => {
    const small = groundUnder(g, box(1.2, 1.2, 1.4, 1.4));
    expect(small.medianM).toBeCloseTo(13.9, 2);
    expect(small.minM).toBe(small.medianM);
    expect(groundUnder(g, box(80, 80, 90, 90)).medianM).toBeCloseTo(17, 5);
  });
});
