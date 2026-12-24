import { describe, expect, it } from 'vitest';
import { decodeDecks, encodeDecks, type Deck } from './decks-codec';

function deck(stations: number, over: Partial<Deck> = {}): Deck {
  const column = (f: (k: number) => number) => Array.from({ length: stations }, (_, k) => f(k));
  return {
    id: 'w123+w456',
    structure: 'bay-bridge',
    paint: 'highway',
    slab: true,
    rule: 'measured',
    ends: ['landed', 'solid'],
    lng: Float64Array.from(column((k) => -122.41234567 + k * 0.00012345)),
    lat: Float64Array.from(column((k) => 37.78765432 - k * 0.00009876)),
    topM: Float32Array.from(column((k) => 12.34 + k * 1.27)),
    leftM: Float32Array.from(column((k) => 3.46 + k * 0.11)),
    rightM: Float32Array.from(column((k) => 5.52 - k * 0.11)),
    ...over
  };
}

function expectSame(got: Deck[], want: Deck[]) {
  expect(got).toHaveLength(want.length);
  got.forEach((d, i) => {
    const { lng, lat, topM, leftM, rightM, ...fields } = want[i];
    expect(d).toMatchObject(fields);
    // half a stored step, and a hair for the floats: doubles for places, float32 for the rest
    for (const [name, column, slack] of [
      ['lng', lng, 5e-8 + 1e-12],
      ['lat', lat, 5e-8 + 1e-12],
      ['topM', topM, 0.05 + 1e-5],
      ['leftM', leftM, 0.05 + 1e-5],
      ['rightM', rightM, 0.05 + 1e-5]
    ] as const) {
      expect(d[name]).toHaveLength(column.length);
      column.forEach((v, k) => {
        expect(Math.abs(d[name][k] - v), `${name} ${k}`).toBeLessThanOrEqual(slack);
      });
    }
  });
}

