import { describe, expect, it } from 'vitest';
import type { Deck } from '../../src/lib/data/decks-codec';
import { BridgeBuilder } from '../../src/lib/map/bridges/parts';
import { nearestFace, placed, roadOff } from './decks';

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

  it('puts a deck in the frame of the bridge', () => {
    // GG "Frame": the origin, and a place 1,000 m along the axis from it
    const [at, along] = placed({
      lng: Float64Array.from([-122.4785486, -122.4795968]),
      lat: Float64Array.from([37.8197541, 37.8287252])
    } as Deck).places;
    expect(Math.hypot(...at)).toBeLessThan(0.01);
    expect(Math.hypot(along[0] - 1000, along[1])).toBeLessThan(0.2);
  });
});
