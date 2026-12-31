import { describe, expect, it } from 'vitest';
import type { Deck } from '../../src/lib/data/decks-codec';
import { BridgeBuilder } from '../../src/lib/map/bridges/parts';
import { BRIDGES } from './bridge';
import { edgesOf, nearestFace, offReadings, placed, roadDecks, roadOff } from './decks';

/** A straight deck along u at `v`, with its ends in the bridge's own frame. */
function deck(v: number, topM: [number, number], widthM = 5) {
  return {
    places: [
      [-100, v],
      [100, v]
    ] as [number, number][],
    topM: Float32Array.from(topM),
    leftM: Float32Array.from([widthM, widthM]),
    rightM: Float32Array.from([widthM, widthM])
  };
}

/** One bar along u whose outer side stands at `face`. */
function truss(face: number, z: [number, number] = [9, 11]) {
  const b = new BridgeBuilder();
  b.part('truss', 'truss').box([-90, 90], [face - 1, face], z);
  return b.finish();
}

describe('the drawn decks beside a bridge model', () => {
  it('the road is held to the mean of the carriageways', () => {
    const decks = [deck(6, [10, 12]), deck(-6, [10.2, 12.2])];
    // level at 11.1 in the middle, where the table has it, and 1 off at the ends
    expect(roadOff(decks, () => 11.1, [-100, 100], 10).offM).toBeCloseTo(1, 5);
    const sloped = roadOff(decks, (u) => 11.1 + u / 100 + (u === 50 ? 0.3 : 0), [-90, 90], 10);
    expect(sloped).toEqual({ offM: expect.closeTo(0.3, 5), u: 50 });
  });

  it('finds the truss face nearest a slab edge that looks the same way', () => {
    const slab = [deck(0, [11, 11])];
    expect(nearestFace(slab, truss(5.2), ['truss'])!.apartM).toBeCloseTo(0.2, 5);
    expect(nearestFace(slab, truss(4.6), ['truss'])!.apartM).toBeCloseTo(0.4, 5);
    // its inner side is 0.1 from the edge, and looks the other way
    expect(nearestFace(slab, truss(5.9), ['truss'])!.apartM).toBeCloseTo(0.9, 5);
  });

  it('looks no higher or lower than the slab', () => {
    const slab = [deck(0, [11, 11])];
    expect(nearestFace(slab, truss(5.2, [6, 9.4]), ['truss'])).toBeNull();
    expect(nearestFace(slab, truss(5.2, [11.1, 14]), ['truss'])).toBeNull();
    expect(nearestFace(slab, truss(5.2, [6, 9.6]), ['truss'])).not.toBeNull();
  });

  it('leaves out a face that lies inside the model', () => {
    const b = new BridgeBuilder();
    b.part('truss', 'truss').box([-90, 90], [4, 5.4], [9, 11]);
    b.box([-80, 80], [4.2, 5.1], [9.2, 10.8]);
    expect(nearestFace([deck(0, [11, 11])], b.finish(), ['truss'])!.apartM).toBeCloseTo(0.4, 5);
  });

  it('puts a deck in the frame of either bridge', () => {
    const at = (name: keyof typeof BRIDGES, ...places: [number, number][]) =>
      placed(
        {
          lng: Float64Array.from(places, ([lng]) => lng),
          lat: Float64Array.from(places, ([, lat]) => lat)
        } as Deck,
        BRIDGES[name].frame
      ).places;
    // GG "Frame": the origin, and a place 1,000 m along the axis from it
    const [origin, along] = at(
      'golden-gate',
      [-122.4785486, 37.8197541],
      [-122.4795968, 37.8287252]
    );
    expect(Math.hypot(...origin)).toBeLessThan(0.01);
    expect(Math.hypot(along[0] - 1000, along[1])).toBeLessThan(0.2);
    // BB "Frame": the middle of W2
    const [W2] = at('bay-bridge-west', [-122.3858077, 37.7907489]);
    expect(Math.hypot(W2[0] + 1083.7, W2[1])).toBeLessThan(0.05);
  });

  it('tells a road that is off a reading', () => {
    const flat = [deck(0, [10, 10])];
    const at = (off: number) =>
      offReadings(
        flat,
        [
          [-40, 10],
          [30, 10 + off]
        ],
        0.2
      );
    expect(at(0.25)).toEqual([{ offM: expect.closeTo(0.25, 5), u: 30 }]);
    expect(at(-0.25)).toHaveLength(1);
    expect(at(0.15)).toEqual([]);
    // a reading where no road is drawn is no pass
    expect(() => offReadings(flat, [[140, 10]], 0.2)).toThrow('140');
  });

  it("holds each edge of a slab by itself, from the bridge's axis", () => {
    const road = { edge: [9.1, 9.5] as [number, number], range: [-90, 90] as [number, number] };
    const edges = (...decks: ReturnType<typeof deck>[]) => edgesOf(decks, road);
    expect(edges(deck(0, [10, 10], 9.3)).fits).toBe(true);
    expect(edges(deck(0, [10, 10], 9.6)).fits).toBe(false);
    expect(edges(deck(0, [10, 10], 9)).fits).toBe(false);
    // as wide as it should be, but 0.19 and 0.3 beside the axis: one edge is out at 0.3
    expect(edges(deck(-0.19, [10, 10], 9.3))).toEqual({
      toLeft: [expect.closeTo(9.11, 5), expect.closeTo(9.11, 5)],
      toRight: [expect.closeTo(9.49, 5), expect.closeTo(9.49, 5)],
      fits: true
    });
    expect(edges(deck(-0.3, [10, 10], 9.3)).fits).toBe(false);
    expect(edges(deck(0.3, [10, 10], 9.3)).fits).toBe(false);
    // its line lies beside the axis, and its edges do not
    const beside = deck(0.6, [10, 10]);
    beside.leftM.fill(8.7);
    beside.rightM.fill(9.9);
    expect(edges(beside).fits).toBe(true);
    // the same road run the other way
    const back = { ...beside, places: beside.places.map(([u, v]): [number, number] => [-u, v]) };
    expect(edges(back).fits).toBe(false);
    // wide past the range only, and at one station within it
    const wide = (at: number) => ({
      ...deck(0, [10, 10]),
      places: [-100, at, 100].map((u): [number, number] => [u, 0]),
      topM: Float32Array.from([10, 10, 10]),
      leftM: Float32Array.from(at < -90 ? [10, 9.3, 9.3] : [9.3, 9.8, 9.3]),
      rightM: Float32Array.from([9.3, 9.3, 9.3])
    });
    expect(edges(wide(-91)).fits).toBe(true);
    expect(edges(wide(3)).fits).toBe(false);
  });

  it('counts a road with another number of decks as an error', () => {
    const road = { name: 'lower road', holds: (d: Deck) => d.rule === 'lower', count: 1 };
    const [upper, lower] = [{ rule: 'measured' }, { rule: 'lower' }] as Deck[];
    expect(roadDecks([upper, lower], road)).toEqual([lower]);
    expect(() => roadDecks([upper], road)).toThrow('lower road');
    expect(() => roadDecks([upper, lower, lower], road)).toThrow('lower road');
  });

  it("the Bay Bridge's lower road is where its points were read", () => {
    // BB "The lower road": 104 readings, and the upper road less 8.05 beside them
    const [{ at }] = BRIDGES['bay-bridge-west'].readings!;
    const off = at.map(([u, z]) => Math.abs(BRIDGES['bay-bridge-west'].roadZ(u) - 8.05 - z));
    expect(at).toHaveLength(104);
    expect(Math.max(...off)).toBeLessThan(0.16);
  });
});