describe('decks codec', () => {
  it('gives back every deck: places to 1e-7 degree, heights and widths to 0.05 m', () => {
    const decks = [
      deck(5),
      deck(3, {
        id: 'w7#1',
        paint: 'rail',
        rule: 'carried',
        ends: ['square', 'landed'],
        lng: Float64Array.from([179.9999999, -179.9999999, 0]),
        lat: Float64Array.from([-89.9999999, 89.9999999, 0]),
        topM: Float32Array.from([3276.7, -3276.8, 0]),
        leftM: Float32Array.from([6553.5, 0, 0.04]),
        rightM: Float32Array.from([0, 6553.5, 25.66])
      })
    ];
    const got = decodeDecks(encodeDecks(decks));
    expectSame(got, decks);
    expect(got[0].lng).toBeInstanceOf(Float64Array);
    expect(got[0].topM).toBeInstanceOf(Float32Array);
  });

  it('keeps an empty file, two decks of different lengths, a height below 0, a null structure and one with no slab', () => {
    expect(decodeDecks(encodeDecks([]))).toEqual([]);
    const decks = [
      deck(2, { structure: null, topM: Float32Array.from([-4.2, -0.1]) }),
      deck(7, { id: 'w9', slab: false, paint: 'path', rule: 'lower' })
    ];
    const got = decodeDecks(encodeDecks(decks));
    expectSame(got, decks);
    expect(got.map((d) => d.lng.length)).toEqual([2, 7]);
    expect(got[0].structure).toBeNull();
    expect(got[1].slab).toBe(false);
  });

  it('lays out the header, the table, then each column byte plane by byte plane', () => {
    const two = deck(2, {
      lng: Float64Array.from([0.00001, 0.0000099]),
      lat: Float64Array.from([0, 0]),
      topM: Float32Array.from([20, -0.1]),
      leftM: Float32Array.from([30, 0.1]),
      rightM: Float32Array.from([0, 0])
    });
    const bytes = encodeDecks([two]);
    expect([...bytes.subarray(0, 8)]).toEqual([0x53, 0x46, 0x48, 0x44, 1, 0, 0, 0]);
    const length = new DataView(bytes.buffer).getUint32(8, true);
    const table = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
    expect(table).toEqual([
      {
        id: 'w123+w456',
        structure: 'bay-bridge',
        paint: 'highway',
        slab: true,
        rule: 'measured',
        ends: ['landed', 'solid'],
        stations: 2
      }
    ]);
    // lng: zigzag(100) = 200, zigzag(-1) = 1; top: zigzag(200) = 400 = 0x0190, zigzag(-1) = 1
    expect([...bytes.subarray(12 + length)]).toEqual([
      ...[200, 1, 0, 0, 0, 0, 0, 0],
      ...[0, 0, 0, 0, 0, 0, 0, 0],
      ...[0x90, 0x01, 0x01, 0x00],
      ...[0x2c, 0x01, 0x01, 0x00],
      ...[0, 0, 0, 0]
    ]);
    const padded = new Uint8Array(bytes.length + 3);
    padded.set(bytes, 3);
    expectSame(decodeDecks(padded.subarray(3)), [two]);
  });

  it('refuses another magic, another version, a file cut short and one with bytes to spare', () => {
    const bytes = encodeDecks([deck(3)]);
    const changed = (at: number, v: number) => Uint8Array.from(bytes, (b, i) => (i === at ? v : b));
    expect(() => decodeDecks(changed(0, 0))).toThrow(/^decks: /);
    expect(() => decodeDecks(changed(4, 2))).toThrow(/^decks: .*version 2/);
    for (const cut of [0, 3, 11, 12, 20, bytes.length - 1]) {
      expect(() => decodeDecks(bytes.subarray(0, cut)), `cut at ${cut}`).toThrow(/^decks: /);
    }
    expect(() => decodeDecks(Uint8Array.from([...bytes, 0]))).toThrow(/^decks: /);
    // a table that is not JSON
    expect(() => decodeDecks(changed(12, 0x7d))).toThrow(/^decks: /);
  });

  it('refuses a table entry that is not a deck', () => {
    const withTable = (table: unknown) => {
      const json = new TextEncoder().encode(JSON.stringify(table));
      const bytes = new Uint8Array(12 + json.length + 2 * 14);
      bytes.set([0x53, 0x46, 0x48, 0x44, 1]);
      new DataView(bytes.buffer).setUint32(8, json.length, true);
      bytes.set(json, 12);
      return bytes;
    };
    const good = {
      id: 'w1',
      structure: null,
      paint: 'minor',
      slab: true,
      rule: 'measured',
      ends: ['landed', 'landed'],
      stations: 2
    };
    expect(decodeDecks(withTable([good]))).toHaveLength(1);
    const bad: Record<string, unknown>[] = [
      { id: 1 },
      { structure: 2 },
      { paint: 'canal' },
      { slab: 'yes' },
      { rule: 'guessed' },
      { ends: ['landed'] },
      { ends: ['landed', 'open'] },
      { stations: 1 },
      { stations: 1.5 }
    ];
    for (const patch of bad) {
      expect(() => decodeDecks(withTable([{ ...good, ...patch }])), JSON.stringify(patch)).toThrow(
        /^decks: /
      );
    }
    expect(() => decodeDecks(withTable({}))).toThrow(/^decks: /);
    expect(() => decodeDecks(withTable([null]))).toThrow(/^decks: /);
  });

  it('refuses to write a deck of one station, or a width over 6,553 m', () => {
    expect(() => encodeDecks([deck(1)])).toThrow(/^decks: /);
    const wide = Float32Array.from([3, 6553.6]);
    expect(() => encodeDecks([deck(2, { leftM: wide })])).toThrow(/^decks: /);
    expect(() => encodeDecks([deck(2, { rightM: wide })])).toThrow(/^decks: /);
    // and whatever else would not come back
    const pair = (a: number, b: number) => Float32Array.from([a, b]);
    expect(() => encodeDecks([deck(2, { leftM: pair(-1, 1) })])).toThrow(/^decks: /);
    expect(() => encodeDecks([deck(2, { topM: pair(0, 3276.8) })])).toThrow(/^decks: /);
    expect(() => encodeDecks([deck(2, { topM: pair(0, NaN) })])).toThrow(/^decks: /);
    expect(() => encodeDecks([deck(2, { lng: Float64Array.from([0, 181]) })])).toThrow(/^decks: /);
    expect(() => encodeDecks([deck(2, { lat: Float64Array.from([0]) })])).toThrow(/^decks: /);
  });
});
